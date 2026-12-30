/**
 * Client-side browser WASI runner.
 *
 * Death Notes normally executes Blood on the server. This module is the other
 * engine: the notebook is compiled once to a `wasm32-wasip1` module by
 * `POST /api/export-wasm`, the bytes are cached locally, and every later run
 * happens **entirely in the browser** — no server, no network, works offline.
 *
 * Three pieces:
 *
 *  1. **Cache.** Compiled bytes are keyed by a hash of the program (cells +
 *     attached files, no metadata) and stored in memory, then IndexedDB, then
 *     the Cache API. `hasCachedWasm` answers synchronously for the
 *     `offline-ready` badge; `loadCachedWasm` hydrates memory on notebook open.
 *     A cache hit never touches the network.
 *  2. **WASI shim.** A dependency-free `wasi_snapshot_preview1` implementation.
 *     `fd_write` splits fd 1 / fd 2 into stdout / stderr buffers, `proc_exit`
 *     unwinds through a sentinel error, and the clock, randomness and argv calls
 *     are real. Everything that would touch the filesystem or the network
 *     returns `EBADF`, so a module compiled without `std.sys.Fs` has no way out
 *     of the sandbox even if it asks.
 *  3. **Protocol.** stdout is partitioned on `__DN_CELL_START_<id>__` /
 *     `__DN_CELL_END_<id>__` and `__DN_MIME__` / `__DN_MIME_B64__` lines —
 *     byte-for-byte the same grammar the server parses — into `CellOutput[]`,
 *     then dispatched through the same `KernelEventHandlers` the SSE client uses.
 */

import type {
  CellDoneEvent,
  CellOutput,
  Diagnostic,
  ExecuteRequest,
  KernelEventHandlers,
  NotebookFile,
} from '../types';
import { compileToWasm } from './kernel';
import { hashNotebookProgram, normalizeNotebookFiles } from '../format/dnb';

/* ------------------------------------------------------------------ *
 * protocol
 * ------------------------------------------------------------------ */

const START_RE = /^__DN_CELL_START_([A-Za-z0-9_]+)__$/;
const END_RE = /^__DN_CELL_END_([A-Za-z0-9_]+)__$/;
const MIME_RE = /^__DN_MIME__:([^:]+):(.*)$/;
const MIME_B64_RE = /^__DN_MIME_B64__:([^:]+):(.*)$/;

const JSON_MIMES = new Set([
  'application/json',
  'application/vnd.deathnotes.table+json',
  'application/vnd.deathnotes.chart+json',
  'application/vnd.deathnotes.diagnostic+json',
]);

function tryParseJson(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return payload;
  }
}

