/**
 * Death Notes notebook format — `.dnb.json` parse / serialize / `.blood` export.
 *
 * Canonical document: schemaVersion 1, kind "deathnote".
 * Serialization is deliberately git-friendly: 2-space indent, `\n` newlines,
 * trailing newline at EOF, `source` as a single string (never Jupyter's string[]),
 * default runtime fields omitted in `source` mode.
 */

import type {
  CellOutput,
  CellStatus,
  CellType,
  NotebookCell,
  NotebookDoc,
  NotebookFile,
  NotebookMetadata,
} from '../types';

export const NOTEBOOK_SCHEMA_VERSION = 1 as const;
export const NOTEBOOK_KIND = 'deathnote' as const;
export const DEFAULT_BLOOD_VERSION = '0.0.26';
export const DEFAULT_AUTHOR = 'Death Notes';

/** `c_` + 8..16 lowercase alphanumerics. Generated ids are always 8 hex chars. */
export const CELL_ID_PATTERN = /^c_[a-z0-9]{8,16}$/;
/** Curated notebook slug. Also the path-traversal guard for `/api/notebooks/:slug`. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Attached data file name. Deliberately narrow: the kernel mounts these at
 * `/work/data/<name>`, so `..`, `/`, `\`, NUL, spaces and hidden-file prefixes
 * are all rejected before anything touches the filesystem.
 */
export const DATA_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
/** Kernel-side cap; mirrored here so the UI can refuse before a round trip. */
export const MAX_DATA_FILES = 10;
/** Total UTF-8 byte budget across every attached file. */
export const MAX_DATA_FILE_BYTES = 2 * 1024 * 1024;
/** Per-file body cap, so one pathological file cannot eat the whole budget. */
export const MAX_DATA_FILE_CHARS = 1_000_000;

export type NotebookFormatErrorReason =
  | 'invalid_json'
  | 'unsupported_schema'
  | 'invalid_document'
  | 'invalid_cell';

export class NotebookFormatError extends Error {
  readonly reason: NotebookFormatErrorReason;
  readonly detail?: string;

  constructor(reason: NotebookFormatErrorReason, message: string, detail?: string) {
    super(message);
    this.name = 'NotebookFormatError';
    this.reason = reason;
    this.detail = detail;
  }
}

const CELL_TYPES: readonly CellType[] = ['code', 'markdown'];
const CELL_STATUSES: readonly CellStatus[] = ['idle', 'queued', 'running', 'ok', 'error', 'cancelled'];
const OUTPUT_TYPES = ['stream', 'stderr', 'diagnostic', 'display', 'error'] as const;

const ID_ALPHABET = '0123456789abcdef';

/* ------------------------------------------------------------------ *
 * small utilities
 * ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function randomChars(count: number): string {
  const out: string[] = [];
  const cryptoObj = typeof globalThis !== 'undefined' ? (globalThis.crypto as Crypto | undefined) : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint8Array(count);
    cryptoObj.getRandomValues(buf);
    for (let i = 0; i < count; i += 1) out.push(ID_ALPHABET[buf[i] % ID_ALPHABET.length]);
    return out.join('');
  }
  for (let i = 0; i < count; i += 1) {
    out.push(ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)]);
  }
  return out.join('');
}

/** Stable, collision-resistant-enough cell id: `c_` + 8 hex chars. */
export function createCellId(): string {
  return `c_${randomChars(8)}`;
}

export function isCellId(value: unknown): boolean {
  return typeof value === 'string' && CELL_ID_PATTERN.test(value);
}

