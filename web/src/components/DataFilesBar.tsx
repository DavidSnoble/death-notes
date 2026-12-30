import { useMemo, useRef, useState } from 'react';
import {
  DATA_FILE_NAME_PATTERN,
  isDataFileName,
  MAX_DATA_FILE_BYTES,
  MAX_DATA_FILES,
  normalizeNotebookFiles,
} from '../format/dnb';
import type { NotebookFile } from '../types';

export const DATA_FILE_NAME_RE = DATA_FILE_NAME_PATTERN;
export const DATA_FILE_MAX_COUNT = MAX_DATA_FILES;
export const DATA_FILE_MAX_BYTES = MAX_DATA_FILE_BYTES;

export interface DataFilesBarProps {
  files: NotebookFile[];
  onChange: (files: NotebookFile[]) => void;
  onToast: (msg: string) => void;
}

function totalBytes(files: NotebookFile[]): number {
  const encoder = new TextEncoder();
  return files.reduce((sum, file) => sum + encoder.encode(file.content).length, 0);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function DataFilesBar({ files, onChange, onToast }: DataFilesBarProps) {
  const [open, setOpen] = useState(files.length > 0);
  const [preview, setPreview] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const previewFile = useMemo(
    () => files.find((file) => file.name === preview) ?? null,
    [files, preview],
  );

  const attachFiles = async (list: FileList | File[]) => {
    const incoming = Array.from(list);
    if (incoming.length === 0) return;
    const next = [...files];
    for (const file of incoming) {
      const name = file.name.split(/[/\\]/).pop() ?? file.name;
      if (!isDataFileName(name)) {
        onToast(`rejected ${name}: use letters, digits, . _ -`);
        continue;
      }
      if (!/\.(csv|json|txt)$/i.test(name)) {
        onToast(`rejected ${name}: attach .csv, .json, or .txt`);
        continue;
      }
      const content = await file.text();
      const without = next.filter((entry) => entry.name !== name);
      if (without.length >= DATA_FILE_MAX_COUNT) {
        onToast('max 10 data files');
        break;
      }
      const candidate = [...without, { name, content }];
      if (totalBytes(candidate) > DATA_FILE_MAX_BYTES) {
        onToast('data files exceed 2 MB total');
        continue;
      }
      next.length = 0;
      next.push(...candidate);
    }
    onChange(normalizeNotebookFiles(next));
    setOpen(true);
  };

  const copySnippet = async (name: string) => {
    const snippet = `let raw = dn_read_data("${name}")?`;
    try {
      await navigator.clipboard.writeText(snippet);
      onToast('copied dn_read_data snippet');
    } catch {
      onToast(snippet);
    }
  };

  return (
    <section
      className="dn-files"
      data-open={open ? 'true' : 'false'}
      data-drag={dragOver ? 'true' : 'false'}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void attachFiles(e.dataTransfer.files);
      }}
    >
      <div className="dn-files-bar">
        <button type="button" className="dn-text-btn" onClick={() => setOpen((v) => !v)}>
          data files ({files.length})
        </button>
        <button type="button" className="dn-box-btn" onClick={() => inputRef.current?.click()}>
          attach
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.json,.txt,text/csv,application/json,text/plain"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void attachFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="dn-files-hint">csv / json / txt · drop here · 10 files · 2 MB</span>
      </div>
      {open && (
        <div className="dn-files-body">
          {files.length === 0 && <p className="dn-side-desc">no attached files</p>}
          <div className="dn-file-chips">
            {files.map((file) => (
              <button
                key={file.name}
                type="button"
                className="dn-file-chip"
                aria-pressed={preview === file.name}
                onClick={() => setPreview((cur) => (cur === file.name ? null : file.name))}
              >
                {file.name}
                <span className="dn-timing">{formatBytes(new TextEncoder().encode(file.content).length)}</span>
              </button>
            ))}
          </div>
          {previewFile && (
            <div className="dn-file-preview">
              <div className="dn-file-preview-bar">
                <span>{previewFile.name}</span>
                <button type="button" className="dn-text-btn" onClick={() => void copySnippet(previewFile.name)}>
                  copy dn_read_data
                </button>
                <button
                  type="button"
                  className="dn-text-btn"
                  onClick={() => {
                    onChange(files.filter((file) => file.name !== previewFile.name));
                    setPreview(null);
                  }}
                >
                  remove
                </button>
              </div>
              <pre className="dn-file-well">{previewFile.content.split('\n').slice(0, 10).join('\n')}</pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
