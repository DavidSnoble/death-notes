/**
 * Blood 0.0.26 completions + hover docs for Death Notes cells.
 */

import {
  autocompletion,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { hoverTooltip, type EditorView, type Tooltip } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import type { NotebookSymbol } from '../format/symbols';

export interface BloodDocEntry {
  label: string;
  detail: string;
  info: string;
  type: string;
}

const KEYWORDS: BloodDocEntry[] = [
  { label: 'fn', detail: 'keyword', info: 'Declare a function.', type: 'keyword' },
  { label: 'struct', detail: 'keyword', info: 'Declare a struct type.', type: 'keyword' },
  { label: 'enum', detail: 'keyword', info: 'Declare an enum type.', type: 'keyword' },
  { label: 'service', detail: 'keyword', info: 'Declare a typed service.', type: 'keyword' },
  { label: 'layer', detail: 'keyword', info: 'Implement a service as a layer.', type: 'keyword' },
  { label: 'provide', detail: 'keyword', info: 'Swap a service implementation for a block.', type: 'keyword' },
  { label: 'needs', detail: 'keyword', info: 'Declare required services.', type: 'keyword' },
  { label: 'fails', detail: 'keyword', info: 'Declare failure types.', type: 'keyword' },
  { label: 'let', detail: 'keyword', info: 'Bind a value. Blood 0.0.26 `let` is mutable until borrowed.', type: 'keyword' },
  { label: 'const', detail: 'keyword', info: 'Declare a constant.', type: 'keyword' },
  { label: 'pub', detail: 'keyword', info: 'Public visibility.', type: 'keyword' },
  { label: 'priv', detail: 'keyword', info: 'Private visibility.', type: 'keyword' },
  { label: 'match', detail: 'keyword', info: 'Match a value against patterns.', type: 'keyword' },
  { label: 'if', detail: 'keyword', info: 'Conditional expression.', type: 'keyword' },
  { label: 'else', detail: 'keyword', info: 'Else branch.', type: 'keyword' },
  { label: 'for', detail: 'keyword', info: 'Iterate a range or collection.', type: 'keyword' },
  { label: 'while', detail: 'keyword', info: 'Loop while a condition holds.', type: 'keyword' },
  { label: 'loop', detail: 'keyword', info: 'Infinite loop.', type: 'keyword' },
  { label: 'return', detail: 'keyword', info: 'Return from a function.', type: 'keyword' },
  { label: 'in', detail: 'keyword', info: 'Range / iterator binder.', type: 'keyword' },
  { label: 'true', detail: 'bool', info: 'Boolean true.', type: 'constant' },
  { label: 'false', detail: 'bool', info: 'Boolean false.', type: 'constant' },
  { label: 'try', detail: 'keyword', info: 'Try a failing expression.', type: 'keyword' },
  { label: 'catch', detail: 'keyword', info: 'Catch a failure.', type: 'keyword' },
];

const SNIPPETS: Completion[] = [
  snippetCompletion('fn ${name}(${args}) {\n  ${}\n}', {
    label: 'fn',
    detail: 'snippet · function',
    type: 'keyword',
    info: 'Function declaration.',
  }),
  snippetCompletion('pub struct ${Name} {\n  ${field}: ${Type},\n}', {
    label: 'pub struct',
    detail: 'snippet · struct',
    type: 'keyword',
    info: 'Public struct.',
  }),
  snippetCompletion('pub enum ${Name} {\n  ${Variant},\n}', {
    label: 'pub enum',
    detail: 'snippet · enum',
    type: 'keyword',
    info: 'Public enum.',
  }),
  snippetCompletion('service ${Name} {\n  fn ${op}(${args}) -> ${Type}\n}', {
    label: 'service',
    detail: 'snippet · service',
    type: 'keyword',
    info: 'Typed service.',
  }),
  snippetCompletion('layer ${Service}.${Impl}: ${Service} {\n  fn ${op}(${args}) -> ${Type} {\n    ${}\n  }\n}', {
    label: 'layer',
    detail: 'snippet · layer',
    type: 'keyword',
    info: 'Service layer.',
  }),
  snippetCompletion('provide { ${Service}.${Impl} } {\n  ${}\n}', {
    label: 'provide',
    detail: 'snippet · provide { ... } { ... }',
    type: 'keyword',
    info: 'Provide a service implementation for a block.',
  }),
  snippetCompletion('for ${i} in 0..${n} {\n  ${}\n}', {
    label: 'for i in 0..n',
    detail: 'snippet · range loop',
    type: 'keyword',
    info: 'Iterate a half-open range.',
  }),
  snippetCompletion('match ${value} {\n  ${pattern} => ${},\n}', {
    label: 'match',
    detail: 'snippet · match',
    type: 'keyword',
    info: 'Match expression.',
  }),
];

const STDLIB: BloodDocEntry[] = [
  {
    label: 'std.sys.Stdio.write_out',
    detail: 'fn write_out(bytes: [u8]) fails { std.sys.IoError }',
    info: 'Write bytes to stdout. Needs { std.sys.Stdio }.',
    type: 'function',
  },
  { label: 'std.f64.sqrt', detail: 'fn sqrt(x: f64) -> f64', info: 'Square root.', type: 'function' },
  { label: 'std.f64.PI', detail: 'const PI: f64', info: 'π ≈ 3.141592653589793.', type: 'constant' },
  { label: 'std.f64.round', detail: 'fn round(x: f64) -> f64', info: 'Round to nearest integer, ties away from zero.', type: 'function' },
  { label: 'std.f64.abs', detail: 'fn abs(x: f64) -> f64', info: 'Absolute value.', type: 'function' },
  { label: 'std.f64.sin', detail: 'fn sin(x: f64) -> f64', info: 'Sine of radians.', type: 'function' },
  { label: 'std.f64.cos', detail: 'fn cos(x: f64) -> f64', info: 'Cosine of radians.', type: 'function' },
  { label: 'std.f64.exp', detail: 'fn exp(x: f64) -> f64', info: 'e^x.', type: 'function' },
  { label: 'std.f64.ln', detail: 'fn ln(x: f64) -> f64', info: 'Natural logarithm.', type: 'function' },
  { label: 'std.f64.pow', detail: 'fn pow(x: f64, y: f64) -> f64', info: 'x raised to y.', type: 'function' },
  {
    label: 'std.text.push_f64',
    detail: 'fn push_f64(mut s: str, x: f64, decimals: u8)',
    info: 'Append a fixed-decimal f64 to a string. decimals <= 18.',
    type: 'function',
  },
  { label: 'std.text.show', detail: 'fn show<T: Show>(x: T) -> str', info: 'Render a Show value as text.', type: 'function' },
  { label: 'std.text.join', detail: 'fn join(parts: Vec<str>, sep: str) -> str', info: 'Join strings with a separator.', type: 'function' },
  { label: 'std.rand.seeded', detail: 'fn seeded(seed: u64) -> Rng', info: 'Deterministic RNG for notebooks.', type: 'function' },
  {
    label: 'std.cell.Cell.new',
    detail: 'fn Cell.new<T: Copy + Storable>(move value: T) -> Cell<T>',
    info: 'Interior-mutable cell for layer state.',
    type: 'function',
  },
  { label: 'std.json.Value.parse', detail: 'fn Value.parse(text: str) -> Value fails { Bad }', info: 'Parse JSON text.', type: 'function' },
  { label: 'std.json.Writer.new', detail: 'fn Writer.new() -> Writer', info: 'Create a JSON writer.', type: 'function' },
  {
    label: 'std.sys.Fs.read_text',
    detail: 'fn read_text(path: str) -> str fails { IoError, Malformed }',
    info: 'Read a UTF-8 file. Needs { std.sys.Fs }. Native mode only.',
    type: 'function',
  },
];

const PRELUDE: BloodDocEntry[] = [
  { label: 'dn_table', detail: 'fn dn_table(json: str)', info: 'Display a Death Notes table from JSON.', type: 'function' },
  { label: 'dn_chart', detail: 'fn dn_chart(json: str)', info: 'Display a Death Notes chart from JSON.', type: 'function' },
  { label: 'dn_html', detail: 'fn dn_html(html: str)', info: 'Display sanitized HTML.', type: 'function' },
  { label: 'dn_svg', detail: 'fn dn_svg(svg: str)', info: 'Display sanitized SVG.', type: 'function' },
  { label: 'dn_md', detail: 'fn dn_md(md: str)', info: 'Display Markdown.', type: 'function' },
  { label: 'dn_json', detail: 'fn dn_json(json: str)', info: 'Display JSON.', type: 'function' },
  { label: 'dn_fmt2', detail: 'fn dn_fmt2(x: f64) -> str', info: 'Format an f64 with 2 decimals.', type: 'function' },
  { label: 'dn_fmt4', detail: 'fn dn_fmt4(x: f64) -> str', info: 'Format an f64 with 4 decimals.', type: 'function' },
  {
    label: 'dn_read_data',
    detail: 'fn dn_read_data(name: str) -> str needs { std.sys.Fs } fails { std.sys.IoError }',
    info: 'Read an attached notebook data file from /work/data. Native mode.',
    type: 'function',
  },
];

const DOC_BY_LABEL = new Map<string, BloodDocEntry>();
for (const entry of [...KEYWORDS, ...STDLIB, ...PRELUDE]) {
  DOC_BY_LABEL.set(entry.label, entry);
}

function kindType(kind: NotebookSymbol['kind']): string {
  if (kind === 'fn') return 'function';
  if (kind === 'struct' || kind === 'enum' || kind === 'type') return 'type';
  if (kind === 'const') return 'constant';
  if (kind === 'service' || kind === 'layer') return 'class';
  return 'variable';
}

function toCompletion(entry: BloodDocEntry, boost = 0): Completion {
  return {
    label: entry.label,
    detail: entry.detail,
    info: entry.info,
    type: entry.type,
    boost,
  };
}

function symbolCompletion(sym: NotebookSymbol): Completion {
  return {
    label: sym.name,
    detail: `${sym.kind} · cell ${sym.cellIndex + 1}`,
    info: sym.detail,
    type: kindType(sym.kind),
    boost: 2,
  };
}

function tokenBefore(context: CompletionContext): { from: number; text: string } | null {
  const dotted = context.matchBefore(/[A-Za-z_][A-Za-z0-9_.]*$/);
  if (dotted) return { from: dotted.from, text: dotted.text };
  const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*$/);
  if (word) return { from: word.from, text: word.text };
  if (context.explicit) return { from: context.pos, text: '' };
  return null;
}

