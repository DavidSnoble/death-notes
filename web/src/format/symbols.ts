/**
 * Blood 0.0.26 symbol outline.
 *
 * One scanner feeds both consumers: the Sidebar Symbol Outline (jump to a
 * declaration) and CodeMirror autocomplete (notebook-local names). It is
 * deliberately a lexer, not a parser — it never throws, and a malformed cell
 * simply yields fewer symbols.
 *
 * Correctness rules that matter for Blood notebooks:
 *
 *  - Only *depth-0* declarations count. A `fn` nested inside an `impl` block, a
 *    `provide { }` block, or a local closure is not a notebook-visible symbol.
 *  - `//` comments and `"..."` string literals (with `\\` escapes) are skipped,
 *    so `// fn ghost()` and `"fn ghost()"` never produce a symbol.
 *  - `let` is included because Blood 0.0.26 has no module-scope `let`: a `let`
 *    at column 0 of a cell is a top-level binding of the stitched `main`, and it
 *    is exactly what the user wants to see and complete.
 *  - A user-declared `fn main` is reported (kind `fn`) so the outline shows the
 *    truth; the kernel rejects it as a cell-local error.
 */

import type { NotebookCell } from '../types';

export type NotebookSymbolKind =
  | 'fn'
  | 'struct'
  | 'enum'
  | 'service'
  | 'layer'
  | 'const'
  | 'let'
  | 'type';

export interface NotebookSymbol {
  name: string;
  kind: NotebookSymbolKind;
  cellId: string;
  /** Zero-based position of the cell in `NotebookDoc.cells`. */
  cellIndex: number;
  /** One-based line within the cell. */
  line: number;
  /** Collapsed declaration head, e.g. `fn manhattan(p: Point) -> f64`. */
  signature: string;
  /** Alias of `signature`, so existing outline/completion code compiles as-is. */
  detail: string;
}

const KIND_SET = new Set<NotebookSymbolKind>([
  'fn',
  'struct',
  'enum',
  'service',
  'layer',
  'const',
  'let',
  'type',
]);

/** `pub`, `priv`, `linear`, `export`, `pub(crate)`, attributes are skipped. */
const MODIFIER_RE = /^(?:pub|priv|linear|export)(?:\s*\([^)]*\))?\s+/;
const DECL_RE = /^(fn|struct|enum|service|layer|const|let|type)\s+([A-Za-z_][A-Za-z0-9_]*)/;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface StripResult {
  code: string;
  /** True when the line opened a block comment that is still open at EOL. */
  inBlockComment: boolean;
}

/**
 * Remove `//` comments, string/char literals and block comments from one line,
 * preserving character positions so the caller can test indentation.
 */
function stripLine(line: string, startInBlockComment: boolean): StripResult {
  let inBlock = startInBlockComment;
  let out = '';
  let index = 0;

  while (index < line.length) {
    const ch = line[index];
    const next = line[index + 1];

    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false;
        index += 2;
        out += '  ';
        continue;
      }
      out += ' ';
      index += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      // Line comment: drop the rest, keep the width for indentation math.
      out += ' '.repeat(line.length - index);
      index = line.length;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlock = true;
      index += 2;
      out += '  ';
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      index += 1;
      out += ' ';
      while (index < line.length) {
        const inner = line[index];
        if (inner === '\\') {
          out += '  ';
          index += 2;
          continue;
        }
        if (inner === quote) {
          out += ' ';
          index += 1;
          break;
        }
        out += ' ';
        index += 1;
      }
      continue;
    }

    out += ch;
    index += 1;
  }

  return { code: out, inBlockComment: inBlock };
}

