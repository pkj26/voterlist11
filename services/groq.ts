import { HeaderData, UPHeaderData } from './gemini';

// 1. Key Management Logic
const ENV_KEY = process.env.GROQ_API_KEY || "";
let keyPool: string[] = ENV_KEY ? [ENV_KEY] : [];
let keyCursor = 0;

// Track keys status
const badKeys = new Set<string>(); // Invalid keys
const exhaustedKeys = new Set<string>(); // Rate Limited

// Statistics Map
interface KeyStat {
    usage: number;
    errors: number;
    quotaHit: number;
    rateLimitHit: number;
    lastError?: string;
}
const keyStats: Record<string, KeyStat> = {};

// STRICT MODEL DEFINITION - No auto-discovery to prevent text-model selection
let activeVisionModel = "llama-3.2-11b-vision-preview"; 

// Keep export for UI compatibility, but functionality is simple
export const setGroqModel = (id: string) => {
    if (!id || id.trim().length < 5) return;
    activeVisionModel = id.trim();
    console.log(`Groq Model Manually Set to: ${activeVisionModel}`);
};

export const updateKeyPool = (keys: string[]) => {
    badKeys.clear(); 
    exhaustedKeys.clear();
    const validKeys = keys.filter(k => k && k.trim().length > 10);
    
    if (validKeys.length > 0) {
        keyPool = validKeys;
    } else {
        keyPool = [];
    }
    
    // Initialize stats
    keyPool.forEach(k => {
        if (!keyStats[k]) {
            keyStats[k] = { usage: 0, errors: 0, quotaHit: 0, rateLimitHit: 0 };
        }
    });

    keyCursor = 0;
    console.log(`Groq API Key Pool Updated: ${keyPool.length} keys active.`);
};

export const getKeyStatistics = () => {
    return {
        stats: keyStats,
        badKeys: Array.from(badKeys),
        exhaustedKeys: Array.from(exhaustedKeys),
        activeCount: keyPool.filter(k => !badKeys.has(k) && !exhaustedKeys.has(k)).length,
        currentModel: activeVisionModel
    };
};

// Simple Validation - Just checks if key works
export const validateApiKey = async (key: string): Promise<boolean> => {
    if (!key || key.length < 10) return false;
    try {
        const response = await fetch("https://api.groq.com/openai/v1/models", {
            method: "GET",
            headers: { "Authorization": `Bearer ${key}` }
        });
        return response.status === 200;
    } catch (e: any) {
        return false;
    }
};

// Helper to get the next valid key
const getKey = (): string => {
    if (keyPool.length === 0) throw new Error("No Groq Keys configured. Please add keys in settings.");
    
    let attempts = 0;
    while (attempts < keyPool.length) {
        const key = keyPool[keyCursor];
        keyCursor = (keyCursor + 1) % keyPool.length; 
        
        if (!badKeys.has(key) && !exhaustedKeys.has(key)) {
            return key;
        }
        attempts++;
    }
    
    throw new Error("ALL_KEYS_EXHAUSTED");
};