export function bloodCompletionSource(getSymbols: () => NotebookSymbol[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const token = tokenBefore(context);
    if (!token) return null;
    const options: Completion[] = [
      ...SNIPPETS,
      ...KEYWORDS.map((entry) => toCompletion(entry, 1)),
      ...STDLIB.map((entry) => toCompletion(entry, 3)),
      ...PRELUDE.map((entry) => toCompletion(entry, 4)),
      ...getSymbols().filter((sym) => sym.name !== 'main').map(symbolCompletion),
    ];
    return {
      from: token.from,
      options,
      validFor: /^[A-Za-z_][A-Za-z0-9_.]*$/,
    };
  };
}

function identAt(view: EditorView, pos: number): { from: number; to: number; text: string } | null {
  const line = view.state.doc.lineAt(pos);
  const offset = pos - line.from;
  const text = line.text;
  let start = offset;
  let end = offset;
  const isPart = (ch: string) => /[A-Za-z0-9_.]/.test(ch);
  while (start > 0 && isPart(text[start - 1] ?? '')) start -= 1;
  while (end < text.length && isPart(text[end] ?? '')) end += 1;
  if (start === end) return null;
  const slice = text.slice(start, end);
  if (!/[A-Za-z_]/.test(slice[0] ?? '')) return null;
  return { from: line.from + start, to: line.from + end, text: slice };
}

