/**
 * Standalone offline HTML report.
 *
 * `exportToHtmlReport(doc)` returns one self-contained `.html` document: no
 * scripts, no external stylesheets, no font downloads, no network requests of
 * any kind. Open it from disk, email it, print it to PDF — it renders the same.
 *
 * Choices worth knowing:
 *
 *  - Math is emitted as **MathML** (`renderMarkdown(md, { math: 'mathml' })`)
 *    rather than KaTeX's HTML output. KaTeX's HTML needs `katex.min.css` plus 60
 *    font files to lay out correctly; MathML is native to every current browser
 *    and keeps the file genuinely standalone.
 *  - Charts are static SVG (`renderChartSvgString`) and tables are static HTML
 *    (`renderTableHtml`), both generated from the same design tokens as the live
 *    app, so the report and the notebook look identical.
 *  - Code is syntax-highlighted with a small Blood 0.0.26 tokenizer below. It is
 *    a regex lexer over comment/string-stripped text, so it can never emit a
 *    span in the wrong place or leak raw `<`.
 *  - Print styles are first class: `@page` margins, no page-break inside a cell,
 *    no black page background, ink-on-white for paper.
 */

import type { CellOutput, ChartSpec, Diagnostic, NotebookCell, NotebookDoc, TableSpec } from '../types';
import { renderChartSvgString, renderTableHtml } from '../output/staticRender';
import { escapeHtml, renderMarkdown, sanitizeHtml, sanitizeSvg } from '../output/sanitize';
import { hashNotebookSource } from './dnb';

export interface HtmlExportOptions {
  /** Absolute site URL for the header link. Defaults to https://deathnotes.dsnoble.com. */
  siteUrl?: string;
  /** Override the "generated" timestamp (ISO-8601). Defaults to now. */
  generatedAt?: string;
  /** Include code cells in the report. Default true. */
  includeCode?: boolean;
  /** Include cell outputs in the report. Default true. */
  includeOutputs?: boolean;
}

const SITE_URL = 'https://deathnotes.dsnoble.com';
const BLOOD_URL = 'https://blood-lang.org';

/* ------------------------------------------------------------------ *
 * Blood 0.0.26 syntax highlighting
 * ------------------------------------------------------------------ */

const BLOOD_KEYWORDS = new Set([
  'fn',
  'struct',
  'enum',
  'service',
  'layer',
  'provide',
  'needs',
  'fails',
  'fail',
  'try',
  'catch',
  'let',
  'const',
  'type',
  'trait',
  'impl',
  'bundle',
  'namespace',
  'pub',
  'priv',
  'linear',
  'export',
  'use',
  'match',
  'if',
  'else',
  'for',
  'while',
  'loop',
  'in',
  'return',
  'break',
  'continue',
  'true',
  'false',
  'and',
  'or',
  'not',
]);

const BLOOD_TYPES = new Set([
  'u8',
  'u16',
  'u32',
  'u64',
  'i8',
  'i16',
  'i32',
  'i64',
  'f32',
  'f64',
  'bool',
  'str',
  'char',
  'usize',
  'isize',
  'Self',
]);

interface Token {
  kind: 'comment' | 'string' | 'number' | 'keyword' | 'type' | 'punct' | 'ident' | 'space';
  text: string;
}

/**
 * Tokenize one line of Blood. Comments and strings are atomic, which is what
 * keeps `// fn ghost()` and `"let x = 1"` from being highlighted as code.
 */
