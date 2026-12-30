import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { CodeEditor, type CodeEditorHandle } from '../editor/CodeEditor';
import type { NotebookSymbol } from '../format/symbols';
import { OutputRenderer } from '../output/OutputRenderer';
import { renderMarkdown } from '../output/sanitize';
import type { CellOutput, Diagnostic, NotebookCell } from '../types';

export interface CellItemHandle {
  getCursorOffset: () => number;
  focusEditor: () => void;
}

export interface CellItemProps {
  cell: NotebookCell;
  index: number;
  focused: boolean;
  diagnostics: Diagnostic[];
  getSymbols?: () => NotebookSymbol[];
  onFocus: () => void;
  onChange: (source: string) => void;
  onRun: () => void;
  onRunAdvance: () => void;
  onRunInsert: () => void;
  onRunAbove: () => void;
  onAdd: (type: 'code' | 'markdown', where: 'above' | 'below') => void;
  onMove: (dir: -1 | 1) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSplit: () => void;
  onMergeBelow: () => void;
}

interface SliderSpec {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  line: number;
  integer: boolean;
}

const LET_RE =
  /^(\s*let\s+)([A-Za-z_][A-Za-z0-9_]*)(\s*:\s*[A-Za-z0-9_]+)?(\s*=\s*)(-?\d+(?:\.\d+)?)(.*)$/;

const KNOWN_SLIDERS = new Set(['lr', 'epochs', 'samples', 'sqft', 'beds', 'seed', 'query_sqft', 'query_beds']);

const KNOWN_RANGES: Record<string, { min: number; max: number; step: number }> = {
  lr: { min: 0.01, max: 0.5, step: 0.01 },
  epochs: { min: 50, max: 2000, step: 50 },
  samples: { min: 100, max: 20000, step: 100 },
  sqft: { min: 600, max: 2800, step: 10 },
  beds: { min: 1, max: 6, step: 1 },
  seed: { min: 1, max: 99, step: 1 },
  query_sqft: { min: 600, max: 2800, step: 10 },
  query_beds: { min: 1, max: 6, step: 1 },
};

function parseSliderComment(comment: string, value: number, integer: boolean): Pick<SliderSpec, 'min' | 'max' | 'step'> {
  const minM = comment.match(/min\s*=\s*(-?\d+(?:\.\d+)?)/);
  const maxM = comment.match(/max\s*=\s*(-?\d+(?:\.\d+)?)/);
  const stepM = comment.match(/step\s*=\s*(-?\d+(?:\.\d+)?)/);
  const min = minM ? Number(minM[1]) : integer ? Math.max(1, Math.round(value / 4) || 1) : Math.min(0, value);
  const max = maxM ? Number(maxM[1]) : integer ? Math.max(value * 4, value + 10) : Math.max(value * 4, value + 1, 1);
  const step = stepM ? Number(stepM[1]) : integer ? 1 : value < 1 ? 0.01 : 0.1;
  return { min, max, step };
}

export function detectSliders(source: string): SliderSpec[] {
  const lines = source.split('\n');
  const out: SliderSpec[] = [];
  lines.forEach((line, idx) => {
    const m = line.match(LET_RE);
    if (!m) return;
    const comment = m[6] ?? '';
    const flagged = /\/\/\s*(@slider|UI slider)/i.test(comment) || KNOWN_SLIDERS.has(m[2]);
    if (!flagged) return;
    const value = Number(m[5]);
    const integer = !m[5].includes('.') && ((m[3] ?? '').includes('u') || Number.isInteger(value));
    const named = KNOWN_RANGES[m[2]];
    const range = { ...(named ?? parseSliderComment(comment, value, integer)) };
    if (/min\s*=/.test(comment) || /max\s*=/.test(comment) || /step\s*=/.test(comment)) {
      Object.assign(range, parseSliderComment(comment, value, integer));
    }
    out.push({
      name: m[2],
      value,
      line: idx,
      integer,
      ...range,
    });
  });
  return out;
}