function lookupDoc(name: string, symbols: NotebookSymbol[]): BloodDocEntry | null {
  const exact = DOC_BY_LABEL.get(name);
  if (exact) return exact;
  const local = symbols.find((sym) => sym.name === name);
  if (local) {
    return {
      label: local.name,
      detail: `${local.kind} · cell ${local.cellIndex + 1}`,
      info: local.detail,
      type: kindType(local.kind),
    };
  }
  return null;
}

export function bloodHoverTooltip(getSymbols: () => NotebookSymbol[]) {
  return hoverTooltip((view, pos): Tooltip | null => {
    const ident = identAt(view, pos);
    if (!ident) return null;
    const doc = lookupDoc(ident.text, getSymbols());
    if (!doc) return null;
    return {
      pos: ident.from,
      end: ident.to,
      above: true,
      create() {
        const dom = document.createElement('div');
        dom.className = 'dn-hover-doc';
        const title = document.createElement('div');
        title.className = 'dn-hover-title';
        title.textContent = doc.label;
        const detail = document.createElement('div');
        detail.className = 'dn-hover-detail';
        detail.textContent = doc.detail;
        const info = document.createElement('div');
        info.className = 'dn-hover-info';
        info.textContent = doc.info;
        dom.append(title, detail, info);
        return { dom };
      },
    };
  });
}

export function bloodAutocompletion(getSymbols: () => NotebookSymbol[]): Extension {
  return autocompletion({
    override: [bloodCompletionSource(getSymbols)],
    activateOnTyping: true,
    icons: false,
    optionClass: () => 'dn-complete-option',
  });
}