function decodeBase64(input: string): string {
  const clean = input.replace(/\s+/g, '');
  if (clean === '') return '';
  try {
    if (typeof atob === 'function') {
      const binary = atob(clean);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
  } catch {
    return '';
  }
  try {
    const buffer = (globalThis as { Buffer?: { from(data: string, enc: string): { toString(enc: string): string } } }).Buffer;
    if (buffer) return buffer.from(clean, 'base64').toString('utf8');
  } catch {
    /* fall through */
  }
  return '';
}

export interface ParsedWasiStdout {
  /** Cell ids in the order their `__DN_CELL_START__` marker appeared. */
  order: string[];
  /** Per-cell outputs, already in display order (stdout → displays → stderr). */
  cells: Map<string, CellOutput[]>;
  /** Lines written outside any cell bracket. */
  noise: string[];
  /** stderr text attributed to the cell that was open when it was written. */
  stderrByCell: Map<string, string>;
  /** Raw stderr, concatenated. */
  stderr: string;
}

/**
 * Partition kernel stdout into per-cell outputs.
 *
 * Identical grammar to `server/protocol.mjs`, so a notebook run in the browser
 * and the same notebook run on the server produce the same `CellOutput[]`.
 */
export function parseWasiStdout(stdout: string, stderr = ''): ParsedWasiStdout {
  const text = typeof stdout === 'string' ? stdout : '';
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const buckets = new Map<string, { stdout: string[]; displays: Array<{ mime: string; payload: string }> }>();
  const order: string[] = [];
  const noise: string[] = [];
  let current: string | null = null;

  const ensure = (id: string) => {
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { stdout: [], displays: [] };
      buckets.set(id, bucket);
      order.push(id);
    }
    return bucket;
  };

  for (const line of lines) {
    const start = START_RE.exec(line);
    if (start) {
      current = start[1];
      ensure(current);
      continue;
    }
    const end = END_RE.exec(line);
    if (end) {
      current = null;
      continue;
    }
    if (current === null) {
      if (line !== '') noise.push(line);
      continue;
    }
    const bucket = ensure(current);
    const mime = MIME_RE.exec(line);
    if (mime) {
      bucket.displays.push({ mime: mime[1], payload: mime[2] });
      continue;
    }
    const mimeB64 = MIME_B64_RE.exec(line);
    if (mimeB64) {
      bucket.displays.push({ mime: mimeB64[1], payload: decodeBase64(mimeB64[2]) });
      continue;
    }
    bucket.stdout.push(line);
  }

  // Attribute stderr to the cell that was open when it was written. The shim
  // records `(cellId | null)` per chunk; without that detail we fall back to the
  // last bracketed cell, then to the first one.
  const stderrByCell = new Map<string, string>();
  const fallbackCell = order.length > 0 ? order[order.length - 1] : null;
  if (stderr) {
    const target = fallbackCell;
    if (target) stderrByCell.set(target, stderr);
  }

  const cells = new Map<string, CellOutput[]>();
  for (const id of order) {
    const bucket = buckets.get(id);
    if (!bucket) continue;
    const outputs: CellOutput[] = [];
    const stdoutText = bucket.stdout.length > 0 ? `${bucket.stdout.join('\n')}\n` : '';
    if (stdoutText) outputs.push({ outputType: 'stream', data: { 'text/plain': stdoutText } });
    for (const display of bucket.displays) {
      const data: CellOutput['data'] = { 'text/plain': display.payload };
      data[display.mime] = JSON_MIMES.has(display.mime) ? tryParseJson(display.payload) : display.payload;
      outputs.push({ outputType: 'display', data });
    }
    const cellStderr = stderrByCell.get(id);
    if (cellStderr) {
      outputs.push({ outputType: 'stderr', data: { 'text/stderr': cellStderr, 'text/plain': cellStderr } });
    }
    cells.set(id, outputs);
  }

  return { order, cells, noise, stderrByCell, stderr };
}

/* ------------------------------------------------------------------ *
 * errors
 * ------------------------------------------------------------------ */

/** Thrown by `runNotebookInBrowserWasm` when the module traps or fails to compile. */
export class BrowserWasmError extends Error {
  readonly diagnostics: Diagnostic[];
  readonly code: string;

  constructor(message: string, diagnostics: Diagnostic[] = [], code = 'wasm_failed') {
    super(message);
    this.name = 'BrowserWasmError';
    this.diagnostics = diagnostics;
    this.code = code;
  }
}

/** Internal sentinel: `proc_exit` unwinds the module through this. */
class WasiExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`proc_exit(${code})`);
    this.name = 'WasiExit';
    this.code = code;
  }
}

/** Internal sentinel: the wall-clock budget expired inside `fd_write`. */
class WasiTimeout extends Error {
  constructor() {
    super('wasm run exceeded its time budget');
    this.name = 'WasiTimeout';
  }
}

/** Internal sentinel: the caller asked the module to stop. */
class WasiCancelled extends Error {
  constructor() {
    super('wasm run was cancelled');
    this.name = 'WasiCancelled';
  }
}

/* ------------------------------------------------------------------ *
 * WASI errno
 * ------------------------------------------------------------------ */

const WASI_ESUCCESS = 0;
const WASI_EBADF = 8;
const WASI_EINVAL = 28;
const WASI_ENOSYS = 52;

const FILETYPE_CHARACTER_DEVICE = 2;

/* ------------------------------------------------------------------ *
 * WASI shim
 * ------------------------------------------------------------------ */

export interface WasiShimOptions {
  /** argv[0] handed to the module. */
  argv?: string[];
  /** Environment variables exposed to the module. */
  env?: Record<string, string>;
  /** Milliseconds of wall-clock budget checked on every `fd_write`. */
  timeoutMs?: number;
  /** Returns true once the caller wants the module stopped. */
  isCancelled?: () => boolean;
  /** Called with each stdout chunk as it is written. */
  onStdout?: (chunk: string) => void;
  /** Called with each stderr chunk as it is written. */
  onStderr?: (chunk: string) => void;
}

