#!/usr/bin/env node
/**
 * Death Notes — notebook verification harness.
 *
 *   npm run verify:notebooks            # verify every notebooks/*.dnb.json
 *   npm run verify:notebooks -- --verbose
 *   npm run verify:notebooks -- --filter house
 *   npm run verify:notebooks -- --json
 *
 * What this does, in order, for every curated notebook:
 *
 *   1. Parses the file as JSON.
 *   2. Validates it against `schema/dnb-1.json` (the normative Draft 2020-12 schema
 *      shipped in this repo) using a built-in subset validator — no `ajv` dependency.
 *   3. Runs the semantic rules JSON Schema cannot express: schemaVersion, kind, slug,
 *      non-empty cells, unique `c_*` ids, and "no user-declared `fn main`".
 *   4. Imports the real kernel (`server/runner.mjs`) and stitches + compiles + runs the
 *      notebook inside the two-phase bwrap sandbox on the local Blood 0.0.26 toolchain.
 *   5. Parses every `__DN_MIME__` line it emitted and asserts each
 *      `application/vnd.deathnotes.table+json` / `.chart+json` payload is valid JSON
 *      with at least one row / one series with points.
 *   6. Prints a pass/fail table with compile and run timings.
 *
 * Exit code is non-zero if any notebook fails schema validation, produces a compiler
 * diagnostic, traps at runtime, or emits an unparseable display payload.
 *
 * Nothing here is allowed to touch `server/**` or `notebooks/**`; this script only reads.
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT_DIR, '..');
const SCHEMA_PATH = join(ROOT, 'schema', 'dnb-1.json');
const NOTEBOOKS_DIR = process.env.NOTEBOOKS_DIR
  ? resolve(process.env.NOTEBOOKS_DIR)
  : join(ROOT, 'notebooks');

const EXPECTED_BLOOD = '0.0.26';
const DEFAULT_TIMEOUT_MS = 20_000;
const MIME_TABLE = 'application/vnd.deathnotes.table+json';
const MIME_CHART = 'application/vnd.deathnotes.chart+json';

/** Candidate kernel entry points, in priority order. */
const RUNNER_CANDIDATES = [
  'server/runner.mjs',
  'server/kernel/runner.mjs',
  'server/executor.mjs',
  'server/run.mjs',
  'server/lib/runner.mjs',
];

/** Candidate exported entry points inside the runner module. */
const RUNNER_EXPORTS = [
  'runNotebookSync',
  'runNotebook',
  'runNotebookJob',
  'runCells',
  'executeNotebook',
  'execute',
  'run',
  'runAll',
  'default',
];

// ---------------------------------------------------------------------------
// Terminal styling — brand tokens, not ANSI rainbows. No green: success is ink.
// ---------------------------------------------------------------------------

const useColor =
  process.stdout.isTTY === true && !process.env.NO_COLOR && process.env.TERM !== 'dumb';

const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const crimson = (t) => paint('38;2;220;31;58', t); // --bs-red
const bright = (t) => paint('38;2;255;66;88', t); // --bs-red-bright
const ink = (t) => paint('38;2;244;242;238;1', t); // --bs-ink
const body = (t) => paint('38;2;201;198;192', t); // --bs-ink-body
const muted = (t) => paint('38;2;138;138;138', t); // --bs-ink-2
const faint = (t) => paint('38;2;104;104;104', t); // --bs-ink-3

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    verbose: false,
    json: false,
    filter: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    http: null,
    runner: process.env.DN_RUNNER || null,
    keepGoing: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--filter') opts.filter = argv[++i] ?? null;
    else if (arg.startsWith('--filter=')) opts.filter = arg.slice(9);
    else if (arg === '--timeout') opts.timeoutMs = Number(argv[++i]) || DEFAULT_TIMEOUT_MS;
    else if (arg.startsWith('--timeout=')) opts.timeoutMs = Number(arg.slice(10)) || DEFAULT_TIMEOUT_MS;
    else if (arg === '--runner') opts.runner = argv[++i] ?? null;
    else if (arg.startsWith('--runner=')) opts.runner = arg.slice(9);
    else if (arg === '--http') opts.http = argv[++i] ?? null;
    else if (arg.startsWith('--http=')) opts.http = arg.slice(7);
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
  }
  return opts;
}

function printHelp() {
  process.stdout.write(`${ink('verify:notebooks')} — compile and run every curated Death Notes notebook.

${body('Usage')}
  node scripts/verify-notebooks.mjs [options]

${body('Options')}
  --verbose, -v      print per-cell stdout, diagnostics, and the kernel signature used
  --json             machine-readable report on stdout (no table)
  --filter <text>    only notebooks whose filename or slug contains <text>
  --timeout <ms>     per-notebook wall clock (default ${DEFAULT_TIMEOUT_MS})
  --runner <path>    kernel module to import (default: server/runner.mjs)
  --http <baseUrl>   verify against a running server via POST /api/execute?wait=1
  --help, -h         this text

${body('Environment')}
  NOTEBOOKS_DIR      directory of *.dnb.json (default ./notebooks)
  DN_RUNNER          same as --runner
  NO_COLOR           disable ANSI styling

${faint('Exit code 0 only if every notebook validates, compiles, runs, and emits parseable display payloads.')}
`);
}

// ---------------------------------------------------------------------------
// Minimal JSON Schema (Draft 2020-12 subset) validator
//
// Supports exactly the keywords `schema/dnb-1.json` uses. This keeps the schema
// file load-bearing — the verifier checks notebooks against the shipped document
// instead of a hand-copied duplicate of the rules — without adding a dependency
// to an orchestrator-owned package.json.
// ---------------------------------------------------------------------------

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value; // string | boolean | object
}

function typeMatches(value, expected) {
  const actual = typeOf(value);
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  if (expected === 'integer') return actual === 'integer';
  return actual === expected;
}

function resolvePointer(root, ref) {
  if (!ref.startsWith('#/')) return undefined;
  let node = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (node == null || typeof node !== 'object') return undefined;
    node = node[key];
  }
  return node;
}

