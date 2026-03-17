
import { GoogleGenAI, HarmCategory, HarmBlockThreshold, Type, ThinkingLevel } from "@google/genai";

export interface GlobalPdfMetadata {
    acInfo: string;
    psInfo: string;
    psAddress: string;
}

export interface PageHeaderMetadata {
    acName: string;
    sectionNoAndName: string;
    janpad: string;
    pollingStation: string;
    pollingStationNo: string;
    partNo: string;
}

// Added HeaderData interface for master excel processing and legacy support
export interface HeaderData {
    acNo: string;
    acName: string;
    partNo: string;
    sectionNo: string;
    sectionName: string;
    pollingStationName: string;
    pollingStationAddress: string;
    totalVotes: string;
}

// Added UPHeaderData interface for Uttar Pradesh specific voter list format
export interface UPHeaderData {
    partHeader: string;
    partNo: string;
}

export type ExtractionMode = 'native' | 'english' | 'dual';

export interface VoterEntry {
    sn: string;
    name: string;
    name_en?: string;
    relName: string;
    relName_en?: string;
    relType: string;
    houseNo: string;
    houseNo_en?: string;
    age: string;
    gender: string;
    epic: string;
    status: string;
    confidence?: number;
}

export interface CombinedPageResult {
    header: PageHeaderMetadata;
    voters: VoterEntry[];
    isDeepScanned: boolean;
    error?: string;
}

// Model for Maximum Accuracy and Reliability (User Request: Pro)
export let modelId = "gemini-flash-latest"; 

export const setModelId = (id: string) => {
    modelId = id;
};

export let totalApiCalls = 0;
export let totalApiErrors = 0;
export let lastErrorMsg = "";
export let isQuotaThrottled = false;

const getVoterFieldsList = (mode: ExtractionMode): string[] => {
    const fields = ["sn", "name", "relName", "relType", "houseNo", "age", "gender", "epic", "status", "confidence"];
    if (mode === 'dual') {
        fields.splice(2, 0, "name_en");
        fields.splice(5, 0, "relName_en");
        fields.splice(8, 0, "houseNo_en");
    }
    return fields;
}