/** FNV-1a 64-bit, rendered as 16 lowercase hex chars. Fast and deterministic. */
function fnv1a64(input: string): string {
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Deterministic id derived from a cell's position + content, used when an
 * imported document is missing ids. Re-parsing the same bytes yields the same
 * ids, so dirty-detection and localStorage keys stay stable.
 */
function derivedCellId(index: number, type: CellType, source: string): string {
  return `c_${fnv1a64(`${index}\u0000${type}\u0000${source}`).slice(0, 8)}`;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return SLUG_PATTERN.test(slug) ? slug : 'untitled';
}

function nowIso(): string {
  return new Date().toISOString();
}

/* ------------------------------------------------------------------ *
 * normalization
 * ------------------------------------------------------------------ */

/**
 * Jupyter writes `source` as `string[]` where every line keeps its trailing
 * newline. Foreign files may write `["a", "b"]` with no newlines at all, so
 * pick the join that reproduces the original text.
 */
function coerceSource(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const parts = raw.filter((part): part is string => typeof part === 'string');
    if (parts.length === 0) return '';
    const newlineTerminated = parts.slice(0, -1).every((part) => part.endsWith('\n'));
    return newlineTerminated ? parts.join('') : parts.join('\n');
  }
  return '';
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const tag = entry.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

function normalizeStatus(raw: unknown): CellStatus {
  return typeof raw === 'string' && (CELL_STATUSES as readonly string[]).includes(raw)
    ? (raw as CellStatus)
    : 'idle';
}

/* ------------------------------------------------------------------ *
 * attached data files
 * ------------------------------------------------------------------ */

/** True for a name the kernel will accept at `/work/data/<name>`. */
export function isDataFileName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  if (name.length === 0 || name.length > 128) return false;
  if (name === '.' || name === '..') return false;
  if (name.startsWith('.')) return false;
  return DATA_FILE_NAME_PATTERN.test(name);
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  // Legacy environments without TextEncoder: UTF-8 length by code point.
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Normalize an untrusted `files` array: drop entries with unsafe names or
 * non-string content, de-duplicate by name (last write wins), cap the count and
 * the total byte budget. Order is preserved so serialization stays stable.
 */
export function normalizeNotebookFiles(raw: unknown): NotebookFile[] {
  if (!Array.isArray(raw)) return [];
  const byName = new Map<string, string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const name = entry.name;
    if (!isDataFileName(name)) continue;
    const content = entry.content;
    if (typeof content !== 'string') continue;
    byName.set(name as string, content.length > MAX_DATA_FILE_CHARS ? content.slice(0, MAX_DATA_FILE_CHARS) : content);
  }

  const files: NotebookFile[] = [];
  let budget = MAX_DATA_FILE_BYTES;
  for (const [name, content] of byName) {
    if (files.length >= MAX_DATA_FILES) break;
    const bytes = utf8ByteLength(content);
    if (bytes > budget) continue;
    budget -= bytes;
    files.push({ name, content });
  }
  return files;
}

function normalizeOutput(raw: unknown): CellOutput | null {
  if (!isRecord(raw)) return null;
  const outputType = typeof raw.outputType === 'string' ? raw.outputType : '';
  if (!(OUTPUT_TYPES as readonly string[]).includes(outputType)) return null;
  const data = isRecord(raw.data) ? (raw.data as CellOutput['data']) : { 'text/plain': '' };
  return { outputType: outputType as CellOutput['outputType'], data };
}

function normalizeCell(raw: unknown, index: number, usedIds: Set<string>): NotebookCell | null {
  if (!isRecord(raw)) return null;
  const type: CellType = (CELL_TYPES as readonly string[]).includes(raw.type as string)
    ? (raw.type as CellType)
    : 'code';
  const source = coerceSource(raw.source);

  let id = typeof raw.id === 'string' && CELL_ID_PATTERN.test(raw.id) ? raw.id : '';
  if (!id) id = derivedCellId(index, type, source);
  if (usedIds.has(id)) id = createCellId();
  while (usedIds.has(id)) id = createCellId();
  usedIds.add(id);

  const cell: NotebookCell = { id, type, source };

  if (type === 'code') {
    const outputs = Array.isArray(raw.outputs)
      ? raw.outputs.map(normalizeOutput).filter((out): out is CellOutput => out !== null)
      : [];
    if (outputs.length > 0) cell.outputs = outputs;
    // Jupyter prompt numbers are 1-based and `null` means "never run", so a
    // foreign `0` normalizes to absent rather than round-tripping into a
    // document the normative schema rejects (`executionCount` minimum: 1).
    const executionCount = asNumberOrNull(raw.executionCount);
    if (executionCount !== null && executionCount > 0) cell.executionCount = Math.trunc(executionCount);
    const durationMs = asNumberOrNull(raw.durationMs);
    if (durationMs !== null) cell.durationMs = Math.max(0, Math.round(durationMs));
    const status = normalizeStatus(raw.status);
    if (status !== 'idle') cell.status = status;
  }

  return cell;
}