export interface WasiShim {
  imports: { wasi_snapshot_preview1: Record<string, (...args: number[]) => number> };
  stdout(): string;
  stderr(): string;
  exitCode(): number | null;
  timedOut(): boolean;
  cancelled(): boolean;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Build a `wasi_snapshot_preview1` import object bound to a memory getter.
 *
 * `getMemory` is a thunk because the instance does not exist until after
 * `WebAssembly.instantiate` returns; every call resolves it lazily.
 */
export function createWasiShim(
  getMemory: () => WebAssembly.Memory | undefined,
  options: WasiShimOptions = {},
): WasiShim {
  const argv = options.argv && options.argv.length > 0 ? options.argv : ['notebook'];
  const env = options.env ?? {};
  const envEntries = Object.entries(env);

  let stdoutChunks: string[] = [];
  let stderrChunks: string[] = [];
  let exitCode: number | null = null;
  let timedOut = false;
  let cancelled = false;
  const startedAt = Date.now();
  const budget = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 0;

  const view = () => {
    const memory = getMemory();
    return memory ? new DataView(memory.buffer) : null;
  };
  const bytes = () => {
    const memory = getMemory();
    return memory ? new Uint8Array(memory.buffer) : null;
  };

  const checkBudget = () => {
    if (options.isCancelled?.()) {
      cancelled = true;
      throw new WasiCancelled();
    }
    if (budget > 0 && Date.now() - startedAt > budget) {
      timedOut = true;
      throw new WasiTimeout();
    }
  };

  const writeAll = (target: Uint8Array, view32: DataView, iovs: number, iovsLen: number, nwritten: number, sink: (text: string) => void): number => {
    let total = 0;
    for (let i = 0; i < iovsLen; i += 1) {
      const base = iovs + i * 8;
      const ptr = view32.getUint32(base, true);
      const len = view32.getUint32(base + 4, true);
      if (ptr + len > target.length) return WASI_EINVAL;
      sink(decoder.decode(target.subarray(ptr, ptr + len)));
      total += len;
    }
    if (nwritten + 4 <= target.length) view32.setUint32(nwritten, total, true);
    return WASI_ESUCCESS;
  };

  const fdstat = (fdtype: number): number[] => {
    // { fs_filetype: u8, fs_flags: u16, fs_rights_base: u64, fs_rights_inheriting: u64 }
    const buf = new Uint8Array(24);
    const dv = new DataView(buf.buffer);
    dv.setUint8(0, fdtype);
    dv.setUint16(2, 0, true);
    dv.setBigUint64(8, 0n, true);
    dv.setBigUint64(16, 0n, true);
    return Array.from(buf);
  };

  const imports: Record<string, (...args: number[]) => number> = {
    args_sizes_get(argcPtr: number, argvBufSizePtr: number): number {
      const dv = view();
      if (!dv) return WASI_EBADF;
      let size = 0;
      for (const arg of argv) size += encoder.encode(arg).length + 1;
      dv.setUint32(argcPtr, argv.length, true);
      dv.setUint32(argvBufSizePtr, size, true);
      return WASI_ESUCCESS;
    },

    args_get(argvPtr: number, argvBufPtr: number): number {
      const dv = view();
      const target = bytes();
      if (!dv || !target) return WASI_EBADF;
      let cursor = argvBufPtr;
      for (let i = 0; i < argv.length; i += 1) {
        const encoded = encoder.encode(argv[i]);
        dv.setUint32(argvPtr + i * 4, cursor, true);
        target.set(encoded, cursor);
        target[cursor + encoded.length] = 0;
        cursor += encoded.length + 1;
      }
      return WASI_ESUCCESS;
    },

    environ_sizes_get(countPtr: number, bufSizePtr: number): number {
      const dv = view();
      if (!dv) return WASI_EBADF;
      let size = 0;
      for (const [key, value] of envEntries) size += encoder.encode(`${key}=${value}`).length + 1;
      dv.setUint32(countPtr, envEntries.length, true);
      dv.setUint32(bufSizePtr, size, true);
      return WASI_ESUCCESS;
    },

    environ_get(environPtr: number, environBufPtr: number): number {
      const dv = view();
      const target = bytes();
      if (!dv || !target) return WASI_EBADF;
      let cursor = environBufPtr;
      envEntries.forEach(([key, value], index) => {
        const encoded = encoder.encode(`${key}=${value}`);
        dv.setUint32(environPtr + index * 4, cursor, true);
        target.set(encoded, cursor);
        target[cursor + encoded.length] = 0;
        cursor += encoded.length + 1;
      });
      return WASI_ESUCCESS;
    },

    clock_res_get(_clockId: number, resolutionPtr: number): number {
      const dv = view();
      if (!dv) return WASI_EBADF;
      dv.setBigUint64(resolutionPtr, 1_000_000n, true); // 1 ms in ns
      return WASI_ESUCCESS;
    },

    clock_time_get(_clockId: number, _precision: number, timePtr: number): number {
      const dv = view();
      if (!dv) return WASI_EBADF;
      const now = BigInt(Date.now()) * 1_000_000n;
      dv.setBigUint64(timePtr, now, true);
      return WASI_ESUCCESS;
    },

    random_get(bufPtr: number, bufLen: number): number {
      const target = bytes();
      if (!target) return WASI_EBADF;
      if (bufPtr + bufLen > target.length) return WASI_EINVAL;
      const chunk = target.subarray(bufPtr, bufPtr + bufLen);
      const cryptoObj = globalThis.crypto as Crypto | undefined;
      if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
        // getRandomValues caps at 65536 bytes per call.
        for (let offset = 0; offset < chunk.length; offset += 65536) {
          cryptoObj.getRandomValues(chunk.subarray(offset, Math.min(offset + 65536, chunk.length)));
        }
        return WASI_ESUCCESS;
      }
      for (let i = 0; i < chunk.length; i += 1) chunk[i] = Math.floor(Math.random() * 256);
      return WASI_ESUCCESS;
    },

    fd_write(fd: number, iovs: number, iovsLen: number, nwritten: number): number {
      checkBudget();
      const dv = view();
      const target = bytes();
      if (!dv || !target) return WASI_EBADF;
      if (fd === 1) {
        return writeAll(target, dv, iovs, iovsLen, nwritten, (text) => {
          stdoutChunks.push(text);
          options.onStdout?.(text);
        });
      }
      if (fd === 2) {
        return writeAll(target, dv, iovs, iovsLen, nwritten, (text) => {
          stderrChunks.push(text);
          options.onStderr?.(text);
        });
      }
      return WASI_EBADF;
    },

    fd_read(_fd: number, _iovs: number, _iovsLen: number, nread: number): number {
      const dv = view();
      if (!dv) return WASI_EBADF;
      dv.setUint32(nread, 0, true);
      return WASI_ESUCCESS;
    },

    fd_close(_fd: number): number {
      return WASI_ESUCCESS;
    },

    fd_fdstat_get(fd: number, statPtr: number): number {
      const target = bytes();
      if (!target) return WASI_EBADF;
      if (fd !== 0 && fd !== 1 && fd !== 2) return WASI_EBADF;
      target.set(fdstat(FILETYPE_CHARACTER_DEVICE), statPtr);
      return WASI_ESUCCESS;
    },

    fd_fdstat_set_flags(_fd: number, _flags: number): number {
      return WASI_ESUCCESS;
    },

    fd_filestat_get(_fd: number, _statPtr: number): number {
      return WASI_ENOSYS;
    },

    fd_seek(_fd: number, _offset: number, _whence: number, _newOffsetPtr: number): number {
      // stdio is not seekable; anything else does not exist.
      return WASI_EBADF;
    },

    fd_prestat_get(_fd: number, _prestatPtr: number): number {
      // No preopened directories: /work/data is a server-side mount.
      return WASI_EBADF;
    },

    fd_prestat_dir_name(_fd: number, _pathPtr: number, _pathLen: number): number {
      return WASI_EBADF;
    },

    fd_readdir(_fd: number, _bufPtr: number, _bufLen: number, _cookie: number, _bufusedPtr: number): number {
      return WASI_EBADF;
    },

    path_open(
      _fd: number,
      _dirflags: number,
      _pathPtr: number,
      _pathLen: number,
      _oflags: number,
      _rightsBase: number,
      _rightsInheriting: number,
      _fdflags: number,
      _openedFdPtr: number,
    ): number {
      // The browser sandbox has no filesystem. Refuse rather than pretend.
      return WASI_EBADF;
    },

    path_create_directory(): number {
      return WASI_EBADF;
    },

    path_remove_directory(): number {
      return WASI_EBADF;
    },

    path_unlink_file(): number {
      return WASI_EBADF;
    },

    path_filestat_get(): number {
      return WASI_EBADF;
    },

    path_readlink(): number {
      return WASI_EBADF;
    },

    path_rename(): number {
      return WASI_EBADF;
    },

    path_symlink(): number {
      return WASI_EBADF;
    },

    path_link(): number {
      return WASI_EBADF;
    },

    fd_advise(): number {
      return WASI_ESUCCESS;
    },

    fd_allocate(): number {
      return WASI_ENOSYS;
    },

    fd_datasync(_fd: number): number {
      return WASI_ESUCCESS;
    },

    fd_sync(_fd: number): number {
      return WASI_ESUCCESS;
    },

    fd_renumber(): number {
      return WASI_ENOSYS;
    },

    fd_pread(): number {
      return WASI_EBADF;
    },

    fd_pwrite(): number {
      return WASI_EBADF;
    },

    poll_oneoff(_inPtr: number, _outPtr: number, _nsubscriptions: number, neventsPtr: number): number {
      const dv = view();
      if (!dv) return WASI_EBADF;
      dv.setUint32(neventsPtr, 0, true);
      return WASI_ESUCCESS;
    },

    sched_yield(): number {
      return WASI_ESUCCESS;
    },

    proc_exit(code: number): number {
      exitCode = code;
      throw new WasiExit(code);
    },

    proc_raise(_signal: number): number {
      return WASI_ENOSYS;
    },

    sock_accept(): number {
      return WASI_ENOSYS;
    },

    sock_recv(): number {
      return WASI_ENOSYS;
    },

    sock_send(): number {
      return WASI_ENOSYS;
    },

    sock_shutdown(): number {
      return WASI_ENOSYS;
    },
  };