function rewriteSlider(source: string, spec: SliderSpec, next: number): string {
  const lines = source.split('\n');
  const line = lines[spec.line];
  if (!line) return source;
  const m = line.match(LET_RE);
  if (!m) return source;
  const rendered = spec.integer ? String(Math.round(next)) : String(next);
  lines[spec.line] = `${m[1]}${m[2]}${m[3] ?? ''}${m[4]}${rendered}${m[6] ?? ''}`;
  return lines.join('\n');
}

function promptFor(cell: NotebookCell): string {
  if (cell.status === 'running' || cell.status === 'queued') return '[*]';
  if (cell.executionCount && cell.executionCount > 0) return `[${cell.executionCount}]`;
  return '[ ]';
}

function MarkdownPreview({ source }: { source: string }) {
  const html = useMemo(() => renderMarkdown(source || ''), [source]);
  return <div className="dn-md-preview" dangerouslySetInnerHTML={{ __html: html }} />;
}

export const CellItem = forwardRef<CellItemHandle, CellItemProps>(function CellItem(
  {
    cell,
    index,
    focused,
    diagnostics,
    getSymbols,
    onFocus,
    onChange,
    onRun,
    onRunAdvance,
    onRunInsert,
    onRunAbove,
    onAdd,
    onMove,
    onDuplicate,
    onDelete,
    onSplit,
    onMergeBelow,
  },
  ref,
) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [mdEdit, setMdEdit] = useState(cell.type === 'markdown' && !cell.source.trim());
  const [codeCollapsed, setCodeCollapsed] = useState(false);
  const [outputCollapsed, setOutputCollapsed] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<CodeEditorHandle | null>(null);
  const mdRef = useRef<HTMLTextAreaElement | null>(null);
  const sliders = cell.type === 'code' ? detectSliders(cell.source) : [];
  const running = cell.status === 'running' || cell.status === 'queued';
  const hasOutput = cell.type === 'code' && (cell.outputs?.length ?? 0) > 0;

  useImperativeHandle(ref, () => ({
    getCursorOffset: () => {
      if (cell.type === 'markdown') return mdRef.current?.selectionStart ?? cell.source.length;
      return editorRef.current?.getCursorOffset() ?? cell.source.length;
    },
    focusEditor: () => {
      if (cell.type === 'markdown') mdRef.current?.focus();
      else editorRef.current?.focus();
    },
  }));

  useEffect(() => {
    const onDoc = (ev: MouseEvent) => {
      if (!menuRef.current?.contains(ev.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  return (
    <article
      className="dn-cell"
      data-dn="cell"
      data-cell-index={index}
      data-focused={focused ? 'true' : 'false'}
      data-state={cell.status ?? 'idle'}
      onMouseDown={onFocus}
    >
      <div
        className="dn-cell-bar"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'M' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            onMergeBelow();
          }
          if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === '-' || e.key === '_')) {
            e.preventDefault();
            onSplit();
          }
        }}
      >
        {cell.type === 'code' ? (
          <span
            className="dn-gutter"
            data-busy={running ? 'true' : 'false'}
            data-error={cell.status === 'error' ? 'true' : 'false'}
          >
            {promptFor(cell)}
          </span>
        ) : (
          <span className="dn-gutter">md</span>
        )}
        {cell.durationMs != null && cell.status !== 'running' && (
          <span className="dn-timing">{cell.durationMs} ms</span>
        )}
        {cell.type === 'markdown' && (
          <button type="button" className="dn-text-btn" onClick={() => setMdEdit((v) => !v)}>
            {mdEdit ? 'preview' : 'edit'}
          </button>
        )}
        {cell.type === 'code' && (
          <button
            type="button"
            className="dn-text-btn dn-collapse-btn"
            onClick={() => setCodeCollapsed((v) => !v)}
          >
            {codeCollapsed ? 'show code' : 'hide code'}
          </button>
        )}
        {hasOutput && (
          <button
            type="button"
            className="dn-text-btn dn-collapse-btn"
            onClick={() => setOutputCollapsed((v) => !v)}
          >
            {outputCollapsed ? 'show output' : 'hide output'}
          </button>
        )}
        <div className="dn-cell-actions" ref={menuRef}>
          {cell.type === 'code' && (
            <button type="button" className="dn-text-btn" data-dn="run-button" onClick={onRun} disabled={running}>
              run
            </button>
          )}
          <div className="dn-menu">
            <button type="button" className="dn-text-btn" aria-label="cell menu" onClick={() => setMenuOpen((v) => !v)}>
              ⋯
            </button>
            {menuOpen && (
              <div className="dn-menu-panel">
                {cell.type === 'code' && (
                  <>
                    <button type="button" onClick={() => { setMenuOpen(false); onRun(); }}>Run</button>
                    <button type="button" onClick={() => { setMenuOpen(false); onRunAbove(); }}>Run Above</button>
                  </>
                )}
                <button type="button" onClick={() => { setMenuOpen(false); onAdd('code', 'below'); }}>Add Code</button>
                <button type="button" onClick={() => { setMenuOpen(false); onAdd('markdown', 'below'); }}>Add Markdown</button>
                <button type="button" onClick={() => { setMenuOpen(false); onSplit(); }}>split at cursor</button>
                <button type="button" onClick={() => { setMenuOpen(false); onMergeBelow(); }}>merge below</button>
                <button type="button" onClick={() => { setMenuOpen(false); onMove(-1); }}>Move Up</button>
                <button type="button" onClick={() => { setMenuOpen(false); onMove(1); }}>Move Down</button>
                <button type="button" onClick={() => { setMenuOpen(false); onDuplicate(); }}>Duplicate</button>
                <button type="button" onClick={() => { setMenuOpen(false); onDelete(); }}>Delete</button>
              </div>
            )}
          </div>
        </div>
      </div>

      {cell.type === 'code' ? (
        <div hidden={codeCollapsed}>
          <CodeEditor
            ref={editorRef}
            value={cell.source}
            readOnly={running}
            diagnostics={diagnostics}
            getSymbols={getSymbols}
            onChange={onChange}
            onFocus={onFocus}
            onRunAdvance={onRunAdvance}
            onRunStay={onRun}
            onRunInsert={onRunInsert}
            onSplitAtCursor={onSplit}
          />
        </div>
      ) : mdEdit ? (
        <textarea
          ref={mdRef}
          className="dn-md-edit"
          value={cell.source}
          onFocus={onFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.shiftKey) {
              e.preventDefault();
              setMdEdit(false);
            }
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === '-' || e.key === '_')) {
              e.preventDefault();
              onSplit();
            }
          }}
        />
      ) : (
        <div
          onClick={() => {
            onFocus();
            setMdEdit(true);
          }}
        >
          <MarkdownPreview source={cell.source} />
        </div>
      )}

      {!codeCollapsed && sliders.length > 0 && (
        <div className="dn-sliders">
          {sliders.map((spec) => (
            <label className="dn-slider-row" key={`${spec.name}-${spec.line}`}>
              <span>{spec.name}</span>
              <input
                type="range"
                min={spec.min}
                max={spec.max}
                step={spec.step}
                value={spec.value}
                onChange={(e) => onChange(rewriteSlider(cell.source, spec, Number(e.target.value)))}
              />
              <input
                type="number"
                min={spec.min}
                max={spec.max}
                step={spec.step}
                value={spec.value}
                onChange={(e) => onChange(rewriteSlider(cell.source, spec, Number(e.target.value)))}
              />
            </label>
          ))}
        </div>
      )}

      {hasOutput && !outputCollapsed && (
        <div className="dn-output" data-dn="cell-output">
          <OutputRenderer
            outputs={cell.outputs as CellOutput[]}
            onFocusDiagnostic={() => onFocus()}
          />
        </div>
      )}
    </article>
  );
});
