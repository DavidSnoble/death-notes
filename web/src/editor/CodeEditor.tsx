import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, drawSelection, highlightSpecialChars } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from '@codemirror/commands';
import { bracketMatching, codeFolding, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language';
import { acceptCompletion, completionKeymap } from '@codemirror/autocomplete';
import { linter, lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { bloodEditorTheme, bloodHighlighting, bloodLanguage } from './bloodLang';
import { bloodAutocompletion, bloodHoverTooltip } from './bloodComplete';
import { bloodFoldService } from './bloodFold';
import type { NotebookSymbol } from '../format/symbols';
import type { Diagnostic } from '../types';

export interface CodeEditorHandle {
  getCursorOffset: () => number;
  focus: () => void;
}

export interface CodeEditorProps {
  value: string;
  readOnly?: boolean;
  diagnostics?: Diagnostic[];
  getSymbols?: () => NotebookSymbol[];
  onChange: (value: string) => void;
  onRunAdvance?: () => void;
  onRunStay?: () => void;
  onRunInsert?: () => void;
  onFocus?: () => void;
  onSplitAtCursor?: () => void;
}

function toCmDiagnostics(view: EditorView, diagnostics: Diagnostic[]): CmDiagnostic[] {
  const doc = view.state.doc;
  const out: CmDiagnostic[] = [];
  for (const d of diagnostics) {
    const lineNo = Math.min(Math.max(d.line || 1, 1), doc.lines);
    const line = doc.line(lineNo);
    const col = Math.max((d.column || 1) - 1, 0);
    const from = Math.min(line.from + col, line.to);
    let to = from + 1;
    if (d.endLine && d.endColumn) {
      const endLineNo = Math.min(Math.max(d.endLine, 1), doc.lines);
      const endLine = doc.line(endLineNo);
      to = Math.min(endLine.from + Math.max(d.endColumn - 1, 0), endLine.to);
    }
    if (to <= from) to = Math.min(from + 1, doc.length);
    out.push({
      from,
      to,
      severity: d.severity === 'warning' ? 'warning' : 'error',
      message: d.message || d.rendered,
    });
  }
  return out;
}

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(
  {
    value,
    readOnly = false,
    diagnostics = [],
    getSymbols,
    onChange,
    onRunAdvance,
    onRunStay,
    onRunInsert,
    onFocus,
    onSplitAtCursor,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const runAdvanceRef = useRef(onRunAdvance);
  const runStayRef = useRef(onRunStay);
  const runInsertRef = useRef(onRunInsert);
  const focusRef = useRef(onFocus);
  const splitRef = useRef(onSplitAtCursor);
  const symbolsRef = useRef(getSymbols);
  const readOnlyComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());

  onChangeRef.current = onChange;
  runAdvanceRef.current = onRunAdvance;
  runStayRef.current = onRunStay;
  runInsertRef.current = onRunInsert;
  focusRef.current = onFocus;
  splitRef.current = onSplitAtCursor;
  symbolsRef.current = getSymbols;

  useImperativeHandle(ref, () => ({
    getCursorOffset: () => viewRef.current?.state.selection.main.head ?? 0,
    focus: () => viewRef.current?.focus(),
  }));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const wrapNow = window.innerWidth < 720;
    const getSyms = () => symbolsRef.current?.() ?? [];
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          bloodLanguage,
          bloodLanguage.data.of({ commentTokens: { line: '//' } }),
          bloodHighlighting,
          history(),
          drawSelection(),
          highlightSpecialChars(),
          bracketMatching(),
          indentOnInput(),
          indentUnit.of('  '),
          codeFolding(),
          foldGutter({ openText: '▾', closedText: '▸' }),
          bloodFoldService,
          lintGutter(),
          linter(() => []),
          bloodAutocompletion(getSyms),
          bloodHoverTooltip(getSyms),
          keymap.of([
            {
              key: 'Shift-Enter',
              run: () => {
                runAdvanceRef.current?.();
                return true;
              },
            },
            {
              key: 'Mod-Enter',
              run: () => {
                runStayRef.current?.();
                return true;
              },
            },
            {
              key: 'Alt-Enter',
              run: () => {
                runInsertRef.current?.();
                return true;
              },
            },
            {
              key: 'Mod-/',
              run: toggleComment,
            },
            {
              key: 'Mod-Shift--',
              run: () => {
                splitRef.current?.();
                return true;
              },
            },
            {
              key: 'Tab',
              run: acceptCompletion,
            },
            indentWithTab,
            ...completionKeymap,
            ...foldKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          wrapComp.current.of(wrapNow ? EditorView.lineWrapping : []),
          readOnlyComp.current.of([
            EditorState.readOnly.of(readOnly),
            EditorView.editable.of(!readOnly),
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
            if (update.focusChanged && update.view.hasFocus) focusRef.current?.();
          }),
          bloodEditorTheme,
        ],
      }),
    });
    viewRef.current = view;

    const onResize = () => {
      const wrap = window.innerWidth < 720;
      view.dispatch({
        effects: wrapComp.current.reconfigure(wrap ? EditorView.lineWrapping : []),
      });
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      view.destroy();
      viewRef.current = null;
    };
    // Mount once per cell instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyComp.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch(setDiagnostics(view.state, toCmDiagnostics(view, diagnostics)));
  }, [diagnostics]);

  return <div className="dn-editor" data-dn="cell-editor" ref={hostRef} />;
});