/**
 * Validate `value` against `schema`. Returns an array of `{ path, message }`.
 * `path` is a JSON Pointer-ish instance path such as `/cells/2/id`.
 */
function validateSchema(root, schema, value, path = '', errors = []) {
  if (errors.length >= 24) return errors; // stop shouting
  if (schema === true || schema == null) return errors;
  if (schema === false) {
    errors.push({ path, message: 'no value is allowed here' });
    return errors;
  }
  if (!isPlainObject(schema)) return errors;

  const fail = (message) => {
    errors.push({ path: path || '/', message });
  };

  // ---- $ref (local only) -------------------------------------------------
  if (typeof schema.$ref === 'string') {
    const target = resolvePointer(root, schema.$ref);
    if (target === undefined) {
      fail(`schema bug: unresolved $ref ${schema.$ref}`);
      return errors;
    }
    const before = errors.length;
    validateSchema(root, target, value, path, errors);
    if (errors.length > before) return errors; // a $ref failure is the useful message
    // fall through: sibling keywords (e.g. allOf + description) still apply
  }

  // ---- combinators -------------------------------------------------------
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) validateSchema(root, sub, value, path, errors);
  }
  if (Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((sub) => validateSchema(root, sub, value, path, []).length === 0);
    if (!ok) fail('does not match any allowed shape (anyOf)');
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((sub) => validateSchema(root, sub, value, path, []).length === 0);
    if (matches.length === 0) fail('does not match any allowed shape (oneOf)');
    else if (matches.length > 1) fail(`matches ${matches.length} mutually exclusive shapes (oneOf)`);
  }
  if (schema.not) {
    if (validateSchema(root, schema.not, value, path, []).length === 0) {
      fail('matches a forbidden shape (not)');
    }
  }
  if (schema.if) {
    const condHolds = validateSchema(root, schema.if, value, path, []).length === 0;
    if (condHolds && schema.then) validateSchema(root, schema.then, value, path, errors);
    else if (!condHolds && schema.else) validateSchema(root, schema.else, value, path, errors);
  }

  // ---- type --------------------------------------------------------------
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(value, t))) {
      fail(`expected ${types.join(' | ')}, found ${typeOf(value)}`);
      return errors; // further keyword errors would be noise
    }
  }

  // ---- const / enum ------------------------------------------------------
  if ('const' in schema && value !== schema.const) {
    fail(`must equal ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((c) => deepEqual(c, value))) {
    fail(`must be one of ${schema.enum.map((c) => JSON.stringify(c)).join(', ')}`);
  }

  // ---- numbers -----------------------------------------------------------
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      fail(`must be >= ${schema.minimum}, found ${value}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      fail(`must be <= ${schema.maximum}, found ${value}`);
    }
  }

  // ---- strings -----------------------------------------------------------
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      fail(`must be at least ${schema.minLength} characters, found ${value.length}`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      fail(`must be at most ${schema.maxLength} characters, found ${value.length}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
      fail(`must match ${schema.pattern}`);
    }
  }

  // ---- arrays ------------------------------------------------------------
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      fail(`must contain at least ${schema.minItems} item(s), found ${value.length}`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      fail(`must contain at most ${schema.maxItems} item(s), found ${value.length}`);
    }
    if (schema.uniqueItems === true) {
      const seen = new Set();
      for (let i = 0; i < value.length; i++) {
        const key = JSON.stringify(value[i]);
        if (seen.has(key)) fail(`item ${i} duplicates an earlier item`);
        seen.add(key);
      }
    }
    if (schema.items !== undefined) {
      for (let i = 0; i < value.length; i++) {
        validateSchema(root, schema.items, value[i], `${path}/${i}`, errors);
      }
    }
  }

  // ---- objects -----------------------------------------------------------
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value)) fail(`missing required property "${key}"`);
      }
    }
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    for (const [key, sub] of Object.entries(props)) {
      if (key in value) validateSchema(root, sub, value[key], `${path}/${key}`, errors);
    }
    const extraKeys = Object.keys(value).filter((k) => !(k in props));
    if (schema.additionalProperties === false && extraKeys.length > 0) {
      fail(`unknown propert${extraKeys.length === 1 ? 'y' : 'ies'} ${extraKeys.map((k) => `"${k}"`).join(', ')}`);
    } else if (isPlainObject(schema.additionalProperties)) {
      for (const key of extraKeys) {
        validateSchema(root, schema.additionalProperties, value[key], `${path}/${key}`, errors);
      }
    }
  }

  return errors;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

// ---------------------------------------------------------------------------
// Notebook loading + semantic rules
// ---------------------------------------------------------------------------

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CELL_ID_RE = /^c_[a-z0-9]{8,16}$/;

/**
 * Reduce a Blood cell to code-only text: comments blanked, string-literal bodies
 * emptied. Used for `fn main` and `let mut` detection so that prose inside a
 * string or a comment ("write let, never let mut") does not trip the checks.
 *
 * Handles the literal forms 0.0.26 actually has: `"..."` with escapes, `"""..."""`
 * blocks, raw `r"..."` / `r#"..."#`, and the `b"..."` / `c"..."` prefixed forms.
 * Blood has no block comments (a slash-star opener is a syntax error), so comment
 * stripping is line-oriented and safe.
 */
function stripBloodCode(source) {
  const out = [];
  const text = source;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    // comment to end of line
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }

    // raw string: r"..." or r#"..."# (any number of hashes)
    const rawStart = /^[rb]?#+"/.exec(text.slice(i, i + 40)) || /^[rb]?"/.exec(text.slice(i, i + 2));
    if (rawStart && (ch === 'r' || ch === 'b' || ch === 'c' || ch === '"')) {
      const token = rawStart[0];
      const hashes = (token.match(/#/g) || []).length;
      const terminator = '"' + '#'.repeat(hashes);
      const bodyStart = i + token.length;
      const end = text.indexOf(terminator, bodyStart);
      if (end !== -1) {
        out.push(token + terminator);
        i = end + terminator.length;
        continue;
      }
    }

    // block string """ ... """
    if (ch === '"' && text.startsWith('"""', i)) {
      const end = text.indexOf('"""', i + 3);
      if (end !== -1) {
        out.push('""""""');
        i = end + 3;
        continue;
      }
    }

    // ordinary string, with escapes and interpolation holes flattened
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === '"') break;
        if (text[j] === '\n') break; // unterminated; bail out at the line end
        j++;
      }
      out.push('""');
      i = j + 1;
      continue;
    }

    // char literal 'x' / '\n'
    if (ch === "'" && next !== undefined) {
      const close = text[i + 1] === '\\' ? i + 3 : i + 2;
      if (text[close] === "'") {
        out.push("''");
        i = close + 1;
        continue;
      }
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

const MAIN_DECL_RE = /(?:^|\n)[ \t]*(?:pub[ \t]+|priv[ \t]+)?fn[ \t]+main[ \t]*[(<]/;

/**
 * Rules the schema cannot express. Returns `{ errors, warnings }`.
 *
 * `schemaPaths` is the set of instance paths the schema validator already rejected;
 * checks whose path is in that set are skipped so a single mistake is reported once.
 */
function semanticCheck(doc, filename, schemaPaths = new Set()) {
  const errors = [];
  const warnings = [];
  const covered = (path) => schemaPaths.has(path);

  if (!covered('/schemaVersion') && doc.schemaVersion !== 1) {
    errors.push(`schemaVersion must be 1, found ${JSON.stringify(doc.schemaVersion)}`);
  }
  if (!covered('/kind') && doc.kind !== 'deathnote') {
    errors.push(`kind must be "deathnote", found ${JSON.stringify(doc.kind)}`);
  }

  const slug = doc.metadata?.slug;
  if (typeof slug === 'string') {
    if (!covered('/metadata/slug') && !SLUG_RE.test(slug)) {
      errors.push(`metadata.slug "${slug}" must match ${SLUG_RE}`);
    }
    const stem = filename.replace(/\.dnb\.json$|\.dnb$|\.deathnote\.json$/, '');
    if (stem !== slug && SLUG_RE.test(slug)) {
      warnings.push(`filename stem "${stem}" differs from metadata.slug "${slug}" (GET /api/notebooks/:slug uses the slug)`);
    }
  }

  const cells = Array.isArray(doc.cells) ? doc.cells : [];
  if (cells.length === 0 && !covered('/cells')) errors.push('cells must not be empty');

  const seen = new Map();
  let codeCells = 0;
  cells.forEach((cell, index) => {
    const where = `cells[${index}]`;
    if (!isPlainObject(cell)) return;
    const id = cell.id;
    if (typeof id === 'string') {
      if (!covered(`/cells/${index}/id`) && !CELL_ID_RE.test(id)) {
        errors.push(`${where}.id "${id}" must match ${CELL_ID_RE} (the kernel embeds it in stdout sentinels)`);
      }
      if (seen.has(id)) {
        errors.push(`${where}.id "${id}" duplicates cells[${seen.get(id)}] — ids must be unique in a notebook`);
      } else {
        seen.set(id, index);
      }
    }
    if (cell.type === 'code') {
      codeCells++;
      if (typeof cell.source === 'string') {
        const code = stripBloodCode(cell.source);
        if (MAIN_DECL_RE.test(code)) {
          errors.push(
            `${where} (${id}) declares \`fn main\` — the kernel synthesizes \`pub fn main\`; remove it from the cell`,
          );
        }
        if (cell.source.includes('/*')) {
          warnings.push(`${where} (${id}) contains a slash-star opener — Blood 0.0.26 rejects block comments; use //`);
        }
        if (/\blet[ \t]+mut\b/.test(code)) {
          warnings.push(`${where} (${id}) uses \`let mut\` — rejected in 0.0.26 (old_syntax); \`let\` is already mutable`);
        }
      }
    }
  });

  if (codeCells === 0) errors.push('notebook contains no code cells — nothing to execute');

  const declared = doc.metadata?.bloodVersion;
  if (typeof declared === 'string' && declared !== EXPECTED_BLOOD) {
    warnings.push(`metadata.bloodVersion "${declared}" differs from the pinned compiler ${EXPECTED_BLOOD}`);
  }

  return { errors, warnings };
}

async function listNotebookFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(dnb\.json|dnb|deathnote\.json)$/.test(entry.name)) continue;
    if (entry.name.startsWith('.')) continue;
    files.push(join(dir, entry.name));
  }
  files.sort();
  return files;
}

