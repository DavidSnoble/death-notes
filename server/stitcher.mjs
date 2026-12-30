import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PRELUDE_PATH = join(HERE, 'prelude', 'dn.blood');
export const BLOOD_VERSION = '0.0.26';

export const PACKAGE_BLOOD = `Package {
    name: "nb"
    version: "0.1.0"
    entry: "notebook.main"
    caps: [.Stdio, .Fs]
}
`;

export const PACKAGE_BLOOD_WASI = `Package {
    name: "nb"
    version: "0.1.0"
    entry: "notebook.main"
    caps: [.Stdio]
}
`;

const ITEM_KEYWORDS = new Set([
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
  'test',
]);

const MODIFIERS = new Set(['pub', 'priv', 'linear']);

export function loadPrelude() {
  return readFileSync(PRELUDE_PATH, 'utf8');
}

export function hashSources(packageBlood, dnBlood, mainBlood) {
  return createHash('sha256')
    .update(`blood-${BLOOD_VERSION}\n--dev\n${packageBlood}${dnBlood}${mainBlood}`)
    .digest('hex');
}

function stripComment(line, state) {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    const n = line[i + 1];
    if (state.blockString) {
      out += c;
      if (c === '"' && n === '"' && line[i + 2] === '"') {
        out += '""';
        i += 3;
        state.blockString = false;
        continue;
      }
      i += 1;
      continue;
    }
    if (state.string) {
      out += c;
      if (c === '\\') {
        if (i + 1 < line.length) {
          out += line[i + 1];
          i += 2;
          continue;
        }
      } else if (c === state.string) {
        state.string = null;
      }
      i += 1;
      continue;
    }
    if (c === '/' && n === '/') break;
    if (c === '"' && n === '"' && line[i + 2] === '"') {
      state.blockString = true;
      out += '"""';
      i += 3;
      continue;
    }
    if (c === '"' || c === "'") {
      state.string = c;
      out += c;
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  if (state.string === "'") state.string = null;
  return out;
}

function updateDepth(code, depth) {
  let d = depth;
  for (const c of code) {
    if (c === '{' || c === '(' || c === '[') d += 1;
    else if (c === '}' || c === ')' || c === ']') d = Math.max(0, d - 1);
  }
  return d;
}

function firstTokens(trimmed) {
  return trimmed.split(/\s+/).filter(Boolean);
}

function classifyTopLevel(trimmed) {
  if (!trimmed) return { kind: 'empty' };
  if (trimmed.startsWith('@')) return { kind: 'attr' };
  if (/^namespace\b/.test(trimmed)) return { kind: 'namespace' };
  const tokens = firstTokens(trimmed);
  let i = 0;
  while (i < tokens.length && MODIFIERS.has(tokens[i])) i += 1;
  const kw = tokens[i];
  if (kw && ITEM_KEYWORDS.has(kw)) {
    const name = tokens[i + 1] ? tokens[i + 1].replace(/[<(].*$/, '') : '';
    return { kind: 'item', keyword: kw, name };
  }
  return { kind: 'stmt' };
}

function isMainItem(info) {
  return info.kind === 'item' && info.keyword === 'fn' && info.name === 'main';
}

function selectCells(cells, mode, targetCellId) {
  const list = Array.isArray(cells) ? cells : [];
  const code = list.filter((c) => c && c.type === 'code');
  if (!mode || mode === 'all') return code;
  if (!targetCellId) return code;
  const idx = list.findIndex((c) => c && c.id === targetCellId);
  if (idx < 0) return code;
  const upto = mode === 'above' ? list.slice(0, idx) : list.slice(0, idx + 1);
  return upto.filter((c) => c && c.type === 'code');
}

function splitCell(cell) {
  const source = String(cell.source ?? '');
  const rawLines = source.split('\n');
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const items = [];
  const body = [];
  const errors = [];
  const state = { string: null, blockString: false };
  let depth = 0;
  let pendingAttrs = [];
  let i = 0;

  const pushBody = (line, cellLine) => {
    body.push({ text: line, cellLine });
  };

  while (i < rawLines.length) {
    const line = rawLines[i];
    const cellLine = i + 1;
    const atTop = depth === 0 && !state.blockString && !state.string;
    const trimmed = line.trim();
    const code = stripComment(line, { ...state });
    const nextDepth = updateDepth(code, depth);

    if (atTop) {
      const info = classifyTopLevel(trimmed);
      if (info.kind === 'empty') {
        if (pendingAttrs.length) pendingAttrs.push({ text: line, cellLine });
        else pushBody(line, cellLine);
        state.string = null;
        stripComment(line, state);
        depth = nextDepth;
        i += 1;
        continue;
      }
      if (info.kind === 'attr') {
        pendingAttrs.push({ text: line, cellLine });
        stripComment(line, state);
        depth = nextDepth;
        i += 1;
        continue;
      }
      if (info.kind === 'namespace') {
        errors.push({
          severity: 'warning',
          code: 'stripped_namespace',
          cellId: cell.id,
          line: cellLine,
          column: 1,
          message: 'Ignored namespace declaration — Death Notes stitches every cell into namespace notebook.',
          rendered: `warning: stripped namespace in cell ${cell.id} line ${cellLine}`,
        });
        pendingAttrs = [];
        stripComment(line, state);
        depth = nextDepth;
        i += 1;
        continue;
      }
      if (info.kind === 'item') {
        if (isMainItem(info)) {
          errors.push({
            severity: 'error',
            code: 'reserved_main',
            cellId: cell.id,
            line: cellLine,
            column: 1,
            message:
              'Do not define fn main() in a notebook cell — Death Notes synthesizes main() automatically.',
            rendered: `error: reserved_main in cell ${cell.id} line ${cellLine}`,
          });
        }
        const chunk = [...pendingAttrs];
        pendingAttrs = [];
        let sawBrace = false;
        let itemDepth = 0;
        const itemState = { string: null, blockString: false };
        while (i < rawLines.length) {
          const itemLine = rawLines[i];
          const itemCellLine = i + 1;
          chunk.push({ text: itemLine, cellLine: itemCellLine });
          const itemCode = stripComment(itemLine, itemState);
          if (itemCode.includes('{')) sawBrace = true;
          itemDepth = updateDepth(itemCode, itemDepth);
          i += 1;
          if (sawBrace && itemDepth === 0 && !itemState.blockString) break;
          if (!sawBrace && itemDepth === 0 && !itemState.blockString) {
            const look = i < rawLines.length ? rawLines[i].trim() : '';
            if (!look.startsWith('.') && !look.startsWith('{')) break;
          }
        }
        items.push({ lines: chunk, cellId: cell.id });
        depth = 0;
        state.string = null;
        state.blockString = false;
        continue;
      }
      if (pendingAttrs.length) {
        for (const attr of pendingAttrs) pushBody(attr.text, attr.cellLine);
        pendingAttrs = [];
      }
    }

    pushBody(line, cellLine);
    stripComment(line, state);
    depth = nextDepth;
    i += 1;
  }

  if (pendingAttrs.length) {
    for (const attr of pendingAttrs) pushBody(attr.text, attr.cellLine);
  }

  return { items, body, errors };
}

function emitLine(lines, lineMap, text, cellId, cellLine, kind = 'stmt') {
  lines.push(text);
  if (cellId) {
    lineMap[lines.length] = { cellId, cellLine: cellLine ?? 1, kind };
  }
}

export function stitchNotebook(cells, options = {}) {
  const preludeSource = options.preludeSource ?? loadPrelude();
  const mode = options.mode ?? 'all';
  const targetCellId = options.targetCellId;
  const wasi = options.wasi === true || options.target === 'wasm32-wasip1';
  const mainNeeds = wasi ? 'std.sys.Stdio' : 'std.sys.Stdio, std.sys.Fs';
  const selected = selectCells(cells, mode, targetCellId);
  const errors = [];
  const hoisted = [];
  const bodies = [];
  const cellIds = selected.map((c) => c.id);

  for (const cell of selected) {
    const split = splitCell(cell);
    errors.push(...split.errors);
    hoisted.push(...split.items);
    bodies.push({ cellId: cell.id, body: split.body });
  }

  const lines = [];
  const lineMap = {};

  emitLine(lines, lineMap, 'namespace notebook', null, null);
  emitLine(lines, lineMap, '', null, null);

  for (const item of hoisted) {
    emitLine(lines, lineMap, `// @dnb-cell:${item.cellId}`, item.cellId, item.lines[0]?.cellLine ?? 1, 'marker');
    for (const ln of item.lines) {
      emitLine(lines, lineMap, ln.text, item.cellId, ln.cellLine, 'item');
    }
    emitLine(lines, lineMap, '', item.cellId, item.lines[item.lines.length - 1]?.cellLine ?? 1, 'marker');
  }

  emitLine(
    lines,
    lineMap,
    `pub fn main() -> u8 needs { ${mainNeeds} } fails { std.sys.IoError } {`,
    null,
    null,
  );

  for (const block of bodies) {
    emitLine(lines, lineMap, `    // @dnb-cell:${block.cellId}`, block.cellId, 1, 'marker');
    emitLine(
      lines,
      lineMap,
      `    std.sys.Stdio.write_out("__DN_CELL_START_${block.cellId}__\\n")?`,
      block.cellId,
      1,
      'marker',
    );
    for (const ln of block.body) {
      emitLine(lines, lineMap, ln.text.length ? `    ${ln.text}` : '', block.cellId, ln.cellLine, 'stmt');
    }
    emitLine(
      lines,
      lineMap,
      `    std.sys.Stdio.write_out("__DN_CELL_END_${block.cellId}__\\n")?`,
      block.cellId,
      Math.max(1, block.body.length),
      'marker',
    );
  }

  emitLine(lines, lineMap, '    0', null, null);
  emitLine(lines, lineMap, '}', null, null);

  const mainBlood = `${lines.join('\n')}\n`;
  const dnBlood = preludeSource.endsWith('\n') ? preludeSource : `${preludeSource}\n`;
  const packageBlood = wasi ? PACKAGE_BLOOD_WASI : PACKAGE_BLOOD;
  const sha256 = hashSources(packageBlood, dnBlood, mainBlood);
  const fatal = errors.filter((e) => e.severity === 'error');

  return {
    packageBlood,
    dnBlood,
    mainBlood,
    lineMap,
    cellIds,
    sha256,
    errors,
    ok: fatal.length === 0,
  };
}
