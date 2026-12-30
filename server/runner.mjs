import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  access,
} from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stitchNotebook, loadPrelude } from './stitcher.mjs';
import {
  buildCellResults,
  parseDiagnostics,
  parseStdout,
} from './protocol.mjs';

export const MAX_OUTPUT = 262144;
export const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 4);
export const MAX_SOURCE_BYTES = 64 * 1024;
export const MAX_CELLS = 64;
export const DEFAULT_TIMEOUT_MS = 10000;
export const MAX_TIMEOUT_MS = 60000;
export const FILE_NAME_RE = /^[A-Za-z0-9._-]+$/;
export const MAX_NOTEBOOK_FILES = 10;
export const MAX_NOTEBOOK_FILES_BYTES = 2 * 1024 * 1024;

const BLOOD_HOME = process.env.BLOOD_HOME || '/home/dsnoble/.blood';
const BWRAP = '/usr/bin/bwrap';
const PRLIMIT = '/usr/bin/prlimit';
const TIMEOUT = '/usr/bin/timeout';

export function cacheDir() {
  return process.env.CACHE_DIR || '/tmp/death-notes-cache/bins';
}

export function wasmCacheDir() {
  return process.env.WASM_CACHE_DIR || join(dirname(cacheDir()), 'wasm');
}

export function collectNotebookFiles(options = {}) {
  const raw = options.files ?? options.notebook?.files ?? options.doc?.files ?? [];
  if (raw == null) return { ok: true, files: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'files must be an array', files: [] };
  }
  if (raw.length > MAX_NOTEBOOK_FILES) {
    return { ok: false, error: `at most ${MAX_NOTEBOOK_FILES} data files`, files: [] };
  }
  const files = [];
  const seen = new Set();
  let total = 0;
  for (const item of raw) {
    const name = String(item?.name ?? '');
    const content = String(item?.content ?? '');
    if (!FILE_NAME_RE.test(name) || name === '.' || name === '..') {
      return { ok: false, error: `invalid data file name ${JSON.stringify(name)}`, files: [] };
    }
    if (seen.has(name)) {
      return { ok: false, error: `duplicate data file ${JSON.stringify(name)}`, files: [] };
    }
    seen.add(name);
    total += Buffer.byteLength(content, 'utf8');
    if (total > MAX_NOTEBOOK_FILES_BYTES) {
      return { ok: false, error: 'data files exceed 2 MB total', files: [] };
    }
    files.push({ name, content });
  }
  return { ok: true, files };
}

async function writeDataFiles(dir, files) {
  const dataDir = join(dir, 'data');
  await mkdir(dataDir, { recursive: true });
  for (const file of files) {
    await writeFile(join(dataDir, file.name), file.content, { encoding: 'utf8', mode: 0o444 });
  }
  return dataDir;
}

export function compilerDbDir() {
  return process.env.COMPILER_DB || join(dirname(cacheDir()), 'db');
}

let active = 0;
const waiters = [];

async function acquire() {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return;
  }
  await new Promise((resolve) => waiters.push(resolve));
  active += 1;
}

function release() {
  active = Math.max(0, active - 1);
  const next = waiters.shift();
  if (next) next();
}

export function kernelBusy() {
  return active >= MAX_CONCURRENT;
}

const jobs = new Map();

function killGroup(child, signal) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
}

export function cancelJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return false;
  job.cancelled = true;
  if (job.child) {
    killGroup(job.child, 'SIGTERM');
    setTimeout(() => killGroup(job.child, 'SIGKILL'), 400).unref?.();
  }
  return true;
}

export function cancelSession(sessionId) {
  let n = 0;
  for (const [id, job] of jobs) {
    if (job.sessionId === sessionId) {
      cancelJob(id);
      n += 1;
    }
  }
  return n;
}