// ---------------------------------------------------------------------------
// Kernel adapter
// ---------------------------------------------------------------------------

function looksLikeResult(value) {
  if (!isPlainObject(value)) return false;
  // `ok`/`status` alone is not enough — a module that returns `{ ok: true }` from
  // some unrelated helper must not be mistaken for a run result. Require at least
  // one piece of run evidence.
  return (
    'cellResults' in value ||
    'diagnostics' in value ||
    'stdout' in value ||
    'events' in value ||
    'compileMs' in value ||
    'runMs' in value
  );
}

async function importRunner(explicitPath) {
  const tried = [];
  const candidates = explicitPath ? [resolve(explicitPath)] : RUNNER_CANDIDATES.map((p) => join(ROOT, p));

  for (const candidate of candidates) {
    tried.push(candidate);
    if (!existsSync(candidate)) continue;
    let mod;
    try {
      mod = await import(pathToFileURL(candidate).href);
    } catch (err) {
      throw new Error(`found ${relative(ROOT, candidate)} but it failed to import: ${err.message}`);
    }
    for (const name of RUNNER_EXPORTS) {
      const fn = mod[name];
      if (typeof fn === 'function') {
        return { path: candidate, name, fn, module: mod };
      }
    }
    throw new Error(
      `${relative(ROOT, candidate)} exports no runnable entry point; expected one of ${RUNNER_EXPORTS.join(', ')}`,
    );
  }

  throw new Error(
    `no kernel module found. Looked for:\n  ${tried.map((p) => relative(ROOT, p)).join('\n  ')}\n` +
      'The kernel (server/runner.mjs) must exist before notebooks can be verified.',
  );
}

