#!/usr/bin/env node
/**
 * Death Notes — Cross-Model Adversarial QA & Visual Verification Gate
 *
 * Owner:  deepseek-qa-gate
 * Swarm:  death-notes-2026-12-29
 * Target: native Blood 0.0.26 server binary `blood-server/death-notes-server`
 *
 * Reproduce:
 *   node qa/run-qa.mjs                 # spawns + stops its own server on 18829
 *   node qa/run-qa.mjs --no-spawn      # attach to an already-running 18829
 *
 * Flags:
 *   --port 18829              server port
 *   --no-spawn                do not start/stop the server (attach mode)
 *   --out qa                  screenshot output directory
 *   --json qa/results.json    write machine-readable results
 *
 * Two tiers:
 *   GATE  — a contract violation. Non-zero exit.
 *   WARN  — a real defect or observation that is outside the locked checklist
 *           (or is mandated by the locked design tokens). Reported loudly,
 *           does not fail the gate.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
}

const PORT = Number(arg('port', process.env.PORT || 18829));
const BASE = `http://127.0.0.1:${PORT}`;
const NO_SPAWN = Boolean(arg('no-spawn', false));
const OUT_DIR = resolve(ROOT, String(arg('out', 'qa')));
const JSON_PATH = resolve(ROOT, String(arg('json', 'qa/results.json')));
const CHROMIUM = process.env.CHROMIUM_PATH || '/usr/bin/chromium';

const PW_CANDIDATES = [
  resolve(ROOT, 'node_modules/playwright'),
  '/home/dsnoble/.npm/_npx/e41f203b7505f1fb/node_modules/playwright',
];
function loadPlaywright() {
  for (const p of PW_CANDIDATES) if (existsSync(p)) return require(p);
  throw new Error(`playwright not found in: ${PW_CANDIDATES.join(', ')}`);
}

const checks = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const timings = {};

function record(kind, detail) {
  (kind === 'console' ? consoleErrors : kind === 'pageerror' ? pageErrors : failedRequests).push(detail);
}

function check(group, name, pass, detail = '') {
  checks.push({ tier: 'gate', group, name, pass: Boolean(pass), detail: String(detail) });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${group} · ${name}${detail ? ` — ${detail}` : ''}`);
  return Boolean(pass);
}

function warn(group, name, detail = '') {
  checks.push({ tier: 'warn', group, name, pass: false, detail: String(detail) });
  console.log(`  [WARN] ${group} · ${name}${detail ? ` — ${detail}` : ''}`);
  return false;
}

function info(group, name, detail = '') {
  checks.push({ tier: 'info', group, name, pass: true, detail: String(detail) });
  console.log(`  [info] ${group} · ${name}${detail ? ` — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Let React commit state before reading the DOM / window.__dn. */
const flush = (page, ms = 220) =>
  page.evaluate(
    (m) =>
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m)))),
    ms,
  );

async function waitForHealth(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      /* not up yet */
    }
    await sleep(120);
  }
  throw new Error(`server did not become healthy on ${BASE} within ${timeoutMs}ms`);
}

function startServer() {
  const bin = resolve(ROOT, 'blood-server/death-notes-server');
  if (!existsSync(bin)) throw new Error(`missing binary: ${bin}`);
  const child = spawn(bin, [], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SITE_ROOT: './dist', NOTEBOOKS_DIR: './notebooks' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  child.on('error', (err) => log.push(`spawn error: ${err.message}`));
  return { child, log };
}

async function stopServer(handle) {
  if (!handle) return;
  const { child } = handle;
  if (child.exitCode !== null || child.signalCode) return;
  child.kill('SIGTERM');
  const dead = await Promise.race([
    new Promise((r) => child.once('exit', () => r(true))),
    sleep(3000).then(() => false),
  ]);
  if (!dead) {
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
  }
}

async function portIsFree() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(800) });
    return !res.ok;
  } catch {
    return true;
  }
}

function attachListeners(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location();
      record('console', { label, text: msg.text(), url: loc?.url ?? '', line: loc?.lineNumber ?? null });
    }
  });
  page.on('pageerror', (err) => {
    record('pageerror', {
      label,
      text: err.message,
      stack: (err.stack || '').split('\n').slice(0, 4).join(' | '),
    });
  });
  page.on('requestfailed', (req) => {
    record('requestfailed', {
      label,
      url: req.url(),
      method: req.method(),
      failure: req.failure()?.errorText ?? '',
    });
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      record('http', { label, url: res.url(), status: res.status(), method: res.request().method() });
    }
  });
}

async function metrics(page) {
  return page.evaluate(() => {
    const de = document.documentElement;
    const overflowers = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > de.clientWidth + 0.5 || r.left < -0.5) {
        overflowers.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || '').slice(0, 80),
          dn: el.getAttribute?.('data-dn') ?? null,
          left: Math.round(r.left * 10) / 10,
          right: Math.round(r.right * 10) / 10,
          width: Math.round(r.width * 10) / 10,
        });
      }
    }
    return {
      docScrollWidth: de.scrollWidth,
      docClientWidth: de.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      overflowPx: de.scrollWidth - de.clientWidth,
      overflowers: overflowers.slice(0, 25),
      overflowCount: overflowers.length,
    };
  });
}

/**
 * Font ground truth.
 *
 * Two traps this avoids:
 *  1. "OpenMono Kinky Fallback" CONTAINS "OpenMono Kinky", so a substring match
 *     counts the metrics-override face, which sits in `error` on hosts without
 *     Menlo/Consolas/DejaVu Sans Mono/Courier New. Exact match only.
 *  2. A 0.6em-advance monospace face measures the SAME width as the generic
 *     `monospace` fallback, so width alone can neither prove nor disprove
 *     loading. Render to a canvas and compare a perceptual row signature.
 */