function tokenizeBloodLine(line: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  const push = (kind: Token['kind'], text: string) => {
    if (text) tokens.push({ kind, text });
  };

  while (index < line.length) {
    const ch = line[index];

    if (ch === '/' && line[index + 1] === '/') {
      push('comment', line.slice(index));
      break;
    }

    if (ch === '"') {
      let end = index + 1;
      while (end < line.length) {
        if (line[end] === '\\') {
          end += 2;
          continue;
        }
        if (line[end] === '"') {
          end += 1;
          break;
        }
        end += 1;
      }
      push('string', line.slice(index, Math.min(end, line.length)));
      index = Math.min(end, line.length);
      continue;
    }

    if (ch === "'" && /[A-Za-z\\]/.test(line[index + 1] ?? '')) {
      let end = index + 1;
      while (end < line.length) {
        if (line[end] === '\\') {
          end += 2;
          continue;
        }
        if (line[end] === "'") {
          end += 1;
          break;
        }
        end += 1;
      }
      push('string', line.slice(index, Math.min(end, line.length)));
      index = Math.min(end, line.length);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let end = index;
      while (end < line.length && /[0-9._eExXa-fA-F]/.test(line[end])) end += 1;
      push('number', line.slice(index, end));
      index = end;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let end = index;
      while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) end += 1;
      const word = line.slice(index, end);
      if (BLOOD_KEYWORDS.has(word)) push('keyword', word);
      else if (BLOOD_TYPES.has(word)) push('type', word);
      else push('ident', word);
      index = end;
      continue;
    }

    if (/[ \t]/.test(ch)) {
      let end = index;
      while (end < line.length && /[ \t]/.test(line[end])) end += 1;
      push('space', line.slice(index, end));
      index = end;
      continue;
    }

    push('punct', ch);
    index += 1;
  }

  return tokens;
}

/** Blood source -> highlighted, fully escaped HTML. */
export function highlightBlood(source: string): string {
  const text = typeof source === 'string' ? source.replace(/\r\n?/g, '\n') : '';
  if (text === '') return '';
  return text
    .split('\n')
    .map((line) =>
      tokenizeBloodLine(line)
        .map((token) => (token.kind === 'space' ? token.text : `<span class="t-${token.kind}">${escapeHtml(token.text)}</span>`))
        .join(''),
    )
    .join('\n');
}

/* ------------------------------------------------------------------ *
 * cell rendering
 * ------------------------------------------------------------------ */

const CODE_CELL_OUTPUT_TYPES = new Set(['stream', 'stderr', 'display', 'diagnostic', 'error']);

/**
 * The report promises zero network requests, so a remote `<img>` would break
 * that promise the moment the file is opened. Inline `data:` images are kept
 * (they are already bytes in the file); everything else becomes a caption.
 */
function stripRemoteImages(html: string): string {
  if (!html || !html.includes('<img')) return html;
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? '';
    const alt = /\balt\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? '';
    if (/^\s*data:/i.test(src)) return tag;
    const label = alt.trim() !== '' ? alt.trim() : 'image omitted';
    return `<span class="dn-image-omitted">[${escapeHtml(label)}]</span>`;
  });
}

function isChartSpec(value: unknown): value is ChartSpec {
  return typeof value === 'object' && value !== null && Array.isArray((value as ChartSpec).series);
}

function isTableSpec(value: unknown): value is TableSpec {
  const record = value as Record<string, unknown> | null;
  if (typeof record !== 'object' || record === null) return false;
  return Array.isArray(record.rows) || Array.isArray(record.columns);
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return typeof value === 'object' && value !== null && typeof (value as Diagnostic).message === 'string';
}

function prettyJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

const MIME_ORDER = [
  'application/vnd.deathnotes.chart+json',
  'application/vnd.deathnotes.table+json',
  'image/svg+xml',
  'text/html',
  'text/markdown',
  'application/json',
  'text/plain',
] as const;

function pickOutputMime(data: CellOutput['data'] | undefined): (typeof MIME_ORDER)[number] | null {
  if (!data) return null;
  for (const mime of MIME_ORDER) {
    const value = data[mime];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value === '') continue;
    return mime;
  }
  return null;
}