/**
 * Call the kernel with whichever argument shape it accepts. The kernel owner was
 * asked for `runNotebook({ cells, timeoutMs })`; the alternates below cover a
 * positional `(cells, opts)` or a whole-document `(doc)` signature so this script
 * keeps working if the final API landed slightly differently.
 */
async function invokeRunner(runner, doc, opts) {
  const cells = doc.cells.map((cell) => ({
    id: cell.id,
    type: cell.type,
    source: cell.source ?? '',
  }));

  const files = Array.isArray(doc.files) ? doc.files : [];
  const attempts = [
    ['options-object', () => runner.fn({ cells, files, timeoutMs: opts.timeoutMs, mode: 'all', notebook: doc, doc })],
    ['options-object-bare', () => runner.fn({ cells, files, timeoutMs: opts.timeoutMs, mode: 'all' })],
    ['positional', () => runner.fn(cells, { files, timeoutMs: opts.timeoutMs, mode: 'all', notebook: doc })],
    ['document', () => runner.fn(doc, { timeoutMs: opts.timeoutMs })],
  ];

  const failures = [];
  for (const [label, call] of attempts) {
    let result;
    try {
      result = await call();
    } catch (err) {
      failures.push(`${label}: ${err.message}`);
      continue;
    }
    if (looksLikeResult(result)) return { result, signature: label };
    failures.push(`${label}: returned ${describe(result)}, not a run result`);
  }

  throw new Error(`the kernel rejected every call shape tried:\n  ${failures.join('\n  ')}`);
}

function describe(value) {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (Array.isArray(value)) return `an array of ${value.length}`;
  if (typeof value === 'object') return `an object with keys [${Object.keys(value).slice(0, 6).join(', ')}]`;
  return typeof value;
}

/**
 * Decide whether a normalized run actually ran. A gate must fail closed: if the
 * kernel handed back no per-cell results and no diagnostics, nothing provably
 * executed, so that is a failure rather than a pass.
 */
function assessRun(normalized, expectedCellIds) {
  const problems = [];

  if (!isPlainObject(normalized.raw)) {
    problems.push('kernel returned no result object');
    return problems;
  }

  if (Array.isArray(normalized.raw.cellResults) === false && normalized.perCell.size === 0) {
    problems.push('kernel returned no per-cell results — nothing provably executed');
  }

  for (const cellId of expectedCellIds) {
    if (!normalized.perCell.has(cellId)) {
      problems.push(`kernel returned no result for cell ${cellId}`);
    }
  }

  for (const [cellId, entry] of normalized.perCell) {
    if (!['ok', 'error', 'cancelled'].includes(entry.status)) {
      problems.push(`cell ${cellId} has unrecognized status ${JSON.stringify(entry.status)}`);
    }
  }

  return problems;
}

/** Run one notebook against a live server instead of importing the module. */
async function invokeHttp(baseUrl, doc, opts) {
  const sessionId = `s_verify_${Date.now().toString(36)}`;
  const cells = doc.cells.map((cell) => ({ id: cell.id, type: cell.type, source: cell.source ?? '' }));
  const files = Array.isArray(doc.files) ? doc.files : [];
  const url = `${baseUrl.replace(/\/$/, '')}/api/execute?wait=1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, mode: 'all', cells, files, timeoutMs: opts.timeoutMs }),
    signal: AbortSignal.timeout(opts.timeoutMs + 15_000),
  });
  if (!res.ok) {
    throw new Error(`POST ${url} -> HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  return { result: await res.json(), signature: 'http:/api/execute?wait=1' };
}

// ---------------------------------------------------------------------------
// Wire protocol parsing
// ---------------------------------------------------------------------------

const CELL_START_RE = /^__DN_CELL_START_([A-Za-z0-9_]+)__$/;
const CELL_END_RE = /^__DN_CELL_END_([A-Za-z0-9_]+)__$/;
const MIME_RE = /^__DN_MIME__:([^:\s]+):(.*)$/;
const MIME_B64_RE = /^__DN_MIME_B64__:([^:\s]+):(.*)$/;

/**
 * Split raw kernel stdout into cell-scoped text and MIME emissions.
 * Returns `{ cells: Map<cellId, { text, mimes }>, unassigned: { text, mimes } }`.
 */
function parseWire(text) {
  const cells = new Map();
  const unassigned = { text: [], mimes: [] };
  let current = null;

  const bucket = () => (current ? cells.get(current) : unassigned);
  const ensure = (id) => {
    if (!cells.has(id)) cells.set(id, { text: [], mimes: [] });
    return cells.get(id);
  };

  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    const start = CELL_START_RE.exec(line);
    if (start) {
      current = start[1];
      ensure(current);
      continue;
    }
    const end = CELL_END_RE.exec(line);
    if (end) {
      current = null;
      continue;
    }
    const mime = MIME_RE.exec(line);
    if (mime) {
      bucket().mimes.push({ mime: mime[1], payload: mime[2], encoding: 'plain' });
      continue;
    }
    const b64 = MIME_B64_RE.exec(line);
    if (b64) {
      bucket().mimes.push({ mime: b64[1], payload: b64[2], encoding: 'base64' });
      continue;
    }
    bucket().text.push(line);
  }

  const toObj = (b) => ({ text: b.text.join('\n').replace(/\n+$/, ''), mimes: b.mimes });
  return {
    cells: new Map([...cells.entries()].map(([id, b]) => [id, toObj(b)])),
    unassigned: toObj(unassigned),
  };
}

