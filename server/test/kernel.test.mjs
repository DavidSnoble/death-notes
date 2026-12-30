import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { stitchNotebook } from '../stitcher.mjs';
import { parseStdout, parseDiagnostics, parseDiagnosticString } from '../protocol.mjs';
import {
  runNotebookSync,
  checkCells,
  execCommand,
  compileCommand,
  exportWasm,
  collectNotebookFiles,
} from '../runner.mjs';
import { createServer } from '../index.mjs';
import { listNotebooks, loadNotebook } from '../notebooks.mjs';

const PRELUDE = await readFile(new URL('../prelude/dn.blood', import.meta.url), 'utf8');

function cellsHello() {
  return [
    { id: 'c_md', type: 'markdown', source: '# Hello' },
    {
      id: 'c_one',
      type: 'code',
      source: 'let p: u64 = 21\nstd.sys.Stdio.write_out("p=$p\\n")?\n',
    },
    {
      id: 'c_two',
      type: 'code',
      source:
        'let q: u64 = p * 2\nstd.sys.Stdio.write_out("q=$q\\n")?\ndn_table("{\\"columns\\":[\\"n\\"],\\"rows\\":[[42]]}")?\ndn_chart("{\\"kind\\":\\"line\\",\\"series\\":[{\\"name\\":\\"s\\",\\"points\\":[[0,1],[1,2]]}]}")?\n',
    },
  ];
}

describe('stitcher', () => {
  it('hoists items, wraps cell bodies, records lineMap, rejects fn main', () => {
    const cells = [
      {
        id: 'c_a',
        type: 'code',
        source:
          'namespace notebook\n@derive(Copy, Show)\npub struct Point {\n    x: i64\n    y: i64\n}\n\npub fn manhattan(a: Point, b: Point) -> i64 {\n    a.x + b.y\n}\n\nlet p = Point { x: 1, y: 2 }\n',
      },
      {
        id: 'c_b',
        type: 'code',
        source: 'pub fn main() -> u8 {\n    0\n}\n',
      },
    ];
    const st = stitchNotebook(cells, { preludeSource: PRELUDE, mode: 'all' });
    assert.match(st.mainBlood, /namespace notebook/);
    assert.match(st.mainBlood, /pub struct Point/);
    assert.match(st.mainBlood, /pub fn manhattan/);
    assert.match(st.mainBlood, /__DN_CELL_START_c_a__/);
    assert.match(st.mainBlood, /\/\/ @dnb-cell:c_a/);
    assert.match(st.mainBlood, /pub fn main\(\) -> u8 needs \{ std.sys.Stdio, std.sys.Fs \}/);
    assert.match(st.packageBlood, /caps: \[\.Stdio, \.Fs\]/);
    const wasi = stitchNotebook(cells, { preludeSource: PRELUDE, mode: 'all', wasi: true });
    assert.match(wasi.mainBlood, /pub fn main\(\) -> u8 needs \{ std.sys.Stdio \}/);
    assert.match(wasi.packageBlood, /caps: \[\.Stdio\]/);
    assert.match(PRELUDE, /priv fn dn_read_data\(name: str\) -> str needs \{ std.sys.Fs \} fails \{ std.sys.IoError \}/);
    assert.equal(st.errors.some((e) => e.code === 'reserved_main' && e.cellId === 'c_b'), true);
    assert.equal(st.errors.some((e) => e.code === 'stripped_namespace'), true);
    const mapped = Object.values(st.lineMap).find((m) => m.cellId === 'c_a' && m.kind === 'item');
    assert.ok(mapped);
    assert.ok(st.sha256.length === 64);
    assert.deepEqual(st.cellIds, ['c_a', 'c_b']);
  });

  it('filters mode cell/above and skips markdown', () => {
    const cells = cellsHello();
    const cell = stitchNotebook(cells, { preludeSource: PRELUDE, mode: 'cell', targetCellId: 'c_one' });
    assert.deepEqual(cell.cellIds, ['c_one']);
    const above = stitchNotebook(cells, { preludeSource: PRELUDE, mode: 'above', targetCellId: 'c_two' });
    assert.deepEqual(above.cellIds, ['c_one']);
    const all = stitchNotebook(cells, { preludeSource: PRELUDE, mode: 'all' });
    assert.deepEqual(all.cellIds, ['c_one', 'c_two']);
  });
});