function renderDiagnosticCard(diagnostic: Diagnostic): string {
  const isError = diagnostic.severity !== 'warning';
  const location =
    typeof diagnostic.line === 'number' && diagnostic.line > 0
      ? `line ${diagnostic.line}${typeof diagnostic.column === 'number' && diagnostic.column > 0 ? `:${diagnostic.column}` : ''}`
      : '';
  return (
    `<div class="dn-diag${isError ? '' : ' dn-diag-warn'}">` +
    `<div class="dn-diag-head"><span class="dn-diag-badge">${isError ? 'error' : 'warn'}</span>` +
    `<code>${escapeHtml(diagnostic.code || '')}</code>` +
    `${location ? `<span class="dn-diag-loc">${escapeHtml(location)}</span>` : ''}</div>` +
    `<div class="dn-diag-msg">${escapeHtml(diagnostic.message)}</div>` +
    (diagnostic.rendered && diagnostic.rendered !== diagnostic.message
      ? `<pre class="dn-diag-raw">${escapeHtml(diagnostic.rendered)}</pre>`
      : '') +
    `</div>`
  );
}

function renderDisplayBundle(data: CellOutput['data']): string {
  const mime = pickOutputMime(data);
  if (!mime) {
    const fallback = data['text/plain'];
    return typeof fallback === 'string' && fallback ? `<pre class="dn-stdout">${escapeHtml(fallback)}</pre>` : '';
  }
  switch (mime) {
    case 'application/vnd.deathnotes.chart+json': {
      const spec = data[mime];
      if (isChartSpec(spec)) return renderChartSvgString(spec, { width: 720, height: 320 });
      return `<pre class="dn-json">${escapeHtml(prettyJson(spec))}</pre>`;
    }
    case 'application/vnd.deathnotes.table+json': {
      const spec = data[mime];
      if (isTableSpec(spec)) return renderTableHtml(spec);
      return `<pre class="dn-json">${escapeHtml(prettyJson(spec))}</pre>`;
    }
    case 'image/svg+xml': {
      const svg = typeof data[mime] === 'string' ? sanitizeSvg(data[mime] as string) : '';
      return svg ? `<div class="dn-svg">${svg}</div>` : '';
    }
    case 'text/html': {
      const html = typeof data[mime] === 'string' ? stripRemoteImages(sanitizeHtml(data[mime] as string)) : '';
      return html ? `<div class="dn-html">${html}</div>` : '';
    }
    case 'text/markdown': {
      const md =
        typeof data[mime] === 'string'
          ? stripRemoteImages(renderMarkdown(data[mime] as string, { math: 'mathml' }))
          : '';
      return md ? `<div class="dn-markdown">${md}</div>` : '';
    }
    case 'application/json':
      return `<pre class="dn-json">${escapeHtml(prettyJson(data[mime]))}</pre>`;
    case 'text/plain':
    default: {
      const plain = data['text/plain'];
      return typeof plain === 'string' ? `<pre class="dn-stdout">${escapeHtml(plain)}</pre>` : '';
    }
  }
}

function renderOutputs(outputs: CellOutput[]): string {
  if (!Array.isArray(outputs) || outputs.length === 0) return '';
  const blocks: string[] = [];
  let pendingStdout: string[] = [];

  const flushStdout = () => {
    if (pendingStdout.length === 0) return;
    blocks.push(`<pre class="dn-stdout">${escapeHtml(pendingStdout.join(''))}</pre>`);
    pendingStdout = [];
  };

  for (const output of outputs) {
    if (!output || !CODE_CELL_OUTPUT_TYPES.has(output.outputType)) continue;
    const data = output.data ?? {};

    if (output.outputType === 'stream') {
      const text = data['text/plain'];
      if (typeof text === 'string') pendingStdout.push(text);
      continue;
    }
    flushStdout();

    if (output.outputType === 'stderr') {
      const text = typeof data['text/stderr'] === 'string' ? data['text/stderr'] : data['text/plain'];
      if (typeof text === 'string' && text) blocks.push(`<pre class="dn-stderr">${escapeHtml(text)}</pre>`);
      continue;
    }

    if (output.outputType === 'error') {
      const text = data['text/plain'] ?? data['text/stderr'];
      blocks.push(`<pre class="dn-stderr">${escapeHtml(typeof text === 'string' ? text : 'execution failed')}</pre>`);
      continue;
    }

    if (output.outputType === 'diagnostic') {
      const diag = data['application/vnd.deathnotes.diagnostic+json'];
      if (isDiagnostic(diag)) {
        blocks.push(renderDiagnosticCard(diag));
        continue;
      }
      const plain = data['text/plain'];
      if (typeof plain === 'string' && plain) blocks.push(`<pre class="dn-stderr">${escapeHtml(plain)}</pre>`);
      continue;
    }

    blocks.push(renderDisplayBundle(data));
  }

  flushStdout();
  const body = blocks.filter(Boolean).join('');
  return body ? `<div class="dn-outputs">${body}</div>` : '';
}

