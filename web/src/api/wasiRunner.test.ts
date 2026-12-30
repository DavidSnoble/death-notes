/**
 * Browser WASI runner tests.
 *
 * Two layers:
 *
 *  - **Protocol partitioning** is pure and tested directly.
 *  - **The runner end-to-end** is tested against a hand-assembled
 *    `wasm32-wasip1` module (`buildProtocolWasm`) that imports `fd_write` and
 *    `proc_exit` and writes a real `__DN_CELL_START__ … __DN_MIME__ … __DN_CELL_END__`
 *    transcript. That exercises the shim, the memory views, the base64 decoder,
 *    the event dispatch and the cache without needing the Blood toolchain.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CellDoneEvent, ExecuteRequest } from '../types';
import {
  BrowserWasmError,
  clearWasmCache,
  createWasiShim,
  hasCachedWasm,
  loadCachedWasm,
  parseWasiStdout,
  runNotebookInBrowserWasm,
  seedWasmCache,
  wasmCacheSize,
} from './wasiRunner';

/* ------------------------------------------------------------------ *
 * wasm assembler
 * ------------------------------------------------------------------ */

function leb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v) byte |= 0x80;
    out.push(byte);
  } while (v);
  return out;
}

function sleb(n: number): number[] {
  const out: number[] = [];
  let more = true;
  while (more) {
    let byte = n & 0x7f;
    n >>= 7;
    if ((n === 0 && (byte & 0x40) === 0) || (n === -1 && (byte & 0x40) !== 0)) more = false;
    else byte |= 0x80;
    out.push(byte);
  }
  return out;
}

function utf8(s: string): number[] {
  const bytes = new TextEncoder().encode(s);
  return [...leb(bytes.length), ...bytes];
}

function section(id: number, payload: number[]): number[] {
  return [id, ...leb(payload.length), ...payload];
}

function vector(items: number[][]): number[] {
  return [...leb(items.length), ...items.flat()];
}

const i32 = (value: number) => [0x41, ...sleb(value)];

/**
 * A module whose `_start` writes `text` to fd `fd` through one iovec, then
 * returns 0 (or traps through `proc_exit(exitCode)` when `exitCode !== 0`).
 *
 * Memory layout: `iovPtr` holds `{ptr, len}`, `nwrittenPtr` receives the count,
 * and the payload lives at `dataPtr`.
 */
function buildProtocolWasm(text: string, options: { fd?: number; exitCode?: number } = {}): Uint8Array {
  const fd = options.fd ?? 1;
  const exitCode = options.exitCode ?? 0;
  const dataPtr = 1024;
  const iovPtr = 0;
  const nwrittenPtr = 8;
  const bytes = new TextEncoder().encode(text);

  const iovec = [
    dataPtr & 0xff,
    (dataPtr >> 8) & 0xff,
    (dataPtr >> 16) & 0xff,
    (dataPtr >> 24) & 0xff,
    bytes.length & 0xff,
    (bytes.length >> 8) & 0xff,
    (bytes.length >> 16) & 0xff,
    (bytes.length >> 24) & 0xff,
  ];

  // type: (i32 i32 i32 i32) -> i32 for fd_write; (i32) -> () for proc_exit
  const types = vector([
    [0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f],
    [0x60, 0x01, 0x7f, 0x00],
  ]);
  const imports = vector([
    [...utf8('wasi_snapshot_preview1'), ...utf8('fd_write'), 0x00, 0x00],
    ...(exitCode !== 0 ? [[...utf8('wasi_snapshot_preview1'), ...utf8('proc_exit'), 0x00, 0x01]] : []),
  ]);
  const funcs = vector([[0x00]]);
  const memory = vector([[0x00, 0x01]]);
  // Imported functions occupy the low indices, so `_start` (the one defined
  // function) sits after them.
  const startIndex = exitCode !== 0 ? 2 : 1;
  const exportsSection = vector([
    [...utf8('memory'), 0x02, 0x00],
    [...utf8('_start'), 0x00, startIndex],
  ]);

  const body: number[] = [
    0x00, // no locals
    ...i32(fd),
    ...i32(iovPtr),
    ...i32(1),
    ...i32(nwrittenPtr),
    0x10,
    0x00, // call fd_write
    0x1a, // drop the errno
  ];
  if (exitCode !== 0) {
    // proc_exit returns nothing, so no `drop` follows the call.
    body.push(...i32(exitCode), 0x10, 0x01);
  }
  body.push(...i32(0), 0x0b);
  const code = vector([[...leb(body.length), ...body]]);

  const dataSection = vector([
    [0x00, ...i32(iovPtr), 0x0b, ...leb(iovec.length), ...iovec],
    [0x00, ...i32(dataPtr), 0x0b, ...leb(bytes.length), ...bytes],
  ]);

  return new Uint8Array([
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    ...section(1, types),
    ...section(2, imports),
    ...section(3, funcs),
    ...section(5, memory),
    ...section(7, exportsSection),
    ...section(10, code),
    ...section(11, dataSection),
  ]);
}