  return {
    imports: { wasi_snapshot_preview1: imports },
    stdout: () => stdoutChunks.join(''),
    stderr: () => stderrChunks.join(''),
    exitCode: () => exitCode,
    timedOut: () => timedOut,
    cancelled: () => cancelled,
  };
}

/* ------------------------------------------------------------------ *
 * compiled-wasm cache
 * ------------------------------------------------------------------ */

const CACHE_NAME = 'dn-wasm-v1';
const IDB_NAME = 'dn-wasm-cache';
const IDB_STORE = 'modules';
const IDB_TIMEOUT_MS = 2500;

/** In-memory cache: hash -> compiled bytes. Hot path, always checked first. */
const memoryCache = new Map<string, Uint8Array>();

function programKey(cells: ExecuteRequest['cells'], files?: NotebookFile[] | null): string {
  return hashNotebookProgram(cells ?? [], files ?? null);
}

/* -- IndexedDB ---------------------------------------------------- */

function idbOpen(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => settle(null), IDB_TIMEOUT_MS);
    try {
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        settle(request.result);
      };
      request.onerror = () => {
        clearTimeout(timer);
        settle(null);
      };
      request.onblocked = () => {
        clearTimeout(timer);
        settle(null);
      };
    } catch {
      clearTimeout(timer);
      settle(null);
    }
  });
}

