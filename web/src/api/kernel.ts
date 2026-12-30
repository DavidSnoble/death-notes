/**
 * Kernel HTTP + SSE client.
 *
 * All calls are same-origin against `/api/*`; in dev, Vite proxies to the
 * loopback kernel. `executeNotebook` starts a job, then streams
 * `/api/jobs/:jobId/events` and dispatches typed handler callbacks. The returned
 * `done` promise always settles — a lost job, a dead stream or a stalled kernel
 * all resolve instead of leaving the UI spinning on `[*]`.
 */

import type {
  CellDoneEvent,
  CellOutput,
  Diagnostic,
  ExecuteMode,
  ExecuteRequest,
  HealthResponse,
  KernelEventHandlers,
  NotebookDoc,
  NotebookFile,
  NotebookSummary,
} from '../types';
import { parseNotebook } from '../format/dnb';

export const API_BASE = '';
/** Server default is 10 s; this is the client-side ceiling. */
export const DEFAULT_TIMEOUT_MS = 10000;
export const MAX_TIMEOUT_MS = 60000;
/** Silence (no SSE frames at all) before we declare the job lost. */
export const DEFAULT_STALL_TIMEOUT_MS = 90000;

export class KernelApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'KernelApiError';
    this.status = status;
    this.code = code;
  }
}

export type ExecuteHandle = {
  jobId: string;
  cancel: () => Promise<void>;
  done: Promise<void>;
};

export interface ExecuteOptions {
  /** Override the silence watchdog. */
  stallTimeoutMs?: number;
  /** Called once if the job never reached a terminal event. */
  onStalled?: (reason: string) => void;
}

/* ------------------------------------------------------------------ *
 * plumbing
 * ------------------------------------------------------------------ */

function url(path: string): string {
  return `${API_BASE}${path}`;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorFromBody(status: number, body: unknown, fallback: string): KernelApiError {
  if (typeof body === 'object' && body !== null) {
    const record = body as Record<string, unknown>;
    const code = typeof record.error === 'string' ? record.error : 'http_error';
    const message = typeof record.message === 'string' ? record.message : fallback;
    return new KernelApiError(status, code, message);
  }
  return new KernelApiError(status, 'http_error', fallback);
}

async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url(path), {
      ...init,
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
      credentials: 'same-origin',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new KernelApiError(0, 'network_error', `Cannot reach the kernel: ${detail}`);
  }

  const body = await readJson(response);
  if (!response.ok) {
    throw errorFromBody(response.status, body, `Kernel request failed (${response.status}).`);
  }
  return body;
}

/* ------------------------------------------------------------------ *
 * REST
 * ------------------------------------------------------------------ */

export async function fetchHealth(): Promise<HealthResponse> {
  const body = await requestJson('/api/health');
  if (typeof body !== 'object' || body === null) {
    throw new KernelApiError(0, 'bad_response', 'Kernel health response was empty.');
  }
  const record = body as Record<string, unknown>;
  return {
    ok: record.ok !== false,
    schemaVersion: typeof record.schemaVersion === 'number' ? record.schemaVersion : 1,
    bloodVersion: typeof record.bloodVersion === 'string' ? record.bloodVersion : '',
    kernel: record.kernel === 'busy' || record.kernel === 'dead' ? record.kernel : 'ready',
    sandbox: typeof record.sandbox === 'string' ? record.sandbox : undefined,
  };
}

export async function fetchNotebooks(): Promise<NotebookSummary[]> {
  const body = await requestJson('/api/notebooks');
  if (typeof body !== 'object' || body === null) return [];
  const list = (body as { notebooks?: unknown }).notebooks;
  if (!Array.isArray(list)) return [];
  const summaries: NotebookSummary[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.slug !== 'string') continue;
    summaries.push({
      slug: record.slug,
      title: typeof record.title === 'string' ? record.title : record.slug,
      description: typeof record.description === 'string' ? record.description : '',
      tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === 'string') : [],
      bloodVersion: typeof record.bloodVersion === 'string' ? record.bloodVersion : '',
      cellCount: typeof record.cellCount === 'number' ? record.cellCount : undefined,
    });
  }
  return summaries;
}

