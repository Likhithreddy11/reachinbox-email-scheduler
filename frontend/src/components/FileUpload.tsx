import React, { useRef, useState } from 'react';
import { FileText, Upload, X } from 'lucide-react';

export interface FileUploadProps {
  onFileSelected: (file: File) => void;
  onClear?: () => void;
  fileName?: string | null;
  error?: string | null;
  disabled?: boolean;
}

export const FileUpload: React.FC<FileUploadProps> = ({
  onFileSelected,
  onClear,
  fileName,
  error,
  disabled = false,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) {
      onFileSelected(file);
    }
  };

  return (
    <div className="space-y-1.5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled) handleFiles(e.dataTransfer.files);
        }}
        className={`flex items-center justify-between gap-3 rounded-md border border-dashed px-4 py-3 transition-colors ${
          dragging
            ? 'border-brand-500 bg-brand-50'
            : error
              ? 'border-red-300 bg-red-50/40'
              : 'border-gray-300 bg-gray-50/60 hover:border-gray-400'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          {fileName ? (
            <FileText className="h-5 w-5 shrink-0 text-brand-600" />
          ) : (
            <Upload className="h-5 w-5 shrink-0 text-gray-400" />
          )}
          <div className="min-w-0">
            {fileName ? (
              <p className="truncate text-sm font-medium text-gray-900">{fileName}</p>
            ) : (
              <p className="text-sm text-gray-700">
                Upload a <span className="font-medium">CSV</span> or{' '}
                <span className="font-medium">TXT</span> leads file
              </p>
            )}
            <p className="text-xs text-gray-500">
              Supports email headers, quoted CSV columns, or newline/comma-separated lists (max 5 MB)
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {fileName && onClear && (
            <button
              type="button"
              onClick={() => {
                if (inputRef.current) inputRef.current.value = '';
                onClear();
              }}
              className="rounded-md p-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700"
              aria-label="Remove uploaded file"
              disabled={disabled}
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={disabled}
            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:opacity-50"
          >
            {fileName ? 'Replace' : 'Browse'}
          </button>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          className="hidden"
          onChange={(e) => handleFiles(e.target.files)}
          disabled={disabled}
        />
      </div>

      {error && (
        <p className="text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