const METADATA_KEYS = new Set([
  'title',
  'slug',
  'description',
  'author',
  'tags',
  'bloodVersion',
  'createdAt',
  'updatedAt',
  'extra',
]);

const TOP_LEVEL_KEYS = new Set(['schemaVersion', 'kind', 'metadata', 'cells', 'files']);

function normalizeMetadata(
  raw: Record<string, unknown>,
  topLevelExtras: Record<string, unknown>,
): NotebookMetadata {
  const title = asString(raw.title).trim() || 'Untitled';
  const slugRaw = asString(raw.slug).trim();
  const slug = SLUG_PATTERN.test(slugRaw) ? slugRaw : slugifyTitle(title);

  const metadata: NotebookMetadata = {
    title,
    slug,
    description: asString(raw.description),
    author: asString(raw.author),
    bloodVersion: asString(raw.bloodVersion, DEFAULT_BLOOD_VERSION) || DEFAULT_BLOOD_VERSION,
    createdAt: asString(raw.createdAt) || nowIso(),
  };

  const tags = normalizeTags(raw.tags);
  if (tags.length > 0) metadata.tags = tags;

  const updatedAt = asString(raw.updatedAt).trim();
  if (updatedAt) metadata.updatedAt = updatedAt;

  // Forward compatibility: keep unknown metadata keys and unknown top-level keys.
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!METADATA_KEYS.has(key)) extras[key] = value;
  }
  for (const [key, value] of Object.entries(topLevelExtras)) {
    if (!TOP_LEVEL_KEYS.has(key)) extras[key] = value;
  }
  if (Object.keys(extras).length > 0) metadata.extra = extras;

  return metadata;
}

/* ------------------------------------------------------------------ *
 * parse
 * ------------------------------------------------------------------ */

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new NotebookFormatError('invalid_json', 'This file is not valid JSON.', detail);
  }
}

/**
 * Parse + normalize a `.dnb.json` document (or any foreign notebook JSON).
 *
 * Throws `NotebookFormatError` with a message that is safe to show the user.
 */
export function parseNotebook(raw: string | unknown): NotebookDoc {
  const value = typeof raw === 'string' ? parseJson(raw) : raw;

  if (!isRecord(value)) {
    throw new NotebookFormatError('invalid_document', 'This file is not a Death Notes notebook.');
  }

  const schemaVersion = value.schemaVersion;
  if (typeof schemaVersion === 'number' && schemaVersion > NOTEBOOK_SCHEMA_VERSION) {
    throw new NotebookFormatError(
      'unsupported_schema',
      `This notebook uses schemaVersion ${schemaVersion}, but this build of Death Notes only understands schemaVersion ${NOTEBOOK_SCHEMA_VERSION}. Update Death Notes to open it.`,
      `schemaVersion=${schemaVersion}`,
    );
  }
  if (schemaVersion !== NOTEBOOK_SCHEMA_VERSION) {
    throw new NotebookFormatError(
      'invalid_document',
      `Not a Death Notes notebook: expected "schemaVersion": ${NOTEBOOK_SCHEMA_VERSION}.`,
      `schemaVersion=${String(schemaVersion)}`,
    );
  }

  if (value.kind !== NOTEBOOK_KIND) {
    throw new NotebookFormatError(
      'invalid_document',
      'Not a Death Notes notebook: expected "kind": "deathnote".',
      `kind=${String(value.kind)}`,
    );
  }

  const rawMetadata = isRecord(value.metadata) ? value.metadata : {};
  const metadata = normalizeMetadata(rawMetadata, value);

  if (!Array.isArray(value.cells)) {
    throw new NotebookFormatError('invalid_document', 'Notebook is missing a "cells" array.');
  }

  const usedIds = new Set<string>();
  const cells: NotebookCell[] = [];
  for (let index = 0; index < value.cells.length; index += 1) {
    const cell = normalizeCell(value.cells[index], index, usedIds);
    if (cell) cells.push(cell);
  }

  const doc: NotebookDoc = {
    schemaVersion: NOTEBOOK_SCHEMA_VERSION,
    kind: NOTEBOOK_KIND,
    metadata,
    cells,
  };
  const files = normalizeNotebookFiles(value.files);
  if (files.length > 0) doc.files = files;
  return doc;
}

