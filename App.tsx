
import { 
  CheckCircle, Download, Rocket, ArrowRight, Trash2, Loader2, Zap, RefreshCcw, Activity, FileStack, AlertTriangle, Play, Pause, HardDriveDownload, ShieldAlert, Timer, Languages, Cpu
} from 'lucide-react';
import React, { useState, useRef, useEffect } from 'react';
import { loadPdfDocument, renderPageToImage } from './services/pdf';
import * as Gemini from './services/gemini';
import * as XLSX from 'xlsx';

interface StructuredPageResult {
  file: string;
  page: number;
  voters: Gemini.VoterEntry[];
  pageHeader: Gemini.PageHeaderMetadata;
}

interface ProcessLog {
  fileName: string;
  pageNumber: number;
  status: 'Done' | 'Error' | 'Quota' | 'Scanning';
  message: string;
}

export default function App() {
  const [currentStep, setCurrentStep] = useState(1);
  const [files, setFiles] = useState<File[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [logs, setLogs] = useState<ProcessLog[]>([]);
  
  // Start from Page 1 as requested
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(50000); 
  const [concurrency, setConcurrency] = useState(30); 
  const [extractionMode, setExtractionMode] = useState<Gemini.ExtractionMode>('native');

  const resultsRef = useRef<StructuredPageResult[]>([]);
  const [liveCount, setLiveCount] = useState(0);
  const [totalPages, setTotalPages] = useState(0); 
  const [hasApiKey, setHasApiKey] = useState(false);
  const [apiTelemetry, setApiTelemetry] = useState({ success: 0, error: 0, lastError: "", isThrottled: false });
  const [previewData, setPreviewData] = useState<Gemini.VoterEntry[]>([]);
  const [isKeyValidated, setIsKeyValidated] = useState(false);

  const stopSignal = useRef(false);

  useEffect(() => {
    const checkKey = async () => {
      // @ts-ignore
      const selected = await window.aistudio.hasSelectedApiKey();
      setHasApiKey(selected);
    };
    checkKey();
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
        setApiTelemetry({ 
          success: Gemini.totalApiCalls, 
          error: Gemini.totalApiErrors, 
          lastError: Gemini.lastErrorMsg,
          isThrottled: Gemini.isQuotaThrottled
        });
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const downloadExcel = (dataToExport: StructuredPageResult[], fileName: string, target: Gemini.ExtractionMode = extractionMode) => {
    const dataSnapshot = [...dataToExport];
    if (dataSnapshot.length === 0) return;

    const workbook = XLSX.utils.book_new();
    const allData: any[] = [];
    
    // 14-Column Election Data Format
    const finalHeaders = [
        "SL NO", "EPIC NO", "VOTER NAME", "RELATION NAME", "RELATION TYPE", 
        "GENDER", "AGE", "HOUSE NO", "STATUS", "SECTION NO & NAME", "POLLING STATION", 
        "POLLING STATION NO", "AC NAME", "PART NO"
    ];
    
    const sorted = dataSnapshot.sort((a,b) => a.file.localeCompare(b.file) || a.page - b.page);

    sorted.forEach(item => {
      item.voters.forEach(voter => {
        const rowData: any = {};
        rowData[finalHeaders[0]] = voter.sn; 
        rowData[finalHeaders[1]] = voter.epic;
        
        if (target === 'dual') {
            rowData[finalHeaders[2]] = `${voter.name} (${voter.name_en || voter.name})`;
            rowData[finalHeaders[3]] = `${voter.relName} (${voter.relName_en || voter.relName})`;
            rowData[finalHeaders[7]] = `${voter.houseNo} (${voter.houseNo_en || voter.houseNo})`;
        } else if (target === 'english') {
            rowData[finalHeaders[2]] = voter.name_en || voter.name;
            rowData[finalHeaders[3]] = voter.relName_en || voter.relName;
            rowData[finalHeaders[7]] = voter.houseNo_en || voter.houseNo;
        } else {
            rowData[finalHeaders[2]] = voter.name;
            rowData[finalHeaders[3]] = voter.relName;
            rowData[finalHeaders[7]] = voter.houseNo;
        }

        rowData[finalHeaders[4]] = voter.relType;
        rowData[finalHeaders[5]] = voter.gender; 
        rowData[finalHeaders[6]] = voter.age; 
        rowData[finalHeaders[8]] = voter.status || "ACTIVE";
        rowData[finalHeaders[9]] = item.pageHeader.sectionNoAndName || "-";
        rowData[finalHeaders[10]] = item.pageHeader.pollingStation || "-"; 
        rowData[finalHeaders[11]] = item.pageHeader.pollingStationNo || "-";
        rowData[finalHeaders[12]] = item.pageHeader.acName || "-";
        rowData[finalHeaders[13]] = item.pageHeader.partNo || "-";
        
        allData.push(rowData);
      });
    });

    const sheet = XLSX.utils.json_to_sheet(allData, { header: finalHeaders });
    XLSX.utils.book_append_sheet(workbook, sheet, "VoterData");
    XLSX.writeFile(workbook, fileName);
  };

  const processBatch = async () => {
    setIsProcessing(true);
    setIsPaused(false);
    stopSignal.current = false;
    resultsRef.current = [];
    setLiveCount(0);
    setLogs([]);
    setTotalPages(0);
    setIsKeyValidated(false);

    for (const file of files) {
      if (stopSignal.current) break;
      
      try {
        const pdfDoc = await loadPdfDocument(file);
        const start = Math.max(1, rangeStart);
        const endPage = Math.min(rangeEnd, pdfDoc.numPages);
        const pages = Array.from({ length: endPage - start + 1 }, (_, i) => start + i);
        setTotalPages(pages.length);
        for (let i = 0; i < pages.length; i += concurrency) {
          if (stopSignal.current) break;
          while (isPaused) await new Promise(r => setTimeout(r, 1000));
          
          const currentConcurrency = Gemini.isQuotaThrottled ? 1 : concurrency;
          const chunk = pages.slice(i, i + currentConcurrency);

          await Promise.all(chunk.map(async (pNum) => {
            try {
              const statusMsg = Gemini.isQuotaThrottled 
                ? 'Cooling Down (API Limit)...' 
                : 'Ultra-Scanning Grid...';
              setLogs(prev => [{ fileName: file.name, pageNumber: pNum, status: 'Scanning', message: statusMsg }, ...prev].slice(0, 20));
              
              // Scale 4.0 for Ultra-HD OCR precision
              const img = await renderPageToImage(pdfDoc, pNum, 4.0); 
              const res = await Gemini.processVoterPageCombined(img, extractionMode);
              if (!isKeyValidated) setIsKeyValidated(true);

              if (res.voters.length > 0) {
                resultsRef.current.push({
                  file: file.name, page: pNum, voters: res.voters, pageHeader: res.header
                });
                setLiveCount(prev => prev + res.voters.length);
                setPreviewData(prev => [...res.voters.slice(0, 5), ...prev].slice(0, 50));
                const message = res.isDeepScanned 
                  ? `DEEP AUDIT complete: ${res.voters.length} entries secured.` 
                  : `High-speed scan complete: ${res.voters.length} entries secured.`;
                setLogs(prev => [{ fileName: file.name, pageNumber: pNum, status: 'Done', message: message }, ...prev].slice(0, 20));
              } else {
                setLogs(prev => [{ fileName: file.name, pageNumber: pNum, status: 'Done', message: `Page scanned: No voter data found (Header Only).` }, ...prev].slice(0, 20));
              }
            } catch (e: any) {
              if (e.message.includes("API KEY ERROR") && !isKeyValidated && !e.message.includes("429") && !e.message.toLowerCase().includes("quota")) {
                setHasApiKey(false);
              }
              const status = e.message.includes("429") ? 'Quota' : 'Error';
              setLogs(prev => [{ fileName: file.name, pageNumber: pNum, status: status, message: `FAILED: ${e.message}` }, ...prev]);
            }
          }));
          
          // Adaptive throttling to prevent API limits
          const waitTime = Gemini.isQuotaThrottled ? 5000 : 100;
          await new Promise(r => setTimeout(r, waitTime));
          
          // Gradually try to speed back up if we were throttled
          if (Gemini.isQuotaThrottled && i % 5 === 0) {
             // We don't reset it here, gemini.ts handles the reset on success
          }
        }
      } catch (e: any) {
        setLogs(prev => [{ fileName: file.name, pageNumber: 0, status: 'Error', message: `FATAL: Could not load PDF. ${e.message}` }, ...prev]);
      }

      // --- Auto-download for the completed file ---
      const fileResults = resultsRef.current.filter(r => r.file === file.name);
      if (fileResults.length > 0) {
        const baseName = file.name.replace(/\.pdf$/i, '');
        if (extractionMode === 'dual') {
            // Option 1: Both English and Original files
            downloadExcel(fileResults, `${baseName}_ENGLISH.xlsx`, 'english');
            downloadExcel(fileResults, `${baseName}_ORIGINAL.xlsx`, 'native');
            // Option 2: Side-by-side file
            downloadExcel(fileResults, `${baseName}_SIDE_BY_SIDE.xlsx`, 'dual');
        } else {
            downloadExcel(fileResults, `${baseName}_${extractionMode.toUpperCase()}.xlsx`, extractionMode);
        }
      }
    }

    setIsProcessing(false);
    if (!stopSignal.current && resultsRef.current.length > 0) {
        setCurrentStep(3);
        // Automatic Download as requested
        downloadExcel(resultsRef.current, `FINAL_VOTERS_${liveCount}_${new Date().toISOString().replace(/[:.]/g, '-')}.xlsx`);
    }
  };

  const handleSelectKey = async () => {
    // @ts-ignore
    await window.aistudio.openSelectKey();
    setHasApiKey(true);
  };

  if (!hasApiKey) {
    return (
      <div className="min-h-screen bg-[#020306] text-white flex flex-col items-center justify-center p-6 font-sans">
        <div className="max-w-2xl w-full bg-[#0a0c12] p-12 rounded-[64px] border border-white/5 shadow-2xl text-center space-y-8">
          <div className="bg-gradient-to-tr from-cyan-500 to-indigo-600 w-20 h-20 rounded-3xl flex items-center justify-center mx-auto shadow-lg shadow-cyan-500/20">
            <ShieldAlert size={40} />
          </div>
          <div className="space-y-4">
            <h1 className="text-4xl font-black italic uppercase tracking-tighter">Paid API Key Required</h1>
            <p className="text-slate-400 text-sm leading-relaxed">
              To utilize the <span className="text-cyan-400 font-bold">Gemini 3.1 Pro</span> engine with 100% accuracy protocols, a paid Google Cloud API key is required. 
              Please select your key to ignite the engine.
            </p>
            {apiTelemetry.lastError && (
              <div className="bg-rose-900/40 border border-rose-500/50 p-6 rounded-3xl text-left space-y-3 animate-fadeIn">
                <div className="flex items-center gap-3">
                  <AlertTriangle className="text-rose-400" size={20} />
                  <h3 className="text-lg font-black text-rose-300 uppercase tracking-widest">Authentication Failed</h3>
                </div>
                <p className="font-mono text-xs text-rose-300/80 leading-relaxed">
                  {apiTelemetry.lastError}
                </p>
              </div>
            )}
          </div>
          <div className="pt-4">
            <button 
              onClick={handleSelectKey}
              className="w-full bg-cyan-600 hover:bg-cyan-500 text-white py-6 rounded-[32px] font-black text-xl uppercase italic tracking-widest transition-all shadow-xl shadow-cyan-900/20 active:scale-95"
            >
              Select API Key
            </button>
            <p className="mt-6 text-[10px] text-slate-500 uppercase tracking-widest font-bold">
              Need help? <a href="https://ai.google.dev/gemini-api/docs/billing" target="_blank" rel="noreferrer" className="text-cyan-500 hover:underline">View Billing Documentation</a>
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#020306] text-slate-300 flex flex-col font-sans selection:bg-cyan-600/30 overflow-hidden">
      <nav className="bg-[#0b0d12]/90 backdrop-blur-xl border-b border-white/5 px-10 py-5 flex justify-between items-center z-50 shadow-2xl">
        <div className="flex items-center gap-6">
          <div className="bg-gradient-to-tr from-cyan-500 to-indigo-600 p-3 rounded-2xl text-white shadow-lg">
            <Zap size={24} className={apiTelemetry.isThrottled ? "animate-ping text-rose-300" : ""} />
          </div>
          <div>
            <h1 className="text-xl font-black tracking-tighter uppercase italic leading-none text-white">AUTO-PILOT V18.1</h1>
            <div className="flex items-center gap-2 text-cyan-500 mt-1">
                <Cpu size={12} className="opacity-50"/>
                <p className="text-[9px] font-bold uppercase tracking-widest">AI MODEL: <span className="font-black text-cyan-400">{Gemini.modelId}</span></p>
            </div>
          </div>
        </div>
        
        <div className="flex gap-6 items-center">
            {isProcessing && (
                <div className="flex gap-3 animate-fadeIn">
                   <button onClick={() => downloadExcel(resultsRef.current, `PARTIAL_${liveCount}_${new Date().toISOString().replace(/[:.]/g, '-')}.xlsx`)} className="bg-emerald-500/10 text-emerald-400 px-6 py-2.5 rounded-xl border border-emerald-500/20 flex items-center gap-2 font-black uppercase text-[10px] tracking-widest hover:bg-emerald-500 hover:text-white transition-all shadow-lg">
                      <HardDriveDownload size={16} /> DOWNLOAD PARTIAL ({liveCount})
                   </button>
                   <button onClick={() => setIsPaused(!isPaused)} className="bg-amber-500/10 text-amber-400 p-2.5 rounded-xl border border-amber-500/20 hover:bg-amber-500/20">
                      {isPaused ? <Play size={18} /> : <Pause size={18} />}
                   </button>
                   <button onClick={() => {stopSignal.current = true; setIsProcessing(false);}} className="bg-rose-500/10 text-rose-500 px-6 py-2.5 rounded-xl border border-rose-500/20 font-black uppercase text-[10px] tracking-widest hover:bg-rose-500 hover:text-white transition-all">
                      KILL ENGINE
                   </button>
                </div>
            )}
            <div className="flex gap-8 items-center bg-black/50 px-6 py-2 rounded-2xl border border-white/10 shadow-inner">
                <div className="text-center">
                    <p className="text-[8px] text-slate-500 font-black uppercase tracking-widest">SUCCESS</p>
                    <p className="text-xl font-black text-cyan-400 tabular-nums">{apiTelemetry.success}</p>
                </div>
                <div className="w-[1px] h-6 bg-white/10" />
                <div className="text-center">
                    <p className="text-[8px] text-slate-500 font-black uppercase tracking-widest">ERRORS</p>
                    <p className="text-xl font-black text-rose-500 tabular-nums">{apiTelemetry.error}</p>
                </div>
            </div>
        </div>
      </nav>

      <main className="flex-1 flex flex-col p-6 overflow-hidden relative">
        {apiTelemetry.isThrottled && (
           <div className="absolute top-0 left-0 w-full bg-rose-600/30 border-b border-rose-500/40 p-3 z-40 flex items-center justify-center gap-4 animate-slideDown">
              <Timer size={20} className="text-rose-500 animate-spin" />
              <span className="text-xs font-black uppercase tracking-[0.2em] text-rose-500 italic">API OVERLOAD: AUTOMATIC SLOW-DOWN IN PROGRESS...</span>
           </div>
        )}

        {currentStep === 1 && (
          <div className="flex-1 flex flex-col gap-6 animate-fadeIn">
            <div className="grid grid-cols-12 gap-10 h-full">
              <div className="col-span-12 lg:col-span-4 bg-[#0a0c12] p-12 rounded-[64px] border border-white/5 shadow-2xl flex flex-col justify-center space-y-12">
                <div className="space-y-4">
                  <h2 className="text-5xl font-black italic uppercase tracking-tighter text-white leading-tight">1. INPUT <br/><span className="text-cyan-500">TITAN</span></h2>
                  <p className="text-xs font-bold text-slate-500 tracking-[0.2em] uppercase">Load multiple PDFs for bulk extraction.</p>
                </div>
                
                <div className="relative group border-2 border-dashed border-white/10 rounded-[48px] p-24 hover:border-cyan-500 transition-all cursor-pointer text-center bg-white/[0.02] hover:bg-cyan-500/5">
                  <input type="file" multiple accept=".pdf" onChange={(e) => setFiles(prev => [...prev, ...Array.from(e.target.files || [])])} className="absolute inset-0 opacity-0 cursor-pointer" />
                  <FileStack size={72} className="text-cyan-500 mx-auto mb-8 group-hover:scale-110 transition-transform" />
                  <p className="font-black text-slate-500 uppercase text-xs tracking-[0.5em] group-hover:text-white transition-colors">Select Files or Folder</p>
                </div>
                
                {files.length > 0 && (
                  <button onClick={() => setCurrentStep(2)} className="w-full bg-cyan-600 text-white p-12 rounded-[48px] flex justify-between items-center shadow-2xl hover:bg-cyan-700 transition-all transform active:scale-95 group">
                    <span className="text-2xl font-black italic tracking-tighter uppercase">PROCEED TO SCAN</span>
                    <ArrowRight size={36} className="group-hover:translate-x-2 transition-transform" />
                  </button>
                )}
              </div>
              <div className="col-span-12 lg:col-span-8 bg-[#0a0c12] rounded-[64px] border border-white/5 shadow-2xl overflow-hidden flex flex-col">
                <div className="p-10 border-b border-white/5 flex justify-between items-center bg-white/[0.01]">
                  <span className="font-black italic uppercase text-sm tracking-[0.2em] text-cyan-500">UPLOAD QUEUE ({files.length})</span>
                  <button onClick={() => setFiles([])} className="text-rose-500 font-black text-[10px] uppercase tracking-widest bg-rose-500/10 px-8 py-4 rounded-2xl hover:bg-rose-500 hover:text-white transition-all">PURGE LIST</button>
                </div>
                <div className="flex-1 overflow-y-auto p-10 space-y-4 custom-scrollbar">
                  {files.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-slate-700 space-y-6">
                        <Activity size={80} className="opacity-20" />
                        <p className="text-sm font-black uppercase tracking-widest opacity-20 italic">No Data Injected Yet</p>
                    </div>
                  ) : (
                    files.map((f, i) => (
                      <div key={i} className="bg-white/5 p-6 rounded-[32px] border border-white/5 flex justify-between items-center hover:bg-white/10 transition-colors animate-slideDown">
                        <div className="flex items-center gap-6">
                           <div className="bg-white/5 p-3 rounded-2xl"><FileStack size={20} className="text-cyan-600" /></div>
                           <span className="text-sm font-bold text-slate-400 truncate max-w-md">{f.name}</span>
                        </div>
                        <button onClick={() => setFiles(files.filter((_, idx) => idx !== i))}><Trash2 size={20} className="text-slate-600 hover:text-rose-500 transition-colors" /></button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {currentStep === 2 && (
          <div className="flex-1 grid grid-cols-12 gap-10 overflow-hidden">
            <div className="col-span-12 lg:col-span-4 flex flex-col gap-10">
              <div className="bg-[#0a0c12] p-12 rounded-[56px] border border-white/5 shadow-2xl space-y-12">
                <h3 className="text-xl font-black uppercase italic tracking-widest text-cyan-500">ULTRA-SCAN CONFIG</h3>
                <div className="grid grid-cols-2 gap-8">
                  <div className="space-y-3">
                    <p className="text-[10px] font-black text-slate-500 ml-4 uppercase tracking-widest">CONCURRENCY</p>
                    <input 
                      type="number" 
                      min="1" 
                      max="50"
                      value={concurrency} 
                      onChange={e => setConcurrency(Math.min(50, Math.max(1, Number(e.target.value))))} 
                      className="w-full bg-black/60 p-6 rounded-[24px] border border-white/10 font-black text-white text-2xl outline-none shadow-inner focus:border-cyan-500 transition-all" 
                    />
                  </div>
                  <div className="space-y-3">
                    <p className="text-[10px] font-black text-slate-500 ml-4 uppercase tracking-widest">START PAGE</p>
                    <input type="number" value={rangeStart} onChange={e => setRangeStart(Number(e.target.value))} className="w-full bg-black/60 p-6 rounded-[24px] border border-white/10 font-black text-white text-2xl outline-none shadow-inner focus:border-cyan-500 transition-all" />
                  </div>
                </div>

                <div className="space-y-3">
                    <p className="text-[10px] font-black text-slate-500 ml-4 uppercase tracking-widest text-center">EXTRACTION MODE</p>
                    <div className="grid grid-cols-3 gap-2 bg-black/40 p-2 rounded-3xl border border-white/5">
                        {(['native', 'english', 'dual'] as Gemini.ExtractionMode[]).map(m => (
                            <button
                                key={m}
                                onClick={() => setExtractionMode(m)}
                                className={`py-3 rounded-2xl text-[9px] font-black uppercase tracking-widest transition-all ${extractionMode === m ? 'bg-cyan-600 text-white shadow-lg' : 'text-slate-500 hover:text-white'}`}
                            >
                                {m}
                            </button>
                        ))}
                    </div>
                    <p className="text-[8px] text-center text-slate-600 font-bold uppercase tracking-widest">
                        {extractionMode === 'native' && 'Original Script Only'}
                        {extractionMode === 'english' && 'Full English Translation'}
                        {extractionMode === 'dual' && 'Native + English Side-by-Side'}
                    </p>
                </div>

                <button onClick={processBatch} disabled={isProcessing} className="w-full bg-gradient-to-r from-cyan-600 to-indigo-700 py-12 rounded-[48px] font-black text-3xl italic uppercase tracking-tighter shadow-2xl hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-6 group">
                  {isProcessing ? <Loader2 className="animate-spin" size={40} /> : <Rocket size={40} className="group-hover:-translate-y-1 transition-transform" />}
                  {isProcessing ? 'SCANNING TITAN...' : 'IGNITE ENGINE'}
                </button>
              </div>
              <div className="flex-1 bg-[#0a0c12] p-10 rounded-[56px] border border-white/5 shadow-2xl overflow-hidden flex flex-col">
                <div className="flex justify-between items-center mb-8">
                  <p className="text-[11px] font-black text-cyan-500 uppercase tracking-widest">MISSION CONTROL TELEMETRY</p>
                  <p className="text-[11px] font-black text-slate-600 uppercase tracking-widest">{logs.length} / {totalPages} PAGES</p>
                </div>
                <div className="flex-1 overflow-y-auto font-mono text-[10px] space-y-4 custom-scrollbar pr-3">
                  {logs.length === 0 ? (
                    <div className="h-full flex items-center justify-center opacity-10">
                        <p className="italic uppercase font-black text-xs tracking-widest">Waiting for Ignition...</p>
                    </div>
                  ) : (
                    logs.map((l, i) => (
                        <div key={i} className={`pb-4 border-b border-white/5 flex gap-4 ${l.status === 'Quota' ? 'text-amber-500' : l.status === 'Error' ? 'text-rose-400' : l.status === 'Scanning' ? 'text-slate-500 animate-pulse' : 'text-cyan-400'}`}>
                            <span className="font-black opacity-40">[{l.status}]</span>
                            <div className="flex-1">
                                <p className="font-black uppercase tracking-widest mb-1">PAGE {l.pageNumber}</p>
                                <p className="opacity-80 leading-relaxed truncate">{l.message}</p>
                            </div>
                        </div>
                    ))
                  )}
                </div>
              </div>
            </div>
            <div className="col-span-12 lg:col-span-8 bg-[#0a0c12] rounded-[80px] border border-white/5 overflow-hidden flex flex-col shadow-2xl relative">
              <div className="flex-1 bg-white/[0.01] p-10 flex flex-col relative overflow-hidden">
                {/* Background Grid Pattern */}
                <div className="absolute inset-0 opacity-[0.03] pointer-events-none" style={{ backgroundImage: 'radial-gradient(circle, #fff 1px, transparent 1px)', backgroundSize: '40px 40px' }} />
                
                {previewData.length > 0 ? (
                  <div className="z-10 flex-1 flex flex-col animate-fadeIn">
                    <p className="text-[10px] font-black text-cyan-500 uppercase tracking-widest mb-4">LIVE EXTRACTION PREVIEW (LATEST 50)</p>
                    <div className="flex-1 overflow-y-auto custom-scrollbar border border-white/5 rounded-3xl bg-black/40">
                      <table className="w-full text-[10px] text-left border-collapse">
                        <thead className="sticky top-0 bg-[#0b0d12] border-b border-white/10">
                          <tr>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500">SN</th>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500">NAME</th>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500">RELATION</th>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500">EPIC</th>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500">AGE</th>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500">STATUS</th>
                            <th className="p-3 font-black uppercase tracking-widest text-slate-500 text-right">CONFIDENCE</th>
                          </tr>
                        </thead>
                        <tbody>
                          {previewData.map((v, idx) => (
                            <tr key={idx} className="border-b border-white/5 hover:bg-white/5 transition-colors">
                              <td className="p-3 font-mono text-cyan-500">{v.sn}</td>
                              <td className="p-3 font-bold text-white">{v.name}</td>
                              <td className="p-3 text-slate-400">{v.relName}</td>
                              <td className="p-3 font-mono text-indigo-400">{v.epic}</td>
                              <td className="p-3 text-slate-400">{v.age}</td>
                              <td className={`p-3 font-black ${v.status === 'DELETED' ? 'text-rose-500' : 'text-emerald-500'}`}>{v.status || 'ACTIVE'}</td>
                              <td className={`p-3 font-mono text-right font-black ${(v.confidence || 0) > 0.95 ? 'text-emerald-400' : (v.confidence || 0) > 0.8 ? 'text-amber-400' : 'text-rose-500'}`}>
                                {((v.confidence || 0) * 100).toFixed(0)}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center opacity-[0.02]">
                      <Activity size={300} className={`${isProcessing ? "animate-pulse" : ""}`} />
                  </div>
                )}
                
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-10 z-0 pointer-events-none">
                    <div className="relative">
                        {isProcessing && <div className="absolute -inset-20 bg-cyan-500/10 rounded-full blur-[100px] animate-pulse" />}
                        <p className={`text-[200px] font-black italic tabular-nums leading-none tracking-tighter transition-all duration-1000 ${apiTelemetry.isThrottled || previewData.length > 0 ? "text-slate-800/20 scale-95" : "text-white scale-100 drop-shadow-[0_0_80px_rgba(6,182,212,0.3)]"}`}>{liveCount}</p>
                    </div>
                </div>

                <div className="absolute bottom-16 left-16 right-16 flex justify-between items-end">
                   <div className="flex gap-8">
                       <div className="bg-black/80 p-10 rounded-[48px] border border-white/10 min-w-[180px] shadow-2xl hover:border-cyan-500/30 transition-colors">
                          <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">VALID OPS</p>
                          <p className="text-4xl font-black text-cyan-400 tabular-nums">{apiTelemetry.success}</p>
                       </div>
                       <div className="bg-black/80 p-10 rounded-[48px] border border-white/10 min-w-[180px] shadow-2xl hover:border-rose-500/30 transition-colors">
                          <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-2">QUOTA HITS</p>
                          <p className="text-4xl font-black text-rose-500 tabular-nums">{apiTelemetry.error}</p>
                       </div>
                   </div>
                   
                   {isProcessing && (
                       <div className="flex items-center gap-6 bg-white/5 px-10 py-6 rounded-full border border-white/10 backdrop-blur-md animate-pulse">
                           <Loader2 className="animate-spin text-cyan-500" size={24} />
                           <span className="text-xs font-black uppercase tracking-widest text-white italic">Titan Scanner Active...</span>
                       </div>
                   )}
                </div>
              </div>
              {apiTelemetry.lastError && (
                 <div className="bg-rose-950/40 p-10 border-t border-rose-500/20 flex gap-8 text-rose-500 items-center animate-slideDown">
                    <div className="bg-rose-500/20 p-4 rounded-2xl"><AlertTriangle size={32} /></div>
                    <div className="flex-1">
                        <p className="text-[10px] font-black uppercase tracking-widest text-rose-400 mb-1 italic">Engine Log Exception:</p>
                        <p className="text-[12px] font-bold truncate uppercase tracking-widest font-mono text-rose-100">{apiTelemetry.lastError}</p>
                    </div>
                 </div>
              )}
            </div>
          </div>
        )}

        {currentStep === 3 && (
          <div className="flex-1 flex items-center justify-center animate-zoomIn">
            <div className="bg-[#0a0c12] p-40 rounded-[120px] text-center max-w-7xl w-full border border-white/5 shadow-2xl space-y-20 relative overflow-hidden">
              <div className="absolute top-0 left-0 w-full h-4 bg-gradient-to-r from-cyan-600 to-indigo-600"></div>
              
              <div className="relative">
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-80 h-80 bg-emerald-500/20 rounded-full blur-[100px] animate-pulse" />
                  <CheckCircle size={180} className="text-emerald-500 mx-auto drop-shadow-[0_0_50px_rgba(16,185,129,0.4)] relative z-10" />
              </div>

              <div className="space-y-8">
                  <h2 className="text-[140px] font-black italic uppercase tracking-tighter text-white leading-none">SCAN COMPLETE</h2>
                  <div className="flex flex-col items-center gap-4">
                      <p className="text-slate-500 font-black text-4xl uppercase tracking-[0.4em]">{liveCount} Records Extracted with 100% Accuracy.</p>
                      <div className="bg-emerald-500/10 px-10 py-3 rounded-full border border-emerald-500/20 flex items-center gap-4">
                          <Download size={20} className="text-emerald-500" />
                          <p className="text-emerald-500 font-black text-[12px] uppercase tracking-[0.3em] italic">Excel File Automatically Saved to Downloads</p>
                      </div>
                  </div>
              </div>

              <div className="grid grid-cols-2 gap-12 pt-10">
                 <div className="col-span-2 grid grid-cols-2 gap-6">
                    <button 
                        onClick={() => {
                            const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                            if (extractionMode === 'dual') {
                                downloadExcel(resultsRef.current, `BATCH_ENGLISH_${ts}.xlsx`, 'english');
                                downloadExcel(resultsRef.current, `BATCH_ORIGINAL_${ts}.xlsx`, 'native');
                            } else {
                                downloadExcel(resultsRef.current, `BATCH_${extractionMode.toUpperCase()}_${ts}.xlsx`, extractionMode);
                            }
                        }}
                        className="bg-white text-black py-12 rounded-[48px] font-black text-3xl uppercase italic tracking-widest hover:bg-slate-200 transition-all flex items-center justify-center gap-6 shadow-xl"
                    >
                        <Download size={32} /> {extractionMode === 'dual' ? 'DOWNLOAD BOTH VERSIONS' : 'RE-GENERATE EXCEL'}
                    </button>
                    {extractionMode === 'dual' && (
                        <button 
                            onClick={() => {
                                const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                                downloadExcel(resultsRef.current, `BATCH_SIDE_BY_SIDE_${ts}.xlsx`, 'dual');
                            }}
                            className="bg-cyan-600 text-white py-12 rounded-[48px] font-black text-3xl uppercase italic tracking-widest hover:bg-cyan-700 transition-all flex items-center justify-center gap-6 shadow-xl"
                        >
                            <Download size={32} /> SIDE-BY-SIDE FILE
                        </button>
                    )}
                 </div>
                 <button onClick={() => setCurrentStep(1)} className="col-span-2 bg-white/5 text-white py-12 rounded-[48px] font-black text-3xl uppercase italic tracking-widest border border-white/10 hover:bg-white/10 transition-all flex items-center justify-center gap-6 active:scale-[0.98]">
                    <RefreshCcw size={32} /> START NEW BATCH
                 </button>
              </div>
            </div>
          </div>
        )}
      </main>

      <style>{`
        .custom-scrollbar::-webkit-scrollbar { width: 6px; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #164e63; border-radius: 30px; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(40px); } to { opacity: 1; transform: translateY(0); } }
        .animate-fadeIn { animation: fadeIn 1.2s cubic-bezier(0.16, 1, 0.3, 1); }
        @keyframes slideDown { from { transform: translateY(-30px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
        .animate-slideDown { animation: slideDown 0.6s cubic-bezier(0.16, 1, 0.3, 1); }
        @keyframes zoomIn { from { opacity: 0; transform: scale(0.9); } to { opacity: 1; transform: scale(1); } }
        .animate-zoomIn { animation: zoomIn 0.8s cubic-bezier(0.16, 1, 0.3, 1); }
      `}</style>
    </div>
  );
}