function renderMarkdownCell(cell: NotebookCell): string {
  const html = stripRemoteImages(renderMarkdown(cell.source, { math: 'mathml' }));
  if (!html) return '';
  return `<div class="dn-cell dn-cell-md" id="cell-${escapeHtml(cell.id)}"><div class="dn-markdown">${html}</div></div>`;
}

function renderCodeCell(cell: NotebookCell, index: number, options: Required<Pick<HtmlExportOptions, 'includeCode' | 'includeOutputs'>>): string {
  const code = options.includeCode
    ? `<div class="dn-code"><pre><code>${highlightBlood(cell.source)}</code></pre></div>`
    : '';
  const outputs = options.includeOutputs ? renderOutputs(cell.outputs ?? []) : '';
  const prompt = typeof cell.executionCount === 'number' && cell.executionCount > 0 ? `[${cell.executionCount}]` : '[ ]';
  const duration =
    typeof cell.durationMs === 'number' && cell.durationMs >= 0 ? `${Math.round(cell.durationMs)} ms` : '';
  const header =
    `<div class="dn-cell-gutter"><span class="dn-prompt">${escapeHtml(prompt)}</span>` +
    `<span class="dn-cell-kind">code · ${index + 1}</span>` +
    `${duration ? `<span class="dn-cell-time">${escapeHtml(duration)}</span>` : ''}</div>`;
  return `<section class="dn-cell dn-cell-code" id="cell-${escapeHtml(cell.id)}">${header}${code}${outputs}</section>`;
}

/* ------------------------------------------------------------------ *
 * document
 * ------------------------------------------------------------------ */

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC').replace('Z', ' UTC');
}

function renderFileList(doc: NotebookDoc): string {
  const files = Array.isArray(doc.files) ? doc.files : [];
  if (files.length === 0) return '';
  const items = files
    .map((file) => {
      const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(file.content).length : file.content.length;
      return `<li><code>${escapeHtml(file.name)}</code><span>${bytes.toLocaleString('en-US')} B</span></li>`;
    })
    .join('');
  return `<div class="dn-meta-block"><div class="dn-meta-label">data files</div><ul class="dn-files">${items}</ul></div>`;
}