/** Normalize whatever the kernel returned into one comparable shape. */
function normalizeRun(result, rawStdout) {
  const cellResults = Array.isArray(result.cellResults)
    ? result.cellResults
    : Array.isArray(result.cells)
      ? result.cells
      : null;

  const diagnostics = [];
  const pushDiagnostic = (d, fallbackCellId = null) => {
    if (typeof d === 'string') {
      diagnostics.push({ severity: 'error', code: 'diagnostic', message: d, cellId: fallbackCellId });
      return;
    }
    if (!isPlainObject(d)) return;
    diagnostics.push({
      severity: d.severity === 'warning' ? 'warning' : 'error',
      code: d.code ?? 'diagnostic',
      message: d.message ?? d.rendered ?? '(no message)',
      cellId: d.cellId ?? fallbackCellId,
      line: d.line,
      column: d.column,
    });
  };

  if (Array.isArray(result.diagnostics)) result.diagnostics.forEach((d) => pushDiagnostic(d));
  if (Array.isArray(result.errors)) result.errors.forEach((d) => pushDiagnostic(d));

  if (cellResults) {
    for (const cell of cellResults) {
      if (!isPlainObject(cell)) continue;
      if (Array.isArray(cell.diagnostics)) cell.diagnostics.forEach((d) => pushDiagnostic(d, cell.cellId));
      if (cell.status === 'error' || cell.status === 'cancelled') {
        const hasDiag = Array.isArray(cell.diagnostics) && cell.diagnostics.length > 0;
        if (!hasDiag) {
          pushDiagnostic(
            {
              severity: 'error',
              code: cell.status === 'cancelled' ? 'cancelled' : 'runtime_error',
              message:
                (cell.stderr && String(cell.stderr).trim()) ||
                (cell.error && String(cell.error)) ||
                `cell finished with status "${cell.status}"`,
              cellId: cell.cellId,
            },
            cell.cellId,
          );
        }
      }
    }
  }

  const status = result.status ?? (result.ok === false ? 'error' : 'ok');
  const stdout =
    typeof result.stdout === 'string'
      ? result.stdout
      : cellResults
        ? cellResults.map((c) => (typeof c?.stdout === 'string' ? c.stdout : '')).join('\n')
        : rawStdout ?? '';

  const wire = parseWire(stdout);

  // Per-cell outputs: prefer the kernel's already-parsed bundles, fall back to wire lines.
  const perCell = new Map();
  if (cellResults) {
    for (const cell of cellResults) {
      if (!isPlainObject(cell)) continue;
      const fromWire = wire.cells.get(cell.cellId) ?? { text: '', mimes: [] };
      perCell.set(cell.cellId, {
        cellId: cell.cellId,
        status: cell.status ?? 'ok',
        durationMs: typeof cell.durationMs === 'number' ? cell.durationMs : null,
        stdout: typeof cell.stdout === 'string' ? cell.stdout : fromWire.text,
        stderr: typeof cell.stderr === 'string' ? cell.stderr : '',
        outputs: Array.isArray(cell.outputs) ? cell.outputs : [],
        mimes: fromWire.mimes,
      });
    }
  } else {
    for (const [cellId, bucket] of wire.cells) {
      perCell.set(cellId, {
        cellId,
        status: 'ok',
        durationMs: null,
        stdout: bucket.text,
        stderr: '',
        outputs: [],
        mimes: bucket.mimes,
      });
    }
  }

  return {
    status,
    ok: result.ok !== false && status === 'ok',
    diagnostics,
    perCell,
    wire,
    compileMs: numberOrNull(result.compileMs),
    runMs: numberOrNull(result.runMs),
    cached: result.cached === true,
    raw: result,
  };
}

const numberOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Collect every MIME payload for a cell. Prefers the kernel's already-parsed
 * output bundles; falls back to raw wire lines only when a cell carries no
 * display outputs at all. Counting both would double every table and chart,
 * since the same payload appears in both places.
 *
 * Returns `{ mime, value, error }[]` where `error` is set when a payload does
 * not parse.
 */
function collectDisplayPayloads(entry) {
  const found = [];
  const push = (mime, value, error) => found.push({ mime, value, error });

  for (const output of entry.outputs ?? []) {
    if (!isPlainObject(output)) continue;

    // Parsed MIME bundle (what server/protocol.mjs `buildCellResults` produces).
    const data = output.data;
    if (isPlainObject(data)) {
      for (const [mime, value] of Object.entries(data)) {
        if (mime === MIME_TABLE || mime === MIME_CHART) {
          // A display payload that arrived as a string is unparsed; parse it so
          // the failure message names the real problem.
          if (typeof value === 'string') {
            try {
              push(mime, JSON.parse(value), null);
            } catch (err) {
              push(mime, null, `invalid JSON: ${err.message}`);
            }
          } else {
            push(mime, value, null);
          }
        }
      }
    }

    // A kernel that hands back the raw emission instead of a bundle.
    if (typeof output.mime === 'string' && typeof output.payload === 'string') {
      if (output.mime === MIME_TABLE || output.mime === MIME_CHART) {
        try {
          push(output.mime, JSON.parse(output.payload), null);
        } catch (err) {
          push(output.mime, null, `invalid JSON: ${err.message}`);
        }
      }
    }
  }

  if (found.length > 0) return found;

  // Fall back to the wire, for kernels that return only `stdout`.
  for (const { mime, payload, encoding } of entry.mimes ?? []) {
    if (mime !== MIME_TABLE && mime !== MIME_CHART) continue;
    let text = payload;
    if (encoding === 'base64') {
      try {
        text = Buffer.from(payload, 'base64').toString('utf8');
      } catch (err) {
        push(mime, null, `base64 decode failed: ${err.message}`);
        continue;
      }
    }
    try {
      push(mime, JSON.parse(text), null);
    } catch (err) {
      push(mime, null, `invalid JSON: ${err.message}`);
    }
  }

  return found;
}

