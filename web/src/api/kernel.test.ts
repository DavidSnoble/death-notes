import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CellDoneEvent, Diagnostic, ExecuteRequest } from '../types';
import {
  KernelApiError,
  cancelJob,
  checkNotebook,
  executeNotebook,
  fetchHealth,
  fetchNotebook,
  fetchNotebooks,
  restartKernel,
} from './kernel';
import { createBlankNotebook, serializeNotebook } from '../format/dnb';

/* ------------------------------------------------------------------ *
 * fakes
 * ------------------------------------------------------------------ */

type Listener = (event: { data: string }) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readyState = 0;
  closed = false;
  private listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
    this.readyState = 1;
  }

  addEventListener(name: string, listener: Listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) {
      listener({ data: typeof data === 'string' ? data : JSON.stringify(data) });
    }
  }

  emitRaw(name: string, data: string) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data });
  }

  /** Simulate a stream error in the given state (2 = CLOSED, 0 = retrying). */
  fail(state: 0 | 2 = 2) {
    this.readyState = state;
    for (const listener of this.listeners.get('error') ?? []) listener({ data: '' });
  }
}

const originalEventSource = globalThis.EventSource;
const originalFetch = globalThis.fetch;

function mockFetch(routes: Record<string, unknown>) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const key = Object.keys(routes).find((route) => url.includes(route));
    if (key === undefined) {
      return new Response(JSON.stringify({ ok: false, error: 'not_found', message: 'no route' }), {
        status: 404,
      });
    }
    const body = routes[key];
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

const REQ: ExecuteRequest = {
  sessionId: 's_test',
  mode: 'all',
  cells: [{ id: 'c_abc12345', type: 'code', source: 'x' }],
};

beforeEach(() => {
  FakeEventSource.instances = [];
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEventSource) globalThis.EventSource = originalEventSource;
  else delete (globalThis as { EventSource?: unknown }).EventSource;
});

/* ------------------------------------------------------------------ *
 * REST
 * ------------------------------------------------------------------ */

describe('kernel REST', () => {
  it('fetchHealth normalizes the health envelope', async () => {
    mockFetch({ '/api/health': { ok: true, schemaVersion: 1, bloodVersion: '0.0.26', kernel: 'ready', sandbox: 'bwrap' } });
    const health = await fetchHealth();
    expect(health.bloodVersion).toBe('0.0.26');
    expect(health.kernel).toBe('ready');
    expect(health.sandbox).toBe('bwrap');
  });

  it('fetchNotebooks returns summaries and tolerates a junk entry', async () => {
    mockFetch({
      '/api/notebooks': {
        ok: true,
        notebooks: [
          { slug: 'hello-blood', title: 'Hello Blood', description: 'd', tags: ['intro'], bloodVersion: '0.0.26' },
          { nope: true },
          { slug: 'monte-carlo-pi', title: 'MC' },
        ],
      },
    });
    const list = await fetchNotebooks();
    expect(list.map((n) => n.slug)).toEqual(['hello-blood', 'monte-carlo-pi']);
    expect(list[0].tags).toEqual(['intro']);
    expect(list[1].description).toBe('');
  });

  it('fetchNotebook parses source-mode JSON and unwraps { notebook }', async () => {
    const doc = createBlankNotebook('0.0.26');
    mockFetch({ '/api/notebooks/': JSON.parse(serializeNotebook(doc, 'source')) });
    expect((await fetchNotebook('untitled')).cells).toHaveLength(2);

    mockFetch({ '/api/notebooks/': { notebook: JSON.parse(serializeNotebook(doc, 'source')) } });
    expect((await fetchNotebook('untitled')).metadata.title).toBe('Untitled');
  });

  it('fetchNotebook surfaces an invalid document as KernelApiError', async () => {
    mockFetch({ '/api/notebooks/': { schemaVersion: 2, kind: 'deathnote' } });
    await expect(fetchNotebook('x')).rejects.toBeInstanceOf(KernelApiError);
  });

  it('checkNotebook reports ok=false when any diagnostic is an error', async () => {
    mockFetch({ '/api/check': { ok: true, diagnostics: [{ severity: 'error', message: 'bad' }] } });
    const result = await checkNotebook({ sessionId: 's', cells: REQ.cells });
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toHaveLength(1);

    mockFetch({ '/api/check': { ok: true, diagnostics: [{ severity: 'warning', message: 'meh' }] } });
    expect((await checkNotebook({ sessionId: 's', cells: REQ.cells })).ok).toBe(true);
  });

  it('cancelJob and restartKernel post the right bodies', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') });
      if (String(input).includes('/api/restart')) {
        return new Response(JSON.stringify({ ok: true, sessionId: 's_new' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    await cancelJob('s_a', 'j_1');
    await cancelJob('s_a');
    const next = await restartKernel('s_a');

    expect(JSON.parse(calls[0].body)).toEqual({ sessionId: 's_a', jobId: 'j_1' });
    expect(JSON.parse(calls[1].body)).toEqual({ sessionId: 's_a' });
    expect(next).toBe('s_new');
  });

  it('maps a 409 busy response to a typed error', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: false, error: 'busy' }), { status: 409 }),
    ) as unknown as typeof fetch;
    await expect(executeNotebook(REQ, {})).rejects.toMatchObject({ status: 409, code: 'busy' });
  });
});