export async function fetchNotebook(slug: string): Promise<NotebookDoc> {
  const body = await requestJson(`/api/notebooks/${encodeURIComponent(slug)}`);
  const candidate =
    typeof body === 'object' && body !== null && 'notebook' in (body as Record<string, unknown>)
      ? (body as Record<string, unknown>).notebook
      : body;
  try {
    return parseNotebook(candidate);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new KernelApiError(0, 'invalid_notebook', detail);
  }
}

export async function checkNotebook(req: {
  sessionId: string;
  cells: ExecuteRequest['cells'];
  targetCellId?: string;
  files?: NotebookFile[];
}): Promise<{ ok: boolean; diagnostics: Diagnostic[] }> {
  const body = await requestJson('/api/check', {
    method: 'POST',
    body: JSON.stringify({
      sessionId: req.sessionId,
      cells: req.cells,
      ...(req.targetCellId ? { targetCellId: req.targetCellId } : {}),
      ...(req.files && req.files.length > 0 ? { files: req.files } : {}),
    }),
  });
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const diagnostics = Array.isArray(record.diagnostics)
    ? (record.diagnostics.filter(isDiagnostic) as Diagnostic[])
    : [];
  return { ok: record.ok !== false && diagnostics.every((d) => d.severity !== 'error'), diagnostics };
}

function isDiagnostic(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.message === 'string';
}

export async function cancelJob(sessionId: string, jobId?: string): Promise<void> {
  await requestJson('/api/cancel', {
    method: 'POST',
    body: JSON.stringify(jobId ? { sessionId, jobId } : { sessionId }),
  });
}

/* ------------------------------------------------------------------ *
 * wasm export
 * ------------------------------------------------------------------ */

export interface CompileToWasmRequest {
  cells: ExecuteRequest['cells'];
  mode?: ExecuteMode;
  targetCellId?: string;
  files?: NotebookFile[];
}

export type CompileToWasmResult =
  | { ok: true; bytes: Uint8Array; cached: boolean; compileMs: number }
  | { ok: false; diagnostics: Diagnostic[]; message: string };

function diagnosticsFromBody(body: unknown): Diagnostic[] {
  if (typeof body !== 'object' || body === null) return [];
  const list = (body as Record<string, unknown>).diagnostics;
  if (!Array.isArray(list)) return [];
  const out: Diagnostic[] = [];
  for (const entry of list) {
    if (!isDiagnostic(entry)) continue;
    const record = entry as Record<string, unknown>;
    out.push({
      severity: record.severity === 'warning' ? 'warning' : 'error',
      code: str(record.code, 'error'),
      message: str(record.message),
      cellId: typeof record.cellId === 'string' ? record.cellId : null,
      line: num(record.line, 1),
      column: num(record.column, 1),
      ...(typeof record.endLine === 'number' ? { endLine: record.endLine } : {}),
      ...(typeof record.endColumn === 'number' ? { endColumn: record.endColumn } : {}),
      rendered: str(record.rendered, str(record.message)),
    });
  }
  return out;
}

/**
 * Compile the stitched notebook to a `wasm32-wasip1` module.
 *
 * `POST /api/export-wasm` answers with raw `application/wasm` bytes on success
 * (plus `X-DN-Cached` / `X-DN-Compile-Ms` headers) and a JSON body with mapped
 * diagnostics on failure. A compile failure is a normal result, not a throw: the
 * caller wants the diagnostics to render as cell-local squiggles.
 */
