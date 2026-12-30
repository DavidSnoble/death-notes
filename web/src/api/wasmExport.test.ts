import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteRequest } from '../types';
import { KernelApiError, checkNotebook, compileToWasm, executeNotebook } from './kernel';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const FILES = [{ name: 'cities.csv', content: 'city,pop\nLisbon,545000\n' }];

const REQ: ExecuteRequest = {
  sessionId: 's_test',
  mode: 'all',
  cells: [
    { id: 'c_aaaaaaaa', type: 'markdown', source: '# hi' },
    { id: 'c_bbbbbbbb', type: 'code', source: 'dn_read_data("cities.csv")?' },
  ],
  files: FILES,
};

describe('files pass-through', () => {
  it('sends files on /api/execute', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ ok: true, jobId: 'j_1' }), { status: 200 });
    }) as unknown as typeof fetch;

    // No EventSource in this environment: the handle fails fast, which is fine —
    // the POST body is what this test asserts on.
    const handle = await executeNotebook(REQ, {});
    await handle.done;

    expect(calls[0].url).toContain('/api/execute');
    expect(JSON.parse(calls[0].body).files).toEqual(FILES);
  });

  it('omits files when the list is empty or absent', async () => {
    const bodies: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ ok: true, jobId: 'j_2' }), { status: 200 });
    }) as unknown as typeof fetch;

    const handle = await executeNotebook({ ...REQ, files: [] }, {});
    await handle.done;
    const handle2 = await executeNotebook({ ...REQ, files: undefined }, {});
    await handle2.done;

    expect(bodies[0]).not.toContain('"files"');
    expect(bodies[1]).not.toContain('"files"');
  });

  it('sends files on /api/check', async () => {
    const bodies: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ ok: true, diagnostics: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    await checkNotebook({ sessionId: 's', cells: REQ.cells, files: FILES });
    expect(JSON.parse(bodies[0]).files).toEqual(FILES);

    await checkNotebook({ sessionId: 's', cells: REQ.cells });
    expect(bodies[1]).not.toContain('"files"');
  });
});

describe('compileToWasm', () => {
  it('returns bytes plus cache and timing headers on success', async () => {
    const payload = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const calls: Array<{ url: string; body: string; accept: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(input), body: String(init?.body ?? ''), accept: headers.Accept ?? '' });
      return new Response(payload, {
        status: 200,
        headers: { 'Content-Type': 'application/wasm', 'X-DeathNotes-Cached': 'true', 'X-DeathNotes-Compile-Ms': '812' },
      });
    }) as unknown as typeof fetch;

    const result = await compileToWasm({ cells: REQ.cells, mode: 'all', files: FILES });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unreachable');
    expect(Array.from(result.bytes)).toEqual(Array.from(payload));
    expect(result.cached).toBe(true);
    expect(result.compileMs).toBe(812);

    expect(calls[0].url).toContain('/api/export-wasm');
    expect(calls[0].accept).toContain('application/wasm');
    const body = JSON.parse(calls[0].body);
    expect(body.mode).toBe('all');
    expect(body.files).toEqual(FILES);
    expect(body).not.toHaveProperty('sessionId');
  });

  it('defaults cached=false and compileMs=0 without headers', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(new Uint8Array([0, 1, 2]), { status: 200 }),
    ) as unknown as typeof fetch;
    const result = await compileToWasm({ cells: REQ.cells });
    expect(result).toMatchObject({ ok: true, cached: false, compileMs: 0 });
  });

  it('maps a 422 compile failure into diagnostics', async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: 'compile_error',
            message: 'Blood rejected the notebook.',
            diagnostics: [
              {
                severity: 'error',
                code: 'unbound_name',
                message: 'missing `dn_read_data`',
                cellId: 'c_bbbbbbbb',
                line: 1,
                column: 5,
                endLine: 1,
                endColumn: 18,
                rendered: 'rejected unbound_name at main.blood:9:5',
              },
            ],
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        ),
    ) as unknown as typeof fetch;

    const result = await compileToWasm({ cells: REQ.cells });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.message).toBe('Blood rejected the notebook.');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      severity: 'error',
      code: 'unbound_name',
      cellId: 'c_bbbbbbbb',
      line: 1,
      column: 5,
      endLine: 1,
      endColumn: 18,
    });
  });

  it('explains a 404 as a kernel without wasm support', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }),
    ) as unknown as typeof fetch;
    const result = await compileToWasm({ cells: REQ.cells });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.message).toContain('cannot export WebAssembly');
  });

  it('treats an empty body as a failure rather than a zero-byte module', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(new Uint8Array(0), { status: 200 }),
    ) as unknown as typeof fetch;
    const result = await compileToWasm({ cells: REQ.cells });
    expect(result.ok).toBe(false);
  });

  it('throws a typed KernelApiError when the kernel is unreachable', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(compileToWasm({ cells: REQ.cells })).rejects.toBeInstanceOf(KernelApiError);
  });
});