/* ------------------------------------------------------------------ *
 * SSE
 * ------------------------------------------------------------------ */

describe('executeNotebook SSE', () => {
  it('dispatches every event type and settles on done', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_abc', sessionId: 's_test' } });
    const seen: string[] = [];
    let doneEvent: { status: string } | null = null;
    let cellDone: CellDoneEvent | undefined;
    const diagnostics: Diagnostic[] = [];

    const handle = await executeNotebook(REQ, {
      onStatus: (ev) => seen.push(`status:${ev.status}:${ev.cellId}`),
      onStdout: (ev) => seen.push(`stdout:${ev.text}`),
      onStderr: (ev) => seen.push(`stderr:${ev.text}`),
      onDiagnostic: (diag) => diagnostics.push(diag),
      onDisplay: (ev) => seen.push(`display:${Object.keys(ev.output.data)[0]}`),
      onCellDone: (ev) => {
        cellDone = ev;
        seen.push(`cellDone:${ev.status}`);
      },
      onDone: (ev) => {
        doneEvent = ev;
      },
    });

    expect(handle.jobId).toBe('j_abc');
    const es = FakeEventSource.instances[0];
    expect(es.url).toContain('/api/jobs/j_abc/events');

    es.emit('status', { jobId: 'j_abc', cellId: 'c_abc12345', status: 'running' });
    es.emit('stdout', { cellId: 'c_abc12345', text: 'hello\n' });
    es.emit('stderr', { cellId: 'c_abc12345', text: 'warn\n' });
    es.emit('diagnostic', {
      severity: 'error',
      code: 'type_mismatch',
      message: 'bad',
      cellId: 'c_abc12345',
      line: 2,
      column: 3,
      rendered: 'bad',
    });
    es.emit('display', {
      cellId: 'c_abc12345',
      output: { outputType: 'display', data: { 'text/plain': 'x', 'text/markdown': '# hi' } },
    });
    es.emit('cellDone', {
      cellId: 'c_abc12345',
      status: 'ok',
      executionCount: 1,
      durationMs: 42,
      outputs: [{ outputType: 'stream', data: { 'text/plain': 'hello\n' } }],
    });
    es.emit('done', { jobId: 'j_abc', status: 'ok', cached: true, compileMs: 220, runMs: 35 });

    await handle.done;

    expect(seen).toEqual([
      'status:running:c_abc12345',
      'stdout:hello\n',
      'stderr:warn\n',
      'display:text/plain',
      'cellDone:ok',
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(cellDone?.executionCount).toBe(1);
    expect(cellDone?.outputs).toHaveLength(1);
    expect(doneEvent).toMatchObject({ status: 'ok' });
    expect(es.closed).toBe(true);
  });

  it('settles on fail without hanging', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_fail' } });
    let failure: { error: string; message: string } | null = null;
    const handle = await executeNotebook(REQ, {
      onFail: (ev) => {
        failure = { error: ev.error, message: ev.message };
      },
    });
    FakeEventSource.instances[0].emit('fail', { jobId: 'j_fail', error: 'compile_error', message: 'nope' });
    await handle.done;
    expect(failure).toEqual({ error: 'compile_error', message: 'nope' });
  });

  it('settles on job_lost so a restarted kernel never leaves [*] spinning', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_lost' } });
    let lost = false;
    const handle = await executeNotebook(REQ, { onJobLost: () => { lost = true; } });
    FakeEventSource.instances[0].emit('job_lost', { jobId: 'j_lost' });
    await handle.done;
    expect(lost).toBe(true);
  });

  it('settles when the EventSource closes (no reconnect possible)', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_closed' } });
    let lost = false;
    const handle = await executeNotebook(REQ, { onJobLost: () => { lost = true; } });
    FakeEventSource.instances[0].fail();
    await handle.done;
    expect(lost).toBe(true);
  });

  it('does not settle while the EventSource is merely reconnecting', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_retry' } });
    const handle = await executeNotebook(REQ, {});
    const es = FakeEventSource.instances[0];
    es.fail(0); // CONNECTING: the browser will retry and replay buffered events
    let settled = false;
    void handle.done.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    es.emit('done', { jobId: 'j_retry', status: 'ok' });
    await handle.done;
  });

  it('abandons a silent job via the stall watchdog', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_stall' } });
    let stalled = '';
    let lost = false;
    const handle = await executeNotebook(
      REQ,
      { onJobLost: () => { lost = true; } },
      { stallTimeoutMs: 30, onStalled: (reason) => { stalled = reason; } },
    );
    await handle.done;
    expect(lost).toBe(true);
    expect(stalled).toContain('stopped responding');
    expect(FakeEventSource.instances[0].closed).toBe(true);
  });

  it('cancel() posts /api/cancel and is idempotent after done', async () => {
    const bodies: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/cancel')) {
        bodies.push(String(init?.body ?? ''));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, jobId: 'j_cancel' }), { status: 200 });
    }) as unknown as typeof fetch;

    const handle = await executeNotebook(REQ, {});
    await handle.cancel();
    expect(JSON.parse(bodies[0])).toEqual({ sessionId: 's_test', jobId: 'j_cancel' });

    FakeEventSource.instances[0].emit('done', { jobId: 'j_cancel', status: 'cancelled' });
    await handle.done;
    const before = bodies.length;
    await handle.cancel(); // no-op once settled
    expect(bodies.length).toBe(before);
  });

  it('ignores malformed frames instead of throwing', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_junk' } });
    const seen: string[] = [];
    const handle = await executeNotebook(REQ, { onStdout: (ev) => seen.push(ev.text) });
    const es = FakeEventSource.instances[0];
    es.emitRaw('stdout', 'not json');
    es.emit('stdout', { cellId: 'c_x', text: 'real' });
    es.emit('done', { jobId: 'j_junk', status: 'ok' });
    await handle.done;
    expect(seen).toEqual(['real']);
  });

  it('fails fast when the browser has no EventSource', async () => {
    mockFetch({ '/api/execute': { ok: true, jobId: 'j_noes' } });
    delete (globalThis as { EventSource?: unknown }).EventSource;
    let failure: { error: string } | null = null;
    const handle = await executeNotebook(REQ, {
      onFail: (ev) => {
        failure = { error: ev.error };
      },
    });
    await handle.done;
    expect(failure).toEqual({ error: 'no_event_source' });
  });
});