function runBounded(cmd, args, { timeoutMs, job, maxBytes = MAX_OUTPUT } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    if (job) job.child = child;
    let out = Buffer.alloc(0);
    let err = Buffer.alloc(0);
    let truncated = false;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (job && job.child === child) job.child = null;
      resolve(result);
    };

    const timer = setTimeout(() => {
      killGroup(child, 'SIGTERM');
      setTimeout(() => killGroup(child, 'SIGKILL'), 300).unref?.();
    }, Math.max(250, timeoutMs || 15000));

    const onChunk = (chunk, which) => {
      if (truncated) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const used = out.length + err.length;
      if (used + buf.length > maxBytes) {
        truncated = true;
        const remain = Math.max(0, maxBytes - used);
        if (remain > 0) {
          if (which === 'out') out = Buffer.concat([out, buf.subarray(0, remain)]);
          else err = Buffer.concat([err, buf.subarray(0, remain)]);
        }
        try {
          child.stdout.destroy();
        } catch {
          /* ignore */
        }
        try {
          child.stderr.destroy();
        } catch {
          /* ignore */
        }
        killGroup(child, 'SIGPIPE');
        return;
      }
      if (which === 'out') out = Buffer.concat([out, buf]);
      else err = Buffer.concat([err, buf]);
    };

    child.stdout.on('data', (c) => onChunk(c, 'out'));
    child.stderr.on('data', (c) => onChunk(c, 'err'));
    child.on('error', (e) => {
      finish({
        code: 127,
        signal: null,
        stdout: out.toString('utf8'),
        stderr: `${err.toString('utf8')}${e.message}`,
        truncated,
      });
    });
    child.on('close', (code, signal) => {
      finish({
        code,
        signal,
        stdout: out.toString('utf8'),
        stderr: err.toString('utf8'),
        truncated,
      });
    });
  });
}

function compileBwrapArgs(workdir, dbdir) {
  return [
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
    '--ro-bind',
    BLOOD_HOME,
    '/opt/blood',
    '--bind',
    dbdir,
    '/opt/dn-db',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--bind',
    workdir,
    '/work',
    '--chdir',
    '/work',
    '--setenv',
    'HOME',
    '/work',
    '--setenv',
    'PATH',
    '/opt/blood/bin:/usr/bin:/bin',
  ];
}

function execBwrapArgs(execdir) {
  return [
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
  ];
}

export function compileCommand(workdir, dbdir) {
  return {
    cmd: BWRAP,
    args: [
      ...compileBwrapArgs(workdir, dbdir),
      PRLIMIT,
      '--as=2147483648',
      '--cpu=15',
      '--nofile=256',
      '--fsize=33554432',
      '--',
      TIMEOUT,
      '15',
      'blood',
      '--db',
      '/opt/dn-db',
      'build',
      'notebook.main',
      '--dev',
      '--offline',
      '-o',
      '/work/app',
    ],
  };
}

export function checkCommand(workdir, dbdir) {
  return {
    cmd: BWRAP,
    args: [
      ...compileBwrapArgs(workdir, dbdir),
      PRLIMIT,
      '--as=2147483648',
      '--cpu=15',
      '--nofile=256',
      '--fsize=33554432',
      '--',
      TIMEOUT,
      '15',
      'blood',
      '--db',
      '/opt/dn-db',
      '--json',
      'check',
    ],
  };
}

export function execCommand(execdir, timeoutSec, dataDir) {
  const args = [...execBwrapArgs(execdir)];
  if (dataDir) {
    args.push('--ro-bind', dataDir, '/work/data');
  }
  args.push(
    PRLIMIT,
    '--as=268435456',
    '--cpu=5',
    '--nofile=64',
    '--fsize=262144',
    '--',
    TIMEOUT,
    String(timeoutSec),
    '/work/app',
  );
  return { cmd: BWRAP, args };
}

export function wasmCompileCommand(workdir, dbdir) {
  return {
    cmd: BWRAP,
    args: [
      ...compileBwrapArgs(workdir, dbdir),
      PRLIMIT,
      '--as=2147483648',
      '--cpu=60',
      '--nofile=256',
      '--fsize=268435456',
      '--',
      TIMEOUT,
      '60',
      'blood',
      '--db',
      '/opt/dn-db',
      'build',
      'notebook.main',
      '--dev',
      '--target',
      'wasm32-wasip1',
      '--offline',
      '-o',
      '/work/app.wasm',
    ],
  };
}

async function ensureDirs() {
  await mkdir(cacheDir(), { recursive: true });
  await mkdir(compilerDbDir(), { recursive: true });
  await mkdir(wasmCacheDir(), { recursive: true });
}

async function fileExists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function sourceBytes(cells) {
  let n = 0;
  for (const c of cells || []) n += Buffer.byteLength(String(c?.source ?? ''), 'utf8');
  return n;
}

function clampTimeout(timeoutMs) {
  const n = Number(timeoutMs);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(250, Math.floor(n)));
}

