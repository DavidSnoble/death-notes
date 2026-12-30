import http from 'node:http';
import fs from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listNotebooks, loadNotebook, isValidSlug } from './notebooks.mjs';
import {
  cancelJob,
  cancelSession,
  checkCells,
  collectNotebookFiles,
  DEFAULT_TIMEOUT_MS,
  exportWasm,
  getJob,
  kernelBusy,
  MAX_TIMEOUT_MS,
  newJobId,
  newSessionId,
  registerJob,
  runNotebook,
} from './runner.mjs';

const HOST = '127.0.0.1';
const JOB_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const jobs = new Map();
const sessions = new Map();
const rate = new Map();

function siteRoot(opts) {
  const raw = opts.siteRoot || process.env.SITE_ROOT || './dist';
  return path.resolve(String(raw).replace(/^~(?=$|\/)/, os.homedir()));
}

function notebooksRoot(opts) {
  return path.resolve(opts.notebooksDir || process.env.NOTEBOOKS_DIR || './notebooks');
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  return (
    req.headers['cf-connecting-ip'] ||
    req.socket.remoteAddress ||
    'unknown'
  );
}

function allowRate(ip) {
  const now = Date.now();
  let bucket = rate.get(ip);
  if (!bucket || now - bucket.start >= RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
    rate.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count <= RATE_LIMIT;
}

function versionedHtml(html, htmlPath) {
  const dir = path.dirname(htmlPath);
  const seen = new Map();
  return html.replace(
    /(href|src)="([^"?#]+\.(?:css|js))"|(href|src)='([^'?#]+\.(?:css|js))'/g,
    (match, a1, r1, a2, r2) => {
      const attr = a1 || a2;
      const ref = r1 || r2;
      if (/^(https?:)?\/\//.test(ref)) return match;
      const abs = path.resolve(dir, ref);
      if (!seen.has(abs)) {
        try {
          seen.set(abs, Math.floor(fs.statSync(abs).mtimeMs).toString(36));
        } catch {
          return match;
        }
      }
      const quote = a1 ? '"' : "'";
      return `${attr}=${quote}${ref}?v=${seen.get(abs)}${quote}`;
    },
  );
}

function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - job.finishedAt > JOB_TTL_MS) jobs.delete(id);
  }
}

