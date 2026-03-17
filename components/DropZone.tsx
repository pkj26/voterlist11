import React, { useRef } from 'react';
import { Upload, FolderInput, Layers } from 'lucide-react';

interface DropZoneProps {
  onFileSelect: (files: File[]) => void;
  accept: string;
  label: string;
  subLabel?: string;
  fileCount?: number;
  disabled?: boolean;
}

export const DropZone: React.FC<DropZoneProps> = ({ 
  onFileSelect, 
  accept, 
  label, 
  subLabel,
  fileCount = 0,
  disabled = false
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (disabled) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onFileSelect(Array.from(e.dataTransfer.files));
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFileSelect(Array.from(e.target.files));
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        onClick={() => !disabled && fileInputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
        className={`
          relative border-2 border-dashed rounded-xl p-6 flex flex-col items-center justify-center text-center transition-all cursor-pointer min-h-[160px]
          ${disabled ? 'opacity-50 cursor-not-allowed border-gray-700 bg-gray-800/50' : 'border-gray-600 hover:border-accent hover:bg-gray-800 bg-gray-900'}
          ${fileCount > 0 ? 'border-accent/50 bg-accent/5' : ''}
        `}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={accept}
          multiple
          onChange={handleChange}
          className="hidden"
          disabled={disabled}
        />
        
        {fileCount > 0 ? (
          <div className="flex flex-col items-center animate-fadeIn">
            <Layers className="w-10 h-10 text-accent mb-2" />
            <p className="text-sm font-medium text-white">{fileCount} Files Queued</p>
            <p className="text-xs text-green-400 mt-1">Ready to Process</p>
          </div>
        ) : (
          <div className="flex flex-col items-center">
            <Upload className="w-10 h-10 text-gray-400 mb-2" />
            <p className="text-sm font-medium text-gray-200">{label}</p>
            {subLabel && <p className="text-xs text-gray-500 mt-1">{subLabel}</p>}
          </div>
        )}
      </div>

      {/* FOLDER SELECTION BUTTON */}
      {!disabled && (
        <div className="flex justify-center">
           <input
              ref={folderInputRef}
              type="file"
              // @ts-ignore - webkitdirectory is non-standard but supported
              webkitdirectory="" 
              directory=""
              multiple
              onChange={handleChange}
              className="hidden"
            />
            <button 
              onClick={() => folderInputRef.current?.click()}
              className="text-xs flex items-center gap-1 text-gray-400 hover:text-white transition-colors"
            >
              <FolderInput className="w-4 h-4" />
              Or Select Folder
            </button>
        </div>
      )}
    </div>
  );
};