/** Structural checks on a table/chart payload beyond "it parses". */
function inspectTable(value) {
  const problems = [];
  if (!isPlainObject(value)) return ['payload is not a JSON object'];
  if (!Array.isArray(value.columns) || value.columns.length === 0) problems.push('columns is empty');
  if (!Array.isArray(value.rows)) {
    problems.push('rows is not an array');
  } else if (value.rows.length === 0) {
    problems.push('rows is empty');
  } else {
    value.rows.forEach((row, i) => {
      if (!isPlainObject(row) && !Array.isArray(row)) problems.push(`rows[${i}] is neither an object nor an array`);
    });
    if (Array.isArray(value.columns) && value.columns.length > 0 && isPlainObject(value.rows[0])) {
      const keys = value.columns.map((c) => (typeof c === 'string' ? c : c?.key)).filter(Boolean);
      const rowKeys = Object.keys(value.rows[0]);
      const missing = keys.filter((k) => !rowKeys.includes(k));
      if (missing.length > 0) problems.push(`row 0 lacks column key(s) ${missing.map((k) => `"${k}"`).join(', ')}`);
    }
  }
  return problems;
}

function inspectChart(value) {
  const problems = [];
  if (!isPlainObject(value)) return ['payload is not a JSON object'];
  if (!['scatter', 'line', 'bar'].includes(value.kind)) problems.push(`kind must be scatter|line|bar, found ${JSON.stringify(value.kind)}`);
  if (!Array.isArray(value.series)) return [...problems, 'series is not an array'];
  if (value.series.length === 0) return [...problems, 'series is empty'];

  value.series.forEach((series, i) => {
    if (!isPlainObject(series)) {
      problems.push(`series[${i}] is not an object`);
      return;
    }
    if (typeof series.name !== 'string' || series.name.length === 0) problems.push(`series[${i}] has no name`);
    const hasPoints = Array.isArray(series.points) && series.points.length > 0;
    const hasY = Array.isArray(series.y) && series.y.length > 0;
    if (!hasPoints && !hasY) {
      problems.push(`series[${i}] "${series.name ?? '?'}" has neither points nor y values`);
      return;
    }
    if (hasPoints) {
      series.points.forEach((pt, j) => {
        if (!Array.isArray(pt) || pt.length !== 2 || !pt.every((n) => typeof n === 'number' && Number.isFinite(n))) {
          problems.push(`series[${i}].points[${j}] is not a finite [x, y] pair`);
        }
      });
    }
    if (hasY && (!Array.isArray(value.x) || value.x.length !== series.y.length)) {
      problems.push(`series[${i}] supplies y without a matching chart-level x array`);
    }
  });
  return problems;
}

// ---------------------------------------------------------------------------
// One notebook
// ---------------------------------------------------------------------------

