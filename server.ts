import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(express.json());

const PORT = 3000;

// Initialize Gemini Client
const apiKey = process.env.GEMINI_API_KEY;
let aiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  if (!aiClient) {
    if (!apiKey) {
      console.warn("WARNING: GEMINI_API_KEY environment variable is not set. Real-time AI database lookups will fail back to mock examples.");
    }
    aiClient = new GoogleGenAI({
      apiKey: apiKey || "MOCK_KEY_NOT_SET",
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return aiClient;
}

// REST route for hardware specifications lookup
app.post("/api/microcontrollers/specs", async (req, res) => {
  const { query } = req.body;
  if (!query || typeof query !== "string") {
    res.status(400).json({ error: "Missing 'query' string in request body" });
    return;
  }

  // Check if API key is present; otherwise fail or return sample data
  if (!process.env.GEMINI_API_KEY) {
    res.status(403).json({
      error: "GEMINI_API_KEY is not set in Secrets. Please add your GEMINI_API_KEY in Settings > Secrets to enable real-time queries for any microcontroller.",
      isOfflineDemo: true,
      query: query
    });
    return;
  }

  try {
    const ai = getAiClient();
    
    const prompt = `Search the datasheet, specifications, and layout for the following microcontroller or development board: "${query}".
Deliver a highly accurate, comprehensive dataset for planning circuit wiring. 
Specifically list as many pins as key and possible with their associated designations. 
For cautions, flag voltage levels (e.g. if 3.3V only and NOT 5V tolerant, strapping pins affecting boot, or internal flash pins to avoid for ESP boards). 
Format physical pin numbers as they map on the dev board, or standard chip package if it's a IC.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        systemInstruction: "You are an expert embedded systems compiler and electrical engineer specializing in microcontroller pinouts, datasheets, and peripheral mapping.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            name: { 
              type: Type.STRING, 
              description: "Official name of the microcontroller or board, e.g. 'STM32F103C8T6 Blue Pill'" 
            },
            description: { 
              type: Type.STRING, 
              description: "A professional 1-2 sentence overview of its core processor, applications, and general form factor." 
            },
            specs: {
              type: Type.OBJECT,
              properties: {
                architecture: { type: Type.STRING, description: "e.g. ARM Cortex-M3, Xtensa Dual-Core 32-bit, AVR RISC" },
                clockSpeed: { type: Type.STRING, description: "e.g. 72 MHz, 240 MHz, 16 MHz" },
                operatingVoltage: { type: Type.STRING, description: "Logical high/operating safe voltage, e.g. 3.3V (5V Tolerant on some pins) or 5.0V" },
                flashMemory: { type: Type.STRING, description: "e.g. 64 KB, 4 MB, 32 KB" },
                ramSize: { type: Type.STRING, description: "e.g. 20 KB, 520 KB, 2 KB" },
                gpioCount: { type: Type.INTEGER, description: "Number of generic GPIO pins" },
                adcChannels: { type: Type.STRING, description: "e.g. 10 Channels (12-bit)" },
                dacChannels: { type: Type.STRING, description: "e.g. None or 2 Channels (8-bit)" },
                interfaces: { type: Type.STRING, description: "Available protocols count e.g. 2x I2C, 2x SPI, 3x USART" }
              },
              required: ["architecture", "clockSpeed", "operatingVoltage", "flashMemory", "ramSize"]
            },
            pins: {
              type: Type.ARRAY,
              description: "A comprehensive list of physical pins with names, functions, and critical notes.",
              items: {
                type: Type.OBJECT,
                properties: {
                  number: { type: Type.STRING, description: "Physical pin number or grid index on the package/board layout, e.g., '1', 'A5'" },
                  name: { type: Type.STRING, description: "Pin name printed on silkscreen or datasheet, e.g. 'PA0', 'VCC', 'GND', 'GPIO34'" },
                  gpio: { type: Type.STRING, description: "GPIO mapping integer if applicable, or 'N/A' if power/ground/reset" },
                  features: { 
                    type: Type.ARRAY, 
                    items: { type: Type.STRING },
                    description: "Array of capabilities, e.g. ['GPIO', 'ADC1_IN0', 'PWM', 'USART2_CTS']" 
                  },
                  primary: { type: Type.STRING, description: "The most common / default usage of the pin, e.g., 'Analog Input', 'Digital I/O', '3.3V Power Out'" },
                  caution: { type: Type.STRING, description: "Details if this pin requires special attention, else empty. e.g. 'Input only', 'Strapping pin (GPIO0)', 'Tied to SPI flash (Do not use)'" },
                  isCaution: { type: Type.BOOLEAN, description: "true if wiring incorrectly could break/freeze the board or boot flow" }
                },
                required: ["number", "name", "features", "primary", "isCaution"]
              }
            },
            warnings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: "Important precautions to avoid damaging the microcontroller or causing unstable behavior."
            },
            peripherals: {
              type: Type.ARRAY,
              description: "Default pins dedicated to communication protocols, e.g. I2C (SDA/SCL), SPI (MOSI/MISO/SCK/SS), UART (TX/RX)",
              items: {
                type: Type.OBJECT,
                properties: {
                  interfaceType: { type: Type.STRING, description: "Interface moniker, e.g. 'I2C0', 'SPI', 'UART1'" },
                  pinsUsed: { type: Type.STRING, description: "The specific pins mapped to this protocol by default, e.g. 'SDA: GPIO21, SCL: GPIO22'" }
                },
                required: ["interfaceType", "pinsUsed"]
              }
            }
          },
          required: ["name", "description", "specs", "pins", "warnings"]
        }
      }
    });

    const parsedData = JSON.parse(response.text || "{}");
    res.json(parsedData);
  } catch (err: any) {
    console.error("Gemini lookup failed: ", err);
    res.status(500).json({ 
      error: "Failed to extract datasheet information. " + (err.message || ""), 
      details: err 
    });
  }
});

// Configure Vite middleware and static serving
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    console.log("Starting server in DEVELOPMENT mode with Vite Middleware...");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    
    app.use(vite.middlewares);
  } else {
    console.log("Starting server in PRODUCTION mode...");
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on host 0.0.0.0, port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server: ", err);
});