async function fontReport(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    const exact = (f) => f.family.replace(/^["']|["']$/g, '');

    const render = (fontSpec) => {
      const W = 700;
      const H = 80;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      ctx.font = fontSpec;
      ctx.textBaseline = 'top';
      ctx.fillText('Death Notes 0123456789 Rg@#%', 8, 8);
      const d = ctx.getImageData(0, 0, W, H).data;
      let lit = 0;
      const rows = [];
      for (let y = 0; y < H; y++) {
        let n = 0;
        for (let x = 0; x < W; x++) {
          if (d[(y * W + x) * 4] > 40) {
            lit++;
            n++;
          }
        }
        if (n) rows.push(n);
      }
      return { lit, sig: rows.join(',') };
    };

    const mono = render('40px monospace');
    const plex = render('40px "IBM Plex Mono"');

    const families = {};
    for (const fam of ['Anton', 'OpenMono Kinky', 'OpenMono Cond']) {
      const faces = Array.from(document.fonts).filter((f) => exact(f) === fam);
      // Force every declared face to resolve, exactly like real text would.
      await Promise.all(faces.map((f) => f.load().catch(() => null)));
      const primary = faces.find(
        (f) => f.weight === '400' && f.style === 'normal',
      ) || faces[0];
      const pixels = render(`40px "${fam}"`);
      families[fam] = {
        declared: faces.length > 0,
        faceCount: faces.length,
        faces: faces.map((f) => ({ weight: f.weight, style: f.style, status: f.status })),
        primaryStatus: primary?.status ?? 'absent',
        allLoaded: faces.length > 0 && faces.every((f) => f.status === 'loaded'),
        rendersDistinctFromMono: pixels.sig !== mono.sig && pixels.lit > 0,
        rendersDistinctFromPlex: pixels.sig !== plex.sig,
        litPixels: pixels.lit,
        monoLit: mono.lit,
        widthMatchesMono:
          document.createElement('canvas').getContext('2d') &&
          (() => {
            const c = document.createElement('canvas').getContext('2d');
            c.font = `40px "${fam}", monospace`;
            const a = c.measureText('DEATH NOTES 0123456789').width;
            c.font = '40px monospace';
            const b = c.measureText('DEATH NOTES 0123456789').width;
            return Math.abs(a - b) < 0.5;
          })(),
      };
    }

    // The italic Kinky face is used for code comments. Prove it resolves.
    const italicOk = await document.fonts
      .load('italic 400 16px "OpenMono Kinky"')
      .then((fs) => fs.length > 0 && fs.every((f) => f.status === 'loaded'))
      .catch(() => false);

    // Metrics-override fallbacks are optional; report but never fail on them.
    const fallbackFaces = Array.from(document.fonts)
      .filter((f) => /Fallback$/.test(exact(f)))
      .map((f) => ({ family: exact(f), status: f.status }));

    return {
      families,
      italicKinkyLoads: italicOk,
      fallbackFaces,
      bodyFontFamily: getComputedStyle(document.body).fontFamily,
    };
  });
}

async function paletteAudit(page) {
  return page.evaluate(() => {
    const GREEN = [
      'rgb(16, 185, 129)', 'rgb(5, 150, 105)', 'rgb(52, 211, 153)', 'rgb(34, 197, 94)',
      'rgb(22, 163, 74)', 'rgb(74, 222, 128)', 'rgb(0, 128, 0)', 'rgb(0, 255, 0)',
    ];
    const greens = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const cs = getComputedStyle(el);
      for (const c of [cs.color, cs.backgroundColor, cs.borderTopColor, cs.borderLeftColor, cs.fill, cs.stroke]) {
        if (c && GREEN.includes(c)) {
          greens.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 60), prop: c });
          break;
        }
      }
      const m = cs.backgroundColor.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const r = +m[1];
        const g = +m[2];
        const b = +m[3];
        if (g > 90 && g > r + 40 && g > b + 40) {
          greens.push({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 60), prop: cs.backgroundColor });
        }
      }
    }

    // Design contract: radius 0 everywhere EXCEPT stamp pills (2px) and favicon plate.
    const sel = [
      '.dn-card', '.dn-cell', '[data-dn="cell-output"]', '[data-dn="chart"]', '[data-dn="table"]',
      '.dn-box-btn', '.dn-chip', '.dn-menu-panel', '.dn-sidebar', '.dn-palette', '.dn-toast',
      '.dn-output', '.dn-editor', '.dn-md-preview',
    ];
    const sampled = [];
    for (const el of Array.from(document.querySelectorAll(sel.join(',')))) {
      const cs = getComputedStyle(el);
      sampled.push({
        tag: el.tagName.toLowerCase(),
        cls: String(el.className || '').slice(0, 60),
        radius: cs.borderTopLeftRadius,
      });
    }
    const offenders = sampled.filter((s) => s.radius !== '0px' && s.radius !== '0');
    const stamps = Array.from(document.querySelectorAll('.dn-stamp')).map(
      (el) => getComputedStyle(el).borderTopLeftRadius,
    );

    return {
      bodyBg: getComputedStyle(document.body).backgroundColor,
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      greens,
      greenCount: greens.length,
      radiusSampled: sampled.length,
      radiusOffenders: offenders,
      stampRadii: Array.from(new Set(stamps)),
    };
  });
}

const CONTRAST_SELECTORS = [
  ['.dn-lead', 'gallery lead'],
  ['.dn-card p', 'card description'],
  ['.dn-card-meta', 'card meta'],
  ['.dn-tag', 'tag pill'],
  ['.dn-folio', 'header folio'],
  ['.dn-chip', 'kernel chip'],
  ['.dn-gutter', 'execution gutter'],
  ['.dn-timing', 'cell timing'],
  ['.dn-text-btn', 'text button'],
  ['.dn-md-preview p', 'markdown body'],
  ['.dn-md-preview h1', 'markdown h1'],
  ['.dn-md-preview a', 'markdown link'],
  ['.dn-md-preview code', 'inline code'],
  ['.dn-nb-title', 'notebook title'],
];

async function contrastReport(page) {
  return page.evaluate((sels) => {
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const L = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const parse = (s) => {
      const m = String(s).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      return m ? { rgb: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : +m[4] } : null;
    };
    const ratio = (f, b) => {
      const a = L(f);
      const c = L(b);
      return Math.round(((Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05)) * 100) / 100;
    };
    const effBg = (el) => {
      let n = el;
      while (n && n !== document.documentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c.a > 0.95) return c.rgb;
        n = n.parentElement;
      }
      const h = parse(getComputedStyle(document.documentElement).backgroundColor);
      return h ? h.rgb : [10, 10, 10];
    };
    const rows = [];
    for (const [sel, label] of sels) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      const fg = parse(cs.color);
      if (!fg) continue;
      const bg = effBg(el);
      const size = parseFloat(cs.fontSize);
      const weight = +cs.fontWeight || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const r = ratio(fg.rgb, bg);
      rows.push({
        label,
        sel,
        fg: cs.color,
        bg: `rgb(${bg.join(',')})`,
        fontSize: size,
        weight,
        ratio: r,
        AA: r >= (large ? 3 : 4.5),
      });
    }
    return rows;
  }, CONTRAST_SELECTORS);
}

async function waitForIdle(page, { timeout = 120000, quiet = 400 } = {}) {
  const started = Date.now();
  let stableSince = 0;
  while (Date.now() - started < timeout) {
    const st = await page.evaluate(() => {
      const dn = window.__dn?.getState?.();
      return {
        busy: dn ? dn.busy : null,
        stars: document.querySelectorAll('.dn-gutter[data-busy="true"]').length,
        running: document.querySelectorAll(
          '[data-dn="cell"][data-state="running"],[data-dn="cell"][data-state="queued"]',
        ).length,
      };
    });
    const idle = st.busy === false && st.stars === 0 && st.running === 0;
    if (idle) {
      if (!stableSince) stableSince = Date.now();
      if (Date.now() - stableSince >= quiet) return { ok: true, elapsedMs: Date.now() - started };
    } else {
      stableSince = 0;
    }
    await sleep(100);
  }
  return { ok: false, elapsedMs: Date.now() - started };
}