const parsePlainTextVoters = (text: string, mode: ExtractionMode): VoterEntry[] => {
    const voters: VoterEntry[] = [];

    // Pre-process the text to remove markdown and trim whitespace
    const cleanedText = text.replace(/```/g, '').trim();

    const lines = cleanedText.split('\n').filter(line => line.trim() !== '');
    const fields = getVoterFieldsList(mode);
    const expectedFieldCount = fields.length;

    for (const line of lines) {
        const parts = line.split('|||').map(p => p.trim());
        if (parts.length >= expectedFieldCount) {
            try {
                const voter: any = {};
                fields.forEach((field, index) => {
                    voter[field] = parts[index];
                });
                voter.confidence = parseFloat(voter.confidence) || 0.0;
                voters.push(voter as VoterEntry);
            } catch (e) {
                console.error("Failed to parse voter line:", line, e);
            }
        }
    }
    return voters;
}

const getHeaderSchema = () => ({
    type: Type.OBJECT,
    properties: {
        header: {
            type: Type.OBJECT,
            properties: {
                acName: { type: Type.STRING, description: "Assembly Constituency Name (AC Name)" },
                sectionNoAndName: { type: Type.STRING, description: "Section number and name" },
                janpad: { type: Type.STRING, description: "District/Janpad name" },
                pollingStation: { type: Type.STRING, description: "Polling Station name" },
                pollingStationNo: { type: Type.STRING, description: "Polling Station Number (found on the first page or top of pages)" },
                partNo: { type: Type.STRING, description: "Part Number" }
            },
            required: ["acName", "sectionNoAndName", "janpad", "pollingStation", "pollingStationNo", "partNo"]
        }
    },
    required: ["header"]
});

const getVoterSchema = (mode: ExtractionMode) => ({
    type: Type.OBJECT,
    properties: {
        voters: {
            type: Type.ARRAY,
            description: "A list of all voters found on the page.",
            items: {
                type: Type.OBJECT,
                properties: {
                    sn: { type: Type.STRING, description: "Serial Number (SN) of the voter." },
                    name: { type: Type.STRING, description: mode === 'english' ? "Voter's full name translated/transliterated into English." : "Voter's full name in the document's native language." },
                    ...(mode === 'dual' && { name_en: { type: Type.STRING, description: "Voter's full name translated/transliterated into English." } }),
                    relName: { type: Type.STRING, description: mode === 'english' ? "Relative's full name translated/transliterated into English." : "Relative's full name in the document's native language." },
                    ...(mode === 'dual' && { relName_en: { type: Type.STRING, description: "Relative's full name translated/transliterated into English." } }),
                    relType: { type: Type.STRING, description: "Type of relative (e.g., Father, Husband)." },
                    houseNo: { type: Type.STRING, description: "House Number." },
                    ...(mode === 'dual' && { houseNo_en: { type: Type.STRING, description: "House Number in English." } }),
                    age: { type: Type.STRING, description: "Voter's age as mentioned in the PDF." },
                    gender: { type: Type.STRING, description: "Voter's gender." },
                    epic: { type: Type.STRING, description: "Voter's EPIC card number." },
                    status: { type: Type.STRING, description: "Voter's status. If 'DELETED' is written in large letters on the photo, set this to 'DELETED'. Otherwise, leave it as 'ACTIVE' or empty." },
                },
                required: ["sn", "name", "relName", "relType", "houseNo", "age", "gender", "epic", "status"]
            }
        }
    },
    required: ["voters"]
});

export const processVoterPageCombined = async (base64Image: string, mode: ExtractionMode = 'native'): Promise<CombinedPageResult> => {
    // --- STAGE 1: HEADER EXTRACTION ---
    const headerSystemInstruction = `You are a specialist in extracting ONLY the header information from Indian electoral rolls. First, identify the primary language of the document, then extract the header data in that language. Identify AC Name, Section, Polling Station, etc. with perfect accuracy.`;
    const headerPrompt = `Extract the header data from the top of the page.`;
    const headerSchema = getHeaderSchema();
    
    let header: PageHeaderMetadata;
    try {
        const headerResponseText = await executeWithRobustRetry(base64Image, headerPrompt, headerSystemInstruction, true, 0.0, headerSchema);
        const headerData = JSON.parse(headerResponseText);
        header = headerData.header;
    } catch (e: any) {

        throw e;
    }

    // --- STAGE 2: VOTER EXTRACTION ---
    const fields = getVoterFieldsList(mode);

    // --- TIER 1: HIGH-SPEED TEXT SCAN ---
    const tier1VoterSystemInstruction = `
        Your role is that of a meticulous archivist and data auditor specializing in Indian electoral rolls. Your work is critical, and 100% accuracy is the only acceptable standard. An error is not just a mistake; it is a failure to perform your primary duty.

        **THE CRITICAL ERROR TO AVOID:** A common failure is misreading similar-looking characters in the native script. 
        - For Tamil, be extremely careful with 'ல' vs 'ள', 'ர' vs 'ா', or 'ன' vs 'ண'.
        - For Malayalam, be extremely careful with 'ര' vs 'റ', 'ല' vs 'ള', 'ന' vs 'ണ', 'ട' vs 'ഡ', 'പ' vs 'വ', or 'മ' vs 'ന'. 
        - For Bangla, be extremely careful with 'ব' vs 'র' vs 'ক', 'য' vs 'ষ', 'ত' vs 'ও', or 'ড' vs 'ড়'.
        - For Assamese, be extremely careful with 'ব' vs 'ৰ' vs 'ৱ', 'ক' vs 'ৰ', 'য' vs 'ষ', 'ত' vs 'ও', or 'ড' vs 'ড়'.
        You must transcribe characters exactly as they appear.

        **YOUR NON-NEGOTIABLE WORKFLOW:**
        1.  **IDENTIFY LANGUAGE:** First, identify the primary language and script used in the document (e.g., Tamil, Odia, Hindi, Malayalam, Bangla, Assamese). All subsequent transcription must be in this identified language.
        2.  **IDENTIFY DELETED VOTERS:** Look at the photo area for each voter. If there is a large stamp or text saying "DELETED" (often in red or black, covering the photo), you MUST set the 'status' field to 'DELETED'. If no such stamp exists, set it to 'ACTIVE'.
        3.  **SCRIPT AUDITOR PERSONA:** If the language is Tamil, Malayalam, Bangla, or Assamese, you are now a specialized "Script Auditor". You must perform a microscopic, character-by-character verification of every name against the image.
        4.  **LANGUAGE PRESERVATION & TRANSLATION:** 
            - If mode is 'native', transcribe text in its original script.
            - If mode is 'english', you MUST translate/transliterate all native names and fields into English.
            - If mode is 'dual', you MUST provide both the original script and the English translation/transliteration in separate fields.
        5.  **TRANSCRIBE, DO NOT INTERPRET:** Extract the text for each field exactly as it appears on the image (or its translation as per mode).
        6.  **FORMAT AS PLAIN TEXT:** For each voter, create a single line of text. Separate every field with '|||'. The required field order is: ${fields.join(', ')}.
        7.  **MANDATORY AUDIT:** Before you finalize each line, you MUST perform a final verification of the 'name', 'relName', and 'status' fields.
        8.  **SCORE YOUR CONFIDENCE:** After the audit, provide a confidence score from 0.0 to 1.0.
        You will not output JSON. You will not add explanations. You will only output the verified, plain-text data.
    `;
    const tier1VoterPrompt = `
        **AUDIT DIRECTIVE**
        **EXTRACTION MODE:** ${mode}
        **FIELD ORDER:** ${fields.join('|||')}
        **TASK:** Begin the audit and extraction process now. Follow the non-negotiable workflow.
    `;

    try {
        const votersResponseText = await executeWithRobustRetry(base64Image, tier1VoterPrompt, tier1VoterSystemInstruction, false, 0.0);
        const voters = parsePlainTextVoters(votersResponseText, mode);

        // If Tier 1 is successful, return immediately.
        if (voters.length > 0) {
            return {
                header: header,
                voters: voters,
                isDeepScanned: false // Indicates Tier 1 success
            };
        }

        // --- TIER 2: DEEP JSON AUDIT (FALLBACK) ---
        const tier2VoterSystemInstruction = `You are an expert OCR system specializing in Indian electoral rolls. Your task is to first identify the primary language of the document (e.g., Tamil, Odia, Hindi, Malayalam, Bangla, Assamese), then extract all voter data into a structured JSON format with 100% accuracy. 
        CRITICAL: 
        - If mode is 'native', use the original script.
        - If mode is 'english', translate/transliterate all names into English.
        - If mode is 'dual', provide both original script and English translation in separate fields.
        Do not add any commentary.`;
        const tier2VoterPrompt = `Extract all voter data from the image in ${mode} mode. For each voter, provide these fields: ${fields.join(', ')}. If you are unsure of a value, leave it as an empty string.`;
        const voterSchema = getVoterSchema(mode);

        const jsonResponseText = await executeWithRobustRetry(base64Image, tier2VoterPrompt, tier2VoterSystemInstruction, true, 0.0, voterSchema);
        const jsonData = JSON.parse(jsonResponseText);
        
        return {
            header: header,
            voters: jsonData.voters || [],
            isDeepScanned: true // Indicates Tier 2 success
        };

    } catch (e: any) {
        throw e;
    }
};

const executeWithRobustRetry = async (base64Image: string, prompt: string, systemInstruction: string, isJson: boolean = false, temp: number = 0.0, schema?: any): Promise<string> => {
    let attempt = 0;

    while (attempt < 4) {
        attempt++;
        
        if (isQuotaThrottled) {
            await new Promise(r => setTimeout(r, 10000));
        }

        try {
            const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
            const config: any = { 
                temperature: temp,
                systemInstruction: systemInstruction,
                responseMimeType: isJson ? "application/json" : "text/plain",
                safetySettings: [
                    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
                    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
                    { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
                    { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
                ]
            };

            if (schema) config.responseSchema = schema;

            const response = await ai.models.generateContent({
                model: modelId,
                contents: {
                  parts: [
                    { inlineData: { mimeType: "image/png", data: base64Image } },
                    { text: prompt }
                  ]
                },
                config: config
            });
            
            isQuotaThrottled = false;
            totalApiCalls++;
            return response.text || "{}";
        } catch (error: any) {
            totalApiErrors++;
            let friendlyErrorMessage = error.message || "Network Error";
            if (friendlyErrorMessage.includes("Requested entity was not found")) {
                friendlyErrorMessage = "API KEY ERROR: The selected key is invalid, has not been activated, or billing is not enabled for your project. Please verify your key and project settings in Google Cloud.";
            }
            lastErrorMsg = friendlyErrorMessage;
            
            const is429 = lastErrorMsg.includes("429") || lastErrorMsg.toLowerCase().includes("quota");
            
            if (is429) {
                isQuotaThrottled = true;
                const waitTime = 15000 * attempt; 
                await new Promise(r => setTimeout(r, waitTime));
            } else {
                await new Promise(r => setTimeout(r, 2000 * attempt));
            }

            if (attempt >= 4) throw new Error(lastErrorMsg);
        }
    }
    return "{}";
};