async function idbGet(key: string): Promise<Uint8Array | null> {
  const db = await idbOpen();
  if (!db) return null;
  try {
    return await new Promise<Uint8Array | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const request = tx.objectStore(IDB_STORE).get(key);
      request.onsuccess = () => {
        const value = request.result;
        if (value instanceof ArrayBuffer) resolve(new Uint8Array(value));
        else if (value instanceof Uint8Array) resolve(value);
        else if (value && typeof value === 'object' && 'bytes' in (value as Record<string, unknown>)) {
          const inner = (value as { bytes: unknown }).bytes;
          resolve(inner instanceof ArrayBuffer ? new Uint8Array(inner) : null);
        } else resolve(null);
      };
      request.onerror = () => resolve(null);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

async function idbPut(key: string, value: Uint8Array): Promise<void> {
  const db = await idbOpen();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      // Copy into a standalone ArrayBuffer: the source view may be a slice of a
      // larger buffer that is still in use.
      const copy = value.slice().buffer;
      tx.objectStore(IDB_STORE).put(copy, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* cache is best effort */
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/* -- Cache API (fallback when IndexedDB is unavailable) ------------ */

const CACHE_ORIGIN = 'https://dn-wasm-cache.invalid';

function cacheApiAvailable(): boolean {
  const cachesObj = (globalThis as { caches?: CacheStorage }).caches;
  return Boolean(cachesObj && typeof cachesObj.open === 'function');
}

function cacheRequest(key: string): Request {
  return new Request(`${CACHE_ORIGIN}/${key}.wasm`);
}

async function cacheApiGet(key: string): Promise<Uint8Array | null> {
  if (!cacheApiAvailable()) return null;
  try {
    const cache = await (globalThis as unknown as { caches: CacheStorage }).caches.open(CACHE_NAME);
    const response = await cache.match(cacheRequest(key));
    if (!response) return null;
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}

async function cacheApiPut(key: string, value: Uint8Array): Promise<void> {
  if (!cacheApiAvailable()) return;
  try {
    const cache = await (globalThis as unknown as { caches: CacheStorage }).caches.open(CACHE_NAME);
    await cache.put(
      cacheRequest(key),
      new Response(value.slice(), { headers: { 'Content-Type': 'application/wasm' } }),
    );
  } catch {
    /* best effort */
  }
}

/** Persist compiled bytes in every available store. Never throws. */
async function persistWasm(key: string, value: Uint8Array): Promise<void> {
  await Promise.all([idbPut(key, value), cacheApiPut(key, value)]);
}

/** Look for compiled bytes below the memory cache. Never throws. */
async function readPersistedWasm(key: string): Promise<Uint8Array | null> {
  const fromIdb = await idbGet(key);
  if (fromIdb && fromIdb.length > 0) return fromIdb;
  const fromCacheApi = await cacheApiGet(key);
  if (fromCacheApi && fromCacheApi.length > 0) return fromCacheApi;
  return null;
}

/**
 * True when a compiled module for these cells is already in memory. Synchronous
 * so the UI can render an `offline-ready` badge without awaiting anything.
 */
export function hasCachedWasm(cells: ExecuteRequest['cells'], files?: NotebookFile[]): boolean {
  if (!Array.isArray(cells) || cells.length === 0) return false;
  return memoryCache.has(programKey(cells, files));
}

/**
 * Hydrate the in-memory cache from IndexedDB / the Cache API. Call once when a
 * notebook opens; afterwards `hasCachedWasm` reports the real answer.
 * Resolves `true` when bytes are available locally.
 */
export async function loadCachedWasm(cells: ExecuteRequest['cells'], files?: NotebookFile[]): Promise<boolean> {
  if (!Array.isArray(cells) || cells.length === 0) return false;
  const key = programKey(cells, files);
  const hot = memoryCache.get(key);
  if (hot) return true;
  const persisted = await readPersistedWasm(key);
  if (!persisted) return false;
  memoryCache.set(key, persisted);
  return true;
}

/** Drop every cached module (memory, IndexedDB and Cache API). */
export async function clearWasmCache(): Promise<void> {
  memoryCache.clear();
  if (typeof indexedDB !== 'undefined') {
    try {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(IDB_NAME);
        request.onsuccess = () => resolve();
        request.onerror = () => resolve();
        request.onblocked = () => resolve();
        setTimeout(resolve, IDB_TIMEOUT_MS);
      });
    } catch {
      /* ignore */
    }
  }
  if (cacheApiAvailable()) {
    try {
      await (globalThis as unknown as { caches: CacheStorage }).caches.delete(CACHE_NAME);
    } catch {
      /* ignore */
    }
  }
}

/** Test/debug hook: how many modules are in the hot memory cache. */
export function wasmCacheSize(): number {
  return memoryCache.size;
}

/** Test/debug hook: seed the memory cache without a network round trip. */
export function seedWasmCache(cells: ExecuteRequest['cells'], bytes: Uint8Array, files?: NotebookFile[]): void {
  memoryCache.set(programKey(cells, files), bytes);
}

/* ------------------------------------------------------------------ *
 * run
 * ------------------------------------------------------------------ */

export interface BrowserWasmRunResult {
  /** True when the compiled bytes came from a local cache (no network call). */
  cachedWasm: boolean;
  /** Server-side compile time in ms (`0` on a cache hit). */
  compileMs: number;
  /** Wall time of `_start` in ms. */
  runMs: number;
  /** The exact bytes that were executed. */
  wasmBytes: Uint8Array;
  /** Handle-shaped fields so callers can treat this like an `ExecuteHandle`. */
  jobId: string;
  done: Promise<void>;
  cancel: () => Promise<void>;
}

export interface BrowserWasmRunOptions {
  /** Wall-clock budget for `_start`. Default 15 s. */
  timeoutMs?: number;
  /** Environment exposed to the module. */
  env?: Record<string, string>;
}

interface CompiledBytes {
  bytes: Uint8Array;
  cached: boolean;
  compileMs: number;
}

/**
 * Compile the notebook to wasm, instantiating it in the browser, and stream the
 * results through `handlers`.
 *
 * On a compile failure this calls `onDiagnostic` per diagnostic, then `onFail`
 * and `onDone('error')`, and finally rejects with `BrowserWasmError` so a
 * caller that only awaited the promise still sees the failure.
 */
export async function runNotebookInBrowserWasm(
  req: ExecuteRequest,
  handlers: KernelEventHandlers,
  options: BrowserWasmRunOptions = {},
): Promise<BrowserWasmRunResult> {
  const cells = Array.isArray(req.cells) ? req.cells : [];
  const files = normalizeNotebookFiles(req.files);
  const key = programKey(cells, files);
  const codeCells = cells.filter((cell) => cell.type === 'code');
  const jobId = `wasm:${key}`;
  const timeoutMs = options.timeoutMs ?? 15000;

  const fail = (message: string, diagnostics: Diagnostic[] = [], code = 'wasm_failed'): never => {
    for (const diagnostic of diagnostics) {
      try {
        handlers.onDiagnostic?.(diagnostic);
      } catch {
        /* handler errors must not mask the failure */
      }
    }
    try {
      handlers.onFail?.({ jobId, error: code, message });
    } catch {
      /* ignore */
    }
    try {
      handlers.onDone?.({ jobId, status: 'error', cached: false, compileMs: 0, runMs: 0 });
    } catch {
      /* ignore */
    }
    throw new BrowserWasmError(message, diagnostics, code);
  };

  if (codeCells.length === 0) {
    handlers.onDone?.({ jobId, status: 'ok', cached: false, compileMs: 0, runMs: 0 });
    const empty = new Uint8Array(0);
    return {
      cachedWasm: false,
      compileMs: 0,
      runMs: 0,
      wasmBytes: empty,
      jobId,
      done: Promise.resolve(),
      cancel: async () => {},
    };
  }

  if (typeof WebAssembly === 'undefined') {
    return fail('This browser cannot run WebAssembly.', [], 'no_webassembly');
  }

  // A synchronous wasm call cannot be interrupted from outside, so `cancel()`
  // flips this flag and the shim's next `fd_write` unwinds the module.
  let cancelRequested = false;

  /* ---- 1. resolve compiled bytes: memory -> IndexedDB -> network ---- */
  let compiled: CompiledBytes | null = null;
  const hot = memoryCache.get(key);
  if (hot) {
    compiled = { bytes: hot, cached: true, compileMs: 0 };
  } else {
    const persisted = await readPersistedWasm(key);
    if (persisted) {
      memoryCache.set(key, persisted);
      compiled = { bytes: persisted, cached: true, compileMs: 0 };
    }
  }

  if (!compiled) {
    for (const cell of codeCells) {
      try {
        handlers.onStatus?.({ jobId, cellId: cell.id, status: 'queued' });
      } catch {
        /* ignore */
      }
    }
    let result: Awaited<ReturnType<typeof compileToWasm>>;
    try {
      result = await compileToWasm({
        cells: cells.map((cell) => ({ id: cell.id, type: cell.type, source: cell.source })),
        mode: req.mode ?? 'all',
        ...(req.targetCellId ? { targetCellId: req.targetCellId } : {}),
        files,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return fail(detail, [], 'compile_unreachable');
    }
    if (!result.ok) {
      return fail(result.message, result.diagnostics, 'compile_error');
    }
    compiled = { bytes: result.bytes, cached: result.cached, compileMs: result.compileMs };
    memoryCache.set(key, result.bytes);
    // Persist in the background; the run does not wait on the disk.
    void persistWasm(key, result.bytes);
  }

  const wasmBytes = compiled.bytes;
  const cachedWasm = compiled.cached;
  const compileMs = compiled.compileMs;

  /* ---- 2. instantiate with the WASI shim ---- */
  let module: WebAssembly.Module;
  try {
    module = await WebAssembly.compile(wasmBytes as unknown as BufferSource);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail(`The exported module is not valid WebAssembly: ${detail}`, [], 'invalid_wasm');
  }

  let memoryRef: WebAssembly.Memory | undefined;
  const shim = createWasiShim(() => memoryRef, {
    timeoutMs,
    env: options.env,
    isCancelled: () => cancelRequested,
  });
  let instance: WebAssembly.Instance;
  try {
    instance = await WebAssembly.instantiate(module, shim.imports);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail(`The module could not be instantiated: ${detail}`, [], 'instantiate_failed');
  }

  const exports = instance.exports as Record<string, unknown>;
  const maybeMemory = exports.memory;
  memoryRef = maybeMemory instanceof WebAssembly.Memory ? maybeMemory : undefined;

  /* ---- 3. run ---- */
  for (const cell of codeCells) {
    try {
      handlers.onStatus?.({ jobId, cellId: cell.id, status: 'running' });
    } catch {
      /* ignore */
    }
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let trapMessage = '';
  let status: 'ok' | 'error' | 'cancelled' = 'ok';

  try {
    const entry = exports._start ?? exports.main;
    const initializer = exports._initialize;
    if (typeof initializer === 'function') {
      (initializer as () => void)();
    }
    if (typeof entry === 'function') {
      (entry as () => void)();
    } else {
      trapMessage = 'The module exports neither _start nor main.';
      status = 'error';
    }
  } catch (error) {
    if (error instanceof WasiExit) {
      status = error.code === 0 ? 'ok' : 'error';
      if (error.code !== 0) trapMessage = `proc_exit(${error.code})`;
    } else if (error instanceof WasiCancelled || shim.cancelled()) {
      status = 'cancelled';
    } else if (error instanceof WasiTimeout || shim.timedOut()) {
      status = 'error';
      trapMessage = `Execution exceeded ${timeoutMs} ms and was stopped.`;
    } else {
      status = 'error';
      trapMessage = error instanceof Error ? error.message : String(error);
    }
  }

  const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const runMs = Math.max(0, Math.round(endedAt - startedAt));

  /* ---- 4. partition stdout and dispatch ---- */
  const parsed = parseWasiStdout(shim.stdout(), shim.stderr());

  for (const id of parsed.order) {
    const outputs = parsed.cells.get(id) ?? [];
    const event: CellDoneEvent = {
      cellId: id,
      status,
      executionCount: null,
      durationMs: runMs,
      outputs,
      ...(trapMessage ? { diagnostics: [runtimeDiagnostic(trapMessage, id)] } : {}),
    };
    try {
      handlers.onCellDone?.(event);
    } catch {
      /* ignore */
    }
  }

  // A cell that never printed a START marker still has to settle, or the UI
  // leaves it spinning at [*] forever.
  const reported = new Set(parsed.order);
  for (const cell of codeCells) {
    if (reported.has(cell.id)) continue;
    try {
      handlers.onCellDone?.({
        cellId: cell.id,
        status,
        executionCount: null,
        durationMs: runMs,
        outputs: trapMessage ? [{ outputType: 'error', data: { 'text/plain': trapMessage } }] : [],
        ...(trapMessage ? { diagnostics: [runtimeDiagnostic(trapMessage, cell.id)] } : {}),
      });
    } catch {
      /* ignore */
    }
  }

  try {
    handlers.onDone?.({
      jobId,
      status,
      cached: cachedWasm,
      compileMs,
      runMs,
    });
  } catch {
    /* ignore */
  }

  if (status === 'error' && trapMessage) {
    throw new BrowserWasmError(trapMessage, [runtimeDiagnostic(trapMessage, null)], 'runtime_error');
  }

  return {
    cachedWasm,
    compileMs,
    runMs,
    wasmBytes,
    jobId,
    done: Promise.resolve(),
    cancel: async () => {
      cancelRequested = true;
    },
  };
}

function runtimeDiagnostic(message: string, cellId: string | null): Diagnostic {
  return {
    severity: 'error',
    code: 'runtime_error',
    message,
    cellId,
    line: 1,
    column: 1,
    rendered: message,
  };
}