async function openNotebookPage(page, slug) {
  await page.goto(`${BASE}/n/${slug}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.__dn.ready());
  await page.waitForFunction(() => (window.__dn?.getState()?.cells?.length ?? 0) > 0, null, {
    timeout: 20000,
  });
  await flush(page, 200);
}

async function runAllAndWait(page, label) {
  const t0 = Date.now();
  await page.evaluate(() => window.__dn.runAll());
  const idle = await waitForIdle(page, { timeout: 180000 });
  timings[label] = Date.now() - t0;
  return idle;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const results = {
    meta: {
      port: PORT,
      base: BASE,
      chromium: CHROMIUM,
      startedAt: new Date().toISOString(),
      node: process.version,
    },
    checks,
    consoleErrors,
    pageErrors,
    failedRequests,
    timings,
  };

  let serverHandle = null;
  let browser = null;

  try {
    console.log(`\n=== Death Notes QA gate · ${BASE} ===\n`);
    if (!NO_SPAWN) {
      if (!(await portIsFree())) {
        throw new Error(`port ${PORT} already in use — refusing to spawn a second server`);
      }
      serverHandle = startServer();
      timings.serverBootStart = Date.now();
    }
    const health = await waitForHealth();
    if (!NO_SPAWN) timings.serverBootMs = Date.now() - timings.serverBootStart;
    results.health = health;
    console.log(`health: ${JSON.stringify(health)}`);

    check('api', 'health ok=true', health.ok === true, JSON.stringify(health));
    check('api', 'health runtime=blood-native', health.runtime === 'blood-native', `runtime=${health.runtime}`);
    check('api', 'health bloodVersion=0.0.26', health.bloodVersion === '0.0.26', `version=${health.bloodVersion}`);
    check('api', 'health kernel=ready', health.kernel === 'ready', `kernel=${health.kernel}`);
    check('api', 'health schemaVersion=1', health.schemaVersion === 1, `schemaVersion=${health.schemaVersion}`);

    const cat = await fetch(`${BASE}/api/notebooks`).then((r) => r.json());
    results.catalog = cat;
    check('api', 'catalog returns 4 notebooks', Array.isArray(cat.notebooks) && cat.notebooks.length === 4, `n=${cat.notebooks?.length}`);
    const slugs = (cat.notebooks ?? []).map((n) => n.slug);
    check(
      'api',
      'catalog slugs complete',
      ['house-prices', 'services', 'monte-carlo-pi', 'tour'].every((s) => slugs.includes(s)),
      slugs.join(','),
    );

    const guards = [];
    for (const [path, expect] of [
      ['/.git/config', 404],
      ['/../etc/passwd', 404],
      ['/api/notebooks/Not_A_Slug', 400],
      ['/n/house-prices', 200],
      ['/favicon.svg', 200],
    ]) {
      const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
      guards.push({ path, status: res.status, expect });
    }
    results.staticGuards = guards;
    check(
      'api',
      'static guards (dotfile/traversal/slug/SPA/favicon)',
      guards.every((g) => g.status === g.expect),
      guards.map((g) => `${g.path}=${g.status}`).join(' '),
    );

    const bad = await fetch(`${BASE}/api/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: 's_qa_gate',
        cells: [{ id: 'c_qa00001', type: 'code', source: 'let mut x = 1\nstd.sys.Stdio.write_out("x\\n")?' }],
      }),
    }).then((r) => r.json());
    results.badSnippet = bad;
    const d0 = bad.diagnostics?.[0];
    check('api', 'invalid `let mut` rejected (ok:false)', bad.ok === false, JSON.stringify(bad).slice(0, 120));
    check('api', 'diagnostic code=old_syntax', d0?.code === 'old_syntax', `code=${d0?.code}`);
    check('api', 'diagnostic line=1 (cell-local)', d0?.line === 1, `line=${d0?.line}`);
    check('api', 'diagnostic carries cellId', d0?.cellId === 'c_qa00001', `cellId=${d0?.cellId}`);
    check('api', 'diagnostic has rendered text', typeof d0?.rendered === 'string' && d0.rendered.length > 10, `${d0?.rendered?.length ?? 0} chars`);

    const { chromium } = loadPlaywright();
    browser = await chromium.launch({
      executablePath: CHROMIUM,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    });
    results.meta.browserVersion = browser.version();

    // ================= CHECK 1 · desktop gallery 1280x800 =================
    console.log('\n--- check 1 · desktop gallery 1280x800 ---');
    const ctxD = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const pageD = await ctxD.newPage();
    attachListeners(pageD, 'desktop');

    const t0 = Date.now();
    await pageD.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await pageD.evaluate(() => document.fonts.ready);
    await pageD.waitForFunction(() => Boolean(window.__dn), null, { timeout: 15000 });
    await pageD.evaluate(() => window.__dn.ready());
    timings.desktopGalleryLoadMs = Date.now() - t0;
    await flush(pageD, 300);

    const fonts = await fontReport(pageD);
    results.fonts = fonts;
    for (const fam of ['Anton', 'OpenMono Kinky', 'OpenMono Cond']) {
      const f = fonts.families[fam];
      check('fonts', `${fam} declared`, f.declared, `${f.faceCount} faces: ${f.faces.map((x) => `${x.weight}${x.style === 'italic' ? 'i' : ''}`).join(' ')}`);
      check('fonts', `${fam} primary face loaded`, f.primaryStatus === 'loaded', `primary=${f.primaryStatus}`);
      check('fonts', `${fam} glyphs render (distinct from monospace)`, f.rendersDistinctFromMono, `lit ${f.litPixels} vs mono ${f.monoLit}`);
    }
    check('fonts', 'OpenMono Kinky italic loads (code comments)', fonts.italicKinkyLoads, String(fonts.italicKinkyLoads));
    info('fonts', 'metrics-override fallback faces', fonts.fallbackFaces.map((f) => `${f.family}=${f.status}`).join(' ') || 'none');

    const mD = await metrics(pageD);
    results.desktopGalleryMetrics = mD;
    check('desktop', '0px horizontal overflow', mD.overflowPx === 0, `scrollWidth=${mD.docScrollWidth} clientWidth=${mD.docClientWidth}`);
    check('desktop', 'no element past the right edge', mD.overflowCount === 0, `${mD.overflowCount} offenders ${JSON.stringify(mD.overflowers.slice(0, 5))}`);

    const palD = await paletteAudit(pageD);
    results.desktopPalette = palD;
    check('design', 'body background #0a0a0a', palD.bodyBg === 'rgb(10, 10, 10)', palD.bodyBg);
    check('design', 'html background #0a0a0a', palD.htmlBg === 'rgb(10, 10, 10)', palD.htmlBg);
    check('design', 'no green/emerald anywhere', palD.greenCount === 0, `${palD.greenCount} ${JSON.stringify(palD.greens.slice(0, 5))}`);
    check('design', 'square corners on all panels/cards/wells', palD.radiusOffenders.length === 0, `${palD.radiusOffenders.length}/${palD.radiusSampled} ${JSON.stringify(palD.radiusOffenders.slice(0, 5))}`);
    check('design', 'stamp pills use the allowed 2px radius', palD.stampRadii.every((r) => r === '2px'), palD.stampRadii.join(',') || 'none');

    const cards = await pageD.locator('.dn-card').count();
    check('desktop', 'gallery renders 4 notebook cards', cards === 4, `cards=${cards}`);

    results.galleryContrast = await contrastReport(pageD);
    await pageD.screenshot({ path: resolve(OUT_DIR, '01-desktop-gallery.png'), fullPage: true });

    // ================= CHECK 2 · mobile gallery 390x844 ==================
    console.log('\n--- check 2 · mobile gallery 390x844 ---');
    const ctxM = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const pageM = await ctxM.newPage();
    attachListeners(pageM, 'mobile');
    await pageM.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await pageM.evaluate(() => document.fonts.ready);
    await pageM.waitForFunction(() => Boolean(window.__dn), null, { timeout: 15000 });
    await pageM.evaluate(() => window.__dn.ready());
    await flush(pageM, 250);

    const mM = await metrics(pageM);
    results.mobileGalleryMetrics = mM;
    check('mobile', 'gallery: 0px horizontal overflow', mM.overflowPx === 0, `scrollWidth=${mM.docScrollWidth} clientWidth=${mM.docClientWidth}`);
    check('mobile', 'gallery: no element past the right edge', mM.overflowCount === 0, `${mM.overflowCount} offenders`);

    const touch = await pageM.evaluate(() => {
      const small = [];
      for (const el of Array.from(document.querySelectorAll('button, a, input[type="range"], input[type="number"]'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.height < 40) {
          small.push({ tag: el.tagName.toLowerCase(), text: (el.textContent || '').trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height), cls: String(el.className).slice(0, 40) });
        }
      }
      return small;
    });
    results.mobileTouchTargets = touch;
    check('mobile', 'touch targets >= 40px tall', touch.length === 0, `${touch.length} undersized ${JSON.stringify(touch.slice(0, 6))}`);

    await pageM.screenshot({ path: resolve(OUT_DIR, '02-mobile-gallery.png'), fullPage: true });

    // ================= CHECK 3 · desktop house-prices ====================
    console.log('\n--- check 3 · desktop house-prices run all ---');
    await openNotebookPage(pageD, 'house-prices');
    const st = await pageD.evaluate(() => window.__dn.getState());
    results.housePricesStateBefore = st;
    check('house-prices', 'notebook loaded with 7 cells', st.cells.length === 7, `cells=${st.cells.length}`);
    check('house-prices', 'slug reported correctly', st.slug === 'house-prices', st.slug);

    const idle = await runAllAndWait(pageD, 'housePricesRunAllMs');
    check('house-prices', 'run all completed (not busy, no [*])', idle.ok, `${idle.elapsedMs}ms`);
    await flush(pageD, 250);

    const hp = await pageD.evaluate(() => {
      const charts = Array.from(document.querySelectorAll('[data-dn="chart"]'));
      const chartGeom = charts.map((c) => {
        const r = c.getBoundingClientRect();
        const svg = c.querySelector('svg[role="img"]');
        const sr = svg?.getBoundingClientRect();
        return {
          w: Math.round(r.width),
          h: Math.round(r.height),
          svgW: sr ? Math.round(sr.width) : 0,
          svgH: sr ? Math.round(sr.height) : 0,
          marks: svg ? svg.querySelectorAll('path,circle,line,rect,polyline').length : 0,
          label: svg?.getAttribute('aria-label') ?? '',
        };
      });
      const text = document.body.innerText;
      return {
        chartCount: charts.length,
        tableCount: document.querySelectorAll('[data-dn="table"]').length,
        chartGeom,
        statuses: window.__dn.getState().cells.map((c) => `${c.type}:${c.status}:${c.outputCount}`),
        hasRMSE: /RMSE/i.test(text),
        has307: text.includes('3.07'),
        hasGD: /\bGD\b/.test(text),
        hasOLS: /\bOLS\b/i.test(text),
        hasPrediction: /\$380|\$378/.test(text),
        errorCells: document.querySelectorAll('[data-dn="cell"][data-state="error"]').length,
        diagnosticNodes: document.querySelectorAll('[data-dn="diagnostic"]').length,
        bodyText: text.slice(0, 4000),
      };
    });
    results.housePrices = hp;
    check('house-prices', 'no cell ended in error state', hp.errorCells === 0, `${hp.errorCells}`);
    check('house-prices', 'no diagnostics rendered', hp.diagnosticNodes === 0, `${hp.diagnosticNodes}`);
    check('house-prices', 'stdout mentions RMSE', hp.hasRMSE, 'RMSE');
    check('house-prices', 'stdout contains 3.07 (OLS RMSE)', hp.has307, '3.07');
    check('house-prices', 'stdout mentions GD', hp.hasGD, 'GD');
    check('house-prices', 'stdout mentions OLS', hp.hasOLS, 'OLS');
    check('house-prices', 'HTML table rendered', hp.tableCount >= 1, `${hp.tableCount}`);
    check('house-prices', 'both SVG charts rendered', hp.chartCount === 2, `${hp.chartCount}`);
    check(
      'house-prices',
      'charts have non-zero visible size + drawn marks',
      hp.chartGeom.length === 2 && hp.chartGeom.every((c) => c.w > 200 && c.h > 120 && c.svgW > 150 && c.svgH > 100 && c.marks > 5),
      JSON.stringify(hp.chartGeom),
    );
    check('house-prices', 'prediction card value present', hp.hasPrediction, '$380/$378');

    await pageD.evaluate(() => window.scrollTo(0, 0));
    await sleep(200);
    await pageD.screenshot({ path: resolve(OUT_DIR, '03-desktop-house-prices-top.png'), fullPage: true });

    const chartBoxes = await pageD.evaluate(() =>
      Array.from(document.querySelectorAll('[data-dn="chart"]')).map((c) => {
        const r = c.getBoundingClientRect();
        return { top: r.top + window.scrollY, h: Math.round(r.height), label: c.querySelector('svg')?.getAttribute('aria-label') ?? '' };
      }),
    );
    results.chartBoxes = chartBoxes;
    await pageD.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), Math.max(0, (chartBoxes[0]?.top ?? 0) - 70));
    await sleep(400);
    await pageD.screenshot({ path: resolve(OUT_DIR, '04-desktop-house-prices-charts.png'), fullPage: false });

    const mDnb = await metrics(pageD);
    results.desktopNotebookMetrics = mDnb;
    check('desktop', 'notebook: 0px horizontal overflow', mDnb.overflowPx === 0, `scrollWidth=${mDnb.docScrollWidth}`);
    results.notebookContrast = await contrastReport(pageD);

    // ================= CHECK 4 · mobile house-prices =====================
    console.log('\n--- check 4 · mobile house-prices after run all ---');
    await openNotebookPage(pageM, 'house-prices');
    const idleM = await runAllAndWait(pageM, 'mobileHousePricesRunAllMs');
    check('mobile', 'mobile run all completed', idleM.ok, `${idleM.elapsedMs}ms`);
    await flush(pageM, 250);

    const mMnb = await metrics(pageM);
    const mm = await pageM.evaluate(() => {
      const charts = Array.from(document.querySelectorAll('[data-dn="chart"]')).map((c) => {
        const r = c.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      });
      const tables = Array.from(document.querySelectorAll('[data-dn="table"]')).map((t) => {
        const r = t.getBoundingClientRect();
        return { w: Math.round(r.width), scrollW: t.scrollWidth, clientW: t.clientWidth };
      });
      const editors = Array.from(document.querySelectorAll('.cm-editor')).map((e) => Math.round(e.getBoundingClientRect().width));
      return {
        charts,
        tables,
        editors,
        errorCells: document.querySelectorAll('[data-dn="cell"][data-state="error"]').length,
      };
    });
    results.mobileHousePrices = { metrics: mMnb, ...mm };
    check('mobile', 'house-prices: 0px horizontal overflow (tables+charts+editors)', mMnb.overflowPx === 0, `scrollWidth=${mMnb.docScrollWidth} clientWidth=${mMnb.docClientWidth}`);
    check('mobile', 'house-prices: no element past the right edge', mMnb.overflowCount === 0, `${mMnb.overflowCount} offenders ${JSON.stringify(mMnb.overflowers.slice(0, 6))}`);
    check('mobile', 'house-prices: 2 charts rendered', mm.charts.length === 2, JSON.stringify(mm.charts));
    check('mobile', 'house-prices: charts fit inside 390', mm.charts.every((c) => c.w <= 390 && c.w > 100), JSON.stringify(mm.charts));
    check('mobile', 'house-prices: table fits inside 390', mm.tables.every((t) => t.w <= 390), JSON.stringify(mm.tables));
    check('mobile', 'house-prices: CodeMirror editors fit viewport', mm.editors.every((w) => w <= 390), JSON.stringify(mm.editors));
    check('mobile', 'house-prices: no error cells', mm.errorCells === 0, `${mm.errorCells}`);

    await pageM.evaluate(() => window.scrollTo(0, 0));
    await sleep(250);
    await pageM.screenshot({ path: resolve(OUT_DIR, '05-mobile-house-prices.png'), fullPage: true });

    // ================= CHECK 5 · monte-carlo + services ==================
    console.log('\n--- check 5 · desktop monte-carlo-pi ---');
    await openNotebookPage(pageD, 'monte-carlo-pi');
    const idleMC = await runAllAndWait(pageD, 'monteCarloRunAllMs');
    check('monte-carlo', 'run all completed', idleMC.ok, `${idleMC.elapsedMs}ms`);
    await flush(pageD, 250);

    const mc = await pageD.evaluate(() => {
      const charts = Array.from(document.querySelectorAll('[data-dn="chart"]')).map((c) => {
        const r = c.getBoundingClientRect();
        const svg = c.querySelector('svg[role="img"]');
        return {
          w: Math.round(r.width),
          h: Math.round(r.height),
          marks: svg ? svg.querySelectorAll('path,circle,line,rect,polyline').length : 0,
          label: svg?.getAttribute('aria-label') ?? '',
        };
      });
      const text = document.body.innerText;
      return {
        charts,
        tableCount: document.querySelectorAll('[data-dn="table"]').length,
        hasPi: /π|pi_hat|3\.16|3\.14/.test(text),
        hasConvergence: /converg/i.test(text),
        hasDartboard: /dartboard|darts/i.test(text),
        errorCells: document.querySelectorAll('[data-dn="cell"][data-state="error"]').length,
        diag: document.querySelectorAll('[data-dn="diagnostic"]').length,
      };
    });
    results.monteCarlo = mc;
    check('monte-carlo', 'no error cells', mc.errorCells === 0, `${mc.errorCells}`);
    check('monte-carlo', 'no diagnostics', mc.diag === 0, `${mc.diag}`);
    check('monte-carlo', 'π estimate present', mc.hasPi, 'π/pi_hat');
    check('monte-carlo', 'convergence chart present', mc.hasConvergence, 'convergence');
    check('monte-carlo', 'dartboard chart present', mc.hasDartboard, 'dartboard');
    check('monte-carlo', '2 charts, non-zero size, drawn marks', mc.charts.length === 2 && mc.charts.every((c) => c.w > 200 && c.h > 120 && c.marks > 5), JSON.stringify(mc.charts));

    await pageD.evaluate(() => window.scrollTo(0, 0));
    await sleep(200);
    await pageD.screenshot({ path: resolve(OUT_DIR, '06-desktop-monte-carlo.png'), fullPage: true });

    console.log('\n--- check 5b · desktop services ---');
    await openNotebookPage(pageD, 'services');
    const idleSV = await runAllAndWait(pageD, 'servicesRunAllMs');
    check('services', 'run all completed', idleSV.ok, `${idleSV.elapsedMs}ms`);
    await flush(pageD, 250);

    const sv = await pageD.evaluate(() => {
      const text = document.body.innerText;
      return {
        hasTrace: /Log\.Trace/.test(text),
        hasSilent: /Log\.Silent/.test(text),
        hasTraceTag: /\[trace\]/.test(text),
        tableCount: document.querySelectorAll('[data-dn="table"]').length,
        errorCells: document.querySelectorAll('[data-dn="cell"][data-state="error"]').length,
        diag: document.querySelectorAll('[data-dn="diagnostic"]').length,
      };
    });
    results.services = sv;
    check('services', 'no error cells', sv.errorCells === 0, `${sv.errorCells}`);
    check('services', 'no diagnostics', sv.diag === 0, `${sv.diag}`);
    check('services', 'Log.Trace output rendered', sv.hasTrace && sv.hasTraceTag, `trace=${sv.hasTrace} tag=${sv.hasTraceTag}`);
    check('services', 'Log.Silent output rendered', sv.hasSilent, 'Log.Silent');
    check('services', 'comparison table rendered', sv.tableCount >= 1, `${sv.tableCount}`);
    await pageD.screenshot({ path: resolve(OUT_DIR, '07-desktop-services.png'), fullPage: true });

    // ================= CHECK 6 · __dn hook + UI diagnostic ==============
    console.log('\n--- check 6 · window.__dn hook + UI diagnostic mapping ---');
    const hook = await pageD.evaluate(() => {
      const api = window.__dn;
      if (!api) return { present: false };
      return {
        present: true,
        keys: Object.keys(api).sort(),
        types: Object.fromEntries(Object.keys(api).map((k) => [k, typeof api[k]])),
        readyIsPromise: (() => {
          try {
            return typeof api.ready()?.then === 'function';
          } catch {
            return false;
          }
        })(),
        state: api.getState(),
      };
    });
    results.hook = hook;
    const want = ['ready', 'openNotebook', 'runCell', 'runAll', 'focusCell', 'getState'];
    check('hook', 'window.__dn present', hook.present === true, 'present');
    check('hook', 'all 6 required methods exist', want.every((k) => hook.keys?.includes(k)), (hook.keys ?? []).join(','));
    check('hook', 'all 6 are functions', want.every((k) => hook.types?.[k] === 'function'), JSON.stringify(hook.types));
    check('hook', 'ready() returns a promise', hook.readyIsPromise === true, String(hook.readyIsPromise));
    check('hook', 'getState() shape {slug,busy,cells}', Boolean(hook.state && 'slug' in hook.state && 'busy' in hook.state && Array.isArray(hook.state.cells)), JSON.stringify(hook.state?.slug));

    await pageD.evaluate(() => window.__dn.openNotebook('tour'));
    await flush(pageD, 400);
    await pageD.evaluate(() => window.__dn.focusCell(2));
    await flush(pageD, 200);
    const nav = await pageD.evaluate(() => ({
      slug: window.__dn.getState().slug,
      path: location.pathname,
      focused: document.querySelector('[data-dn="cell"][data-focused="true"]')?.getAttribute('data-cell-index'),
      cells: window.__dn.getState().cells.length,
    }));
    results.hookNav = nav;
    check('hook', 'openNotebook("tour") navigates + loads', nav.slug === 'tour' && nav.path === '/n/tour' && nav.cells === 10, `${nav.slug} ${nav.path} cells=${nav.cells}`);
    check('hook', 'focusCell(2) focuses cell index 2', nav.focused === '2', `focused=${nav.focused}`);

    const rc0 = await pageD.evaluate(async () => {
      await window.__dn.runCell(1);
      return window.__dn.getState().cells[1];
    });
    await flush(pageD, 250);
    const rc = await pageD.evaluate(() => window.__dn.getState().cells[1]);
    results.hookRunCell = { immediatelyAfterAwait: rc0, afterFlush: rc };
    check('hook', 'runCell(1) executes that cell', rc.status === 'ok' && rc.outputCount > 0, JSON.stringify(rc));

    const diagUI = await pageD.evaluate(async () => {
      const res = await fetch('/api/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 's_qa_gate_ui',
          cells: [{ id: 'c_qa00002', type: 'code', source: 'let mut x = 1\nstd.sys.Stdio.write_out("x\\n")?' }],
        }),
      });
      return res.json();
    });
    results.uiDiagCheck = diagUI;
    check('diagnostic-ui', 'invalid snippet -> ok:false via UI fetch path', diagUI.ok === false, JSON.stringify(diagUI).slice(0, 120));
    check(
      'diagnostic-ui',
      'old_syntax at line 1, cell-local',
      diagUI.diagnostics?.[0]?.code === 'old_syntax' && diagUI.diagnostics?.[0]?.line === 1,
      `code=${diagUI.diagnostics?.[0]?.code} line=${diagUI.diagnostics?.[0]?.line}`,
    );

    // type a bad snippet into a real cell and run it
    await openNotebookPage(pageD, 'tour');
    const typed = await pageD.evaluate(() => {
      const cm = document.querySelector('[data-dn="cell"][data-cell-index="1"] .cm-content');
      if (!cm) return { ok: false };
      cm.focus();
      return { ok: true };
    });
    results.typedProbe = typed;
    if (typed.ok) {
      await pageD.keyboard.press('Control+A');
      await pageD.keyboard.type('let mut x = 1', { delay: 5 });
      await flush(pageD, 200);
      await pageD.evaluate(() => window.__dn.runCell(1));
      await waitForIdle(pageD, { timeout: 60000 });
      await flush(pageD, 350);
      const rendered = await pageD.evaluate(() => {
        const cell = document.querySelector('[data-dn="cell"][data-cell-index="1"]');
        const txt = cell?.innerText ?? '';
        return {
          diagCount: cell?.querySelectorAll('[data-dn="diagnostic"]').length ?? 0,
          cellState: window.__dn.getState().cells[1].status,
          hasOldSyntax: /old_syntax/i.test(txt),
          hasLine: /line\s*1/i.test(txt),
          text: txt.slice(0, 500),
        };
      });
      results.renderedDiagnostic = rendered;
      check('diagnostic-ui', 'cell shows error state after bad run', rendered.cellState === 'error', rendered.cellState);
      check('diagnostic-ui', 'diagnostic panel rendered in the cell', rendered.diagCount >= 1, `${rendered.diagCount}`);
      check('diagnostic-ui', 'diagnostic names old_syntax', rendered.hasOldSyntax, rendered.text.slice(0, 120));
      check('diagnostic-ui', 'diagnostic shows a line number', rendered.hasLine, 'line 1');
      await pageD.screenshot({ path: resolve(OUT_DIR, '08-desktop-diagnostic.png'), fullPage: false });
    }

    // ============ CHECK 7 · adversarial extras (beyond the brief) =======
    console.log('\n--- check 7 · adversarial extras ---');
    await openNotebookPage(pageD, 'house-prices');
    await runAllAndWait(pageD, 'housePricesRerunMs');
    await flush(pageD, 350);

    // 7a chart tooltip, aimed at a real data point
    const tip = await (async () => {
      const svg = pageD.locator('[data-dn="chart"] svg[role="img"]').first();
      await svg.scrollIntoViewIfNeeded();
      await sleep(300);
      const box = await svg.boundingBox();
      if (!box) return { ok: false, text: 'no chart box' };
      const pt = await pageD.evaluate(() => {
        const c = document.querySelector('[data-dn="chart"] svg[role="img"] circle');
        return c ? { cx: +c.getAttribute('cx'), cy: +c.getAttribute('cy') } : null;
      });
      if (!pt) return { ok: false, text: 'no data point' };
      const vb = (await svg.getAttribute('viewBox')).split(/\s+/).map(Number);
      const scale = box.width / vb[2];
      await pageD.mouse.move(box.x + (pt.cx - vb[0]) * scale, box.y + (pt.cy - vb[1]) * scale);
      await sleep(400);
      return pageD.evaluate(() => {
        const t = document.querySelector('[data-dn="chart-tooltip"]');
        const r = t?.getBoundingClientRect();
        return {
          ok: Boolean(t),
          text: (t?.textContent ?? '').slice(0, 160),
          radius: t ? getComputedStyle(t).borderTopLeftRadius : null,
          bg: t ? getComputedStyle(t).backgroundColor : null,
          inView: r ? r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth : null,
        };
      });
    })();
    results.tooltip = tip;
    check('chart', 'hovering a data point opens a tooltip with values', tip.ok && /sqft/i.test(tip.text) && /price/i.test(tip.text), tip.text ?? 'none');
    check('chart', 'tooltip is square and stays in the viewport', tip.radius === '0px' && tip.inView === true, `radius=${tip.radius} inView=${tip.inView}`);

    // 7b keyboard map
    await pageD.evaluate(() => document.querySelector('[data-dn="cell"][data-cell-index="3"] .cm-content')?.focus());
    await sleep(150);
    await pageD.keyboard.press('Shift+Enter');
    await sleep(800);
    await waitForIdle(pageD);
    await flush(pageD, 200);
    const kbShift = await pageD.evaluate(() => ({
      focused: document.querySelector('[data-dn="cell"][data-focused="true"]')?.getAttribute('data-cell-index'),
      cell3: window.__dn.getState().cells[3],
    }));
    results.keyboardShiftEnter = kbShift;
    check('keyboard', 'Shift+Enter runs the cell and advances focus', kbShift.cell3.status === 'ok' && kbShift.focused === '4', `cell3=${kbShift.cell3.status} focus=${kbShift.focused}`);

    const cellsBefore = await pageD.evaluate(() => window.__dn.getState().cells.length);
    await pageD.evaluate(() => document.querySelector('[data-dn="cell"][data-cell-index="3"] .cm-content')?.focus());
    await sleep(150);
    await pageD.keyboard.press('Alt+Enter');
    await sleep(800);
    await waitForIdle(pageD);
    await flush(pageD, 200);
    const cellsAfter = await pageD.evaluate(() => window.__dn.getState().cells.length);
    results.keyboardAltEnter = { cellsBefore, cellsAfter };
    check('keyboard', 'Alt+Enter inserts a cell below', cellsAfter === cellsBefore + 1, `${cellsBefore} -> ${cellsAfter}`);

    await pageD.keyboard.press('Control+k');
    await sleep(350);
    const pal = await pageD.evaluate(() => {
      const p = document.querySelector('.dn-palette');
      if (!p) return { open: false };
      return {
        open: true,
        items: p.querySelectorAll('button').length,
        radius: getComputedStyle(p).borderTopLeftRadius,
        hasNewBlank: /new blank/i.test(p.textContent || ''),
      };
    });
    results.palette = pal;
    check('keyboard', 'Ctrl+K opens the command palette', pal.open === true && pal.items >= 10, `${pal.items} actions`);
    check('design', 'command palette is square', pal.radius === '0px', pal.radius);
    await pageD.screenshot({ path: resolve(OUT_DIR, '10-desktop-palette.png') });
    await pageD.keyboard.press('Escape');
    await sleep(300);
    check('keyboard', 'Escape closes the command palette', await pageD.evaluate(() => !document.querySelector('.dn-palette')), 'closed');

    // 7c rapid double run must not 409-crash
    await openNotebookPage(pageD, 'house-prices');
    const dbl = await pageD.evaluate(async () => {
      const r = await Promise.allSettled([window.__dn.runAll(), window.__dn.runAll()]);
      return r.map((x) => x.status);
    });
    await waitForIdle(pageD);
    await flush(pageD, 400);
    const dblAfter = await pageD.evaluate(() => ({
      errorCells: document.querySelectorAll('[data-dn="cell"][data-state="error"]').length,
      charts: document.querySelectorAll('[data-dn="chart"]').length,
      tables: document.querySelectorAll('[data-dn="table"]').length,
    }));
    results.doubleRun = { settled: dbl, ...dblAfter };
    check('robustness', 'double runAll() does not error or lose output', dblAfter.errorCells === 0 && dblAfter.charts === 2 && dblAfter.tables >= 1, JSON.stringify(dblAfter));

    // 7d restart mid-run must clear [*] and never hang
    await pageD.evaluate(() => window.__dn.runAll());
    await sleep(120);
    await pageD.locator('button', { hasText: /^restart$/ }).first().click();
    await sleep(1600);
    const restart = await pageD.evaluate(() => ({
      busy: window.__dn.getState().busy,
      stars: document.querySelectorAll('.dn-gutter[data-busy="true"]').length,
      outputs: window.__dn.getState().cells.reduce((n, c) => n + c.outputCount, 0),
    }));
    results.restartMidRun = restart;
    check('robustness', 'restart mid-run clears busy + [*] and never hangs', restart.busy === false && restart.stars === 0, JSON.stringify(restart));

    // 7e export .blood is a real compilable program
    await openNotebookPage(pageD, 'tour');
    let blood = null;
    try {
      const dlp = pageD.waitForEvent('download', { timeout: 10000 });
      await pageD.locator('button', { hasText: /^export$/ }).first().click();
      await sleep(250);
      await pageD.locator('.dn-menu-panel button', { hasText: /^\.blood$/ }).first().click();
      const dl = await dlp;
      const p = await dl.path();
      const txt = p && existsSync(p) ? (await import('node:fs')).readFileSync(p, 'utf8') : '';
      blood = {
        filename: dl.suggestedFilename(),
        bytes: txt.length,
        hasNamespace: /namespace notebook/.test(txt),
        hasMain: /pub fn main/.test(txt),
        head: txt.slice(0, 160),
      };
    } catch (e) {
      blood = { error: e.message.slice(0, 160) };
    }
    results.exportBlood = blood;
    check('export', '.blood export downloads a real program', Boolean(blood && blood.hasNamespace && blood.hasMain && blood.bytes > 500), JSON.stringify({ f: blood?.filename, b: blood?.bytes }));

    // 7f share link
    try {
      await pageD.locator('button', { hasText: /^export$/ }).first().click();
      await sleep(250);
      await pageD.locator('.dn-menu-panel button', { hasText: /share link/i }).first().click();
      await sleep(600);
      const share = await pageD.evaluate(() => (document.querySelector('.dn-toast')?.textContent ?? '').slice(0, 120));
      results.share = share;
      check('export', 'share link action reports success', /copied|#z=/.test(share), share);
    } catch (e) {
      check('export', 'share link action reports success', false, e.message.slice(0, 120));
    }

    // 7g contrast (design-system-mandated muted inks)
    const contrastRows = [...(results.notebookContrast ?? []), ...(results.galleryContrast ?? [])];
    const failing = contrastRows.filter((r) => !r.AA);
    const worst = failing.sort((a, b) => a.ratio - b.ratio).slice(0, 6);
    results.contrastFailures = failing;
    if (failing.length === 0) {
      check('a11y', 'all sampled text meets WCAG AA contrast', true, `${contrastRows.length} samples`);
    } else {
      warn(
        'a11y',
        `${failing.length} text style(s) below WCAG AA 4.5:1`,
        worst.map((r) => `${r.label} ${r.ratio}:1 (${r.fontSize}px ${r.fg})`).join('; ') + ' — locked tokens #686868/#6a6a6a from the design contract',
      );
    }

    // 7h mobile drawer dismissal (a real defect)
    await pageM.goto(`${BASE}/n/house-prices`, { waitUntil: 'networkidle' });
    await pageM.evaluate(() => window.__dn.ready());
    await pageM.waitForFunction(() => (window.__dn?.getState()?.cells?.length ?? 0) > 0);
    await flush(pageM, 350);
    const drawerState = () =>
      pageM.evaluate(() => {
        const sb = document.querySelector('.dn-sidebar');
        const r = sb.getBoundingClientRect();
        return {
          dataOpen: sb.getAttribute('data-open'),
          right: Math.round(r.right),
          hasCloseBtn: Boolean(sb.querySelector('[aria-label*="close" i]')),
        };
      });
    await pageM.locator('.dn-drawer-toggle').first().click();
    await flush(pageM, 350);
    const opened = await drawerState();
    await pageM.screenshot({ path: resolve(OUT_DIR, '09-mobile-drawer.png') });
    check('mobile', 'drawer opens on the menu button', opened.dataOpen === 'true' && opened.right > 200, JSON.stringify(opened));

    const openMetrics = await metrics(pageM);
    check('mobile', 'drawer open: still 0px horizontal overflow', openMetrics.overflowPx === 0, `scrollWidth=${openMetrics.docScrollWidth}`);

    await pageM.keyboard.press('Escape');
    await flush(pageM, 400);
    const afterEsc = await drawerState();
    results.drawerEscape = afterEsc;
    if (afterEsc.dataOpen === 'false') {
      check('a11y', 'Escape closes the mobile drawer', true, 'closed');
    } else {
      warn(
        'a11y',
        'Escape does NOT close the mobile drawer',
        `App.tsx:695 only handles Escape when busy (stopJob); no Escape-to-close and no close button in Sidebar.tsx. Only the scrim click dismisses.`,
      );
    }
    if (opened.hasCloseBtn) {
      check('a11y', 'drawer has a close control', true, 'present');
    } else {
      warn('a11y', 'drawer has no visible close control', 'Sidebar.tsx renders no close button; mobile users must hit the scrim');
    }
    // scrim click is the working path
    const scrim = pageM.locator('.dn-drawer-scrim');
    if (await scrim.isVisible().catch(() => false)) {
      await scrim.click({ position: { x: 340, y: 400 } });
      await flush(pageM, 400);
      const afterScrim = await drawerState();
      check('mobile', 'scrim click closes the drawer', afterScrim.dataOpen === 'false', JSON.stringify(afterScrim));
    }

    // 7i gallery discoverability of new/import
    await pageD.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await pageD.evaluate(() => window.__dn.ready());
    await flush(pageD, 400);
    const gal = await pageD.evaluate(() => {
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const all = Array.from(document.querySelectorAll('button, a, label'));
      const newBlank = all.filter((el) => /new blank/i.test(el.textContent || ''));
      const imp = all.filter((el) => /import/i.test(el.textContent || ''));
      return {
        sidebarDisplay: getComputedStyle(document.querySelector('.dn-sidebar')).display,
        newBlankVisible: newBlank.filter(vis).length,
        importVisible: imp.filter(vis).length,
        visibleActions: all.filter(vis).map((el) => (el.textContent || '').trim().slice(0, 34)).filter(Boolean),
      };
    });
    results.galleryAffordance = gal;
    if (gal.newBlankVisible > 0) {
      check('ux', 'gallery exposes a visible create/import affordance', true, `new=${gal.newBlankVisible} import=${gal.importVisible}`);
    } else {
      warn(
        'ux',
        'gallery has NO visible "new blank" / "import" affordance',
        `.dn-app[data-gallery="true"] .dn-sidebar { display: none } (blood-theme.css:432); reachable only via Ctrl+K palette. Visible actions: ${gal.visibleActions.join(' | ')}`,
      );
    }

    // 7j 320px narrow viewport (beyond the brief)
    const nctx = await browser.newContext({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true });
    const np = await nctx.newPage();
    attachListeners(np, 'mobile-320');
    await np.goto(`${BASE}/n/house-prices`, { waitUntil: 'networkidle' });
    await np.evaluate(() => window.__dn.ready());
    await np.waitForFunction(() => (window.__dn?.getState()?.cells?.length ?? 0) > 0);
    await np.evaluate(() => window.__dn.runAll());
    await waitForIdle(np);
    await flush(np, 300);
    const n320 = await metrics(np);
    results.mobile320 = {
      ...n320,
      charts: await np.evaluate(() => document.querySelectorAll('[data-dn="chart"]').length),
    };
    check('mobile', '320px viewport: still 0px horizontal overflow', n320.overflowPx === 0, `scrollWidth=${n320.docScrollWidth} clientWidth=${n320.docClientWidth}`);
    await np.screenshot({ path: resolve(OUT_DIR, '11-mobile-320.png'), fullPage: true });

    // ================= error accounting =================================
    console.log('\n--- error accounting ---');
    results.consoleErrors = consoleErrors;
    results.pageErrors = pageErrors;
    results.failedRequests = failedRequests;

    // An aborted SSE stream when a job finishes or the page navigates is not a defect.
    const ignored = failedRequests.filter(
      (f) => f.failure && /ERR_ABORTED/.test(f.failure) && /\/api\/jobs\/[^/]+\/events/.test(f.url),
    );
    const realFailures = failedRequests.filter((f) => !ignored.includes(f));
    const httpErrors = failedRequests.filter((f) => typeof f.status === 'number');
    results.ignoredRequestFailures = ignored;

    check('errors', 'zero console.error', consoleErrors.length === 0, `${consoleErrors.length} ${JSON.stringify(consoleErrors.slice(0, 3))}`);
    check('errors', 'zero uncaught page errors', pageErrors.length === 0, `${pageErrors.length} ${JSON.stringify(pageErrors.slice(0, 3))}`);
    check('errors', 'zero failed network requests', realFailures.length === 0, `${realFailures.length} ${JSON.stringify(realFailures.slice(0, 3))}`);
    check('errors', 'zero HTTP >= 400 responses', httpErrors.length === 0, `${httpErrors.length} ${JSON.stringify(httpErrors.slice(0, 3))}`);
  } catch (err) {
    console.error('\nFATAL:', err);
    results.fatal = { message: err.message, stack: String(err.stack).split('\n').slice(0, 6) };
    check('harness', 'QA run completed without a fatal error', false, err.message);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(serverHandle);
    const free = await portIsFree();
    check('teardown', `port ${PORT} released (no orphan server)`, free, free ? 'free' : 'STILL BOUND');
  }

  const gate = checks.filter((c) => c.tier === 'gate');
  const warns = checks.filter((c) => c.tier === 'warn');
  const gateFailed = gate.filter((c) => !c.pass);
  results.summary = {
    gateTotal: gate.length,
    gatePassed: gate.filter((c) => c.pass).length,
    gateFailed: gateFailed.length,
    warnings: warns.length,
    finishedAt: new Date().toISOString(),
    timings,
  };

  writeFileSync(JSON_PATH, `${JSON.stringify(results, null, 2)}\n`);

  console.log('\n────────────────────────────────────────────');
  console.log(`  GATE  ${gate.length - gateFailed.length}/${gate.length} passed`);
  if (gateFailed.length) {
    console.log('  GATE FAILURES:');
    for (const f of gateFailed) console.log(`   x ${f.group} · ${f.name} — ${f.detail}`);
  }
  if (warns.length) {
    console.log(`  WARNINGS ${warns.length}:`);
    for (const w of warns) console.log(`   ! ${w.group} · ${w.name} — ${w.detail}`);
  }
  console.log(`  console.error ${consoleErrors.length} · pageerror ${pageErrors.length} · requestfailed ${failedRequests.length}`);
  console.log(`  results: ${JSON_PATH}`);
  console.log('────────────────────────────────────────────\n');

  process.exit(gateFailed.length === 0 ? 0 : 1);
}

main();