/* ------------------------------------------------------------------ *
 * serialize
 * ------------------------------------------------------------------ */

export type SerializeMode = 'source' | 'session';

function serializeCell(cell: NotebookCell, mode: SerializeMode): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: cell.id,
    type: cell.type,
    source: cell.source,
  };
  if (mode === 'session') {
    const outputs = cell.outputs ?? [];
    if (outputs.length > 0) out.outputs = outputs;
    const executionCount = cell.executionCount ?? null;
    if (executionCount !== null) out.executionCount = executionCount;
    const durationMs = cell.durationMs ?? null;
    if (durationMs !== null) out.durationMs = durationMs;
    const status = cell.status ?? 'idle';
    if (status !== 'idle') out.status = status;
  }
  return out;
}

function serializeMetadata(metadata: NotebookMetadata): Record<string, unknown> {
  const out: Record<string, unknown> = {
    title: metadata.title,
    slug: metadata.slug,
    description: metadata.description,
    author: metadata.author,
  };
  if (metadata.tags && metadata.tags.length > 0) out.tags = [...metadata.tags];
  out.bloodVersion = metadata.bloodVersion;
  out.createdAt = metadata.createdAt;
  if (metadata.updatedAt) out.updatedAt = metadata.updatedAt;
  if (metadata.extra && Object.keys(metadata.extra).length > 0) out.extra = metadata.extra;
  return out;
}

/**
 * Canonical JSON text. `source` mode is what git sees and what share links
 * carry; `session` mode is what localStorage keeps.
 *
 * Attached `files` are source, not runtime state, so they serialize in both
 * modes; an empty or absent list is omitted entirely.
 */
export function serializeNotebook(doc: NotebookDoc, mode: SerializeMode = 'source'): string {
  const files = normalizeNotebookFiles(doc.files);
  const payload: Record<string, unknown> = {
    schemaVersion: NOTEBOOK_SCHEMA_VERSION,
    kind: NOTEBOOK_KIND,
    metadata: serializeMetadata(doc.metadata),
  };
  if (files.length > 0) payload.files = files;
  payload.cells = doc.cells.map((cell) => serializeCell(cell, mode));
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/* ------------------------------------------------------------------ *
 * .blood program export
 * ------------------------------------------------------------------ */

const HOISTABLE_KEYWORDS = new Set([
  'fn',
  'struct',
  'enum',
  'const',
  'type',
  'trait',
  'impl',
  'service',
  'layer',
  'bundle',
]);

const ITEM_START = /^\s*(?:(?:pub|priv|linear|export)\s+)*([A-Za-z_][A-Za-z0-9_]*)/;

function itemKeyword(line: string): string | null {
  const match = ITEM_START.exec(line);
  if (!match) return null;
  return HOISTABLE_KEYWORDS.has(match[1]) ? match[1] : null;
}

/** Brace depth after `line`, ignoring string literals and `//` comments. */
function scanBraces(line: string, depth: number): number {
  let current = depth;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') break;
    if (ch === '{') current += 1;
    else if (ch === '}') current -= 1;
  }
  return current;
}