async function materialize(stitch, workdir) {
  await writeFile(join(workdir, 'package.blood'), stitch.packageBlood);
  await writeFile(join(workdir, 'dn.blood'), stitch.dnBlood);
  await writeFile(join(workdir, 'main.blood'), stitch.mainBlood);
}

function failResult({ diagnostics, cellIds, compileMs = 0, runMs = 0, cached = false, error, status = 'error', stdout = '', stderr = '' }) {
  const parsed = parseStdout(stdout);
  const built = buildCellResults({
    cellIds,
    parsed,
    stderr: diagnostics.length ? '' : stderr,
    diagnostics,
    status,
    durationMs: compileMs + runMs,
    error,
  });
  return {
    ok: false,
    status,
    stdout,
    stderr,
    diagnostics,
    cellResults: built.cellResults,
    compileMs,
    runMs,
    cached,
    error: error || diagnostics[0]?.message || 'execution failed',
  };
}

export async function checkCells(options = {}) {
  const cells = options.cells || options.notebook?.cells || [];
  const stitch = stitchNotebook(cells, {
    preludeSource: options.preludeSource ?? loadPrelude(),
    targetCellId: options.targetCellId,
    mode: options.mode ?? (options.targetCellId ? 'cell' : 'all'),
  });
  if (stitch.errors.some((e) => e.severity === 'error')) {
    return { ok: false, diagnostics: stitch.errors, stitch };
  }
  if ((cells || []).length > MAX_CELLS || sourceBytes(cells) > MAX_SOURCE_BYTES) {
    return {
      ok: false,
      diagnostics: [
        {
          severity: 'error',
          code: 'too_large',
          message: 'Notebook exceeds source or cell limits.',
          cellId: null,
          line: 1,
          column: 1,
          rendered: 'notebook too large',
        },
      ],
      stitch,
    };
  }

  await acquire();
  const workdir = options.workDir || (await mkdtemp(join(tmpdir(), 'dn-check-')));
  const owned = !options.workDir;
  try {
    await ensureDirs();
    await mkdir(workdir, { recursive: true });
    await materialize(stitch, workdir);
    const { cmd, args } = checkCommand(workdir, compilerDbDir());
    const result = await runBounded(cmd, args, { timeoutMs: 16000 });
    const diagnostics = [
      ...stitch.errors,
      ...parseDiagnostics(result.stdout || result.stderr, stitch.lineMap),
    ];
    let ok = result.code === 0 && diagnostics.every((d) => d.severity !== 'error');
    if (!ok && diagnostics.length === 0) {
      diagnostics.push({
        severity: 'error',
        code: 'check_failed',
        message: (result.stderr || result.stdout || 'blood check failed').slice(0, 2000),
        cellId: null,
        line: 1,
        column: 1,
        rendered: result.stderr || result.stdout || 'blood check failed',
      });
    }
    return { ok, diagnostics, stitch, raw: result };
  } finally {
    if (owned) await rm(workdir, { recursive: true, force: true });
    release();
  }
}

