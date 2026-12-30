import { foldService } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

function scanLineBraces(line: string): { open: number; close: number } {
  let open = 0;
  let close = 0;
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
    if (ch === '{') open += 1;
    if (ch === '}') close += 1;
  }
  return { open, close };
}

function findMatchingClose(state: EditorState, fromLine: number, startDepth: number): number | null {
  let depth = startDepth;
  for (let n = fromLine + 1; n <= state.doc.lines; n += 1) {
    const line = state.doc.line(n);
    const { open, close } = scanLineBraces(line.text);
    depth += open - close;
    if (depth <= 0) return line.to;
  }
  return null;
}

export const bloodFoldService = foldService.of((state, lineStart, lineEnd) => {
  const line = state.doc.lineAt(lineStart);
  const { open, close } = scanLineBraces(line.text);
  const depth = open - close;
  if (depth <= 0) return null;
  const to = findMatchingClose(state, line.number, depth);
  if (to == null || to <= lineEnd) return null;
  return { from: lineEnd, to };
});