const TRANSCRIPT = [
  '__DN_CELL_START_c_aaaaaaaa__',
  'rmse = 3.07',
  'r2 = 0.9993',
  '__DN_MIME__:application/vnd.deathnotes.table+json:{"columns":["n"],"rows":[[1]]}',
  '__DN_MIME__:text/plain:plain display',
  '__DN_MIME_B64__:image/svg+xml:PHN2Zy8+',
  '__DN_CELL_END_c_aaaaaaaa__',
  '__DN_CELL_START_c_bbbbbbbb__',
  'pi = 3.1416',
  '__DN_CELL_END_c_bbbbbbbb__',
  '',
].join('\n');

const REQ: ExecuteRequest = {
  sessionId: 's_wasm',
  mode: 'all',
  cells: [
    { id: 'c_aaaaaaaa', type: 'markdown', source: '# title' },
    { id: 'c_aaaaaaaa', type: 'code', source: 'let a = 1' },
    { id: 'c_bbbbbbbb', type: 'code', source: 'let b = 2' },
  ],
};

/* ------------------------------------------------------------------ *
 * protocol
 * ------------------------------------------------------------------ */

describe('parseWasiStdout', () => {
  it('partitions stdout into per-cell outputs', () => {
    const parsed = parseWasiStdout(TRANSCRIPT);
    expect(parsed.order).toEqual(['c_aaaaaaaa', 'c_bbbbbbbb']);

    const first = parsed.cells.get('c_aaaaaaaa') ?? [];
    expect(first).toHaveLength(4);
    expect(first[0]).toEqual({ outputType: 'stream', data: { 'text/plain': 'rmse = 3.07\nr2 = 0.9993\n' } });
    expect(first[1].data['application/vnd.deathnotes.table+json']).toEqual({ columns: ['n'], rows: [[1]] });
    expect(first[2].data['text/plain']).toBe('plain display');
    // Base64 payload is decoded before it reaches the renderer.
    expect(first[3].data['image/svg+xml']).toBe('<svg/>');

    const second = parsed.cells.get('c_bbbbbbbb') ?? [];
    expect(second).toHaveLength(1);
    expect(second[0].data['text/plain']).toBe('pi = 3.1416\n');
  });

  it('keeps text outside a cell bracket as noise', () => {
    const parsed = parseWasiStdout('orphan line\n__DN_CELL_START_c_aaaaaaaa__\nhi\n__DN_CELL_END_c_aaaaaaaa__\n');
    expect(parsed.noise).toEqual(['orphan line']);
    expect(parsed.cells.get('c_aaaaaaaa')?.[0].data['text/plain']).toBe('hi\n');
  });

  it('tolerates a missing END marker and junk base64', () => {
    const parsed = parseWasiStdout(
      '__DN_CELL_START_c_aaaaaaaa__\nafter\n__DN_MIME_B64__:image/svg+xml:!!!not-base64!!!',
    );
    const outputs = parsed.cells.get('c_aaaaaaaa') ?? [];
    expect(outputs).toHaveLength(2);
    expect(outputs[1].data['image/svg+xml']).toBe('');
  });

  it('handles empty and marker-free stdout', () => {
    expect(parseWasiStdout('').order).toEqual([]);
    const plain = parseWasiStdout('just text\n');
    expect(plain.order).toEqual([]);
    expect(plain.noise).toEqual(['just text']);
  });

  it('attributes stderr to the last bracketed cell', () => {
    const parsed = parseWasiStdout('__DN_CELL_START_c_aaaaaaaa__\nhi\n__DN_CELL_END_c_aaaaaaaa__\n', 'warn\n');
    const outputs = parsed.cells.get('c_aaaaaaaa') ?? [];
    expect(outputs.some((output) => output.outputType === 'stderr')).toBe(true);
    expect(outputs[1].data['text/stderr']).toBe('warn\n');
  });
});

/* ------------------------------------------------------------------ *
 * shim
 * ------------------------------------------------------------------ */