export async function runNotebook(options = {}) {
  const cells = options.cells || options.notebook?.cells || options.doc?.cells || [];
  const mode = options.mode || 'all';
  const timeoutMs = clampTimeout(options.timeoutMs);
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  const job = options.job || null;
  const packed = collectNotebookFiles(options);
  const stitch = stitchNotebook(cells, {
    preludeSource: options.preludeSource ?? loadPrelude(),
    targetCellId: options.targetCellId,
    mode,
  });

  if (!packed.ok) {
    return failResult({
      diagnostics: [
        {
          severity: 'error',
          code: 'invalid_files',
          message: packed.error,
          cellId: null,
          line: 1,
          column: 1,
          rendered: packed.error,
        },
      ],
      cellIds: stitch.cellIds,
      error: packed.error,
    });
  }

  if ((cells || []).length > MAX_CELLS || sourceBytes(cells) > MAX_SOURCE_BYTES) {
    return failResult({
      diagnostics: [
        {
          severity: 'error',
          code: 'too_large',
          message: 'Notebook exceeds source or cell limits.',
          cellId: null,
          line: 1,
          column: 1,
          rendered: 'notebook too large',
        },
      ],
      cellIds: stitch.cellIds,
      error: 'notebook too large',
    });
  }

  if (stitch.errors.some((e) => e.severity === 'error')) {
    return failResult({
      diagnostics: stitch.errors,
      cellIds: stitch.cellIds,
      error: stitch.errors.find((e) => e.severity === 'error')?.message,
    });
  }

  await acquire();
  const workdir = options.workDir || (await mkdtemp(join(options.scratchDir || tmpdir(), 'dn-run-')));
  const ownedWork = !options.workDir;
  const execdir = await mkdtemp(join(tmpdir(), 'dn-exec-'));
  const t0 = Date.now();
  let compileMs = 0;
  let runMs = 0;
  let cached = false;

  try {
    await ensureDirs();
    await mkdir(workdir, { recursive: true });
    await materialize(stitch, workdir);

    const binCache = join(options.cacheDir || cacheDir(), stitch.sha256);
    const haveCache = await fileExists(binCache);
    if (haveCache) {
      cached = true;
      compileMs = Date.now() - t0;
    } else {
      const { cmd, args } = compileCommand(workdir, compilerDbDir());
      const compiled = await runBounded(cmd, args, { timeoutMs: 16000, job });
      compileMs = Date.now() - t0;
      if (job?.cancelled) {
        return failResult({
          diagnostics: stitch.errors,
          cellIds: stitch.cellIds,
          compileMs,
          status: 'cancelled',
          error: 'cancelled',
          stderr: compiled.stderr,
        });
      }
      if (compiled.code !== 0 || !(await fileExists(join(workdir, 'app')))) {
        const diagnostics = [
          ...stitch.errors,
          ...parseDiagnostics(`${compiled.stdout}\n${compiled.stderr}`, stitch.lineMap),
        ];
        if (!diagnostics.length) {
          diagnostics.push({
            severity: 'error',
            code: 'compile_failed',
            message: (compiled.stderr || compiled.stdout || 'compile failed').slice(0, 4000),
            cellId: stitch.cellIds[0] ?? null,
            line: 1,
            column: 1,
            rendered: compiled.stderr || compiled.stdout || 'compile failed',
          });
        }
        return failResult({
          diagnostics,
          cellIds: stitch.cellIds,
          compileMs,
          cached: false,
          error: 'compile failed',
          stdout: compiled.stdout,
          stderr: compiled.stderr,
        });
      }
      await copyFile(join(workdir, 'app'), binCache);
      await chmod(binCache, 0o755);
    }

    await copyFile(binCache, join(execdir, 'app'));
    await chmod(join(execdir, 'app'), 0o755);
    const dataDir = await writeDataFiles(execdir, packed.files);

    const t1 = Date.now();
    const { cmd, args } = execCommand(execdir, timeoutSec, dataDir);
    const ran = await runBounded(cmd, args, { timeoutMs: timeoutMs + 1500, job });
    runMs = Date.now() - t1;

    if (job?.cancelled) {
      return failResult({
        diagnostics: stitch.errors,
        cellIds: stitch.cellIds,
        compileMs,
        runMs,
        cached,
        status: 'cancelled',
        error: 'cancelled',
        stdout: ran.stdout,
        stderr: ran.stderr,
      });
    }

    const timedOut = ran.code === 124 || ran.signal === 'SIGTERM' || /timeout/i.test(ran.stderr);
    const parsed = parseStdout(ran.stdout);
    const diagnostics = [...stitch.errors];
    const runtimeError =
      ran.truncated
        ? 'output exceeded 262144 bytes'
        : timedOut
          ? `timed out after ${timeoutSec}s`
          : ran.code !== 0
            ? (ran.stderr || `exit ${ran.code}`).trim()
            : null;

    const status = runtimeError ? (timedOut ? 'error' : 'error') : 'ok';
    const built = buildCellResults({
      cellIds: stitch.cellIds,
      parsed,
      stderr: ran.stderr,
      diagnostics,
      status: runtimeError ? 'error' : 'ok',
      durationMs: compileMs + runMs,
      error: runtimeError,
    });

    return {
      ok: !runtimeError,
      status: runtimeError ? 'error' : 'ok',
      stdout: ran.stdout,
      stderr: ran.stderr,
      diagnostics,
      cellResults: built.cellResults,
      compileMs,
      runMs,
      cached,
      sha256: stitch.sha256,
      truncated: ran.truncated,
      error: runtimeError,
    };
  } finally {
    if (ownedWork) await rm(workdir, { recursive: true, force: true });
    await rm(execdir, { recursive: true, force: true });
    release();
  }
}