async function verifyNotebook(file, opts, ctx) {
  const started = performance.now();
  const name = relative(ROOT, file);
  const report = {
    file: name,
    slug: null,
    title: null,
    cells: 0,
    codeCells: 0,
    tables: 0,
    charts: 0,
    compileMs: null,
    runMs: null,
    totalMs: 0,
    cached: false,
    status: 'fail',
    failures: [],
    warnings: [],
    diagnostics: [],
    cellsDetail: [],
    kernelSignature: ctx.kernelSignature ?? null,
  };

  const finish = () => {
    report.totalMs = Math.round(performance.now() - started);
    report.status = report.failures.length === 0 ? 'pass' : 'fail';
    return report;
  };

  // ---- 1. parse ----------------------------------------------------------
  let doc;
  try {
    doc = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    report.failures.push(`not a readable JSON document: ${err.message}`);
    return finish();
  }

  report.slug = doc?.metadata?.slug ?? null;
  report.title = doc?.metadata?.title ?? null;
  report.cells = Array.isArray(doc?.cells) ? doc.cells.length : 0;
  report.codeCells = Array.isArray(doc?.cells) ? doc.cells.filter((c) => c?.type === 'code').length : 0;

  // ---- 2. schema ---------------------------------------------------------
  const schemaErrors = ctx.schema ? validateSchema(ctx.schema, ctx.schema, doc, '') : [];
  for (const err of schemaErrors.slice(0, 10)) {
    report.failures.push(`schema ${err.path}: ${err.message}`);
  }
  if (schemaErrors.length > 10) report.failures.push(`schema: ${schemaErrors.length - 10} more violation(s)`);

  // ---- 3. semantics ------------------------------------------------------
  const schemaPaths = new Set(schemaErrors.map((err) => err.path));
  const semantics = semanticCheck(doc, file.split(sep).pop(), schemaPaths);
  report.failures.push(...semantics.errors);
  report.warnings.push(...semantics.warnings);

  if (report.failures.length > 0) return finish(); // no point compiling an invalid document

  // ---- 4. kernel ---------------------------------------------------------
  let normalized;
  try {
    const { result, signature } = opts.http
      ? await invokeHttp(opts.http, doc, opts)
      : await invokeRunner(ctx.runner, doc, opts);
    report.kernelSignature = signature;
    normalized = normalizeRun(result, null);
  } catch (err) {
    report.failures.push(`kernel: ${err.message}`);
    return finish();
  }

  report.compileMs = normalized.compileMs;
  report.runMs = normalized.runMs;
  report.cached = normalized.cached;

  // ---- 4b. did it actually run? -----------------------------------------
  const expectedCellIds = doc.cells.filter((c) => c.type === 'code').map((c) => c.id);
  const runProblems = assessRun(normalized, expectedCellIds);
  report.failures.push(...runProblems);

  // ---- 5. diagnostics ----------------------------------------------------
  // The kernel marks every cell `error` when the whole stitch fails to compile,
  // and the same compile diagnostic can reach us more than once (once as a
  // parsed diagnostic, once inside a cell's `error` output). Dedupe, and drop
  // the synthetic per-cell "finished with status error" entries when a real
  // diagnostic already explains the failure — otherwise one missing `)` prints
  // nine identical lines.
  const seenDiagnostics = new Set();
  const seenCodes = new Set();
  const realDiagnostics = [];
  const syntheticDiagnostics = [];

  for (const d of normalized.diagnostics) {
    const where = d.cellId ? `${d.cellId}` : 'notebook';
    const pos = d.line ? `:${d.line}${d.column ? `:${d.column}` : ''}` : '';
    // A cell `error` output often carries the whole compiler transcript. Keep the
    // first line for the table; the full text is available in `--json`.
    const message = String(d.message ?? '').replace(/\s+/g, ' ').trim();
    const shortMessage = message.length > 300 ? `${message.slice(0, 300)}…` : message;
    const entry = { ...d, message: shortMessage, fullMessage: d.message, rendered: `${where}${pos} [${d.code}] ${shortMessage}` };

    const key = `${entry.cellId ?? ''}|${entry.code}|${entry.line ?? ''}|${entry.column ?? ''}|${shortMessage}`;
    if (seenDiagnostics.has(key)) continue;
    seenDiagnostics.add(key);

    const isSynthetic =
      entry.code === 'runtime_error' && /^cell finished with status/.test(shortMessage);

    if (isSynthetic) {
      syntheticDiagnostics.push(entry);
      continue;
    }

    // An echoed compiler transcript restates a diagnostic already reported under
    // its real cell. Attribute it once, to the cell the compiler named.
    const echo = /rejected ([a-z0-9_]+):/.exec(shortMessage);
    if (echo && seenCodes.has(echo[1]) && entry.code === 'runtime_error') continue;
    seenCodes.add(entry.code);
    if (echo) seenCodes.add(echo[1]);

    realDiagnostics.push(entry);
  }

  const meaningful = realDiagnostics.length > 0 ? realDiagnostics : syntheticDiagnostics;
  report.diagnostics = meaningful;
  for (const d of meaningful) {
    if (d.severity === 'error') report.failures.push(d.rendered);
  }

  if (!normalized.ok && meaningful.length === 0) {
    report.failures.push(`kernel reported status "${normalized.status}" with no diagnostic`);
  }

  // ---- 6. display payloads ----------------------------------------------
  for (const [cellId, entry] of normalized.perCell) {
    const payloads = collectDisplayPayloads(entry);
    let tables = 0;
    let charts = 0;

    for (const payload of payloads) {
      if (payload.error) {
        report.failures.push(`${cellId}: ${payload.mime} ${payload.error}`);
        continue;
      }
      const problems =
        payload.mime === MIME_TABLE ? inspectTable(payload.value) : inspectChart(payload.value);
      for (const problem of problems) {
        report.failures.push(`${cellId}: ${payload.mime} ${problem}`);
      }
      if (problems.length === 0) {
        if (payload.mime === MIME_TABLE) tables++;
        else charts++;
      }
    }

    report.tables += tables;
    report.charts += charts;
    report.cellsDetail.push({
      cellId,
      status: entry.status,
      durationMs: entry.durationMs,
      stdout: entry.stdout,
      stderr: entry.stderr,
      tables,
      charts,
    });
  }

  // Advisory: the flagship notebook is contractually required to show a table and a chart.
  if (/house-prices/.test(name) && report.tables === 0 && report.charts === 0) {
    report.warnings.push('house-prices is required by the UX contract to emit a table and a chart; none found');
  }

  return finish();
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

function formatMs(ms) {
  if (ms == null) return '—';
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function pad(text, width) {
  // Ignore ANSI when measuring.
  const visible = String(text).replace(/\x1b\[[0-9;]*m/g, '');
  return String(text) + ' '.repeat(Math.max(0, width - visible.length));
}

function printTable(reports) {
  const headers = ['NOTEBOOK', 'CELLS', 'TABLE', 'CHART', 'COMPILE', 'RUN', 'RESULT'];
  const rows = reports.map((r) => [
    r.slug ?? r.file,
    `${r.codeCells}/${r.cells}`,
    String(r.tables),
    String(r.charts),
    formatMs(r.compileMs),
    formatMs(r.runMs),
    r.status === 'pass' ? ink('PASS') : crimson('FAIL'),
  ]);

  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => String(row[i]).replace(/\x1b\[[0-9;]*m/g, '').length)),
  );

  const line = (cells, style = body) =>
    cells.map((cell, i) => (i === cells.length - 1 ? cell : style(pad(cell, widths[i])))).join('  ');

  process.stdout.write(`\n${faint('─'.repeat(widths.reduce((a, b) => a + b, 0) + 2 * (widths.length - 1)))}\n`);
  process.stdout.write(`${line(headers.map((h) => muted(h)))}  \n`);
  process.stdout.write(`${faint('─'.repeat(widths.reduce((a, b) => a + b, 0) + 2 * (widths.length - 1)))}\n`);
  for (const row of rows) process.stdout.write(`${line(row)}\n`);
}

function printDetails(reports, opts) {
  for (const report of reports) {
    const header =
      report.status === 'pass'
        ? `${ink('PASS')} ${ink(report.slug ?? report.file)}`
        : `${crimson('FAIL')} ${ink(report.slug ?? report.file)}`;

    if (report.status === 'fail') {
      process.stdout.write(`\n${header} ${muted(`(${report.file})`)}\n`);
      for (const failure of report.failures) process.stdout.write(`  ${crimson('×')} ${body(failure)}\n`);
    } else if (report.warnings.length > 0) {
      process.stdout.write(`\n${header} ${muted(`(${report.file})`)}\n`);
    }

    for (const warning of report.warnings) process.stdout.write(`  ${bright('!')} ${muted(warning)}\n`);

    if (!opts.verbose) continue;

    process.stdout.write(
      `  ${faint(`cells=${report.cells} code=${report.codeCells} total=${formatMs(report.totalMs)} kernel=${report.kernelSignature ?? 'n/a'}${report.cached ? ' (cached binary)' : ''}`)}\n`,
    );
    for (const cell of report.cellsDetail) {
      const out = cell.stdout ? cell.stdout.split('\n').slice(0, 12).join('\n      ') : '';
      process.stdout.write(`  ${faint(cell.cellId)} ${muted(cell.status)} ${faint(formatMs(cell.durationMs))} ${faint(`· ${cell.tables} table(s), ${cell.charts} chart(s)`)}\n`);
      if (out) process.stdout.write(`      ${faint(out)}\n`);
      if (cell.stderr.trim()) {
        process.stdout.write(`      ${crimson(cell.stderr.trim().split('\n').slice(0, 8).join('\n      '))}\n`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function detectBloodVersion() {
  const bin = process.env.BLOOD_BIN || 'blood';
  return new Promise((resolvePromise) => {
    execFile(bin, ['--version'], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolvePromise(null);
      const match = /blood\s+(\d+\.\d+\.\d+)/.exec(String(stdout));
      resolvePromise(match ? match[1] : null);
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  let files = await listNotebookFiles(NOTEBOOKS_DIR);
  if (opts.filter) {
    const needle = opts.filter.toLowerCase();
    files = files.filter((f) => f.toLowerCase().includes(needle));
  }

  if (!opts.json) {
    process.stdout.write(`\n${ink('DEATH NOTES')} ${muted('· notebook verification')}\n`);
    process.stdout.write(`${faint(`  notebooks  ${relative(ROOT, NOTEBOOKS_DIR) || NOTEBOOKS_DIR}`)}\n`);
    process.stdout.write(`${faint(`  schema     ${relative(ROOT, SCHEMA_PATH)}`)}\n`);
  }

  if (files.length === 0) {
    const message = opts.filter
      ? `no notebooks matched --filter ${JSON.stringify(opts.filter)} in ${relative(ROOT, NOTEBOOKS_DIR)}`
      : `no *.dnb.json notebooks found in ${relative(ROOT, NOTEBOOKS_DIR)}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, error: 'no_notebooks', message, notebooks: [] }, null, 2) + '\n');
    } else {
      process.stdout.write(`\n  ${crimson('×')} ${body(message)}\n`);
      process.stdout.write(`  ${faint('A verification run with nothing to verify is a failure, not a pass.')}\n\n`);
    }
    process.exit(1);
  }

  // Load the schema once; a broken schema is a hard error.
  let schema = null;
  try {
    schema = JSON.parse(await readFile(SCHEMA_PATH, 'utf8'));
  } catch (err) {
    process.stdout.write(`\n  ${crimson('×')} cannot load ${relative(ROOT, SCHEMA_PATH)}: ${err.message}\n\n`);
    process.exit(1);
  }

  // Load the kernel once. If this fails, every notebook fails for the same reason,
  // which is exactly the signal a gate should give.
  const ctx = { schema, runner: null, kernelSignature: null };
  let kernelError = null;
  if (!opts.http) {
    try {
      ctx.runner = await importRunner(opts.runner);
      ctx.kernelSignature = `${relative(ROOT, ctx.runner.path)}#${ctx.runner.name}`;
      if (!opts.json) {
        process.stdout.write(`${faint(`  kernel     ${ctx.kernelSignature}`)}\n`);
      }
    } catch (err) {
      kernelError = err.message;
    }
  } else if (!opts.json) {
    process.stdout.write(`${faint(`  kernel     ${opts.http} (HTTP)`)}\n`);
  }

  const bloodVersion = await detectBloodVersion();
  if (!opts.json) {
    process.stdout.write(
      `${faint(`  compiler   ${bloodVersion ? `blood ${bloodVersion}` : `blood not on PATH (expected ${EXPECTED_BLOOD})`}`)}\n`,
    );
  }

  if (kernelError) {
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, error: 'kernel_unavailable', message: kernelError, notebooks: [] }, null, 2) + '\n');
    } else {
      process.stdout.write(`\n  ${crimson('×')} kernel unavailable\n`);
      for (const line of kernelError.split('\n')) process.stdout.write(`    ${body(line)}\n`);
      process.stdout.write(`  ${faint('Nothing was verified. Fix the kernel import, then re-run.')}\n\n`);
    }
    process.exit(1);
  }

  if (bloodVersion && bloodVersion !== EXPECTED_BLOOD && !opts.json) {
    process.stdout.write(
      `  ${bright('!')} ${muted(`local compiler is ${bloodVersion}; the project pins ${EXPECTED_BLOOD}`)}\n`,
    );
  }

  const reports = [];
  for (const file of files) {
    if (!opts.json) {
      process.stdout.write(`${faint(`  · ${relative(ROOT, file)}`)}\n`);
    }
    reports.push(await verifyNotebook(file, opts, ctx));
  }

  const failed = reports.filter((r) => r.status === 'fail');
  const passed = reports.length - failed.length;

  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: failed.length === 0,
          schemaVersion: 1,
          bloodVersion: bloodVersion ?? EXPECTED_BLOOD,
          kernel: ctx.kernelSignature ?? opts.http,
          passed,
          failed: failed.length,
          notebooks: reports,
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    printTable(reports);
    printDetails(reports, opts);

    const totalCompile = reports.reduce((sum, r) => sum + (r.compileMs ?? 0), 0);
    const totalRun = reports.reduce((sum, r) => sum + (r.runMs ?? 0), 0);
    const totalTables = reports.reduce((sum, r) => sum + r.tables, 0);
    const totalCharts = reports.reduce((sum, r) => sum + r.charts, 0);

    process.stdout.write(`\n`);
    process.stdout.write(
      `${body(`${reports.length} notebook${reports.length === 1 ? '' : 's'}`)} ${faint('·')} ` +
        `${ink(`${passed} passed`)}${failed.length ? ` ${faint('·')} ${crimson(`${failed.length} failed`)}` : ''} ` +
        `${faint('·')} ${muted(`${totalTables} tables, ${totalCharts} charts`)} ` +
        `${faint('·')} ${muted(`compile ${formatMs(totalCompile)}, run ${formatMs(totalRun)}`)}\n`,
    );

    if (failed.length === 0) {
      process.stdout.write(`${faint('  every notebook compiled and ran through the real Blood 0.0.26 kernel.')}\n\n`);
    } else {
      process.stdout.write(`\n${crimson('  verification failed.')}\n\n`);
    }
  }

  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  process.stdout.write(`\n${crimson('verify:notebooks crashed')}\n${err?.stack ?? err}\n`);
  process.exit(1);
});