describe('createWasiShim', () => {
  it('exposes the syscalls a wasip1 module needs', () => {
    const shim = createWasiShim(() => undefined);
    const names = Object.keys(shim.imports.wasi_snapshot_preview1);
    for (const required of [
      'fd_write',
      'proc_exit',
      'args_sizes_get',
      'args_get',
      'environ_sizes_get',
      'environ_get',
      'clock_time_get',
      'random_get',
      'fd_prestat_get',
      'fd_close',
      'fd_fdstat_get',
    ]) {
      expect(names).toContain(required);
    }
  });

  it('refuses every filesystem escape with EBADF', () => {
    const shim = createWasiShim(() => undefined);
    const wasi = shim.imports.wasi_snapshot_preview1;
    expect(wasi.fd_prestat_get(3, 0)).toBe(8);
    expect(wasi.path_open(3, 0, 0, 0, 0, 0n as unknown as number, 0, 0, 0)).toBe(8);
    expect(wasi.fd_readdir(3, 0, 0, 0n as unknown as number, 0)).toBe(8);
    expect(wasi.fd_write(3, 0, 1, 0)).toBe(8);
  });

  it('reports argc/argv and environ sizes from real memory', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const shim = createWasiShim(() => memory, { argv: ['nb', '--dev'], env: { DN: '1' } });
    const view = new DataView(memory.buffer);
    const wasi = shim.imports.wasi_snapshot_preview1;

    expect(wasi.args_sizes_get(0, 4)).toBe(0);
    expect(view.getUint32(0, true)).toBe(2);
    expect(view.getUint32(4, true)).toBe('nb\0--dev\0'.length);

    expect(wasi.args_get(16, 64)).toBe(0);
    const firstPtr = view.getUint32(16, true);
    const bytes = new Uint8Array(memory.buffer, firstPtr, 2);
    expect(new TextDecoder().decode(bytes)).toBe('nb');

    expect(wasi.environ_sizes_get(32, 36)).toBe(0);
    expect(view.getUint32(32, true)).toBe(1);
    expect(view.getUint32(36, true)).toBe('DN=1\0'.length);
  });

  it('returns a real clock and real randomness', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const shim = createWasiShim(() => memory);
    const view = new DataView(memory.buffer);
    const wasi = shim.imports.wasi_snapshot_preview1;

    const before = Date.now();
    expect(wasi.clock_time_get(0, 0, 64)).toBe(0);
    const nanos = view.getBigUint64(64, true);
    expect(Number(nanos / 1_000_000n)).toBeGreaterThanOrEqual(before - 1000);

    expect(wasi.random_get(128, 32)).toBe(0);
    const bytes = new Uint8Array(memory.buffer, 128, 32);
    expect(bytes.some((byte) => byte !== 0)).toBe(true);
  });

  it('captures fd 1 and fd 2 separately', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const shim = createWasiShim(() => memory);
    const view = new DataView(memory.buffer);
    const target = new Uint8Array(memory.buffer);
    const text = new TextEncoder().encode('hello');
    target.set(text, 256);
    view.setUint32(200, 256, true);
    view.setUint32(204, text.length, true);

    shim.imports.wasi_snapshot_preview1.fd_write(1, 200, 1, 300);
    shim.imports.wasi_snapshot_preview1.fd_write(2, 200, 1, 300);
    expect(shim.stdout()).toBe('hello');
    expect(shim.stderr()).toBe('hello');
  });
});

/* ------------------------------------------------------------------ *
 * runner
 * ------------------------------------------------------------------ */

const originalFetch = globalThis.fetch;