const REPORT_CSS = `
:root {
  color-scheme: dark;
  --ground: #0a0a0a;
  --surface: #131211;
  --well: #050505;
  --crimson: #dc1f3a;
  --crimson-dim: #b8162e;
  --crimson-bright: #e8324c;
  --ink: #c9c6c0;
  --ink-bright: #f4f2ee;
  --muted: #8a8a8a;
  --muted-2: #686868;
  --rule: #1f1f1f;
  --rule-strong: #343230;
  --mono: "OpenMono Kinky", "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --cond: "OpenMono Cond", "OpenMono Kinky", ui-monospace, monospace;
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  padding: 0;
  background: var(--ground);
  color: var(--ink);
  font-family: var(--mono);
  font-size: 14px;
  line-height: 1.65;
  font-variant-ligatures: contextual common-ligatures;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--crimson); text-decoration: none; border-bottom: 1px solid rgba(220,31,58,.35); }
a:hover { color: var(--crimson-bright); border-bottom-color: var(--crimson-bright); }
code, pre, kbd, samp { font-family: var(--mono); }
.wrap { max-width: 900px; margin: 0 auto; padding: 48px 24px 72px; }

/* ---- header ---- */
.report-header { border-bottom: 1px solid var(--rule-strong); padding-bottom: 22px; margin-bottom: 32px; }
.report-kicker {
  font-family: var(--cond);
  font-size: 10.5px;
  letter-spacing: .22em;
  text-transform: uppercase;
  color: var(--crimson);
  margin: 0 0 12px;
}
.report-title {
  font-family: var(--cond);
  font-size: clamp(26px, 5vw, 40px);
  line-height: 1.1;
  letter-spacing: .01em;
  font-weight: 500;
  color: var(--ink-bright);
  margin: 0 0 10px;
  text-wrap: balance;
}
.report-desc { color: var(--muted); font-size: 13px; max-width: 62ch; margin: 0 0 18px; }
.report-meta { display: flex; flex-wrap: wrap; gap: 6px 22px; font-size: 11px; color: var(--muted-2); }
.report-meta span { display: inline-flex; gap: 6px; align-items: baseline; }
.report-meta b { color: var(--muted); font-weight: 400; text-transform: uppercase; letter-spacing: .1em; font-size: 9.5px; }
.dn-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; padding: 0; list-style: none; }
.dn-tags li {
  font-size: 10px;
  letter-spacing: .08em;
  text-transform: uppercase;
  color: var(--muted);
  border: 1px solid var(--rule-strong);
  padding: 2px 7px;
}
.dn-meta-block { margin-top: 16px; }
.dn-meta-label { font-size: 9.5px; letter-spacing: .16em; text-transform: uppercase; color: var(--muted-2); margin-bottom: 6px; }
.dn-files { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 11px; }
.dn-files li { display: inline-flex; gap: 8px; align-items: baseline; color: var(--muted); }
.dn-files li code { color: var(--ink); }
.dn-files li span { color: var(--muted-2); font-variant-numeric: tabular-nums; }

/* ---- cells ---- */
.dn-cell { margin: 0 0 26px; break-inside: avoid; }
.dn-cell-md { padding: 0 2px; }
.dn-cell-gutter {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 10px;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--muted-2);
  border-bottom: 1px solid var(--rule);
  padding: 0 2px 6px;
  font-variant-numeric: tabular-nums;
}
.dn-prompt { color: var(--crimson); letter-spacing: .04em; }
.dn-cell-time { margin-left: auto; }
.dn-code { background: var(--surface); border: 1px solid var(--rule); border-top: none; overflow-x: auto; }
.dn-code pre { margin: 0; padding: 14px 16px; font-size: 12.5px; line-height: 1.6; tab-size: 4; }
.dn-outputs {
  background: var(--well);
  border: 1px solid var(--rule);
  border-top: none;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-x: auto;
}
.dn-stdout, .dn-stderr, .dn-json {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12.5px;
  line-height: 1.6;
}
.dn-stdout { color: var(--ink); }
.dn-stderr { color: #ff4258; border-left: 2px solid #ff4258; padding-left: 10px; }
.dn-json { color: #e3e1dd; background: #0b0b0b; border: 1px solid var(--rule); padding: 8px 10px; overflow: auto; max-height: 420px; }
.dn-svg, .dn-html { border: 1px solid var(--rule); background: var(--well); padding: 10px; overflow-x: auto; }

/* ---- syntax ---- */
.t-comment { color: #6a6a6a; font-style: italic; }
.t-string { color: #d8b46a; }
.t-number { color: #e3e1dd; }
.t-keyword { color: var(--crimson); }
.t-type { color: #9fb8c8; }
.t-ident { color: var(--ink); }
.t-punct { color: #8a8a8a; }

/* ---- markdown ---- */
.dn-markdown { color: var(--ink); overflow-wrap: break-word; }
.dn-markdown > :first-child { margin-top: 0; }
.dn-markdown > :last-child { margin-bottom: 0; }
.dn-markdown h1, .dn-markdown h2, .dn-markdown h3, .dn-markdown h4 {
  font-family: var(--cond);
  font-weight: 500;
  color: var(--ink-bright);
  line-height: 1.2;
  margin: 28px 0 12px;
  letter-spacing: .01em;
  text-wrap: balance;
}
.dn-markdown h1 { font-size: 26px; padding-bottom: 8px; border-bottom: 1px solid var(--rule-strong); }
.dn-markdown h2 { font-size: 20px; }
.dn-markdown h3 { font-size: 16px; color: var(--crimson); letter-spacing: .04em; text-transform: uppercase; font-size: 12px; }
.dn-markdown h4 { font-size: 13px; color: var(--muted); text-transform: uppercase; letter-spacing: .1em; }
.dn-markdown p { margin: 0 0 12px; }
.dn-markdown strong { color: var(--ink-bright); font-weight: 600; }
.dn-markdown em { color: var(--ink-bright); }
.dn-markdown ul, .dn-markdown ol { margin: 0 0 12px; padding-left: 22px; }
.dn-markdown li { margin: 0 0 4px; }
.dn-markdown li::marker { color: var(--crimson); }
.dn-markdown blockquote {
  margin: 0 0 14px;
  padding: 2px 0 2px 14px;
  border-left: 2px solid var(--crimson);
  color: var(--muted);
}
.dn-markdown code {
  background: var(--surface);
  border: 1px solid var(--rule);
  padding: 1px 5px;
  font-size: 12px;
  color: #e3e1dd;
}
.dn-markdown pre {
  background: var(--surface);
  border: 1px solid var(--rule);
  padding: 12px 14px;
  overflow-x: auto;
  margin: 0 0 14px;
}
.dn-markdown pre code { background: none; border: none; padding: 0; font-size: 12.5px; }
.dn-markdown hr { border: none; border-top: 1px solid var(--rule-strong); margin: 26px 0; }
.dn-markdown table { border-collapse: collapse; width: 100%; margin: 0 0 14px; font-size: 12.5px; }
.dn-markdown th, .dn-markdown td { border: 1px solid var(--rule); padding: 6px 10px; text-align: left; }
.dn-markdown th { background: var(--surface); color: var(--muted); font-weight: 500; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; }
.dn-markdown img { max-width: 100%; height: auto; }
.dn-image-omitted { color: var(--muted-2); font-size: 11px; font-style: italic; }

/* ---- math ---- */
.dn-math-display {
  display: block;
  margin: 18px 0;
  padding: 4px 0;
  overflow-x: auto;
  overflow-y: hidden;
  color: var(--ink-bright);
}
.dn-math-inline { color: var(--ink-bright); }
math { font-size: 1.05em; }
math[display="block"] { display: block; margin: 0 auto; }

/* ---- chart + table figures ---- */
.dn-report-figure { margin: 0; padding: 10px; background: var(--well); border: 1px solid var(--rule); }
.dn-report-figure-title {
  font-family: var(--cond);
  font-size: 11.5px;
  letter-spacing: .06em;
  text-transform: uppercase;
  color: #f2f2f2;
  margin: 0 0 4px;
}
.dn-report-figure-subtitle { font-size: 10px; color: var(--muted-2); font-style: italic; margin: 0 0 4px; }
.dn-report-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  align-items: center;
  margin: 0 0 6px;
  padding: 0;
  list-style: none;
  font-size: 10.5px;
  color: var(--muted);
}
.dn-report-legend li { display: inline-flex; align-items: center; gap: 6px; }
.dn-report-figure-body { overflow-x: auto; }
.dn-report-table { border: 1px solid var(--rule); background: var(--well); overflow: hidden; }
.dn-report-table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
.dn-report-table table { border-collapse: collapse; width: max-content; min-width: 100%; font-size: 12px; font-variant-numeric: tabular-nums; }
.dn-report-table caption {
  caption-side: top;
  text-align: left;
  padding: 8px 12px;
  font-family: var(--cond);
  font-size: 11px;
  letter-spacing: .06em;
  text-transform: uppercase;
  color: var(--muted);
  border-bottom: 1px solid var(--rule);
}
.dn-report-table th {
  padding: 7px 12px;
  text-align: left;
  font-weight: 500;
  font-size: 11px;
  letter-spacing: .04em;
  color: #666;
  border-bottom: 1px solid #262626;
  white-space: nowrap;
  background: var(--well);
}
.dn-report-table td { padding: 5px 12px; border-bottom: 1px solid #151515; white-space: nowrap; color: #c8c8c8; }
.dn-report-table .dn-num { text-align: right; }
.dn-report-table-note { padding: 6px 12px; font-size: 10.5px; color: var(--muted-2); }
.dn-report-table-empty { padding: 10px 12px; font-size: 11px; color: var(--muted-2); }

/* ---- diagnostics ---- */
.dn-diag { border: 1px solid var(--rule); border-left: 2px solid #ff4258; background: var(--surface); padding: 8px 10px; font-size: 12px; }
.dn-diag-warn { border-left-color: #d1bc8c; }
.dn-diag-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
.dn-diag-badge {
  display: inline-block;
  padding: 1px 5px;
  background: #ff4258;
  color: #0a0a0a;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: .06em;
  text-transform: uppercase;
}
.dn-diag-warn .dn-diag-badge { background: #d1bc8c; }
.dn-diag-head code { color: var(--muted); font-size: 11px; }
.dn-diag-loc { color: var(--muted-2); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.dn-diag-msg { margin-top: 5px; color: var(--ink-bright); white-space: pre-wrap; word-break: break-word; }
.dn-diag-raw { margin: 6px 0 0; padding: 0; color: var(--muted); font-size: 11px; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow: auto; }

/* ---- footer ---- */
.report-footer {
  margin-top: 44px;
  padding-top: 18px;
  border-top: 1px solid var(--rule-strong);
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  align-items: baseline;
  font-size: 11px;
  color: var(--muted-2);
}
.report-footer .brand { font-family: var(--cond); letter-spacing: .16em; text-transform: uppercase; color: var(--muted); }
.report-footer .spacer { margin-left: auto; }

/* ---- print to PDF ---- */
@page { margin: 14mm 12mm; }
@media print {
  :root { color-scheme: light; }
  html, body { background: #fff; color: #16130f; }
  .wrap { max-width: none; padding: 0; }
  a { color: #a5122a; border-bottom: none; }
  .report-kicker, .dn-markdown h3 { color: #a5122a; }
  .report-title, .dn-markdown h1, .dn-markdown h2, .dn-markdown h4, .dn-markdown strong, .dn-diag-msg, .dn-math-inline, .dn-math-display {
    color: #0d0b09;
  }
  .report-desc, .dn-markdown, .dn-markdown blockquote, .dn-report-legend { color: #3b3630; }
  .report-meta, .report-meta b, .dn-meta-label, .dn-files li span, .report-footer, .dn-cell-gutter, .dn-report-table-note {
    color: #6b6459;
  }
  .report-header { border-bottom-color: #c9c3b8; }
  .report-footer { border-top-color: #c9c3b8; }
  .dn-code, .dn-markdown pre, .dn-markdown code, .dn-outputs, .dn-json, .dn-report-figure, .dn-report-table {
    background: #fbfaf8;
    border-color: #d8d2c7;
  }
  .dn-code pre, .dn-markdown code { color: #16130f; }
  .dn-stdout { color: #16130f; }
  .dn-stderr { color: #a5122a; border-left-color: #a5122a; }
  .t-comment { color: #7b7367; }
  .t-string { color: #8a5a00; }
  .t-number { color: #16130f; }
  .t-keyword { color: #a5122a; }
  .t-type { color: #2f5d7c; }
  .t-ident { color: #16130f; }
  .t-punct { color: #5c564d; }
  .dn-cell, .dn-report-figure, .dn-report-table, .dn-diag, .dn-code pre { break-inside: avoid; }
  .dn-markdown h1, .dn-markdown h2, .dn-markdown h3 { break-after: avoid; }
  .dn-report-table-scroll, .dn-outputs, .dn-code, .dn-math-display { overflow: visible; }
  .dn-report-table table { width: 100%; }
}
@media (max-width: 520px) {
  .wrap { padding: 28px 14px 48px; }
  .report-title { font-size: 24px; }
  .dn-code pre, .dn-stdout { font-size: 11.5px; }
}
`.trim();