// Core Request Function - CLEAN & STABLE
const callGroqVision = async (base64Image: string, prompt: string, expectJson: boolean = false): Promise<string> => {
    let attempt = 0;
    const MAX_RETRIES = 10; 

    while (attempt < MAX_RETRIES) {
        attempt++;
        let currentKey = "";

        try {
            currentKey = getKey();
            
            const payload = {
                model: activeVisionModel,
                messages: [
                    {
                        role: "user",
                        content: [
                            { type: "text", text: prompt.trim() },
                            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64Image}` } }
                        ]
                    }
                ],
                temperature: 0.0,
                max_completion_tokens: 6000,
                response_format: expectJson ? { type: "json_object" } : { type: "text" }
            };

            const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${currentKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(payload)
            });

            if (!response.ok) {
                const errorBody = await response.text();
                
                // 1. Rate Limits
                if (response.status === 429) {
                    if (keyStats[currentKey]) keyStats[currentKey].rateLimitHit++;
                    // Groq has tight rate limits, wait a bit
                    console.warn(`Groq 429 (Rate Limit) on key ...${currentKey.slice(-4)}. Switching.`);
                    await new Promise(r => setTimeout(r, 2000));
                    continue; 
                }

                // 2. Auth Errors
                if (response.status === 401 || response.status === 403) {
                    badKeys.add(currentKey);
                    attempt--;
                    continue;
                }

                // 3. Model Error (404/Decommissioned)
                if (response.status === 404 || errorBody.includes("model_not_found")) {
                    console.error("Selected Model ID invalid. Try switching model in UI.");
                    throw new Error("Model ID Invalid: " + activeVisionModel);
                }

                console.error(`Groq API Error (${response.status}): ${errorBody}`);
                throw new Error(`Groq API Error: ${response.status}`);
            }

            const data = await response.json();
            if (keyStats[currentKey]) keyStats[currentKey].usage++;

            const content = data.choices[0]?.message?.content || "";
            if (!content) throw new Error("Empty response from Groq");

            return content;

        } catch (error: any) {
            const msg = (error.message || "").toLowerCase();
            
            if (currentKey && keyStats[currentKey]) {
                keyStats[currentKey].errors++;
                keyStats[currentKey].lastError = msg.slice(0, 30);
            }

            if (msg.includes("all_keys_exhausted")) throw error;

            console.warn(`Groq Attempt ${attempt} failed: ${msg}`);
            await new Promise(r => setTimeout(r, 1500));
        }
    }

    return "<!-- FAILED_TO_EXTRACT_GROQ -->";
};

// ==========================================
// EXPORTS matching Gemini Service Interface
// ==========================================

export const extractHeaderData = async (base64Image: string): Promise<HeaderData[]> => {
    return [{ acNo: "", acName: "", partNo: "", sectionNo: "", sectionName: "", pollingStationName: "", pollingStationAddress: "", totalVotes: "" }];
};

export const convertImageToHtml = async (base64Image: string, headerData?: HeaderData) => {
    return "Feature not available in Groq Mode yet.";
};

// --- UP MODE IMPLEMENTATION ---

export const extractUPHeaderData = async (base64Image: string): Promise<UPHeaderData> => {
    const prompt = `
        Analyze the TOP HEADER region of this Voter List page.
        
        Task: Extract 2 specific NUMERIC VALUES (Digits ONLY).
        
        1. **"Part Header"** (पार्ट हैडर):
           - Look for a small number (e.g., '1', '142', '290').
           - **CRITICAL**: Do NOT return the name of the Polling Station (e.g., "Tehsil Office...", "School...").
           - Return ONLY the digits.
        
        2. **"Part Number"** (निर्वाचक नामावली की पार्ट सं०):
           - Look for the main Part Number digit.

        Return JSON format: { "partHeader": "val", "partNo": "val" }
    `;
    
    try {
        const jsonStr = await callGroqVision(base64Image, prompt, true);
        const clean = jsonStr.replace(/```json/g, "").replace(/```/g, "").trim();
        const data = JSON.parse(clean);
        return {
            partHeader: data.partHeader || "",
            partNo: data.partNo || ""
        };
    } catch (e) {
        return { partHeader: "", partNo: "" };
    }
};

export const convertUPImageToHtml = async (base64Image: string) => {
    const prompt = `
        Convert this Voter List image into an HTML TABLE.
        
        *** CRITICAL ACCURACY REQUIREMENT ***
        1. **ELECTOR NAME** (Column 2) and **RELATIVE NAME** (Column 4) are THE MOST IMPORTANT fields.
           - You MUST transcribe these EXACTLY as they appear.
           - Preserve all spelling, Hindi/English characters, and spacing. 
           - DO NOT abbreviate or truncate these names.
        
        COLUMNS (Strictly 8):
        1. **Serial No**
        2. **Name** (100% PRECISION)
        3. **Relation Type**
        4. **Relation Name** (100% PRECISION)
        5. **Address**
        6. **Gender**
        7. **DOB**
        8. **Institution**
        
        Output: Raw <table> with 8 columns.
    `;
    
    let html = await callGroqVision(base64Image, prompt, false);
    
    // Cleanup Groq Markdown
    html = html.replace(/```html/g, "").replace(/```/g, "").trim();
    if (!html.includes("<table")) html = `<table>${html}</table>`;
    
    return html;
};