function leadingSpaces(text: string): number {
  const match = /^[ \t]*/.exec(text);
  if (!match) return 0;
  let width = 0;
  for (const ch of match[0]) width += ch === '\t' ? 4 : 1;
  return width;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Build a human signature: the declaration line up to (not including) the
 * opening brace, plus a bounded look-ahead when the parameter list wraps.
 */
function buildSignature(
  lines: string[],
  index: number,
  kind: NotebookSymbolKind,
  name: string,
  maxExtraLines = 4,
): string {
  const first = lines[index] ?? '';
  let head = collapse(first);
  // Attributes prefixing the declaration line are not part of the signature.
  while (head.startsWith('@')) {
    const close = head.indexOf(')');
    if (close === -1) {
      head = '';
      break;
    }
    head = head.slice(close + 1).trim();
  }
  const opensBody = /\{\s*$/.test(head);
  if (!opensBody && !/[;=]\s*$/.test(head)) {
    for (let extra = 1; extra <= maxExtraLines; extra += 1) {
      const line = lines[index + extra];
      if (line === undefined) break;
      const trimmed = collapse(line);
      if (trimmed === '') break;
      head = collapse(`${head} ${trimmed}`);
      if (/\{\s*$/.test(trimmed)) break;
      if (head.length > 180) break;
    }
  }
  // Drop the body brace and anything after it.
  const brace = head.indexOf('{');
  if (brace !== -1) head = head.slice(0, brace);
  head = head.replace(/[,;=]\s*$/, '').trim();
  if (head.length > 200) head = `${head.slice(0, 197)}…`;
  if (head.startsWith(kind) || MODIFIER_RE.test(head)) return head;
  return `${kind} ${name}`;
}

/**
 * Extract the declarations of a single cell. Markdown cells yield nothing.
 */
export function extractCellSymbols(cell: NotebookCell, cellIndex: number): NotebookSymbol[] {
  if (!cell || cell.type !== 'code') return [];
  const source = typeof cell.source === 'string' ? cell.source : '';
  if (source === '') return [];

  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const symbols: NotebookSymbol[] = [];
  const seen = new Set<string>();
  let depth = 0;
  let inBlockComment = false;

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const stripped = stripLine(raw, inBlockComment);
    inBlockComment = stripped.inBlockComment;
    const code = stripped.code;

    // A declaration is only a symbol at depth 0, on an unindented line.
    if (depth === 0 && leadingSpaces(code) === 0) {
      let head = code.trim();
      // Attributes sit on their own line (`@derive(...)`) or prefix the decl.
      while (head.startsWith('@')) {
        const close = head.indexOf(')');
        if (close === -1) {
          head = '';
          break;
        }
        head = head.slice(close + 1).trim();
      }
      if (head !== '') {
        let rest = head;
        // Strip any number of visibility modifiers (`pub linear fn`, etc.).
        for (let guard = 0; guard < 4; guard += 1) {
          const mod = MODIFIER_RE.exec(rest);
          if (!mod) break;
          rest = rest.slice(mod[0].length);
        }
        const decl = DECL_RE.exec(rest);
        if (decl) {
          const kind = decl[1] as NotebookSymbolKind;
          const name = decl[2];
          if (KIND_SET.has(kind) && NAME_RE.test(name)) {
            const key = `${kind}:${name}`;
            if (!seen.has(key)) {
              seen.add(key);
              const signature = buildSignature(lines, index, kind, name);
              symbols.push({
                name,
                kind,
                cellId: cell.id,
                cellIndex,
                line: index + 1,
                signature,
                detail: signature,
              });
            }
          }
        }
      }
    }

    // Track brace depth from the comment/string-stripped text only.
    for (let i = 0; i < code.length; i += 1) {
      const ch = code[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth = Math.max(0, depth - 1);
    }
  }

  return symbols;
}

/**
 * Every declaration across the notebook, in cell order then source order.
 * Duplicate names in later cells are kept: the outline should show every
 * definition the user actually wrote.
 */
export function extractNotebookSymbols(cells: NotebookCell[]): NotebookSymbol[] {
  if (!Array.isArray(cells)) return [];
  const out: NotebookSymbol[] = [];
  for (let index = 0; index < cells.length; index += 1) {
    out.push(...extractCellSymbols(cells[index], index));
  }
  return out;
}

/**
 * Last definition wins, which is what a stitched program does. Used by
 * autocomplete so a shadowed name completes to the definition that will
 * actually be compiled.
 */
export function notebookSymbolMap(cells: NotebookCell[]): Map<string, NotebookSymbol> {
  const map = new Map<string, NotebookSymbol>();
  for (const symbol of extractNotebookSymbols(cells)) map.set(symbol.name, symbol);
  return map;
}