/**
 * A single self-contained `.html` report for a notebook.
 *
 * Safe to write to disk and open directly: no `<script>`, no external
 * resources, and every untrusted byte (code, outputs, HTML output) is escaped or
 * sanitized before it reaches the document.
 */
export function exportToHtmlReport(doc: NotebookDoc, options: HtmlExportOptions = {}): string {
  const meta = doc.metadata ?? { title: 'Untitled', slug: 'untitled', description: '', author: '', bloodVersion: '', createdAt: '' };
  const siteUrl = (options.siteUrl ?? SITE_URL).replace(/\/+$/, '');
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const includeCode = options.includeCode !== false;
  const includeOutputs = options.includeOutputs !== false;
  const cells = Array.isArray(doc.cells) ? doc.cells : [];

  const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : 'Untitled';
  const tags = Array.isArray(meta.tags) ? meta.tags.filter((tag): tag is string => typeof tag === 'string' && tag !== '') : [];

  const body = cells
    .map((cell, index) =>
      cell.type === 'markdown'
        ? renderMarkdownCell(cell)
        : renderCodeCell(cell, index, { includeCode, includeOutputs }),
    )
    .filter(Boolean)
    .join('\n');

  const metaItems: string[] = [];
  if (meta.author) metaItems.push(`<span><b>author</b>${escapeHtml(meta.author)}</span>`);
  if (meta.bloodVersion) metaItems.push(`<span><b>blood</b>${escapeHtml(meta.bloodVersion)}</span>`);
  metaItems.push(`<span><b>cells</b>${cells.length}</span>`);
  if (meta.createdAt) metaItems.push(`<span><b>created</b>${escapeHtml(formatDate(meta.createdAt))}</span>`);
  metaItems.push(`<span><b>exported</b>${escapeHtml(formatDate(generatedAt))}</span>`);

  const tagList =
    tags.length > 0
      ? `<ul class="dn-tags">${tags.map((tag) => `<li>${escapeHtml(tag)}</li>`).join('')}</ul>`
      : '';

  const description = typeof meta.description === 'string' && meta.description.trim()
    ? `<p class="report-desc">${escapeHtml(meta.description.trim())}</p>`
    : '';

  // A stable fingerprint of the source this report was generated from.
  let fingerprint = '';
  try {
    fingerprint = hashNotebookSource(doc);
  } catch {
    fingerprint = '';
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Death Notes — https://deathnotes.dsnoble.com">
<meta name="color-scheme" content="dark light">
<title>${escapeHtml(title)} — Death Notes</title>
<style>
${REPORT_CSS}
</style>
</head>
<body>
<div class="wrap">
<header class="report-header">
<p class="report-kicker">Death Notes · Blood ${escapeHtml(meta.bloodVersion || '0.0.26')} notebook report</p>
<h1 class="report-title">${escapeHtml(title)}</h1>
${description}
<div class="report-meta">${metaItems.join('')}</div>
${tagList}
${renderFileList(doc)}
</header>
<main>
${body}
</main>
<footer class="report-footer">
<span class="brand">Death Notes</span>
<a href="${escapeHtml(siteUrl)}">${escapeHtml(siteUrl.replace(/^https?:\/\//, ''))}</a>
<span class="spacer"></span>
<a href="${BLOOD_URL}">${BLOOD_URL.replace(/^https?:\/\//, '')}</a>
${fingerprint ? `<span title="source fingerprint">#${escapeHtml(fingerprint)}</span>` : ''}
</footer>
</div>
</body>
</html>
`;
}

/**
 * Browser helper: build the report and hand it to the download machinery.
 * Split out so `exportToHtmlReport` stays pure and testable in Node.
 */
export function downloadHtmlReport(doc: NotebookDoc, filename?: string, options: HtmlExportOptions = {}): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    throw new Error('downloadHtmlReport requires a browser environment');
  }
  const html = exportToHtmlReport(doc, options);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename ?? `${doc.metadata?.slug || 'notebook'}.html`;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser a tick to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