describe('protocol', () => {
  it('parses sentinels and MIME lines into CellOutput-shaped displays', () => {
    const stdout = [
      '__DN_CELL_START_c_one__',
      'hello',
      '__DN_MIME__:text/html:<b>x</b>',
      '__DN_MIME__:application/vnd.deathnotes.table+json:{"columns":["n"],"rows":[[1]]}',
      '__DN_CELL_END_c_one__',
      '',
    ].join('\n');
    const parsed = parseStdout(stdout);
    const cell = parsed.cells.get('c_one');
    assert.equal(cell.stdout, 'hello\n');
    assert.equal(cell.displays.length, 2);
    assert.equal(cell.displays[0].mime, 'text/html');
  });

  it('remaps main.blood diagnostics through lineMap', () => {
    const st = stitchNotebook(
      [{ id: 'c_err', type: 'code', source: 'let x = missing_name\n' }],
      { preludeSource: PRELUDE, mode: 'all' },
    );
    const mainLine = Number(
      Object.entries(st.lineMap).find(([, v]) => v.cellId === 'c_err' && v.kind === 'stmt')?.[0],
    );
    assert.ok(mainLine > 0);
    const rendered = `[load] rejected unbound_name: missing_name (main.blood) at main.blood:${mainLine}:13\n --> main.blood:${mainLine}:13`;
    const diag = parseDiagnosticString(rendered, st.lineMap);
    assert.equal(diag.cellId, 'c_err');
    assert.equal(diag.line, 1);
    assert.equal(diag.code, 'unbound_name');
    const many = parseDiagnostics({ diagnostics: [rendered] }, st.lineMap);
    assert.equal(many[0].cellId, 'c_err');
  });
});