export async function compileToWasm(req: CompileToWasmRequest): Promise<CompileToWasmResult> {
  const payload = {
    cells: req.cells,
    ...(req.mode ? { mode: req.mode } : {}),
    ...(req.targetCellId ? { targetCellId: req.targetCellId } : {}),
    ...(req.files && req.files.length > 0 ? { files: req.files } : {}),
  };

  let response: Response;
  try {
    response = await fetch(url('/api/export-wasm'), {
      method: 'POST',
      headers: { Accept: 'application/wasm, application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'same-origin',
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new KernelApiError(0, 'network_error', `Cannot reach the kernel: ${detail}`);
  }

  if (response.ok) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0) {
      return { ok: false, diagnostics: [], message: 'The kernel returned an empty wasm module.' };
    }
    // Accept both header spellings: `X-DN-*` (short) and `X-DeathNotes-*`
    // (what server/index.mjs sends today).
    const cachedHeader = response.headers.get('X-DN-Cached') ?? response.headers.get('X-DeathNotes-Cached');
    const compileHeader =
      response.headers.get('X-DN-Compile-Ms') ?? response.headers.get('X-DeathNotes-Compile-Ms');
    const compileMs = compileHeader !== null && Number.isFinite(Number(compileHeader)) ? Number(compileHeader) : 0;
    return {
      ok: true,
      bytes,
      cached: cachedHeader === '1' || cachedHeader === 'true',
      compileMs,
    };
  }

  const body = await readJson(response);
  const diagnostics = diagnosticsFromBody(body);
  const fallback =
    response.status === 404
      ? 'This kernel build cannot export WebAssembly yet.'
      : `Wasm compilation failed (${response.status}).`;
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const message = typeof record.message === 'string' && record.message ? record.message : fallback;
  return { ok: false, diagnostics, message };
}

/** Drop session state; resolves with the new session id. */
export async function restartKernel(sessionId: string): Promise<string> {
  const body = await requestJson('/api/restart', {
    method: 'POST',
    body: JSON.stringify({ sessionId }),
  });
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  return typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : sessionId;
}

/* ------------------------------------------------------------------ *
 * SSE
 * ------------------------------------------------------------------ */

function parseEventData(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asOutput(value: unknown): CellOutput | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const outputType = str(record.outputType);
  if (!outputType) return null;
  const data = typeof record.data === 'object' && record.data !== null ? record.data : { 'text/plain': '' };
  return { outputType: outputType as CellOutput['outputType'], data: data as CellOutput['data'] };
}

function asCellDone(record: Record<string, unknown>): CellDoneEvent {
  const status = str(record.status);
  const outputs = Array.isArray(record.outputs)
    ? record.outputs.map(asOutput).filter((out): out is CellOutput => out !== null)
    : [];
  return {
    cellId: str(record.cellId),
    status: status === 'error' || status === 'cancelled' ? status : 'ok',
    executionCount: typeof record.executionCount === 'number' ? record.executionCount : null,
    durationMs: num(record.durationMs),
    outputs,
    diagnostics: Array.isArray(record.diagnostics)
      ? (record.diagnostics.filter(isDiagnostic) as Diagnostic[])
      : undefined,
  };
}

/**
 * Start a job and stream its events.
 *
 * Resolves once the job is accepted (so the caller can render a running cell
 * immediately); `done` settles on `done` / `fail` / `job_lost`, a dead stream,
 * or the stall watchdog. `cancel()` posts `/api/cancel` and closes the stream.
 */
export async function executeNotebook(
  req: ExecuteRequest,
  handlers: KernelEventHandlers,
  options: ExecuteOptions = {},
): Promise<ExecuteHandle> {
  const payload = {
    sessionId: req.sessionId,
    mode: req.mode,
    ...(req.targetCellId ? { targetCellId: req.targetCellId } : {}),
    cells: req.cells,
    ...(req.files && req.files.length > 0 ? { files: req.files } : {}),
    timeoutMs: Math.min(Math.max(req.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1000), MAX_TIMEOUT_MS),
  };

  const body = await requestJson('/api/execute', { method: 'POST', body: JSON.stringify(payload) });
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const jobId = str(record.jobId);
  if (!jobId) {
    throw new KernelApiError(0, 'bad_response', 'The kernel accepted the job but returned no jobId.');
  }

  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;

  let settled = false;
  let stalled = false;
  let source: EventSource | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const clearStallTimer = () => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  const closeSource = () => {
    if (source) {
      source.close();
      source = null;
    }
    clearStallTimer();
  };

  const finish = () => {
    if (settled) return;
    settled = true;
    closeSource();
    resolveDone();
  };

  const armStallTimer = () => {
    clearStallTimer();
    if (settled) return;
    stallTimer = setTimeout(() => {
      if (settled) return;
      stalled = true;
      try {
        handlers.onJobLost?.({ jobId });
      } catch {
        /* handler errors must not break the stream */
      }
      options.onStalled?.('Kernel stopped responding; the job was abandoned.');
      finish();
    }, stallTimeoutMs);
  };

  const terminal = (event: 'done' | 'fail' | 'job_lost', data: Record<string, unknown> | null) => {
    if (settled) return;
    if (event === 'done' && data) {
      const status = str(data.status);
      handlers.onDone?.({
        jobId: str(data.jobId, jobId),
        status: status === 'error' || status === 'cancelled' ? status : 'ok',
        cached: data.cached === true,
        compileMs: typeof data.compileMs === 'number' ? data.compileMs : undefined,
        runMs: typeof data.runMs === 'number' ? data.runMs : undefined,
      });
    } else if (event === 'fail' && data) {
      handlers.onFail?.({
        jobId: str(data.jobId, jobId),
        error: str(data.error, 'execution_failed'),
        message: str(data.message, 'Execution failed.'),
      });
    } else {
      handlers.onJobLost?.({ jobId });
    }
    finish();
  };

  const dispatch = (event: string, data: Record<string, unknown> | null) => {
    if (settled) return;
    armStallTimer();
    if (!data) {
      if (event === 'done' || event === 'fail' || event === 'job_lost') terminal(event, null);
      return;
    }
    switch (event) {
      case 'status': {
        const status = str(data.status);
        handlers.onStatus?.({
          jobId: str(data.jobId, jobId),
          cellId: str(data.cellId),
          status: status === 'running' ? 'running' : 'queued',
        });
        break;
      }
      case 'stdout':
        handlers.onStdout?.({ cellId: str(data.cellId), text: str(data.text) });
        break;
      case 'stderr':
        handlers.onStderr?.({ cellId: str(data.cellId), text: str(data.text) });
        break;
      case 'diagnostic': {
        if (isDiagnostic(data)) handlers.onDiagnostic?.(data as unknown as Diagnostic);
        break;
      }
      case 'display': {
        const output = asOutput(data.output);
        if (output) handlers.onDisplay?.({ cellId: str(data.cellId), output });
        break;
      }
      case 'cellDone':
        handlers.onCellDone?.(asCellDone(data));
        break;
      case 'done':
      case 'fail':
      case 'job_lost':
        terminal(event, data);
        break;
      default:
        break;
    }
  };

  const startStream = () => {
    if (settled) return;
    if (typeof EventSource === 'undefined') {
      // No SSE (SSR, test env, ancient browser): settle immediately rather than hang.
      handlers.onFail?.({
        jobId,
        error: 'no_event_source',
        message: 'This browser cannot stream kernel events.',
      });
      finish();
      return;
    }

    const es = new EventSource(url(`/api/jobs/${encodeURIComponent(jobId)}/events`));
    source = es;

    for (const name of ['status', 'stdout', 'stderr', 'diagnostic', 'display', 'cellDone', 'done', 'fail', 'job_lost']) {
      es.addEventListener(name, (event) => {
        const message = event as MessageEvent<string>;
        dispatch(name, parseEventData(message.data));
      });
    }

    // Unnamed `message` frames are not part of the protocol, but treat a
    // JSON-looking frame as a generic event rather than dropping it.
    es.addEventListener('message', (event) => {
      const message = event as MessageEvent<string>;
      const data = parseEventData(message.data);
      if (!data) return;
      const kind = str(data.event) || str(data.type);
      if (kind) dispatch(kind, data);
      else armStallTimer();
    });

    es.addEventListener('error', () => {
      if (settled) return;
      // CLOSED means the browser gave up (e.g. 204 or a non-retriable status).
      // CONNECTING means it will retry and replay buffered events, so wait.
      if (es.readyState === 2 /* EventSource.CLOSED */) {
        handlers.onJobLost?.({ jobId });
        finish();
      }
    });

    armStallTimer();
  };

  startStream();

  return {
    jobId,
    cancel: async () => {
      if (settled) return;
      try {
        await cancelJob(req.sessionId, jobId);
      } catch {
        /* cancel is best-effort; the stream watchdog is the backstop */
      }
    },
    done,
  };
}

/** Convenience for `?wait=1` callers: run a job and resolve with the terminal state. */
export async function executeNotebookWait(req: ExecuteRequest): Promise<{
  ok: boolean;
  jobId: string;
  status: 'ok' | 'error' | 'cancelled';
  cellResults: CellDoneEvent[];
}> {
  const body = await requestJson('/api/execute?wait=1', { method: 'POST', body: JSON.stringify(req) });
  const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const status = str(record.status);
  return {
    ok: record.ok !== false,
    jobId: str(record.jobId),
    status: status === 'error' || status === 'cancelled' ? status : 'ok',
    cellResults: Array.isArray(record.cellResults)
      ? record.cellResults
          .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
          .map(asCellDone)
      : [],
  };
}
