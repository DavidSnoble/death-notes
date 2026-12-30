import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { StringStream } from '@codemirror/streamparser';

const KEYWORDS = new Set([
  'fn', 'struct', 'enum', 'trait', 'impl', 'service', 'layer', 'bundle', 'const', 'type', 'namespace',
  'pub', 'priv',
  'let', 'mut', 'move', 'view',
  'if', 'else', 'match', 'is', 'while', 'for', 'loop', 'continue', 'break', 'return', 'in',
  'needs', 'fails', 'provide', 'fail', 'try', 'catch', 'defer', 'errdefer',
  'linear',
  'where', 'requires', 'ensures', 'from', 'dyn', 'extern',
  'test', 'assert',
  'true', 'false',
]);

const TYPES = new Set([
  'u8', 'u16', 'u32', 'u64',
  'i8', 'i16', 'i32', 'i64',
  'f32', 'f64',
  'bool', 'str',
  'Vec', 'Option', 'Result', 'Map', 'Set', 'Ordering',
]);

interface BloodState {
  mode: 'code' | 'string' | 'raw' | 'triple' | 'char' | 'blockComment';
  hashes: number;
  interp: number;
}

function startState(): BloodState {
  return { mode: 'code', hashes: 0, interp: 0 };
}

function copyState(state: BloodState): BloodState {
  return { mode: state.mode, hashes: state.hashes, interp: state.interp };
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdent(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

function readIdent(stream: StringStream): string {
  stream.eatWhile(isIdent);
  return stream.current();
}

function token(stream: StringStream, state: BloodState): string | null {
  if (state.mode === 'blockComment') {
    while (!stream.eol()) {
      if (stream.match('*/')) {
        state.mode = 'code';
        return 'invalid';
      }
      stream.next();
    }
    return 'invalid';
  }

  if (state.mode === 'triple') {
    while (!stream.eol()) {
      if (stream.match('"""')) {
        state.mode = 'code';
        return 'string';
      }
      if (stream.peek() === '$') {
        return readInterp(stream, state, 'triple');
      }
      stream.next();
    }
    return 'string';
  }

  if (state.mode === 'string') {
    while (!stream.eol()) {
      const ch = stream.peek();
      if (ch === '\\') {
        stream.next();
        stream.next();
        continue;
      }
      if (ch === '"') {
        stream.next();
        state.mode = 'code';
        return 'string';
      }
      if (ch === '$') {
        return readInterp(stream, state, 'string');
      }
      stream.next();
    }
    return 'string';
  }

  if (state.mode === 'raw') {
    const closer = '"' + '#'.repeat(state.hashes);
    while (!stream.eol()) {
      if (stream.match(closer)) {
        state.mode = 'code';
        state.hashes = 0;
        return 'string';
      }
      stream.next();
    }
    return 'string';
  }

  if (state.mode === 'char') {
    while (!stream.eol()) {
      const ch = stream.next();
      if (ch === '\\') stream.next();
      else if (ch === "'") {
        state.mode = 'code';
        return 'string';
      }
    }
    state.mode = 'code';
    return 'string';
  }

  if (stream.eatSpace()) return null;

  if (stream.match('//')) {
    stream.skipToEnd();
    return 'comment';
  }

  if (stream.match('/*')) {
    state.mode = 'blockComment';
    while (!stream.eol()) {
      if (stream.match('*/')) {
        state.mode = 'code';
        return 'invalid';
      }
      stream.next();
    }
    return 'invalid';
  }

  if (stream.match('"""')) {
    state.mode = 'triple';
    return token(stream, state) ?? 'string';
  }

  if (stream.match(/^r#*"/)) {
    const raw = stream.current();
    state.hashes = raw.length - 2;
    state.mode = 'raw';
    return token(stream, state) ?? 'string';
  }

  if (stream.match(/^b"/) || stream.eat('"')) {
    if (stream.current() === 'b"') {
      state.mode = 'string';
      return token(stream, state) ?? 'string';
    }
    state.mode = 'string';
    return token(stream, state) ?? 'string';
  }

  if (stream.eat("'")) {
    state.mode = 'char';
    return token(stream, state) ?? 'string';
  }

  if (stream.eat('@')) {
    if (stream.eatWhile(isIdent)) return 'attributeName';
    return 'punctuation';
  }

  if (stream.match(/^0x[0-9A-Fa-f_]+/) || stream.match(/^\d[\d_]*(\.[\d_]+)?([eE][+-]?\d+)?/)) {
    return 'number';
  }

  const peek = stream.peek();
  if (peek && isIdentStart(peek)) {
    stream.next();
    const word = readIdent(stream);
    if (KEYWORDS.has(word)) return 'keyword';
    if (TYPES.has(word)) return 'typeName';
    const after = stream.peek();
    if (after === '(') return 'function(variableName)';
    return 'variableName';
  }

  if (stream.match(/^[+\-*/%<>=!&|^~.?]+/)) return 'operator';
  stream.next();
  return 'punctuation';
}

function readInterp(stream: StringStream, state: BloodState, resume: BloodState['mode']): string {
  stream.next();
  if (stream.eat('$')) return 'string';
  if (stream.eat('{')) {
    state.interp += 1;
    while (!stream.eol()) {
      const ch = stream.next();
      if (ch === '{') state.interp += 1;
      if (ch === '}') {
        state.interp -= 1;
        if (state.interp <= 0) {
          state.interp = 0;
          state.mode = resume;
          return 'variableName';
        }
      }
    }
    state.mode = resume;
    return 'variableName';
  }
  if (stream.eatWhile(isIdent)) return 'variableName';
  return 'string';
}

export const bloodLanguage = StreamLanguage.define<BloodState>({
  name: 'blood',
  startState,
  copyState,
  token,
});

export const bloodHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#dc1f3a' },
  { tag: tags.typeName, color: '#a8a195' },
  { tag: tags.function(tags.variableName), color: '#ffffff' },
  { tag: tags.attributeName, color: '#ffffff' },
  { tag: tags.string, color: '#d1bc8c' },
  { tag: tags.number, color: '#d1bc8c' },
  { tag: tags.comment, color: '#686868', fontStyle: 'italic' },
  { tag: tags.operator, color: '#686868' },
  { tag: tags.punctuation, color: '#686868' },
  { tag: tags.variableName, color: '#e3e1dd' },
  { tag: tags.invalid, color: '#ff4258' },
]);

export const bloodHighlighting = syntaxHighlighting(bloodHighlight);

export const bloodEditorTheme = EditorView.theme({
  '&': { backgroundColor: '#131211', color: '#e3e1dd' },
  '.cm-content': { caretColor: '#dc1f3a' },
  '&.cm-focused': { outline: 'none' },
  '.cm-gutters': {
    backgroundColor: '#131211',
    color: '#686868',
    borderRight: '1px solid #222120',
  },
  '.cm-gutter': {
    backgroundColor: '#131211',
  },
  '.cm-gutter-lint': {
    width: '14px',
    backgroundColor: '#131211',
  },
  '.cm-activeLineGutter': {
    backgroundColor: '#161618',
  },
  '.cm-lint-marker-error': {
    content: 'none',
  },
  '.cm-foldGutter': {
    backgroundColor: '#131211',
    color: '#686868',
  },
  '.cm-foldGutter .cm-gutterElement': {
    backgroundColor: '#131211',
    color: '#686868',
  },
  '.cm-tooltip': {
    backgroundColor: '#0a0a0a',
    border: '1px solid #343230',
    color: '#f4f2ee',
  },
  '.cm-tooltip-autocomplete': {
    backgroundColor: '#0a0a0a',
    border: '1px solid #343230',
  },
  '.cm-tooltip-autocomplete > ul': {
    backgroundColor: '#0a0a0a',
    fontFamily: 'inherit',
  },
  '.cm-tooltip-autocomplete > ul > li': {
    color: '#e3e1dd',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: '#dc1f3a',
    color: '#0a0a0a',
  },
}, { dark: true });