export async function exportWasm(options = {}) {
  const cells = options.cells || options.notebook?.cells || options.doc?.cells || [];
  const mode = options.mode || 'all';
  const stitch = stitchNotebook(cells, {
    preludeSource: options.preludeSource ?? loadPrelude(),
    targetCellId: options.targetCellId,
    mode,
    wasi: true,
  });

  if ((cells || []).length > MAX_CELLS || sourceBytes(cells) > MAX_SOURCE_BYTES) {
    return {
      ok: false,
      diagnostics: [
        {
          severity: 'error',
          code: 'too_large',
          message: 'Notebook exceeds source or cell limits.',
          cellId: null,
          line: 1,
          column: 1,
          rendered: 'notebook too large',
        },
      ],
      error: 'notebook too large',
    };
  }

  if (stitch.errors.some((e) => e.severity === 'error')) {
    return {
      ok: false,
      diagnostics: stitch.errors,
      error: stitch.errors.find((e) => e.severity === 'error')?.message,
    };
  }

  await acquire();
  const workdir = options.workDir || (await mkdtemp(join(options.scratchDir || tmpdir(), 'dn-wasm-')));
  const ownedWork = !options.workDir;
  const t0 = Date.now();
  try {
    await ensureDirs();
    await mkdir(workdir, { recursive: true });
    await materialize(stitch, workdir);

    const wasmCache = join(options.wasmCacheDir || wasmCacheDir(), stitch.sha256);
    if (await fileExists(wasmCache)) {
      const wasm = await readFile(wasmCache);
      return {
        ok: true,
        wasm,
        sha256: stitch.sha256,
        cached: true,
        compileMs: Date.now() - t0,
        diagnostics: stitch.errors,
      };
    }

    const { cmd, args } = wasmCompileCommand(workdir, compilerDbDir());
    const compiled = await runBounded(cmd, args, { timeoutMs: 65000, job: options.job || null });
    const compileMs = Date.now() - t0;
    const outPath = join(workdir, 'app.wasm');
    if (compiled.code !== 0 || !(await fileExists(outPath))) {
      const diagnostics = [
        ...stitch.errors,
        ...parseDiagnostics(`${compiled.stdout}\n${compiled.stderr}`, stitch.lineMap),
      ];
      if (!diagnostics.length) {
        diagnostics.push({
          severity: 'error',
          code: 'compile_failed',
          message: (compiled.stderr || compiled.stdout || `wasm compile failed (exit ${compiled.code}${compiled.signal ? ` ${compiled.signal}` : ''})`).slice(0, 4000),
          cellId: stitch.cellIds[0] ?? null,
          line: 1,
          column: 1,
          rendered: compiled.stderr || compiled.stdout || 'wasm compile failed',
        });
      }
      return {
        ok: false,
        diagnostics,
        compileMs,
        cached: false,
        error: 'compile failed',
        stdout: compiled.stdout,
        stderr: compiled.stderr,
      };
    }
    await copyFile(outPath, wasmCache);
    const wasm = await readFile(wasmCache);
    return {
      ok: true,
      wasm,
      sha256: stitch.sha256,
      cached: false,
      compileMs,
      diagnostics: stitch.errors,
    };
  } finally {
    if (ownedWork) await rm(workdir, { recursive: true, force: true });
    release();
  }
}

export async function runNotebookSync(options = {}, maybeOpts) {
  if (Array.isArray(options)) {
    return runNotebook({ cells: options, ...(maybeOpts || {}) });
  }
  if (options && Array.isArray(options.cells)) return runNotebook(options);
  if (options && Array.isArray(options.notebook?.cells)) {
    return runNotebook({ ...options, cells: options.notebook.cells });
  }
  if (options && Array.isArray(options.doc?.cells)) {
    return runNotebook({ ...options, cells: options.doc.cells });
  }
  return runNotebook(options || {});
}

export function registerJob(job) {
  jobs.set(job.jobId, job);
}

export function getJob(jobId) {
  return jobs.get(jobId) || null;
}

export function dropJob(jobId) {
  jobs.delete(jobId);
}

export function newJobId() {
  return `j_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function newSessionId() {
  return `s_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export { stitchNotebook, hashSources } from './stitcher.mjs';