const USER_MAIN = /(?:^|\n)\s*(?:pub\s+)?fn\s+main\s*\(/;

function isBlank(line: string): boolean {
  return line.trim() === '';
}

function trimBlankEdges(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start])) start += 1;
  while (end > start && isBlank(lines[end - 1])) end -= 1;
  return lines.slice(start, end);
}

interface CellSplit {
  items: string[];
  statements: string[];
  declaredMain: boolean;
}

/**
 * Split a code cell into module-scope items (hoisted to `namespace notebook`)
 * and executable statements (stitched into the synthesized `main`).
 */
function splitCodeCell(source: string): CellSplit {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const items: string[] = [];
  const statements: string[] = [];
  let pending: string[] = [];
  let declaredMain = false;
  let index = 0;

  const flushPendingToStatements = () => {
    if (pending.length > 0) {
      statements.push(...pending);
      pending = [];
    }
  };

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (trimmed === '') {
      flushPendingToStatements();
      statements.push('');
      index += 1;
      continue;
    }

    if (trimmed.startsWith('@') || trimmed.startsWith('///')) {
      pending.push(line);
      index += 1;
      continue;
    }

    if (trimmed.startsWith('//')) {
      flushPendingToStatements();
      statements.push(line);
      index += 1;
      continue;
    }

    if (itemKeyword(line)) {
      const start = index;
      let depth = 0;
      let end = start;
      for (; end < lines.length; end += 1) {
        depth = scanBraces(lines[end], depth);
        if (depth <= 0) break;
      }
      if (end >= lines.length) end = lines.length - 1;
      const block = lines.slice(start, end + 1).join('\n');
      if (USER_MAIN.test(block)) {
        declaredMain = true;
        items.push(`// warning: cell declared its own fn main; the kernel synthesizes notebook.main instead.`);
        items.push(`// ${block.split('\n').join('\n// ')}`);
      } else {
        items.push([...pending, block].join('\n'));
      }
      pending = [];
      index = end + 1;
      continue;
    }

    if (USER_MAIN.test(trimmed)) declaredMain = true;
    flushPendingToStatements();
    statements.push(line);
    index += 1;
  }

  flushPendingToStatements();
  return { items, statements, declaredMain };
}

function markdownAsComments(source: string): string[] {
  const body = source.replace(/\r\n?/g, '\n');
  return body.split('\n').map((line) => (line.trim() === '' ? '//' : `// ${line}`));
}

/**
 * Standalone `.blood` program export.
 *
 * Mirrors the kernel's cumulative stitch closely enough that `blood run` on the
 * exported file behaves like Run All: declarations hoisted into
 * `namespace notebook`, statements stitched into `pub fn main`.
 */
