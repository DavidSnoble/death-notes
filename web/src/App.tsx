import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelJob,
  checkNotebook,
  compileToWasm,
  executeNotebook,
  fetchHealth,
  fetchNotebook,
  fetchNotebooks,
  restartKernel,
  type ExecuteHandle,
} from './api/kernel';
import {
  hasCachedWasm,
  loadCachedWasm,
  runNotebookInBrowserWasm,
} from './api/wasiRunner';
import {
  createBlankNotebook,
  createCellId,
  exportToBlood,
  hashNotebookSource,
  NotebookFormatError,
  parseNotebook,
  serializeNotebook,
} from './format/dnb';
import {
  curatedId,
  deleteStoredNotebook,
  getOriginalHash,
  getSessionId,
  listLocalNotebooks,
  loadStoredNotebook,
  newLocalId,
  NOTEBOOK_KEY_PREFIX,
  readUiState,
  resetSessionId,
  saveStoredNotebook,
  setOriginalHash,
  writeUiState,
  type LocalNotebookEntry,
} from './format/local';
import { downloadHtmlReport } from './format/htmlExport';
import { buildShareUrl, decodeShareHash } from './format/share';
import { extractNotebookSymbols, type NotebookSymbol } from './format/symbols';
import { CellItem, type CellItemHandle } from './components/CellItem';
import { CommandPalette, type PaletteAction } from './components/CommandPalette';
import { DataFilesBar } from './components/DataFilesBar';
import { GalleryHero } from './components/GalleryHero';
import { Header, type EngineMode, type KernelUiStatus } from './components/Header';
import { Sidebar } from './components/Sidebar';
import type {
  CellOutput,
  CellStatus,
  Diagnostic,
  ExecuteMode,
  KernelEventHandlers,
  NotebookCell,
  NotebookDoc,
  NotebookFile,
  NotebookSummary,
} from './types';

type Route =
  | { kind: 'gallery' }
  | { kind: 'curated'; slug: string }
  | { kind: 'local'; id: string }
  | { kind: 'share' };

interface DnAutomation {
  ready: () => Promise<void>;
  openNotebook: (slug: string) => Promise<void>;
  runCell: (index: number) => Promise<void>;
  runAll: () => Promise<void>;
  focusCell: (index: number) => void;
  getState: () => {
    slug: string | null;
    busy: boolean;
    cells: Array<{ id: string; type: string; status: string; outputCount: number }>;
  };
}

interface DeletedCell {
  index: number;
  cell: NotebookCell;
  focusIndex: number;
}

declare global {
  interface Window {
    __dn?: DnAutomation;
  }
}

function parseRoute(pathname: string): Route {
  if (pathname === '/' || pathname === '') return { kind: 'gallery' };
  if (pathname === '/share') return { kind: 'share' };
  const local = pathname.match(/^\/n\/local\/([^/]+)$/);
  if (local) {
    const raw = decodeURIComponent(local[1]);
    return { kind: 'local', id: raw.startsWith('local:') ? raw : `local:${raw}` };
  }
  const curated = pathname.match(/^\/n\/([a-z0-9]+(?:-[a-z0-9]+)*)$/);
  if (curated) return { kind: 'curated', slug: curated[1] };
  return { kind: 'gallery' };
}

function localPath(id: string): string {
  return `/n/local/${encodeURIComponent(id.replace(/^local:/, ''))}`;
}

function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadBytes(filename: string, bytes: Uint8Array, mime: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function cloneDoc(doc: NotebookDoc): NotebookDoc {
  const next = parseNotebook(serializeNotebook(doc, 'session'));
  if (doc.files?.length) next.files = doc.files.map((file) => ({ ...file }));
  return next;
}

function emptyOutputs(cell: NotebookCell): NotebookCell {
  return {
    ...cell,
    outputs: [],
    executionCount: null,
    durationMs: null,
    status: 'idle',
  };
}

function notebookNeedsNative(doc: NotebookDoc | null): string | null {
  if (!doc) return null;
  if ((doc.files?.length ?? 0) > 0) return 'native required · data files';
  const usesFs = doc.cells.some((cell) => /dn_read_data|std\.sys\.Fs|\/work\/data/.test(cell.source));
  if (usesFs) return 'native required · /work/data';
  return null;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('.cm-editor')) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

const DATA_FILE_NAME_RE = /^[A-Za-z0-9._-]+$/;

function normalizeFiles(raw: unknown): NotebookFile[] {
  if (!Array.isArray(raw)) return [];
  const out: NotebookFile[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.content !== 'string') continue;
    if (!DATA_FILE_NAME_RE.test(record.name)) continue;
    out.push({ name: record.name, content: record.content });
    if (out.length >= 10) break;
  }
  return out;
}