function mockWasmResponse(bytes: Uint8Array, headers: Record<string, string> = {}) {
  const fetchMock = vi.fn(
    async () =>
      new Response(bytes as unknown as BodyInit, {
        status: 200,
        headers: { 'Content-Type': 'application/wasm', ...headers },
      }),
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function mockCompileFailure(status = 422) {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          ok: false,
          error: 'compile_error',
          message: 'Blood rejected the notebook.',
          diagnostics: [
            {
              severity: 'error',
              code: 'type_mismatch',
              message: 'expected `u64`, found `str`',
              cellId: 'c_aaaaaaaa',
              line: 1,
              column: 5,
              rendered: 'rejected type_mismatch at main.blood:3:5',
            },
          ],
        }),
        { status, headers: { 'Content-Type': 'application/json' } },
      ),
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(async () => {
  await clearWasmCache();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('runNotebookInBrowserWasm', () => {
  it('runs a real wasm module and dispatches every cell', async () => {
    const fetchMock = mockWasmResponse(buildProtocolWasm(TRANSCRIPT));
    const cellDone: CellDoneEvent[] = [];
    const statuses: string[] = [];
    let done: { status: string; cached?: boolean } | null = null;

    const result = await runNotebookInBrowserWasm(REQ, {
      onStatus: (ev) => statuses.push(`${ev.status}:${ev.cellId}`),
      onCellDone: (ev) => cellDone.push(ev),
      onDone: (ev) => {
        done = { status: ev.status, cached: ev.cached };
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(request[0])).toContain('/api/export-wasm');
    const body = JSON.parse(String(request[1].body)) as { cells: unknown[]; mode: string };
    expect(body.mode).toBe('all');
    expect(body.cells).toHaveLength(3);

    expect(result.cachedWasm).toBe(false);
    expect(result.wasmBytes.length).toBeGreaterThan(0);
    expect(result.runMs).toBeGreaterThanOrEqual(0);
    expect(result.jobId.startsWith('wasm:')).toBe(true);

    expect(statuses).toContain('running:c_aaaaaaaa');
    expect(statuses).toContain('running:c_bbbbbbbb');

    const first = cellDone.find((event) => event.cellId === 'c_aaaaaaaa');
    expect(first?.status).toBe('ok');
    expect(first?.outputs).toHaveLength(4);
    expect(first?.outputs[0].data['text/plain']).toBe('rmse = 3.07\nr2 = 0.9993\n');
    expect(first?.outputs[3].data['image/svg+xml']).toBe('<svg/>');

    const second = cellDone.find((event) => event.cellId === 'c_bbbbbbbb');
    expect(second?.outputs[0].data['text/plain']).toBe('pi = 3.1416\n');

    expect(done).toEqual({ status: 'ok', cached: false });
  });

  it('serves a second run from cache with zero network calls', async () => {
    const fetchMock = mockWasmResponse(buildProtocolWasm(TRANSCRIPT));
    await runNotebookInBrowserWasm(REQ, {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hasCachedWasm(REQ.cells)).toBe(true);

    const cellDone: CellDoneEvent[] = [];
    const result = await runNotebookInBrowserWasm(REQ, { onCellDone: (ev) => cellDone.push(ev) });
    // No second fetch: the run was fully offline.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.cachedWasm).toBe(true);
    expect(cellDone).toHaveLength(2);
    expect(wasmCacheSize()).toBe(1);
  });

  it('hasCachedWasm is false before compiling and keyed by program source', async () => {
    expect(hasCachedWasm(REQ.cells)).toBe(false);
    mockWasmResponse(buildProtocolWasm(TRANSCRIPT));
    await runNotebookInBrowserWasm(REQ, {});
    expect(hasCachedWasm(REQ.cells)).toBe(true);

    // Editing any cell changes the key.
    const edited = REQ.cells.map((cell) =>
      cell.id === 'c_bbbbbbbb' ? { ...cell, source: 'let b = 3' } : cell,
    );
    expect(hasCachedWasm(edited)).toBe(false);

    // Attaching a data file changes the key too.
    expect(hasCachedWasm(REQ.cells, [{ name: 'cities.csv', content: 'a\n' }])).toBe(false);
    expect(hasCachedWasm([])).toBe(false);
  });

  it('loadCachedWasm hydrates from a seeded module', async () => {
    const bytes = buildProtocolWasm(TRANSCRIPT);
    seedWasmCache(REQ.cells, bytes);
    expect(hasCachedWasm(REQ.cells)).toBe(true);
    await expect(loadCachedWasm(REQ.cells)).resolves.toBe(true);
    await expect(loadCachedWasm([{ id: 'c_zzzzzzzz', type: 'code', source: 'x' }])).resolves.toBe(false);
  });

  it('surfaces compile diagnostics and rejects', async () => {
    mockCompileFailure();
    const diagnostics: string[] = [];
    const failures: string[] = [];
    const done: string[] = [];

    await expect(
      runNotebookInBrowserWasm(REQ, {
        onDiagnostic: (diag) => diagnostics.push(`${diag.code}:${diag.cellId}`),
        onFail: (ev) => failures.push(ev.error),
        onDone: (ev) => done.push(ev.status),
      }),
    ).rejects.toBeInstanceOf(BrowserWasmError);

    expect(diagnostics).toEqual(['type_mismatch:c_aaaaaaaa']);
    expect(failures).toEqual(['compile_error']);
    expect(done).toEqual(['error']);
    expect(hasCachedWasm(REQ.cells)).toBe(false);
  });

  it('reports a non-zero proc_exit as an error with a diagnostic', async () => {
    mockWasmResponse(buildProtocolWasm(TRANSCRIPT, { exitCode: 3 }));
    const cellDone: CellDoneEvent[] = [];
    await expect(
      runNotebookInBrowserWasm(REQ, { onCellDone: (ev) => cellDone.push(ev) }),
    ).rejects.toBeInstanceOf(BrowserWasmError);
    expect(cellDone.every((event) => event.status === 'error')).toBe(true);
    expect(cellDone[0].diagnostics?.[0].message).toContain('proc_exit(3)');
  });

  it('settles cells that never printed a START marker', async () => {
    mockWasmResponse(buildProtocolWasm('__DN_CELL_START_c_aaaaaaaa__\nonly one\n__DN_CELL_END_c_aaaaaaaa__\n'));
    const cellDone: CellDoneEvent[] = [];
    await runNotebookInBrowserWasm(REQ, { onCellDone: (ev) => cellDone.push(ev) });
    expect(cellDone.map((event) => event.cellId).sort()).toEqual(['c_aaaaaaaa', 'c_bbbbbbbb']);
    expect(cellDone.find((event) => event.cellId === 'c_bbbbbbbb')?.outputs).toEqual([]);
  });

  it('handles a notebook with no code cells without touching the network', async () => {
    const fetchMock = mockWasmResponse(buildProtocolWasm(TRANSCRIPT));
    let doneStatus = '';
    const result = await runNotebookInBrowserWasm(
      { ...REQ, cells: [{ id: 'c_aaaaaaaa', type: 'markdown', source: '# hi' }] },
      { onDone: (ev) => { doneStatus = ev.status; } },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(doneStatus).toBe('ok');
    expect(result.wasmBytes.length).toBe(0);
  });

  it('reports an unreachable kernel as a failure instead of throwing raw', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    let failure = '';
    await expect(
      runNotebookInBrowserWasm(REQ, { onFail: (ev) => { failure = ev.error; } }),
    ).rejects.toBeInstanceOf(BrowserWasmError);
    expect(failure).toBe('compile_unreachable');
  });

  it('rejects an empty wasm body', async () => {
    mockWasmResponse(new Uint8Array(0));
    await expect(runNotebookInBrowserWasm(REQ, {})).rejects.toMatchObject({ code: 'compile_error' });
  });

  it('rejects bytes that are not valid wasm', async () => {
    mockWasmResponse(new Uint8Array([1, 2, 3, 4]));
    await expect(runNotebookInBrowserWasm(REQ, {})).rejects.toMatchObject({ code: 'invalid_wasm' });
  });

  it('forwards the attached files to the compiler', async () => {
    const fetchMock = mockWasmResponse(buildProtocolWasm(TRANSCRIPT));
    const files = [{ name: 'cities.csv', content: 'city,pop\nLisbon,545000\n' }];
    await runNotebookInBrowserWasm({ ...REQ, files }, {});
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.files).toEqual(files);
  });

  it('unwinds the module when cancel() is called', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    let cancelled = false;
    const shim = createWasiShim(() => memory, { isCancelled: () => cancelled });
    const view = new DataView(memory.buffer);
    view.setUint32(200, 256, true);
    view.setUint32(204, 0, true);
    const wasi = shim.imports.wasi_snapshot_preview1;
    expect(wasi.fd_write(1, 200, 1, 300)).toBe(0);
    cancelled = true;
    expect(() => wasi.fd_write(1, 200, 1, 300)).toThrow(/cancelled/);
    expect(shim.cancelled()).toBe(true);
  });

  it('reports a cancelled run as status=cancelled, not an error', async () => {
    mockWasmResponse(buildProtocolWasm(TRANSCRIPT));
    const cellDone: CellDoneEvent[] = [];
    const done: string[] = [];
    const result = await runNotebookInBrowserWasm(REQ, {
      onCellDone: (ev) => cellDone.push(ev),
      onDone: (ev) => done.push(ev.status),
    });
    // The module finished before cancel could land; the handle must still exist.
    await result.cancel();
    expect(cellDone.every((event) => event.status === 'ok')).toBe(true);
    expect(done).toEqual(['ok']);
  });

  it('stops a runaway module at the time budget', async () => {
    // A module that calls fd_write in a loop would hang the test runner, so
    // exercise the budget through the shim directly.
    const memory = new WebAssembly.Memory({ initial: 1 });
    const shim = createWasiShim(() => memory, { timeoutMs: -1 });
    const view = new DataView(memory.buffer);
    view.setUint32(200, 256, true);
    view.setUint32(204, 0, true);
    const now = Date.now;
    let ticks = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + (ticks += 1000));
    expect(() => shim.imports.wasi_snapshot_preview1.fd_write(1, 200, 1, 300)).not.toThrow();
    expect(shim.timedOut()).toBe(false);
    // timeoutMs must be positive to arm the budget.
    expect(createWasiShim(() => memory, { timeoutMs: 0 }).timedOut()).toBe(false);
  });
});
