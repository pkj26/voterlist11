export enum ProcessingStatus {
  IDLE = 'IDLE',
  PROCESSING = 'PROCESSING',
  PAUSED = 'PAUSED',
  COMPLETED = 'COMPLETED',
  ERROR = 'ERROR'
}

export enum PageStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  RETRYING = 'RETRYING',
  SKIPPED = 'SKIPPED'
}

export type AIProvider = 'GEMINI' | 'OFFLINE' | 'HYBRID';

export type StateMode = 'GENERIC' | 'MAHARASHTRA';

export interface ExcelRow {
  "SN": number;
  
  // -- Global Info --
  "District": string;
  "Tehsil": string;
  "Police Station": string;
  "Post Office": string;
  "Pin Code": string | number;
  "Polling Station No & Name": string;
  "Polling Station Address": string;
  "Constituency"?: string; 

  // -- Header Info --
  "Part No": string;
  "Section No": string;
  "Section Name": string;
  "AC Name": string;
  "Section No & Name": string;

  // -- Voter Details --
  "Voter ID": string;
  "Name (Odia)": string;
  "Name (English)": string;
  "Father/Husband Name (Odia)": string;
  "Father/Husband Name (English)": string;
  "House No": string;
  "Age": string | number;
  "Gender": string;
  
  "Page Info"?: string; 
}

export interface ProcessingItem {
  id: string;
  pageNumber: number;
  status: PageStatus;
  htmlResult?: string;
  error?: string;
  retryCount: number;
}

export interface GlobalMetadata {
  district: string;
  tehsil: string;
  police_station: string;
  post_office: string;
  pin_code: string;
  polling_station_name: string;
  polling_station_address: string;
}

export interface AppState {
  provider: AIProvider;
  pdfFile: File | null;
  masterExcelFile: File | null;
  excelData: ExcelRow[];
  processingQueue: ProcessingItem[];
  currentStatus: ProcessingStatus;
  totalProcessed: number;
  concurrency: number;
  autoSaveThreshold: number;
}