describe('sandbox runner', () => {
  let cacheRoot;

  before(async () => {
    cacheRoot = await mkdtemp(join(tmpdir(), 'dn-test-cache-'));
    process.env.CACHE_DIR = join(cacheRoot, 'bins');
    process.env.COMPILER_DB = join(cacheRoot, 'db');
  });

  after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  it('compiles and runs cross-cell state plus dn_chart/dn_table', async () => {
    const result = await runNotebookSync({ cells: cellsHello(), mode: 'all', timeoutMs: 10000 });
    assert.equal(result.ok, true, result.stderr || result.error || JSON.stringify(result.diagnostics));
    const c1 = result.cellResults.find((c) => c.cellId === 'c_one');
    const c2 = result.cellResults.find((c) => c.cellId === 'c_two');
    assert.match(c1.stdout, /p=21/);
    assert.match(c2.stdout, /q=42/);
    const table = c2.outputs.find((o) => o.data['application/vnd.deathnotes.table+json']);
    const chart = c2.outputs.find((o) => o.data['application/vnd.deathnotes.chart+json']);
    assert.ok(table, 'expected table display');
    assert.ok(chart, 'expected chart display');
    assert.equal(table.data['application/vnd.deathnotes.table+json'].rows[0][0], 42);
  });

  it('hits the binary hash cache on the second identical run', async () => {
    const first = await runNotebookSync({ cells: cellsHello(), mode: 'all', timeoutMs: 10000 });
    assert.equal(first.ok, true, first.error);
    const second = await runNotebookSync({ cells: cellsHello(), mode: 'all', timeoutMs: 10000 });
    assert.equal(second.ok, true, second.error);
    assert.equal(second.cached, true);
    assert.ok(second.compileMs <= first.compileMs + 50 || second.compileMs < 200);
  });

  it('maps real compiler diagnostics back to the cell', async () => {
    const cells = [{ id: 'c_bad', type: 'code', source: 'let x = missing_name\n' }];
    const checked = await checkCells({ cells, mode: 'all' });
    assert.equal(checked.ok, false);
    const hit = checked.diagnostics.find((d) => d.cellId === 'c_bad');
    assert.ok(hit, JSON.stringify(checked.diagnostics));
    assert.equal(hit.line, 1);
    const ran = await runNotebookSync({ cells, mode: 'all' });
    assert.equal(ran.ok, false);
    assert.ok(ran.diagnostics.some((d) => d.cellId === 'c_bad'));
  });

  it('enforces execute timeout', async () => {
    const cells = [
      {
        id: 'c_loop',
        type: 'code',
        source: 'let done = false\nloop {\n    if done { break }\n}\n',
      },
    ];
    const result = await runNotebookSync({ cells, mode: 'all', timeoutMs: 1500 });
    assert.equal(result.ok, false);
    assert.match(String(result.error || result.stderr), /timed out|timeout|SIG/i);
  });

  it('cancels a running job', async () => {
    const job = { jobId: 'j_cancel_test', sessionId: 's_cancel', cancelled: false, child: null };
    const cells = [
      {
        id: 'c_loop',
        type: 'code',
        source: 'let done = false\nloop {\n    if done { break }\n}\n',
      },
    ];
    const pending = runNotebookSync({ cells, mode: 'all', timeoutMs: 10000, job });
    const started = Date.now();
    while (!job.child && Date.now() - started < 8000) {
      await new Promise((r) => setTimeout(r, 50));
    }
    job.cancelled = true;
    if (job.child?.pid) {
      try {
        process.kill(-job.child.pid, 'SIGTERM');
      } catch {
        job.child.kill('SIGTERM');
      }
    }
    const result = await pending;
    assert.equal(result.status, 'cancelled');
  });

  it('blocks network inside the execute sandbox', async () => {
    const execdir = await mkdtemp(join(tmpdir(), 'dn-net-'));
    try {
      await writeFile(join(execdir, 'app'), '#!/bin/bash\necho >/dev/tcp/1.1.1.1/443 && echo OPEN || echo BLOCKED\n');
      const { chmod } = await import('node:fs/promises');
      await chmod(join(execdir, 'app'), 0o755);
      // Execute sandbox runs /work/app only; probe with the same bwrap flags via bash instead.
      const probe = spawn(
        '/usr/bin/bwrap',
        [
          '--unshare-all',
          '--die-with-parent',
          '--new-session',
          '--cap-drop',
          'ALL',
          '--ro-bind',
          '/usr',
          '/usr',
          '--ro-bind',
          '/lib',
          '/lib',
          '--ro-bind',
          '/lib64',
          '/lib64',
          '--ro-bind',
          '/bin',
          '/bin',
          '--proc',
          '/proc',
          '--dev',
          '/dev',
          '--tmpfs',
          '/tmp',
          '--bind',
          execdir,
          '/work',
          '--chdir',
          '/work',
          '/bin/bash',
          '-c',
          'timeout 3 bash -c "echo >/dev/tcp/1.1.1.1/443" && echo OPEN || echo BLOCKED',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const out = await new Promise((resolve) => {
        let s = '';
        probe.stdout.on('data', (c) => {
          s += c;
        });
        probe.stderr.on('data', (c) => {
          s += c;
        });
        probe.on('close', () => resolve(s));
      });
      assert.match(out, /BLOCKED|Network is unreachable|Could not resolve|Connection refused/);
      assert.doesNotMatch(out, /^OPEN$/m);
      const cmd = execCommand(execdir, 2);
      assert.equal(cmd.cmd, '/usr/bin/bwrap');
      assert.ok(cmd.args.includes('--unshare-all'));
      assert.equal(cmd.args.includes('/opt/blood'), false);
      const compile = compileCommand('/tmp/x', '/tmp/y');
      assert.ok(compile.args.includes('--unshare-all'));
      assert.equal(compile.args.includes('--nproc'), false);
    } finally {
      await rm(execdir, { recursive: true, force: true });
    }
  });

  it('mounts notebook files read-only at /work/data and reads them with dn_read_data', async () => {
    const packed = collectNotebookFiles({
      files: [{ name: 'cities.csv', content: 'city,n\nAustin,1\n' }],
    });
    assert.equal(packed.ok, true);
    const bad = collectNotebookFiles({ files: [{ name: '../etc/passwd', content: 'x' }] });
    assert.equal(bad.ok, false);

    const cells = [
      {
        id: 'c_readcsv',
        type: 'code',
        source: 'let raw = dn_read_data("cities.csv")?\nstd.sys.Stdio.write_out(raw)?\n',
      },
    ];
    const result = await runNotebookSync({
      cells,
      files: [{ name: 'cities.csv', content: 'city,n\nAustin,1\n' }],
      mode: 'all',
      timeoutMs: 10000,
    });
    assert.equal(result.ok, true, result.stderr || result.error || JSON.stringify(result.diagnostics));
    assert.match(result.stdout, /Austin,1/);

    const fromDoc = await runNotebookSync({
      cells,
      notebook: { cells, files: [{ name: 'cities.csv', content: 'city,n\nAustin,1\n' }] },
      mode: 'all',
      timeoutMs: 10000,
    });
    assert.equal(fromDoc.ok, true, fromDoc.stderr || fromDoc.error || JSON.stringify(fromDoc.diagnostics));
    assert.match(fromDoc.stdout, /Austin,1/);
  });

  it('compiles a Stdio-only notebook to wasm32-wasip1', async () => {
    const result = await exportWasm({ cells: cellsHello(), mode: 'all' });
    assert.equal(result.ok, true, result.stderr || result.error || JSON.stringify(result.diagnostics));
    assert.ok(result.wasm && result.wasm.length > 8);
    assert.equal(result.wasm[0], 0x00);
    assert.equal(result.wasm[1], 0x61);
    assert.equal(result.wasm[2], 0x73);
    assert.equal(result.wasm[3], 0x6d);
    const cached = await exportWasm({ cells: cellsHello(), mode: 'all' });
    assert.equal(cached.ok, true);
    assert.equal(cached.cached, true);
  });
});

describe('http kernel', () => {
  let server;
  let port;
  let site;
  let notebooks;
  let cacheRoot;

  before(async () => {
    cacheRoot = await mkdtemp(join(tmpdir(), 'dn-http-cache-'));
    process.env.CACHE_DIR = join(cacheRoot, 'bins');
    process.env.COMPILER_DB = join(cacheRoot, 'db');
    site = await mkdtemp(join(tmpdir(), 'dn-site-'));
    notebooks = await mkdtemp(join(tmpdir(), 'dn-nbs-'));
    await writeFile(join(site, 'index.html'), '<html><link href="app.css"><script src="app.js"></script></html>');
    await writeFile(join(site, 'app.css'), 'body{color:#f4f2ee}');
    await writeFile(join(site, 'app.js'), 'console.log(1)');
    await writeFile(join(site, '.secret'), 'nope');
    await mkdir(join(site, 'fonts'));
    await writeFile(join(site, 'fonts', 'x.woff2'), 'font');
    await writeFile(
      join(notebooks, 'tour.dnb.json'),
      JSON.stringify({
        schemaVersion: 1,
        kind: 'deathnote',
        metadata: {
          title: 'Tour',
          slug: 'tour',
          description: 'd',
          author: 't',
          tags: ['intro'],
          bloodVersion: '0.0.26',
          createdAt: '2026-12-29T00:00:00Z',
        },
        cells: [{ id: 'c_hello002', type: 'code', source: 'std.sys.Stdio.write_out("hi\\n")?\n' }],
      }),
    );
    await writeFile(
      join(notebooks, 'alpha.dnb.json'),
      JSON.stringify({
        schemaVersion: 1,
        kind: 'deathnote',
        metadata: {
          title: 'Alpha',
          slug: 'alpha',
          description: '',
          author: '',
          bloodVersion: '0.0.26',
          createdAt: '2026-12-29T00:00:00Z',
        },
        cells: [{ id: 'c_hello002', type: 'code', source: '' }],
      }),
    );
    server = createServer({ siteRoot: site, notebooksDir: notebooks });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(site, { recursive: true, force: true });
    await rm(notebooks, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  });

  async function req(path, opts = {}) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, opts);
    const buf = Buffer.from(await res.arrayBuffer());
    return { res, buf, text: buf.toString('utf8') };
  }

  it('serves health, catalog order, slug validation, static guards, cache-busting', async () => {
    const health = await req('/api/health');
    assert.equal(health.res.status, 200);
    const h = JSON.parse(health.text);
    assert.equal(h.ok, true);
    assert.equal(h.bloodVersion, '0.0.26');
    assert.equal(h.sandbox, 'bwrap');

    const catalog = JSON.parse((await req('/api/notebooks')).text);
    assert.equal(catalog.notebooks[0].slug, 'tour');
    assert.equal(catalog.notebooks[1].slug, 'alpha');

    const bad = await req('/api/notebooks/Not_Valid');
    assert.equal(bad.res.status, 400);
    const missing = await req('/api/notebooks/no-such-notebook');
    assert.equal(missing.res.status, 404);
    const tour = JSON.parse((await req('/api/notebooks/tour')).text);
    assert.equal(tour.metadata.slug, 'tour');

    const trav = await req('/../package.json');
    assert.ok(trav.res.status === 403 || trav.res.status === 404);
    const encoded = await fetch(`http://127.0.0.1:${port}/..%2f..%2fpackage.json`);
    assert.ok(encoded.status === 403 || encoded.status === 404);
    const dot = await req('/.secret');
    assert.equal(dot.res.status, 404);

    const html = await req('/');
    assert.equal(html.res.status, 200);
    assert.match(html.text, /app\.css\?v=/);
    assert.match(html.text, /app\.js\?v=/);

    const spa = await req('/n/tour');
    assert.equal(spa.res.status, 200);
    assert.match(spa.text, /app\.css/);

    const font = await req('/fonts/x.woff2');
    assert.equal(font.res.headers.get('content-type'), 'font/woff2');
  });

  it('executes with ?wait=1 and streams SSE with replay and job_lost', async () => {
    const body = {
      sessionId: 's_testwait',
      mode: 'all',
      cells: cellsHello(),
      timeoutMs: 10000,
    };
    const waited = await req('/api/execute?wait=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(waited.res.status, 200);
    const wr = JSON.parse(waited.text);
    assert.equal(wr.ok, true, waited.text);
    assert.ok(wr.cellResults.length >= 2);

    const started = await req('/api/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, sessionId: 's_testsse' }),
    });
    const sj = JSON.parse(started.text);
    assert.equal(sj.ok, true);
    const sse = await fetch(`http://127.0.0.1:${port}/api/jobs/${sj.jobId}/events`);
    assert.equal(sse.headers.get('content-type'), 'text/event-stream');
    assert.equal(sse.headers.get('x-accel-buffering'), 'no');
    const sseText = await sse.text();
    assert.match(sseText, /event: (status|stdout|display|cellDone|done)/);
    assert.match(sseText, /event: done/);

    const lost = await fetch(`http://127.0.0.1:${port}/api/jobs/j_does_not_exist/events`);
    const lostText = await lost.text();
    assert.match(lostText, /event: job_lost/);

    const checked = await req('/api/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 's_check', cells: cellsHello() }),
    });
    const cj = JSON.parse(checked.text);
    assert.equal(cj.ok, true, checked.text);

    const restarted = await req('/api/restart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 's_testsse' }),
    });
    const rj = JSON.parse(restarted.text);
    assert.equal(rj.ok, true);
    assert.match(rj.sessionId, /^s_/);
  });

  it('executes with attached files and exports wasm', async () => {
    const waited = await req('/api/execute?wait=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 's_fileswait',
        mode: 'all',
        timeoutMs: 10000,
        files: [{ name: 'note.txt', content: 'hello-data\n' }],
        cells: [
          {
            id: 'c_readnote',
            type: 'code',
            source: 'let raw = dn_read_data("note.txt")?\nstd.sys.Stdio.write_out(raw)?\n',
          },
        ],
      }),
    });
    assert.equal(waited.res.status, 200);
    const wr = JSON.parse(waited.text);
    assert.equal(wr.ok, true, waited.text);
    assert.match(JSON.stringify(wr.cellResults), /hello-data/);

    const wasm = await req('/api/export-wasm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cells: cellsHello(), mode: 'all' }),
    });
    assert.equal(wasm.res.status, 200, wasm.text.slice(0, 400));
    assert.equal(wasm.res.headers.get('content-type'), 'application/wasm');
    assert.equal(wasm.buf[0], 0x00);
    assert.equal(wasm.buf[1], 0x61);
    assert.equal(wasm.buf[2], 0x73);
    assert.equal(wasm.buf[3], 0x6d);

    const bad = await req('/api/export-wasm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cells: [{ id: 'c_badwasm', type: 'code', source: 'let x = missing_name\n' }],
      }),
    });
    assert.equal(bad.res.status, 422);
    const bj = JSON.parse(bad.text);
    assert.equal(bj.ok, false);
    assert.ok(Array.isArray(bj.diagnostics));
  });
});

describe('notebooks helpers', () => {
  it('lists featured slugs first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dn-list-'));
    try {
      for (const slug of ['zeta', 'house-prices', 'alpha']) {
        await writeFile(
          join(dir, `${slug}.dnb.json`),
          JSON.stringify({
            schemaVersion: 1,
            kind: 'deathnote',
            metadata: { title: slug, slug, description: '', author: '', bloodVersion: '0.0.26', createdAt: 'x' },
            cells: [],
          }),
        );
      }
      const list = await listNotebooks(dir);
      assert.deepEqual(
        list.map((n) => n.slug),
        ['house-prices', 'alpha', 'zeta'],
      );
      const doc = await loadNotebook('house-prices', dir);
      assert.equal(doc.metadata.slug, 'house-prices');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