function emit(job, event, data) {
  const rec = { event, data, id: job.events.length + 1 };
  job.events.push(rec);
  const payload = `id: ${rec.id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const sub of job.subscribers) {
    try {
      sub.write(payload);
    } catch {
      // subscriber gone
    }
  }
}

function attachSse(req, res, job) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const lastId = Number(req.headers['last-event-id'] || 0);
  for (const rec of job.events) {
    if (rec.id > lastId) {
      res.write(`id: ${rec.id}\nevent: ${rec.event}\ndata: ${JSON.stringify(rec.data)}\n\n`);
    }
  }
  if (job.finished) {
    res.end();
    return;
  }
  job.subscribers.add(res);
  const keepalive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(keepalive);
    }
  }, 15000);
  const close = () => {
    clearInterval(keepalive);
    job.subscribers.delete(res);
  };
  req.on('close', close);
  res.on('close', close);
}

async function runJob(job, body) {
  const session = sessions.get(job.sessionId) || { sessionId: job.sessionId, running: null, execCount: 0 };
  sessions.set(job.sessionId, session);
  session.running = job.jobId;
  job.status = 'running';
  emit(job, 'status', { jobId: job.jobId, cellId: body.targetCellId || job.cellIds?.[0] || '', status: 'running' });

  try {
    const result = await runNotebook({
      cells: body.cells,
      files: body.files,
      mode: body.mode || 'all',
      targetCellId: body.targetCellId,
      timeoutMs: body.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      job,
    });
    job.result = result;
    job.status = result.status;
    for (const cell of result.cellResults || []) {
      emit(job, 'status', { jobId: job.jobId, cellId: cell.cellId, status: 'running' });
      if (cell.stdout) emit(job, 'stdout', { cellId: cell.cellId, text: cell.stdout });
      if (cell.stderr) emit(job, 'stderr', { cellId: cell.cellId, text: cell.stderr });
      for (const diag of cell.diagnostics || []) emit(job, 'diagnostic', diag);
      for (const output of cell.outputs || []) {
        if (output.outputType === 'display') emit(job, 'display', { cellId: cell.cellId, output });
      }
      session.execCount += 1;
      emit(job, 'cellDone', {
        cellId: cell.cellId,
        status: cell.status,
        executionCount: session.execCount,
        durationMs: cell.durationMs,
        outputs: cell.outputs,
        diagnostics: cell.diagnostics,
      });
    }
    for (const diag of result.diagnostics || []) {
      if (!diag.cellId) emit(job, 'diagnostic', diag);
    }
    if (!result.ok && result.status !== 'cancelled') {
      emit(job, 'fail', {
        jobId: job.jobId,
        error: result.error || 'error',
        message: result.error || result.diagnostics?.[0]?.message || 'execution failed',
      });
    }
    emit(job, 'done', {
      jobId: job.jobId,
      status: result.status,
      cached: result.cached,
      compileMs: result.compileMs,
      runMs: result.runMs,
    });
  } catch (err) {
    job.status = 'error';
    job.result = {
      ok: false,
      status: 'error',
      cellResults: [],
      diagnostics: [],
      error: err.message,
    };
    emit(job, 'fail', { jobId: job.jobId, error: 'kernel', message: err.message });
    emit(job, 'done', { jobId: job.jobId, status: 'error' });
  } finally {
    job.finished = true;
    job.finishedAt = Date.now();
    session.running = null;
    for (const sub of job.subscribers) {
      try {
        sub.end();
      } catch {
        /* ignore */
      }
    }
    job.subscribers.clear();
  }
}

function spaFallback(urlPath) {
  return urlPath === '/' || urlPath === '/share' || urlPath === '/index.html' || urlPath.startsWith('/n/');
}

async function serveStatic(req, res, urlPath, root) {
  if (urlPath.split('/').some((seg) => seg.startsWith('.'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  let filePath = path.join(root, rel);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  try {
    let st = await stat(filePath);
    if (st.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      st = await stat(filePath);
    }
    if (!st.isFile()) throw Object.assign(new Error('not file'), { code: 'ENOENT' });
  } catch {
    if (spaFallback(urlPath)) {
      filePath = path.join(root, 'index.html');
      if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, 'index.html')) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      try {
        await stat(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  if (ext === '.html') {
    const html = await readFile(filePath, 'utf8');
    const body = Buffer.from(versionedHtml(html, filePath), 'utf8');
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(body);
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url, opts) {
  const urlPath = url.pathname;
  pruneJobs();

  if (req.method === 'GET' && urlPath === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      schemaVersion: 1,
      bloodVersion: '0.0.26',
      kernel: kernelBusy() ? 'busy' : 'ready',
      sandbox: 'bwrap',
    });
  }

  if (req.method === 'GET' && urlPath === '/api/notebooks') {
    const notebooks = await listNotebooks(notebooksRoot(opts));
    return sendJson(res, 200, { ok: true, notebooks });
  }

  const nbMatch = urlPath.match(/^\/api\/notebooks\/([^/]+)$/);
  if (req.method === 'GET' && nbMatch) {
    const slug = decodeURIComponent(nbMatch[1]);
    if (!isValidSlug(slug)) return sendJson(res, 400, { ok: false, error: 'invalid_slug' });
    try {
      const doc = await loadNotebook(slug, notebooksRoot(opts));
      return sendJson(res, 200, doc);
    } catch (err) {
      return sendJson(res, err.status || 500, { ok: false, error: err.code || 'error' });
    }
  }

  if (req.method === 'POST' && (urlPath === '/api/check' || urlPath === '/api/execute' || urlPath === '/api/cancel' || urlPath === '/api/restart' || urlPath === '/api/export-wasm')) {
    if (!allowRate(clientIp(req))) {
      return sendJson(res, 429, { ok: false, error: 'rate_limited', message: 'Too many requests' });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/check') {
    const body = await readBody(req, 3_000_000);
    if (body.files != null) {
      const packed = collectNotebookFiles({ files: body.files });
      if (!packed.ok) return sendJson(res, 400, { ok: false, error: 'invalid_files', message: packed.error });
    }
    const result = await checkCells({
      sessionId: body.sessionId,
      cells: body.cells || [],
      files: body.files,
      targetCellId: body.targetCellId,
      mode: body.targetCellId ? 'cell' : 'all',
    });
    return sendJson(res, 200, { ok: result.ok, diagnostics: result.diagnostics });
  }

  if (req.method === 'POST' && urlPath === '/api/export-wasm') {
    const body = await readBody(req, 3_000_000);
    const result = await exportWasm({
      cells: body.cells || [],
      mode: body.mode || 'all',
      targetCellId: body.targetCellId,
    });
    if (!result.ok) {
      return sendJson(res, 422, {
        ok: false,
        error: 'compile_failed',
        diagnostics: result.diagnostics || [],
      });
    }
    const wasm = Buffer.isBuffer(result.wasm) ? result.wasm : Buffer.from(result.wasm);
    res.writeHead(200, {
      'Content-Type': 'application/wasm',
      'Content-Length': wasm.length,
      'Content-Disposition': 'attachment; filename="death-note.wasm"',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-DeathNotes-Cached': result.cached ? 'true' : 'false',
      'X-DeathNotes-Compile-Ms': String(result.compileMs ?? 0),
    });
    return res.end(wasm);
  }

  if (req.method === 'POST' && urlPath === '/api/execute') {
    const body = await readBody(req, 3_000_000);
    if (body.files != null) {
      const packed = collectNotebookFiles({ files: body.files });
      if (!packed.ok) return sendJson(res, 400, { ok: false, error: 'invalid_files', message: packed.error });
    }
    const sessionId = body.sessionId || newSessionId();
    const session = sessions.get(sessionId) || { sessionId, running: null, execCount: 0 };
    sessions.set(sessionId, session);
    if (session.running) {
      return sendJson(res, 409, { ok: false, error: 'busy' });
    }
    const timeoutMs = Math.min(MAX_TIMEOUT_MS, Number(body.timeoutMs) || DEFAULT_TIMEOUT_MS);
    const job = {
      jobId: newJobId(),
      sessionId,
      status: 'queued',
      events: [],
      subscribers: new Set(),
      finished: false,
      finishedAt: null,
      cancelled: false,
      child: null,
      result: null,
      cellIds: (body.cells || []).filter((c) => c.type === 'code').map((c) => c.id),
    };
    jobs.set(job.jobId, job);
    registerJob(job);
    emit(job, 'status', {
      jobId: job.jobId,
      cellId: body.targetCellId || job.cellIds[0] || '',
      status: 'queued',
    });

    const wait = url.searchParams.get('wait') === '1';
    const runPromise = runJob(job, { ...body, sessionId, timeoutMs });
    if (wait) {
      await runPromise;
      const result = job.result || { ok: false, status: 'error', cellResults: [] };
      return sendJson(res, 200, {
        ok: result.ok,
        jobId: job.jobId,
        status: result.status,
        cellResults: result.cellResults,
        diagnostics: result.diagnostics,
        cached: result.cached,
        compileMs: result.compileMs,
        runMs: result.runMs,
      });
    }
    runPromise.catch(() => {});
    return sendJson(res, 200, { ok: true, jobId: job.jobId, sessionId });
  }

  const sseMatch = urlPath.match(/^\/api\/jobs\/([^/]+)\/events$/);
  if (req.method === 'GET' && sseMatch) {
    const jobId = decodeURIComponent(sseMatch[1]);
    const job = jobs.get(jobId) || getJob(jobId);
    if (!job) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: job_lost\ndata: ${JSON.stringify({ jobId })}\n\n`);
      return res.end();
    }
    return attachSse(req, res, job);
  }

  if (req.method === 'POST' && urlPath === '/api/cancel') {
    const body = await readBody(req);
    if (body.jobId) {
      const job = jobs.get(body.jobId);
      if (job) {
        job.cancelled = true;
        cancelJob(body.jobId);
      }
    } else if (body.sessionId) {
      cancelSession(body.sessionId);
      const session = sessions.get(body.sessionId);
      if (session?.running) cancelJob(session.running);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && urlPath === '/api/restart') {
    const body = await readBody(req);
    if (body.sessionId) {
      cancelSession(body.sessionId);
      const session = sessions.get(body.sessionId);
      if (session?.running) cancelJob(session.running);
      sessions.delete(body.sessionId);
    }
    const sessionId = newSessionId();
    sessions.set(sessionId, { sessionId, running: null, execCount: 0 });
    return sendJson(res, 200, { ok: true, sessionId });
  }

  return sendJson(res, 404, { ok: false, error: 'not_found' });
}

export function createServer(opts = {}) {
  const root = siteRoot(opts);
  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
    } catch {
      res.writeHead(400);
      return res.end('Bad request');
    }
    let urlPath;
    try {
      urlPath = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      return res.end('Bad request');
    }

    try {
      if (urlPath.startsWith('/api/')) {
        await handleApi(req, res, url, opts);
        return;
      }
      await serveStatic(req, res, urlPath, root);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, err.status || 500, { ok: false, error: err.message || 'error' });
      } else {
        res.end();
      }
    }
  });
  server.dn = { root, opts };
  return server;
}

export function startServer(opts = {}) {
  const port = Number(opts.port ?? process.env.PORT ?? 8819);
  const server = createServer(opts);
  return new Promise((resolve) => {
    server.listen(port, HOST, () => resolve(server));
  });
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT || 8819);
  const server = createServer();
  server.listen(port, HOST, () => {
    console.log(`death notes kernel on http://${HOST}:${port}`);
  });
}