export function exportToBlood(doc: NotebookDoc): string {
  const meta = doc.metadata;
  const header: string[] = [
    '// Death Notes export',
    `// title: ${meta.title}`,
    `// slug: ${meta.slug}`,
    `// schemaVersion: ${NOTEBOOK_SCHEMA_VERSION}`,
    `// bloodVersion: ${meta.bloodVersion}`,
  ];
  if (meta.author) header.push(`// author: ${meta.author}`);
  if (meta.tags && meta.tags.length > 0) header.push(`// tags: ${meta.tags.join(', ')}`);
  header.push(`// generated: ${meta.updatedAt ?? meta.createdAt}`);
  header.push('//');
  header.push('// Cell markers (// --- cell <id> ---) show which notebook cell each block came from.');
  header.push('// Declarations live at module scope; executable statements run inside main.');

  const sections: string[] = [];
  const mainBlocks: string[] = [];
  let warnings = 0;

  for (const cell of doc.cells) {
    if (cell.type === 'markdown') {
      const body = trimBlankEdges(markdownAsComments(cell.source));
      if (body.length > 0) {
        sections.push([`// --- cell ${cell.id} (markdown) ---`, ...body].join('\n'));
      }
      continue;
    }

    const split = splitCodeCell(cell.source);
    if (split.declaredMain) warnings += 1;

    if (split.items.length > 0) {
      sections.push([`// --- cell ${cell.id} ---`, ...split.items].join('\n'));
    }

    const statements = trimBlankEdges(split.statements);
    if (statements.length > 0) {
      mainBlocks.push(
        [`    // --- cell ${cell.id} ---`, ...statements.map((line) => (isBlank(line) ? '' : `    ${line}`))]
          .join('\n')
          .replace(/\n+$/, ''),
      );
    }
  }

  if (warnings > 0) {
    header.push(`// warning: ${warnings} cell(s) declared fn main; that declaration was commented out.`);
  }

  const parts: string[] = [];
  parts.push(header.join('\n'));
  parts.push('');
  parts.push('namespace notebook');
  parts.push('');

  for (const section of sections) {
    parts.push(section);
    parts.push('');
  }

  parts.push('pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError } {');
  if (mainBlocks.length === 0) {
    parts.push('    // no executable statements');
  } else {
    parts.push(mainBlocks.join('\n\n'));
  }
  parts.push('    0');
  parts.push('}');

  return `${parts.join('\n')}\n`;
}

/* ------------------------------------------------------------------ *
 * constructors + hashing
 * ------------------------------------------------------------------ */

export function createBlankNotebook(bloodVersion: string = DEFAULT_BLOOD_VERSION): NotebookDoc {
  const createdAt = nowIso();
  return {
    schemaVersion: NOTEBOOK_SCHEMA_VERSION,
    kind: NOTEBOOK_KIND,
    metadata: {
      title: 'Untitled',
      slug: 'untitled',
      description: '',
      author: '',
      tags: [],
      bloodVersion: bloodVersion || DEFAULT_BLOOD_VERSION,
      createdAt,
    },
    cells: [
      { id: createCellId(), type: 'markdown', source: '# Untitled\n' },
      { id: createCellId(), type: 'code', source: '' },
    ],
  };
}

/**
 * Fast deterministic hash of the *source* of a notebook (metadata title/slug +
 * every cell id/type/source + every attached data file). Used for "edited
 * locally" detection against the curated original, for cheap dirty checks, and
 * as the browser WASI runner's compiled-`.wasm` cache key.
 */
export function hashNotebookSource(doc: NotebookDoc): string {
  const chunks: string[] = [
    `v${NOTEBOOK_SCHEMA_VERSION}`,
    doc.metadata.title,
    doc.metadata.slug,
  ];
  for (const cell of doc.cells) {
    chunks.push(`${cell.id}\u0000${cell.type}\u0000${cell.source}`);
  }
  for (const file of normalizeNotebookFiles(doc.files)) {
    chunks.push(`file\u0000${file.name}\u0000${file.content}`);
  }
  return fnv1a64(chunks.join('\u0001'));
}

/**
 * Hash of just the compiled program's inputs — cell order, types, sources and
 * attached files, with no metadata. This is the cache key for compiled
 * `wasm32-wasip1` bytes: renaming a notebook must not invalidate its `.wasm`,
 * and editing any cell (or any data file) must.
 */
export function hashNotebookProgram(
  cells: ReadonlyArray<{ id: string; type: CellType; source: string }>,
  files?: ReadonlyArray<NotebookFile> | null,
): string {
  const chunks: string[] = [`v${NOTEBOOK_SCHEMA_VERSION}`, 'program'];
  for (const cell of cells) {
    chunks.push(`${cell.id}\u0000${cell.type}\u0000${cell.source}`);
  }
  for (const file of normalizeNotebookFiles(files)) {
    chunks.push(`file\u0000${file.name}\u0000${file.content}`);
  }
  return fnv1a64(chunks.join('\u0001'));
}