function filesFromStoredJson(id: string): NotebookFile[] {
  try {
    const raw = localStorage.getItem(`${NOTEBOOK_KEY_PREFIX}${id}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { files?: unknown };
    return normalizeFiles(parsed.files);
  } catch {
    return [];
  }
}

function attachFiles(doc: NotebookDoc, files: NotebookFile[]): NotebookDoc {
  if (doc.files?.length) return doc;
  if (files.length === 0) return doc;
  return { ...doc, files };
}

async function fetchCuratedFiles(slug: string): Promise<NotebookFile[]> {
  try {
    const response = await fetch(`/api/notebooks/${encodeURIComponent(slug)}`);
    if (!response.ok) return [];
    const body = await response.json() as Record<string, unknown>;
    const notebook = typeof body.notebook === 'object' && body.notebook !== null
      ? body.notebook as Record<string, unknown>
      : body;
    return normalizeFiles(notebook.files);
  } catch {
    return [];
  }
}

function persistFilesAlongside(id: string, files: NotebookFile[] | undefined) {
  try {
    const key = `${NOTEBOOK_KEY_PREFIX}${id}`;
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (files && files.length > 0) parsed.files = files;
    else delete parsed.files;
    localStorage.setItem(key, `${JSON.stringify(parsed, null, 2)}\n`);
  } catch {
    /* serializeNotebook may already persist files */
  }
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [catalog, setCatalog] = useState<NotebookSummary[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [locals, setLocals] = useState<LocalNotebookEntry[]>([]);
  const [doc, setDoc] = useState<NotebookDoc | null>(null);
  const [storageId, setStorageId] = useState<string | null>(null);
  const [editedLocally, setEditedLocally] = useState(false);
  const [focusIndex, setFocusIndex] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() => readUiState().sidebarOpen);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kernelDead, setKernelDead] = useState(false);
  const [kernelError, setKernelError] = useState(false);
  const [bloodVersion, setBloodVersion] = useState('0.0.26');
  const [toast, setToast] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<Record<string, Diagnostic[]>>({});
  const [sessionId, setSessionId] = useState(() => getSessionId());
  const [ready, setReady] = useState(false);
  const [engineMode, setEngineMode] = useState<EngineMode>('native');
  const [wasmOfflineReady, setWasmOfflineReady] = useState(false);
  const [deletedToast, setDeletedToast] = useState(false);

  const docRef = useRef(doc);
  const busyRef = useRef(busy);
  const sessionRef = useRef(sessionId);
  const storageRef = useRef(storageId);
  const handleRef = useRef<ExecuteHandle | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const sidebarOpenRef = useRef(sidebarOpen);
  const paletteOpenRef = useRef(paletteOpen);
  const loadedKeyRef = useRef<string | null>(null);
  const readyWaiters = useRef<Array<() => void>>([]);
  const runCellRef = useRef<(index: number, mode?: 'advance' | 'stay' | 'insert') => Promise<void>>(async () => {});
  const runAllRef = useRef<() => Promise<void>>(async () => {});
  const openNotebookRef = useRef<(slug: string, run?: boolean) => Promise<void>>(async () => {});
  const checkRef = useRef<() => Promise<void>>(async () => {});
  const undoDeleteRef = useRef<() => void>(() => {});
  const splitRef = useRef<(index: number) => void>(() => {});
  const mergeRef = useRef<(index: number) => void>(() => {});
  const cellHandles = useRef<Map<string, CellItemHandle>>(new Map());
  const deletedStack = useRef<DeletedCell[]>([]);
  const focusIndexRef = useRef(focusIndex);
  const engineRef = useRef(engineMode);
  const symbolsRef = useRef<NotebookSymbol[]>([]);

  docRef.current = doc;
  busyRef.current = busy;
  sessionRef.current = sessionId;
  storageRef.current = storageId;
  sidebarOpenRef.current = sidebarOpen;
  paletteOpenRef.current = paletteOpen;
  focusIndexRef.current = focusIndex;
  engineRef.current = engineMode;

  const gallery = route.kind === 'gallery';
  const kernelStatus: KernelUiStatus = kernelDead || kernelError ? 'error' : busy ? 'running' : 'idle';
  const symbols = useMemo(() => extractNotebookSymbols(doc?.cells ?? []), [doc]);
  symbolsRef.current = symbols;
  const wasmBlockedReason = engineMode === 'wasm' ? notebookNeedsNative(doc) : null;

  const getSymbols = useCallback(() => symbolsRef.current, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const navigate = useCallback((path: string) => {
    if (window.location.pathname + window.location.hash !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(parseRoute(window.location.pathname));
  }, []);

  const refreshLocals = useCallback(() => {
    setLocals(listLocalNotebooks().filter((entry) => entry.kind === 'local'));
  }, []);

  const persistNow = useCallback((id: string, next: NotebookDoc) => {
    const result = saveStoredNotebook(id, next);
    if (!result.ok) {
      setSaveError('Local save failed — export .dnb.json now.');
    } else {
      persistFilesAlongside(id, next.files);
      setSaveError(null);
      refreshLocals();
    }
  }, [refreshLocals]);

  const loadCatalog = useCallback(async () => {
    try {
      const list = await fetchNotebooks();
      setCatalog(list);
      setCatalogError(null);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'catalog fetch failed');
    }
  }, []);

  const pingHealth = useCallback(async () => {
    try {
      const health = await fetchHealth();
      setBloodVersion(health.bloodVersion || '0.0.26');
      setKernelDead(!health.ok || health.kernel === 'dead');
    } catch {
      setKernelDead(true);
    }
  }, []);

  const applyDoc = useCallback((next: NotebookDoc, id: string, edited: boolean) => {
    setDoc(next);
    setStorageId(id);
    setEditedLocally(edited);
    setFocusIndex(0);
    setDiagnostics({});
    setLoadError(null);
    deletedStack.current = [];
    setDeletedToast(false);
    writeUiState({ lastOpenId: id });
    const cells = next.cells.map((c) => ({ id: c.id, type: c.type, source: c.source }));
    void loadCachedWasm(cells, next.files).then(() => {
      setWasmOfflineReady(hasCachedWasm(cells, next.files));
    }).catch(() => {
      setWasmOfflineReady(hasCachedWasm(cells, next.files));
    });
  }, []);

  const openCurated = useCallback(async (slug: string) => {
    try {
      const original = attachFiles(await fetchNotebook(slug), await fetchCuratedFiles(slug));
      const hash = hashNotebookSource(original);
      const storedRaw = loadStoredNotebook(curatedId(slug));
      const stored = storedRaw ? attachFiles(storedRaw, filesFromStoredJson(curatedId(slug))) : null;
      const prevHash = getOriginalHash(slug);
      setOriginalHash(slug, hash);
      if (stored && hashNotebookSource(stored) !== hash) {
        applyDoc(stored, curatedId(slug), true);
      } else if (stored && prevHash && prevHash !== hash && hashNotebookSource(stored) !== hash) {
        applyDoc(stored, curatedId(slug), true);
      } else {
        applyDoc(original, curatedId(slug), false);
      }
      navigate(`/n/${slug}`);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'notebook failed to load');
    }
  }, [applyDoc, navigate]);

  const openLocal = useCallback((id: string) => {
    const storedRaw = loadStoredNotebook(id);
    if (!storedRaw) {
      setLoadError('local notebook missing');
      return;
    }
    const stored = attachFiles(storedRaw, filesFromStoredJson(id));
    applyDoc(stored, id, true);
    navigate(localPath(id));
  }, [applyDoc, navigate]);

  const openNotebook = useCallback(async (slug: string, run = false) => {
    await openCurated(slug);
    if (run) {
      window.setTimeout(() => {
        void runAllRef.current();
      }, 50);
    }
  }, [openCurated]);

  openNotebookRef.current = openNotebook;

  const newBlank = useCallback(() => {
    const blank = createBlankNotebook(bloodVersion);
    const id = newLocalId();
    persistNow(id, blank);
    applyDoc(blank, id, true);
    navigate(localPath(id));
  }, [applyDoc, bloodVersion, navigate, persistNow]);

  const importFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseNotebook(text);
      const id = newLocalId();
      parsed.metadata.slug = `local-${parsed.metadata.slug || 'imported'}`;
      persistNow(id, parsed);
      applyDoc(parsed, id, true);
      navigate(localPath(id));
    } catch (err) {
      const msg = err instanceof NotebookFormatError ? err.message : 'import failed';
      showToast(msg);
    }
  }, [applyDoc, navigate, persistNow, showToast]);

  const patchDoc = useCallback((updater: (prev: NotebookDoc) => NotebookDoc) => {
    setDoc((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      next.metadata.updatedAt = new Date().toISOString();
      return next;
    });
    setEditedLocally(true);
  }, []);

  const updateCell = useCallback((index: number, patch: Partial<NotebookCell>) => {
    patchDoc((prev) => ({
      ...prev,
      cells: prev.cells.map((cell, i) => (i === index ? { ...cell, ...patch } : cell)),
    }));
  }, [patchDoc]);

  const setFiles = useCallback((files: NotebookFile[]) => {
    patchDoc((prev) => ({ ...prev, files }));
  }, [patchDoc]);

  const kernelHandlers = useCallback((): KernelEventHandlers => ({
    onStatus: (ev) => {
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) =>
            cell.id === ev.cellId ? { ...cell, status: ev.status } : cell,
          ),
        };
      });
    },
    onStdout: (ev) => {
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) => {
            if (cell.id !== ev.cellId) return cell;
            const outputs = [...(cell.outputs ?? [])];
            const last = outputs[outputs.length - 1];
            if (last?.outputType === 'stream') {
              const prevText = String(last.data['text/plain'] ?? '');
              outputs[outputs.length - 1] = {
                outputType: 'stream',
                data: { 'text/plain': prevText + ev.text },
              };
            } else {
              outputs.push({ outputType: 'stream', data: { 'text/plain': ev.text } });
            }
            return { ...cell, outputs };
          }),
        };
      });
    },
    onStderr: (ev) => {
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) => {
            if (cell.id !== ev.cellId) return cell;
            const outputs = [...(cell.outputs ?? [])];
            outputs.push({ outputType: 'stderr', data: { 'text/plain': ev.text, 'text/stderr': ev.text } });
            return { ...cell, outputs };
          }),
        };
      });
    },
    onDiagnostic: (ev) => {
      if (!ev.cellId) return;
      setDiagnostics((prev) => ({
        ...prev,
        [ev.cellId as string]: [...(prev[ev.cellId as string] ?? []), ev],
      }));
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) => {
            if (cell.id !== ev.cellId) return cell;
            const outputs = [...(cell.outputs ?? [])];
            outputs.push({
              outputType: 'diagnostic',
              data: {
                'text/plain': ev.rendered || ev.message,
                'application/vnd.deathnotes.diagnostic+json': ev,
              },
            });
            return { ...cell, outputs };
          }),
        };
      });
    },
    onDisplay: (ev) => {
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) =>
            cell.id === ev.cellId
              ? { ...cell, outputs: [...(cell.outputs ?? []), ev.output] }
              : cell,
          ),
        };
      });
    },
    onCellDone: (ev) => {
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) =>
            cell.id === ev.cellId
              ? {
                  ...cell,
                  status: ev.status,
                  executionCount: ev.executionCount,
                  durationMs: ev.durationMs,
                  outputs: ev.outputs?.length ? ev.outputs : cell.outputs,
                }
              : cell,
          ),
        };
      });
      if (ev.diagnostics?.length) {
        setDiagnostics((prev) => ({ ...prev, [ev.cellId]: ev.diagnostics ?? [] }));
      }
      if (ev.status === 'error') setKernelError(true);
    },
    onDone: () => {
      setBusy(false);
      handleRef.current = null;
      jobIdRef.current = null;
    },
    onFail: (ev) => {
      setBusy(false);
      setKernelError(true);
      showToast(ev.message || ev.error);
      handleRef.current = null;
      jobIdRef.current = null;
    },
    onJobLost: () => {
      setBusy(false);
      setKernelError(true);
      showToast('kernel restarted');
      setDoc((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((cell) =>
            cell.status === 'running' || cell.status === 'queued'
              ? {
                  ...cell,
                  status: 'error',
                  outputs: [
                    ...(cell.outputs ?? []),
                    { outputType: 'error', data: { 'text/plain': 'kernel restarted' } } satisfies CellOutput,
                  ],
                }
              : cell,
          ),
        };
      });
    },
  }), [showToast]);

  const runJob = useCallback(async (mode: ExecuteMode, targetIndex?: number) => {
    const current = docRef.current;
    if (!current || busyRef.current) return;
    const target = targetIndex != null ? current.cells[targetIndex] : undefined;
    setBusy(true);
    setKernelError(false);
    setDiagnostics({});

    const cellsPayload = current.cells.map((c) => ({ id: c.id, type: c.type, source: c.source }));
    const pendingIds = new Set<string>();
    if (mode === 'all') {
      current.cells.filter((c) => c.type === 'code').forEach((c) => pendingIds.add(c.id));
    } else if (mode === 'above' && targetIndex != null) {
      current.cells.slice(0, targetIndex).filter((c) => c.type === 'code').forEach((c) => pendingIds.add(c.id));
    } else if (target) {
      pendingIds.add(target.id);
    }

    setDoc((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        cells: prev.cells.map((cell) =>
          pendingIds.has(cell.id) ? { ...cell, status: 'queued' as CellStatus, outputs: [] } : cell,
        ),
      };
    });

    const req = {
      sessionId: sessionRef.current,
      mode,
      targetCellId: target?.id,
      cells: cellsPayload,
      files: current.files,
    };

    try {
      if (engineRef.current === 'wasm') {
        const blocked = notebookNeedsNative(current);
        if (blocked) {
          setBusy(false);
          showToast(`${blocked} — switch to native`);
          setDoc((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              cells: prev.cells.map((cell) =>
                pendingIds.has(cell.id) ? { ...cell, status: 'idle' as CellStatus } : cell,
              ),
            };
          });
          return;
        }
        const result = await runNotebookInBrowserWasm(req, kernelHandlers());
        handleRef.current = result;
        jobIdRef.current = result.jobId;
        await result.done;
        setWasmOfflineReady(result.cachedWasm || hasCachedWasm(cellsPayload, current.files));
        return;
      }

      const handle = await executeNotebook(req, kernelHandlers());
      handleRef.current = handle;
      jobIdRef.current = handle.jobId;
      await handle.done;
    } catch (err) {
      setBusy(false);
      setKernelError(true);
      showToast(err instanceof Error ? err.message : 'execute failed');
    } finally {
      setBusy(false);
    }
  }, [kernelHandlers, showToast]);

  const runCell = useCallback(async (index: number, after: 'advance' | 'stay' | 'insert' = 'stay') => {
    const current = docRef.current;
    if (!current) return;
    const cell = current.cells[index];
    if (!cell || cell.type !== 'code') return;
    await runJob('cell', index);
    if (after === 'advance') {
      const next = index + 1;
      if (next >= (docRef.current?.cells.length ?? 0)) {
        patchDoc((prev) => ({
          ...prev,
          cells: [...prev.cells, { id: createCellId(), type: 'code', source: '', status: 'idle' }],
        }));
        setFocusIndex(next);
      } else {
        setFocusIndex(next);
      }
    } else if (after === 'insert') {
      patchDoc((prev) => {
        const cells = [...prev.cells];
        cells.splice(index + 1, 0, { id: createCellId(), type: 'code', source: '', status: 'idle' });
        return { ...prev, cells };
      });
      setFocusIndex(index + 1);
    }
  }, [patchDoc, runJob]);

  const runAll = useCallback(async () => {
    await runJob('all');
  }, [runJob]);

  runCellRef.current = runCell;
  runAllRef.current = runAll;

  const stopJob = useCallback(async () => {
    try {
      if (handleRef.current) await handleRef.current.cancel();
      else await cancelJob(sessionRef.current, jobIdRef.current ?? undefined);
    } catch {
      /* idempotent */
    }
    setBusy(false);
  }, []);

  const restart = useCallback(async () => {
    try {
      await restartKernel(sessionRef.current);
    } catch {
      /* still rotate the local session id */
    }
    setSessionId(resetSessionId());
    setBusy(false);
    setKernelError(false);
    setDiagnostics({});
    setDoc((prev) => (prev ? { ...prev, cells: prev.cells.map(emptyOutputs) } : prev));
  }, []);

  const resetOriginal = useCallback(async () => {
    if (route.kind !== 'curated') return;
    deleteStoredNotebook(curatedId(route.slug));
    await restart();
    await openCurated(route.slug);
    setEditedLocally(false);
  }, [openCurated, restart, route]);

  const forkNotebook = useCallback(() => {
    const current = docRef.current;
    if (!current) return;
    const copy = cloneDoc(current);
    copy.metadata.title = `${copy.metadata.title} (fork)`;
    copy.metadata.slug = `local-${copy.metadata.slug}`;
    const id = newLocalId();
    persistNow(id, copy);
    applyDoc(copy, id, true);
    navigate(localPath(id));
  }, [applyDoc, navigate, persistNow]);

  const exportDnb = useCallback(() => {
    const current = docRef.current;
    if (!current) return;
    downloadText(`${current.metadata.slug}.dnb.json`, serializeNotebook(current, 'session'), 'application/json');
  }, []);

  const exportBlood = useCallback(() => {
    const current = docRef.current;
    if (!current) return;
    downloadText(`${current.metadata.slug}.blood`, exportToBlood(current), 'text/plain');
  }, []);

  const exportHtml = useCallback(() => {
    const current = docRef.current;
    if (!current) return;
    try {
      downloadHtmlReport(current, `${current.metadata.slug}.html`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'html export failed');
    }
  }, [showToast]);

  const exportWasm = useCallback(async () => {
    const current = docRef.current;
    if (!current) return;
    try {
      const cells = current.cells.map((c) => ({ id: c.id, type: c.type, source: c.source }));
      const result = await compileToWasm({
        mode: 'all',
        cells,
        files: current.files,
      });
      if (!result.ok) {
        const map: Record<string, Diagnostic[]> = {};
        for (const d of result.diagnostics) {
          if (!d.cellId) continue;
          map[d.cellId] = [...(map[d.cellId] ?? []), d];
        }
        setDiagnostics(map);
        showToast(result.message || 'wasm compile failed');
        return;
      }
      downloadBytes(`${current.metadata.slug}.wasm`, result.bytes, 'application/wasm');
      setWasmOfflineReady(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'wasm export failed');
    }
  }, [showToast]);

  const shareNotebook = useCallback(async () => {
    const current = docRef.current;
    if (!current) return;
    const result = buildShareUrl(current, window.location.origin);
    if (!result.ok) {
      showToast(result.reason || 'Notebook too large to share as a link — download .dnb.json.');
      return;
    }
    try {
      await navigator.clipboard.writeText(result.hash);
      showToast('share link copied');
    } catch {
      showToast(result.hash);
    }
  }, [showToast]);

  const runCheck = useCallback(async () => {
    const current = docRef.current;
    if (!current) return;
    try {
      const res = await checkNotebook({
        sessionId: sessionRef.current,
        cells: current.cells.map((c) => ({ id: c.id, type: c.type, source: c.source })),
        files: current.files,
      });
      const map: Record<string, Diagnostic[]> = {};
      for (const d of res.diagnostics) {
        if (!d.cellId) continue;
        map[d.cellId] = [...(map[d.cellId] ?? []), d];
      }
      setDiagnostics(map);
      showToast(res.ok ? 'check clean' : 'check found diagnostics');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'check failed');
    }
  }, [showToast]);

  checkRef.current = runCheck;

  const splitCell = useCallback((index: number) => {
    const current = docRef.current;
    if (!current) return;
    const cell = current.cells[index];
    if (!cell) return;
    const handle = cellHandles.current.get(cell.id);
    const offset = Math.max(0, Math.min(handle?.getCursorOffset() ?? cell.source.length, cell.source.length));
    const before = cell.source.slice(0, offset);
    const after = cell.source.slice(offset);
    patchDoc((prev) => {
      const cells = [...prev.cells];
      cells[index] = { ...cells[index], source: before, outputs: [], executionCount: null, durationMs: null, status: 'idle' };
      cells.splice(index + 1, 0, {
        id: createCellId(),
        type: cell.type,
        source: after,
        status: 'idle',
      });
      return { ...prev, cells };
    });
    setFocusIndex(index + 1);
  }, [patchDoc]);

  const mergeBelow = useCallback((index: number) => {
    const current = docRef.current;
    if (!current) return;
    const cell = current.cells[index];
    const next = current.cells[index + 1];
    if (!cell || !next) {
      showToast('no cell below to merge');
      return;
    }
    if (cell.type !== next.type) {
      showToast('merge needs adjacent cells of the same type');
      return;
    }
    const joined = cell.source && next.source && !cell.source.endsWith('\n')
      ? `${cell.source}\n${next.source}`
      : `${cell.source}${next.source}`;
    patchDoc((prev) => {
      const cells = [...prev.cells];
      cells[index] = {
        ...cells[index],
        source: joined,
        outputs: [],
        executionCount: null,
        durationMs: null,
        status: 'idle',
      };
      cells.splice(index + 1, 1);
      return { ...prev, cells };
    });
    setFocusIndex(index);
  }, [patchDoc, showToast]);

  const deleteCell = useCallback((index: number) => {
    const current = docRef.current;
    if (!current || current.cells.length <= 1) return;
    const cell = current.cells[index];
    if (!cell) return;
    deletedStack.current.push({ index, cell, focusIndex: focusIndexRef.current });
    patchDoc((prev) => {
      if (prev.cells.length <= 1) return prev;
      return { ...prev, cells: prev.cells.filter((_, i) => i !== index) };
    });
    setFocusIndex(Math.max(0, Math.min(index, current.cells.length - 2)));
    setDeletedToast(true);
  }, [patchDoc]);

  const undoDelete = useCallback(() => {
    const entry = deletedStack.current.pop();
    if (!entry) return;
    patchDoc((prev) => {
      const cells = [...prev.cells];
      const at = Math.max(0, Math.min(entry.index, cells.length));
      cells.splice(at, 0, entry.cell);
      return { ...prev, cells };
    });
    setFocusIndex(entry.index);
    if (deletedStack.current.length === 0) setDeletedToast(false);
  }, [patchDoc]);

  undoDeleteRef.current = undoDelete;
  splitRef.current = splitCell;
  mergeRef.current = mergeBelow;

  const jumpSymbol = useCallback((symbol: NotebookSymbol) => {
    setFocusIndex(symbol.cellIndex);
    const node = document.querySelector(`[data-cell-index="${symbol.cellIndex}"]`);
    node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => {
      const cell = docRef.current?.cells[symbol.cellIndex];
      if (cell) cellHandles.current.get(cell.id)?.focusEditor();
    }, 80);
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    void (async () => {
      await Promise.all([
        loadCatalog(),
        pingHealth(),
        document.fonts.ready.catch(() => undefined),
      ]);
      refreshLocals();
      setReady(true);
      readyWaiters.current.splice(0).forEach((fn) => fn());
    })();
  }, [loadCatalog, pingHealth, refreshLocals]);

  useEffect(() => {
    if (!ready) return;
    if (route.kind === 'gallery') {
      loadedKeyRef.current = 'gallery';
      return;
    }
    if (route.kind === 'curated') {
      const key = `curated:${route.slug}`;
      if (loadedKeyRef.current === key) return;
      loadedKeyRef.current = key;
      void openCurated(route.slug);
      return;
    }
    if (route.kind === 'local') {
      const key = route.id;
      if (loadedKeyRef.current === key) return;
      loadedKeyRef.current = key;
      openLocal(route.id);
      return;
    }
    if (route.kind === 'share') {
      const key = `share:${window.location.hash}`;
      if (loadedKeyRef.current === key) return;
      loadedKeyRef.current = key;
      const parsed = decodeShareHash(window.location.hash);
      if (!parsed) {
        setLoadError('share link invalid');
        return;
      }
      const id = newLocalId();
      persistNow(id, parsed);
      applyDoc(parsed, id, true);
      loadedKeyRef.current = id;
      navigate(localPath(id));
    }
  }, [ready, route, openCurated, openLocal, persistNow, applyDoc, navigate]);

  useEffect(() => {
    if (!doc || !storageId) return;
    const t = window.setTimeout(() => persistNow(storageId, doc), 400);
    return () => window.clearTimeout(t);
  }, [doc, storageId, persistNow]);

  useEffect(() => {
    const save = () => {
      if (docRef.current && storageRef.current) persistNow(storageRef.current, docRef.current);
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') save();
    };
    window.addEventListener('beforeunload', save);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('beforeunload', save);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [persistNow]);

  useEffect(() => {
    writeUiState({ sidebarOpen });
  }, [sidebarOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(true);
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (docRef.current && storageRef.current) persistNow(storageRef.current, docRef.current);
        showToast('saved locally');
      }
      if (mod && e.shiftKey && e.key === 'Enter') {
        e.preventDefault();
        void runAllRef.current();
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void checkRef.current();
      }
      if (mod && e.shiftKey && (e.key === '-' || e.key === '_')) {
        if (!isTypingTarget(e.target)) {
          e.preventDefault();
          splitRef.current(focusIndexRef.current);
        }
      }
      if (e.key === 'M' && e.shiftKey && !mod && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        mergeRef.current(focusIndexRef.current);
      }
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey && !isTypingTarget(e.target)) {
        if (deletedStack.current.length > 0) {
          e.preventDefault();
          undoDeleteRef.current();
        }
      }
      if (e.key === 'Escape') {
        if (paletteOpenRef.current) {
          setPaletteOpen(false);
          return;
        }
        if (sidebarOpenRef.current) {
          setSidebarOpen(false);
          return;
        }
        if (busyRef.current) {
          void stopJob();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [persistNow, showToast, stopJob]);

  useEffect(() => {
    const api: DnAutomation = {
      ready: () =>
        ready
          ? Promise.resolve()
          : new Promise((resolve) => {
              readyWaiters.current.push(resolve);
            }),
      openNotebook: (slug: string) => openNotebookRef.current(slug),
      runCell: (index: number) => runCellRef.current(index, 'stay'),
      runAll: () => runAllRef.current(),
      focusCell: (index: number) => setFocusIndex(index),
      getState: () => ({
        slug: docRef.current?.metadata.slug ?? null,
        busy: busyRef.current,
        cells: (docRef.current?.cells ?? []).map((cell) => ({
          id: cell.id,
          type: cell.type,
          status: cell.status ?? 'idle',
          outputCount: cell.outputs?.length ?? 0,
        })),
      }),
    };
    window.__dn = api;
    return () => {
      if (window.__dn === api) delete window.__dn;
    };
  }, [ready]);

  const paletteActions: PaletteAction[] = useMemo(() => {
    const actions: PaletteAction[] = [
      { id: 'gallery', label: 'open gallery', run: () => navigate('/') },
      { id: 'run-all', label: 'run all', hint: 'Ctrl/Cmd+Shift+Enter', run: () => void runAll() },
      { id: 'check', label: 'check notebook', hint: 'Ctrl/Cmd+Shift+C', run: () => void runCheck() },
      { id: 'split', label: 'split cell at cursor', hint: 'Ctrl/Cmd+Shift+-', run: () => splitCell(focusIndex) },
      { id: 'merge', label: 'merge with cell below', hint: 'Shift+M', run: () => mergeBelow(focusIndex) },
      { id: 'stop', label: 'stop', run: () => void stopJob() },
      { id: 'restart', label: 'restart', run: () => void restart() },
      { id: 'new', label: 'new blank notebook', run: newBlank },
      { id: 'export-dnb', label: 'export .dnb.json', run: exportDnb },
      { id: 'export-blood', label: 'export .blood', run: exportBlood },
      { id: 'export-html', label: 'export .html report', run: exportHtml },
      { id: 'export-wasm', label: 'export .wasm (wasi)', run: () => void exportWasm() },
      { id: 'share', label: 'share link', run: () => void shareNotebook() },
      { id: 'fork', label: 'fork notebook', run: forkNotebook },
      { id: 'engine-native', label: 'engine native', run: () => setEngineMode('native') },
      { id: 'engine-wasm', label: 'engine wasm', run: () => setEngineMode('wasm') },
    ];
    if (route.kind === 'curated') {
      actions.push({ id: 'reset', label: 'reset to original', run: () => void resetOriginal() });
    }
    catalog.forEach((nb) => {
      actions.push({
        id: `open-${nb.slug}`,
        label: `open ${nb.slug}`,
        run: () => void openNotebook(nb.slug),
      });
    });
    return actions;
  }, [catalog, exportBlood, exportDnb, exportHtml, exportWasm, focusIndex, forkNotebook, mergeBelow, navigate, newBlank, openNotebook, resetOriginal, restart, route, runAll, runCheck, shareNotebook, splitCell, stopJob]);

  const title = doc?.metadata.title ?? 'Death Notes';

  return (
    <div className="dn-app" data-gallery={gallery ? 'true' : 'false'}>
      <div className="dn-grain" />
      <div className="dn-grain-paper" />
      <Header
        gallery={gallery}
        title={title}
        editedLocally={editedLocally && !gallery}
        kernelStatus={kernelStatus}
        bloodVersion={bloodVersion}
        busy={busy}
        canReset={route.kind === 'curated'}
        engineMode={engineMode}
        wasmOfflineReady={wasmOfflineReady}
        wasmBlockedReason={wasmBlockedReason}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onGallery={() => navigate('/')}
        onNotebook={() => {
          if (doc && storageId?.startsWith('local:')) navigate(localPath(storageId));
          else if (doc) navigate(`/n/${doc.metadata.slug}`);
          else void openNotebook('house-prices');
        }}
        onRunAll={() => void runAll()}
        onStop={() => void stopJob()}
        onRestart={() => void restart()}
        onCheck={() => void runCheck()}
        onExportDnb={exportDnb}
        onExportBlood={exportBlood}
        onExportHtml={exportHtml}
        onExportWasm={() => void exportWasm()}
        onShare={() => void shareNotebook()}
        onFork={forkNotebook}
        onReset={() => void resetOriginal()}
        onEngineMode={setEngineMode}
      />

        <div className="dn-shell">
          <Sidebar
            open={sidebarOpen}
            catalog={catalog}
            catalogError={catalogError}
            locals={locals}
            activeSlug={route.kind === 'curated' ? route.slug : null}
            activeLocalId={route.kind === 'local' ? route.id : null}
            notebookOpen={!gallery && !!doc}
            symbols={symbols}
            onClose={() => setSidebarOpen(false)}
            onNewBlank={newBlank}
            onImport={(file) => void importFile(file)}
            onOpenCurated={(slug) => {
              setSidebarOpen(false);
              void openCurated(slug);
            }}
            onOpenLocal={(id) => {
              setSidebarOpen(false);
              openLocal(id);
            }}
            onRetryCatalog={() => void loadCatalog()}
            onJumpSymbol={jumpSymbol}
          />
      {gallery ? (
        <GalleryHero
          catalog={catalog}
          onOpen={(slug, run) => void openNotebook(slug, run)}
          onNewBlank={newBlank}
          onImport={(file) => void importFile(file)}
        />
      ) : (
          <main className="dn-main">
            {kernelDead && (
              <div className="dn-banner" data-tone="warn">
                Kernel unavailable.{' '}
                <button type="button" className="dn-text-btn" onClick={() => void pingHealth()}>
                  retry
                </button>
              </div>
            )}
            {saveError && <div className="dn-banner" data-tone="warn">{saveError}</div>}
            {loadError && <div className="dn-banner" data-tone="warn">{loadError}</div>}
            {doc && (
              <DataFilesBar
                files={doc.files ?? []}
                onChange={setFiles}
                onToast={showToast}
              />
            )}
            {doc?.cells.map((cell, index) => (
              <CellItem
                key={cell.id}
                ref={(handle) => {
                  if (handle) cellHandles.current.set(cell.id, handle);
                  else cellHandles.current.delete(cell.id);
                }}
                cell={cell}
                index={index}
                focused={index === focusIndex}
                diagnostics={diagnostics[cell.id] ?? []}
                getSymbols={getSymbols}
                onFocus={() => setFocusIndex(index)}
                onChange={(source) => updateCell(index, { source })}
                onRun={() => void runCell(index, 'stay')}
                onRunAdvance={() => void runCell(index, 'advance')}
                onRunInsert={() => void runCell(index, 'insert')}
                onRunAbove={() => void runJob('above', index)}
                onAdd={(type, where) => {
                  patchDoc((prev) => {
                    const cells = [...prev.cells];
                    const at = where === 'above' ? index : index + 1;
                    cells.splice(at, 0, { id: createCellId(), type, source: type === 'markdown' ? '' : '', status: 'idle' });
                    return { ...prev, cells };
                  });
                  setFocusIndex(where === 'above' ? index : index + 1);
                }}
                onMove={(dir) => {
                  patchDoc((prev) => {
                    const next = index + dir;
                    if (next < 0 || next >= prev.cells.length) return prev;
                    const cells = [...prev.cells];
                    const [item] = cells.splice(index, 1);
                    cells.splice(next, 0, item);
                    return { ...prev, cells };
                  });
                  setFocusIndex(Math.max(0, index + dir));
                }}
                onDuplicate={() => {
                  patchDoc((prev) => {
                    const cells = [...prev.cells];
                    const copy = { ...cells[index], id: createCellId(), outputs: [], executionCount: null, durationMs: null, status: 'idle' as CellStatus };
                    cells.splice(index + 1, 0, copy);
                    return { ...prev, cells };
                  });
                }}
                onDelete={() => deleteCell(index)}
                onSplit={() => splitCell(index)}
                onMergeBelow={() => mergeBelow(index)}
              />
            ))}
            <div className="dn-add-row">
              <button
                type="button"
                className="dn-box-btn"
                onClick={() => {
                  patchDoc((prev) => ({
                    ...prev,
                    cells: [...prev.cells, { id: createCellId(), type: 'code', source: '', status: 'idle' }],
                  }));
                }}
              >
                add code
              </button>
              <button
                type="button"
                className="dn-box-btn"
                onClick={() => {
                  patchDoc((prev) => ({
                    ...prev,
                    cells: [...prev.cells, { id: createCellId(), type: 'markdown', source: '', status: 'idle' }],
                  }));
                }}
              >
                add markdown
              </button>
              {doc && (
                <button
                  type="button"
                  className="dn-text-btn"
                  onClick={() => void runCheck()}
                >
                  check
                </button>
              )}
            </div>
          </main>
      )}
        </div>

      <CommandPalette open={paletteOpen} actions={paletteActions} onClose={() => setPaletteOpen(false)} />
      {toast && <div className="dn-toast">{toast}</div>}
      {deletedToast && (
        <div className="dn-toast dn-undo-toast">
          cell deleted ·{' '}
          <button type="button" className="dn-text-btn" onClick={undoDelete}>
            undo
          </button>
        </div>
      )}
    </div>
  );
}
