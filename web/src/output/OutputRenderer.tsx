/**
 * Renders a cell's `CellOutput[]`.
 *
 * MIME priority for `display` bundles:
 *   chart+json → table+json → image/svg+xml → text/html → text/markdown
 *   → application/json → text/plain
 *
 * Diagnostics render as crimson-ruled cards; clicking one calls
 * `onFocusDiagnostic` so the editor can jump to the cell-local line. stderr is
 * `#ff4258`. Everything else is ink on the `#050505` output well.
 */

import { useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { CellOutput, ChartSpec, Diagnostic, TableSpec } from '../types';
import { ChartSvg } from './ChartSvg';
import { TableView } from './TableView';
import { renderMarkdown, sanitizeHtml, sanitizeSvg } from './sanitize';

const WELL = '#050505';
const INK = '#c9c6c0';
const INK_BRIGHT = '#f4f2ee';
const MUTED = '#8a8a8a';
const MUTED_2 = '#686868';
const CRIMSON = '#dc1f3a';
const BRIGHT = '#ff4258';
const SURFACE = '#131211';
const RULE_STRONG = '#343230';
const RULE_FAINT = '#1f1f1f';

const MONO = 'var(--bs-text, "OpenMono Kinky", "IBM Plex Mono", ui-monospace, monospace)';

const rootStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  background: WELL,
  borderTop: `1px solid ${RULE_FAINT}`,
  padding: '12px 14px',
  borderRadius: 0,
  boxSizing: 'border-box',
  fontFamily: MONO,
  fontSize: 12.5,
  lineHeight: 1.6,
  color: INK,
  minWidth: 0,
  maxWidth: '100%',
  overflowWrap: 'anywhere',
};

const streamStyle: CSSProperties = {
  margin: 0,
  padding: 0,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  fontFamily: MONO,
  fontSize: 12.5,
  lineHeight: 1.6,
  color: INK,
  fontVariantLigatures: 'contextual common-ligatures',
};

const stderrStyle: CSSProperties = {
  ...streamStyle,
  color: BRIGHT,
};

const errorStyle: CSSProperties = {
  ...streamStyle,
  color: BRIGHT,
  borderLeft: `2px solid ${BRIGHT}`,
  paddingLeft: 10,
};

const markdownStyle: CSSProperties = {
  color: INK,
  fontSize: 13,
  lineHeight: 1.65,
  minWidth: 0,
};

const figureStyle: CSSProperties = {
  background: WELL,
  border: `1px solid ${RULE_FAINT}`,
  borderRadius: 0,
  padding: 10,
  overflowX: 'auto',
  maxWidth: '100%',
  boxSizing: 'border-box',
};

const jsonStyle: CSSProperties = {
  ...streamStyle,
  color: '#e3e1dd',
  background: '#0b0b0b',
  border: `1px solid ${RULE_FAINT}`,
  padding: '8px 10px',
  maxHeight: 360,
  overflow: 'auto',
  fontSize: 12,
};

/* ------------------------------------------------------------------ *
 * MIME selection
 * ------------------------------------------------------------------ */

export const MIME_PRIORITY = [
  'application/vnd.deathnotes.chart+json',
  'application/vnd.deathnotes.table+json',
  'image/svg+xml',
  'text/html',
  'text/markdown',
  'application/json',
  'text/plain',
] as const;

export type RenderableMime = (typeof MIME_PRIORITY)[number];

/** First MIME in priority order that the bundle actually carries a value for. */
export function pickMime(data: CellOutput['data'] | undefined): RenderableMime | null {
  if (!data) return null;
  for (const mime of MIME_PRIORITY) {
    const value = data[mime];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value === '') continue;
    return mime;
  }
  return null;
}

function isChartSpec(value: unknown): value is ChartSpec {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record.series);
}

function isTableSpec(value: unknown): value is TableSpec {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record.rows) || Array.isArray(record.columns);
}

function isDiagnostic(value: unknown): value is Diagnostic {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.message === 'string';
}

function prettyJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/* ------------------------------------------------------------------ *
 * diagnostic card
 * ------------------------------------------------------------------ */

export interface DiagnosticCardProps {
  diagnostic: Diagnostic;
  onFocus?: (diagnostic: Diagnostic) => void;
}

function DiagnosticCard({ diagnostic, onFocus }: DiagnosticCardProps) {
  const isError = diagnostic.severity !== 'warning';
  const accent = isError ? BRIGHT : '#d1bc8c';
  const location =
    typeof diagnostic.line === 'number' && diagnostic.line > 0
      ? `line ${diagnostic.line}${typeof diagnostic.column === 'number' && diagnostic.column > 0 ? `:${diagnostic.column}` : ''}`
      : '';
  const clickable = typeof onFocus === 'function';
  const code = typeof diagnostic.code === 'string' ? diagnostic.code : '';

  const body = (
    <>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span
          style={{
            display: 'inline-block',
            padding: '1px 5px',
            background: accent,
            color: '#0a0a0a',
            fontSize: 9.5,
            fontWeight: 700,
            letterSpacing: '0.06em',
            textTransform: 'uppercase',
            borderRadius: 2,
            flex: 'none',
          }}
        >
          {isError ? 'error' : 'warn'}
        </span>
        {code ? (
          <code style={{ color: MUTED, fontSize: 11, fontFamily: MONO }}>{code}</code>
        ) : null}
        {location ? (
          <span style={{ color: MUTED_2, fontSize: 10.5, fontVariantNumeric: 'tabular-nums' }}>{location}</span>
        ) : null}
      </div>
      <div style={{ marginTop: 5, color: INK_BRIGHT, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
        {diagnostic.message}
      </div>
      {diagnostic.rendered && diagnostic.rendered !== diagnostic.message ? (
        <pre
          style={{
            margin: '6px 0 0',
            padding: 0,
            color: MUTED,
            fontSize: 11,
            lineHeight: 1.5,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            fontFamily: MONO,
            maxHeight: 220,
            overflow: 'auto',
          }}
        >
          {diagnostic.rendered}
        </pre>
      ) : null}
      {clickable ? (
        <div style={{ marginTop: 5, fontSize: 10, color: MUTED_2, letterSpacing: '0.03em' }}>
          click to jump to {location || 'the cell'}
        </div>
      ) : null}
    </>
  );

  const shared: CSSProperties = {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    background: SURFACE,
    border: `1px solid ${RULE_FAINT}`,
    borderLeft: `2px solid ${accent}`,
    borderRadius: 0,
    padding: '8px 10px',
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 1.55,
    color: INK,
    cursor: clickable ? 'pointer' : 'default',
  };

  if (clickable) {
    return (
      <button
        type="button"
        data-dn="diagnostic"
        onClick={() => onFocus?.(diagnostic)}
        style={shared}
        title="Jump to this line in the editor"
      >
        {body}
      </button>
    );
  }

  return (
    <div data-dn="diagnostic" style={shared}>
      {body}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * single output
 * ------------------------------------------------------------------ */

interface OutputViewProps {
  output: CellOutput;
  onFocusDiagnostic?: (diagnostic: Diagnostic) => void;
}

function OutputView({ output, onFocusDiagnostic }: OutputViewProps) {
  const data = output.data ?? {};

  if (output.outputType === 'diagnostic') {
    const diag = data['application/vnd.deathnotes.diagnostic+json'];
    if (isDiagnostic(diag)) return <DiagnosticCard diagnostic={diag} onFocus={onFocusDiagnostic} />;
    const plain = data['text/plain'];
    if (typeof plain === 'string' && plain) {
      return <pre style={errorStyle}>{plain}</pre>;
    }
    return null;
  }

  if (output.outputType === 'stderr') {
    const text = typeof data['text/stderr'] === 'string' ? data['text/stderr'] : data['text/plain'];
    return <pre style={stderrStyle}>{typeof text === 'string' ? text : ''}</pre>;
  }

  if (output.outputType === 'error') {
    const text = data['text/plain'] ?? data['text/stderr'];
    return <pre style={errorStyle}>{typeof text === 'string' ? text : 'execution failed'}</pre>;
  }

  if (output.outputType === 'stream') {
    const text = data['text/plain'];
    return <pre style={streamStyle}>{typeof text === 'string' ? text : ''}</pre>;
  }

  // display (and anything unexpected that still carries a MIME bundle)
  const mime = pickMime(data);
  if (!mime) {
    const fallback = data['text/plain'];
    if (typeof fallback === 'string' && fallback) return <pre style={streamStyle}>{fallback}</pre>;
    return <span style={{ fontSize: 11, color: MUTED_2 }}>unsupported output</span>;
  }

  switch (mime) {
    case 'application/vnd.deathnotes.chart+json': {
      const spec = data[mime];
      if (isChartSpec(spec)) return <ChartSvg spec={spec} />;
      return <pre style={jsonStyle}>{prettyJson(spec)}</pre>;
    }
    case 'application/vnd.deathnotes.table+json': {
      const spec = data[mime];
      if (isTableSpec(spec)) return <TableView spec={spec} />;
      return <pre style={jsonStyle}>{prettyJson(spec)}</pre>;
    }
    case 'image/svg+xml': {
      const svg = typeof data[mime] === 'string' ? sanitizeSvg(data[mime] as string) : '';
      if (!svg) return null;
      return (
        <div
          data-dn="figure"
          style={figureStyle}
          // Sanitized by DOMPurify (or the conservative fallback) above.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      );
    }
    case 'text/html': {
      const html = typeof data[mime] === 'string' ? sanitizeHtml(data[mime] as string) : '';
      if (!html) return null;
      return (
        <div
          data-dn="html"
          style={{ ...figureStyle, color: INK }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    case 'text/markdown': {
      const md = typeof data[mime] === 'string' ? renderMarkdown(data[mime] as string) : '';
      if (!md) return null;
      return <div data-dn="markdown" style={markdownStyle} dangerouslySetInnerHTML={{ __html: md }} />;
    }
    case 'application/json':
      return <pre style={jsonStyle}>{prettyJson(data[mime])}</pre>;
    case 'text/plain':
    default:
      return <pre style={streamStyle}>{typeof data['text/plain'] === 'string' ? (data['text/plain'] as string) : ''}</pre>;
  }
}

/* ------------------------------------------------------------------ *
 * collection
 * ------------------------------------------------------------------ */

export interface OutputRendererProps {
  outputs: CellOutput[];
  onFocusDiagnostic?: (diag: Diagnostic) => void;
  className?: string;
  /** Rendered when `outputs` is empty. */
  emptyFallback?: ReactNode;
}

/** Merge adjacent same-stream chunks so stdout arrives as one block. */
function coalesce(outputs: CellOutput[]): CellOutput[] {
  const merged: CellOutput[] = [];
  for (const output of outputs) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      output.outputType === 'stream' &&
      previous.outputType === 'stream' &&
      typeof previous.data['text/plain'] === 'string' &&
      typeof output.data['text/plain'] === 'string'
    ) {
      merged[merged.length - 1] = {
        outputType: 'stream',
        data: {
          ...previous.data,
          'text/plain': `${previous.data['text/plain']}${output.data['text/plain']}`,
        },
      };
      continue;
    }
    merged.push(output);
  }
  return merged;
}

export function OutputRenderer({ outputs, onFocusDiagnostic, className, emptyFallback }: OutputRendererProps) {
  const visible = useMemo(() => coalesce(Array.isArray(outputs) ? outputs : []), [outputs]);

  if (visible.length === 0) {
    if (emptyFallback !== undefined) return <>{emptyFallback}</>;
    return null;
  }

  return (
    <div data-dn="outputs" className={className} style={rootStyle}>
      {visible.map((output, index) => (
        <OutputView key={index} output={output} onFocusDiagnostic={onFocusDiagnostic} />
      ))}
    </div>
  );
}

export default OutputRenderer;
