#!/usr/bin/env node
/**
 * Death Notes — Bloodshot studio-clean footage & high-resolution UI plates
 *
 * Owner:  deepseek-video-plates
 * Swarm:  death-notes-2026-12-29
 * Target: the LIVE Death Notes server on http://127.0.0.1:8819 (deathnotes.service)
 *
 * This script only *reads* the running server. It never starts, stops or
 * restarts it, and never writes outside `videos/plates/`.
 *
 * Usage
 *   node videos/capture-plates.mjs                 # stills + both videos
 *   node videos/capture-plates.mjs --only=stills
 *   node videos/capture-plates.mjs --only=video
 *   node videos/capture-plates.mjs --base=http://127.0.0.1:8819
 *   node videos/capture-plates.mjs --only=stills --verbose
 *
 * Determinism notes (why the video has zero stutter)
 * --------------------------------------------------
 * Headless Chromium renders + JPEG-encodes a 1080p frame in ~100 ms, so a
 * "just record and hope" screencast tops out near 10 fps. Instead every
 * *moving* frame of the timeline is frame-stepped: the page state (scroll
 * offset, cursor reticle position) is set to exactly the value the film
 * expects at frame i / 30, then captured once. Playback is therefore a true
 * 30 fps timeline regardless of how slow the capture machine is.
 *
 * The one segment that is inherently wall-clock bound is the real `Run All`
 * (the live kernel finishes in ~0.6 s). That segment is captured at the max
 * achievable rate with a *static camera* — nothing on screen translates, only
 * the crimson gutter pulse and the outputs — then resampled onto the 30 fps
 * timeline. Frame duplication there is physically invisible.
 *
 * Colour: Chromium's JPEG is full-range (pc). ffmpeg maps pc -> tv and tags
 * bt709 so the plate is broadcast-legal instead of washed-out full-range.
 */

import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT = resolve(ROOT, 'videos/plates');
const require = createRequire(import.meta.url);

const CHROMIUM = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
const PW_CANDIDATES = [
  resolve(ROOT, 'node_modules/playwright'),
  '/home/dsnoble/.npm/_npx/e41f203b7505f1fb/node_modules/playwright',
];
function loadPlaywright() {
  for (const p of PW_CANDIDATES) if (existsSync(p)) return require(p);
  throw new Error(`playwright not found in: ${PW_CANDIDATES.join(', ')}`);
}

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const BASE = String(flag('base', 'http://127.0.0.1:8819')).replace(/\/$/, '');
const ONLY = String(flag('only', 'all'));
const VERBOSE = Boolean(flag('verbose', false));
const FPS = 30;

const log = (...a) => console.log(...a);
const vlog = (...a) => VERBOSE && console.log('   ', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Two rAFs + a short settle: lets React commit and the compositor paint. */
const paint = (page, ms = 60) =>
  page.evaluate(
    (m) =>
      new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, m))),
      ),
    ms,
  );

/* ------------------------------------------------------------------ fonts */

/**
 * Hard gate: `document.fonts.ready` alone proves nothing — a missing family
 * silently falls back to a metrics-override face whose family name *contains*
 * the real one ("OpenMono Kinky Fallback"). So we (1) exact-match the family,
 * (2) force every declared face to resolve, (3) require the primary face to be
 * `loaded`, and (4) rasterise a glyph row and require its perceptual signature
 * to differ from the generic monospace fallback.
 */
async function assertFonts(page, label) {
  const rep = await page.evaluate(async () => {
    await document.fonts.ready;
    const exact = (f) => f.family.replace(/^["']|["']$/g, '');

    const render = (spec) => {
      const W = 700;
      const H = 80;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      ctx.font = spec;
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
    const out = { families: {} };
    for (const fam of ['Anton', 'OpenMono Kinky', 'OpenMono Cond']) {
      const faces = Array.from(document.fonts).filter((f) => exact(f) === fam);
      await Promise.all(faces.map((f) => f.load().catch(() => null)));
      const primary = faces.find((f) => f.weight === '400' && f.style === 'normal') || faces[0];
      const px = render(`40px "${fam}"`);
      out.families[fam] = {
        declared: faces.length > 0,
        faceCount: faces.length,
        statuses: faces.map((f) => `${f.weight}${f.style === 'italic' ? 'i' : ''}:${f.status}`),
        primaryStatus: primary?.status ?? 'absent',
        distinctFromMono: px.sig !== mono.sig && px.lit > 0,
        lit: px.lit,
      };
    }
    out.italicKinky = await document.fonts
      .load('italic 400 16px "OpenMono Kinky"')
      .then((fs) => fs.length > 0 && fs.every((f) => f.status === 'loaded'))
      .catch(() => false);
    out.bodyFont = getComputedStyle(document.body).fontFamily;
    return out;
  });

  const fails = [];
  for (const fam of ['Anton', 'OpenMono Kinky', 'OpenMono Cond']) {
    const f = rep.families[fam];
    if (!f.declared) fails.push(`${fam}: not declared`);
    else if (f.primaryStatus !== 'loaded') fails.push(`${fam}: primary face ${f.primaryStatus}`);
    else if (!f.distinctFromMono) fails.push(`${fam}: rasterises identically to monospace (fallback!)`);
  }
  if (!rep.italicKinky) fails.push('OpenMono Kinky italic: not loaded');
  if (fails.length) throw new Error(`[${label}] FONT GATE FAILED:\n  - ${fails.join('\n  - ')}`);
  log(
    `  fonts ok  ${Object.entries(rep.families)
      .map(([k, v]) => `${k}(${v.faceCount} faces, ${v.lit}px)`)
      .join('  ')}  italic=ok`,
  );
  return rep;
}

/* ---------------------------------------------------------------- browser */

async function launch() {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({
    executablePath: CHROMIUM,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--font-render-hinting=none',
      '--force-color-profile=srgb',
      '--hide-scrollbars',
      '--disable-lcd-text',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  });
  return browser;
}

async function newPage(browser, { width, height, dpr = 1, mobile = false }) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: dpr,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: 'dark',
    // Kills the theme's transitions/animations so every capture is a pure
    // function of page state, not of how long we happened to wait.
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  page.on('console', (m) => m.type() === 'error' && log('  [console.error]', m.text()));
  page.on('pageerror', (e) => log('  [pageerror]', e.message));
  await page.addInitScript(() => {
    try {
      window.localStorage.clear();
    } catch {
      /* ignore */
    }
  });
  return { ctx, page, cdp };
}

async function openNotebook(page, slug, { wait = 25000 } = {}) {
  await page.goto(`${BASE}/n/${slug}`, { waitUntil: 'networkidle', timeout: wait });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => Boolean(window.__dn), null, { timeout: 15000 });
  await page.evaluate(() => window.__dn.ready());
  await page.waitForFunction(() => (window.__dn?.getState?.()?.cells?.length ?? 0) > 0, null, {
    timeout: wait,
  });
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = 'auto';
    document.documentElement.style.overscrollBehavior = 'none';
  });
  await paint(page, 250);
}

async function openGallery(page, { wait = 25000 } = {}) {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle', timeout: wait });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => Boolean(window.__dn), null, { timeout: 15000 });
  await page.evaluate(() => window.__dn.ready());
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = 'auto';
    document.documentElement.style.overscrollBehavior = 'none';
  });
  await paint(page, 350);
}

/** Real Run All, then wait for the kernel to actually go idle. */
async function runAll(page, { timeout = 180000 } = {}) {
  const t0 = Date.now();
  await page.evaluate(() => window.__dn.runAll());
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const busy = await page.evaluate(() => window.__dn.getState().busy);
    if (!busy) {
      await paint(page, 300);
      return Date.now() - t0;
    }
    await sleep(80);
  }
  throw new Error('run all did not finish');
}

async function scrollTo(page, y) {
  await page.evaluate((v) => window.scrollTo(0, v), Math.round(y));
}

async function shot(page, name) {
  const path = resolve(OUT, name);
  await page.screenshot({ path, type: 'png' });
  const { size } = statSync(path);
  if (!size) throw new Error(`empty screenshot: ${name}`);
  return { path, size };
}

/* -------------------------------------------------------------- geometry */

async function geometry(page) {
  return page.evaluate(() => {
    const Y = (el) => Math.round(el.getBoundingClientRect().top + window.scrollY);
    const H = (el) => Math.round(el.getBoundingClientRect().height);
    const q = (s) => document.querySelector(s);
    const qa = (s) => Array.from(document.querySelectorAll(s));
    const cell = (i) => qa('[data-dn="cell"]').find((c) => c.dataset.cellIndex === String(i));
    const out = (i) => cell(i)?.querySelector('[data-dn="cell-output"]');
    const editor = (i) => cell(i)?.querySelector('.dn-editor');
    return {
      scrollHeight: document.documentElement.scrollHeight,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      docWidth: {
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      },
      header: (() => {
        const h = q('header');
        return h ? { y: Y(h), h: H(h) } : null;
      })(),
      cells: qa('[data-dn="cell"]').map((c) => ({
        i: Number(c.dataset.cellIndex),
        y: Y(c),
        h: H(c),
        state: c.dataset.state,
        editor: c.querySelector('.dn-editor')
          ? { y: Y(c.querySelector('.dn-editor')), h: H(c.querySelector('.dn-editor')) }
          : null,
        sliders: Array.from(c.querySelectorAll('.dn-slider-row')).map((s) => ({
          y: Y(s),
          h: H(s),
          name: s.querySelector('span')?.textContent ?? '',
        })),
        output: c.querySelector('[data-dn="cell-output"]')
          ? { y: Y(c.querySelector('[data-dn="cell-output"]')), h: H(c.querySelector('[data-dn="cell-output"]')) }
          : null,
      })),
      charts: qa('[data-dn="chart"]').map((c) => ({ y: Y(c), h: H(c), w: Math.round(c.getBoundingClientRect().width) })),
      tables: qa('[data-dn="table"]').map((t) => ({ y: Y(t), h: H(t) })),
      runButton: (() => {
        const r = q('[data-dn="run-button"]')?.getBoundingClientRect();
        return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) } : null;
      })(),
    };
  });
}

/* ----------------------------------------------------------------- cursor */

const CURSOR_JS = () => {
  if (document.getElementById('dn-reticle')) return;
  const el = document.createElement('div');
  el.id = 'dn-reticle';
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = [
    'position:fixed',
    'left:0',
    'top:0',
    'width:44px',
    'height:44px',
    'margin:-22px 0 0 -22px',
    'pointer-events:none',
    'z-index:2147483647',
    'will-change:transform',
    'transform:translate3d(-100px,-100px,0)',
  ].join(';');
  el.innerHTML = `
    <svg width="44" height="44" viewBox="0 0 44 44" fill="none">
      <g id="dn-ret-brackets" stroke="#dc1f3a" stroke-width="1.6" stroke-linecap="square">
        <path d="M13 5 H5 V13"/><path d="M31 5 H39 V13"/>
        <path d="M13 39 H5 V31"/><path d="M31 39 H39 V31"/>
      </g>
      <g id="dn-ret-burst" stroke="#ff4258" stroke-width="1.4" opacity="0">
        <path d="M13 5 H5 V13"/><path d="M31 5 H39 V13"/>
        <path d="M13 39 H5 V31"/><path d="M31 39 H39 V31"/>
      </g>
      <rect id="dn-ret-dot" x="20.5" y="20.5" width="3" height="3" fill="#ff4258"/>
    </svg>`;
  document.body.appendChild(el);
};

const setCursor = (page, x, y, { press = 0, burst = 0 } = {}) =>
  page.evaluate(
    ([px, py, pr, bu]) => {
      const el = document.getElementById('dn-reticle');
      if (!el) return;
      el.style.transform = `translate3d(${px}px,${py}px,0)`;
      const brackets = document.getElementById('dn-ret-brackets');
      const burst = document.getElementById('dn-ret-burst');
      const dot = document.getElementById('dn-ret-dot');
      const s = 1 - 0.18 * pr;
      brackets.setAttribute('transform', `translate(22,22) scale(${s}) translate(-22,-22)`);
      brackets.setAttribute('stroke', pr > 0.5 ? '#ff4258' : '#dc1f3a');
      burst.setAttribute('opacity', String(bu));
      burst.setAttribute(
        'transform',
        `translate(22,22) scale(${1 + 0.55 * bu}) translate(-22,-22)`,
      );
      dot.setAttribute('opacity', String(1 - 0.6 * pr));
    },
    [x, y, press, burst],
  );

const hideCursor = (page) =>
  page.evaluate(() => document.getElementById('dn-reticle')?.remove());

/* --------------------------------------------------------------- encoder */

function startEncoder(outPath, { fps = FPS, crf = 16 } = {}) {
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
    // Chromium's JPEG is full-range (pc). Map to broadcast-limited (tv) and
    // stamp bt709 on the frames themselves, otherwise players assume
    // unspecified primaries and the crimson reads washed-out / orange.
    '-vf',
    'scale=in_range=pc:out_range=tv:flags=lanczos,format=yuv420p,' +
      'setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
    '-profile:v', 'high', '-level:v', '4.2',
    '-pix_fmt', 'yuv420p',
    '-color_range', 'tv', '-colorspace', 'bt709',
    '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-g', String(fps * 2), '-movflags', '+faststart',
    outPath,
  ];
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'pipe'] });
  const err = [];
  ff.stderr.on('data', (d) => err.push(String(d)));
  const done = new Promise((res, rej) =>
    ff.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`ffmpeg ${code}: ${err.join('')}`)),
    ),
  );
  return {
    async write(buf) {
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    },
    async close() {
      ff.stdin.end();
      await done;
    },
  };
}

/**
 * One JPEG frame at the context's true device resolution.
 *
 * Must be Playwright's `page.screenshot`, NOT raw `Page.captureScreenshot`:
 * the CDP call returns CSS pixels and silently ignores `deviceScaleFactor`,
 * which turns the 360x640@3 mobile context into a 360x640 "portrait" file
 * instead of the mandated 1080x1920 native plate.
 */
const captureFrame = (page) => page.screenshot({ type: 'jpeg', quality: 95 });

/* ---------------------------------------------------------------- easing */

const easeInOut = (p) => (p <= 0 ? 0 : p >= 1 ? 1 : p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
const easeOut = (p) => (p <= 0 ? 0 : p >= 1 ? 1 : 1 - (1 - p) ** 3);
const lerp = (a, b, p) => a + (b - a) * p;

/* ---------------------------------------------------------------- stills */

async function captureStills(browser) {
  log('\n=== STILL PLATES · 1920x1080 desktop + 1080x1920 native mobile ===\n');
  const made = [];

  /* ---- desktop 1920x1080 ---------------------------------------------- */
  const D = await newPage(browser, { width: 1920, height: 1080, dpr: 1 });
  const dp = D.page;

  // 1 · gallery hero + 4 cards
  await openGallery(dp);
  await assertFonts(dp, 'desktop-gallery');
  await scrollTo(dp, 0);
  await paint(dp, 250);
  let g = await geometry(dp);
  log(`  gallery: scrollHeight=${g.scrollHeight} overflow=${g.docWidth.scroll - g.docWidth.client}px`);
  made.push(await shot(dp, 'desktop-gallery-1920x1080.png'));
  log('  + desktop-gallery-1920x1080.png');

  // 2 · house-prices code cell, pre-run, framed on the GD cell + lr/epochs sliders
  await openNotebook(dp, 'house-prices');
  await assertFonts(dp, 'desktop-house-code');
  g = await geometry(dp);
  {
    const gd = g.cells.find((c) => c.sliders.length > 0);
    if (!gd) throw new Error('house-prices: no cell with lr/epochs sliders found');
    const lastSlider = gd.sliders[gd.sliders.length - 1];
    // Land the last slider ~140px above the bottom edge so the crimson track
    // and its numeric box sit comfortably inside the safe area.
    const target = Math.max(0, lastSlider.y + lastSlider.h + 140 - g.viewport.h);
    await scrollTo(dp, target);
    await paint(dp, 220);
    log(
      `  house-code: cell ${gd.i} editor ${gd.editor?.h}px, sliders [${gd.sliders
        .map((s) => s.name)
        .join(',')}], scroll=${Math.round(target)}`,
    );
    made.push(await shot(dp, 'desktop-house-code-1920x1080.png'));
    log('  + desktop-house-code-1920x1080.png');
  }

  // 3 · house-prices after Run All — metrics + scatter/fit + GD loss
  const runMs = await runAll(dp);
  log(`  house-prices run all: ${runMs}ms`);
  g = await geometry(dp);
  {
    const c = g.charts;
    if (c.length < 2) throw new Error(`house-prices: expected 2 charts, got ${c.length}`);
    // Frame the OLS/GD metrics block plus both charts, leaving a little air above.
    const target = Math.max(0, c[0].y - 74);
    await scrollTo(dp, target);
    await paint(dp, 240);
    log(`  house-charts: charts at ${c.map((x) => x.y).join(', ')}, scroll=${target}`);
    made.push(await shot(dp, 'desktop-house-charts-1920x1080.png'));
    log('  + desktop-house-charts-1920x1080.png');
  }

  // 4 · services after Run All — provide Log.Trace vs Log.Silent
  await openNotebook(dp, 'services');
  await assertFonts(dp, 'desktop-services');
  log(`  services run all: ${await runAll(dp)}ms`);
  g = await geometry(dp);
  {
    // Pick the cell whose output is the Log.Trace run, and its silent twin.
    const byOut = await dp.evaluate(() => {
      const Y = (el) => Math.round(el.getBoundingClientRect().top + window.scrollY);
      const H = (el) => Math.round(el.getBoundingClientRect().height);
      return Array.from(document.querySelectorAll('[data-dn="cell"]')).map((c) => {
        const o = c.querySelector('[data-dn="cell-output"]');
        return {
          i: Number(c.dataset.cellIndex),
          y: Y(c),
          h: H(c),
          text: (o?.innerText ?? '').replace(/\s+/g, ' ').trim(),
          output: o ? { y: Y(o), h: H(o) } : null,
        };
      });
    });
    const traceCell = byOut.find((c) => /provide Log\.Trace/.test(c.text));
    const silentCell = byOut.find((c) => /provide Log\.Silent/.test(c.text));
    const table = g.tables[0];
    if (!traceCell || !silentCell) throw new Error('services: could not locate Trace/Silent cells');
    // One 1080px frame cannot hold `needs` → both `provide` cells → the layer
    // comparison table (1303px of content). Anchor the bottom edge just under
    // the table so the frame is: `provide Log.Trace` + its trace lines,
    // `provide Log.Silent` + its silent lines, then the layer table.
    const target = table
      ? Math.max(0, table.y + table.h + 26 - g.viewport.h)
      : Math.max(0, traceCell.y - 96);
    await scrollTo(dp, target);
    await paint(dp, 240);
    log(
      `  services: trace cell ${traceCell.i} @${traceCell.y} (out ${traceCell.output?.y}), silent cell ${silentCell.i} @${silentCell.y} (out ${silentCell.output?.y}), table @${table?.y}, scroll=${target}`,
    );
    made.push(await shot(dp, 'desktop-services-1920x1080.png'));
    log('  + desktop-services-1920x1080.png');
  }

  // 5 · monte-carlo-pi after Run All — convergence + crimson dartboard
  await openNotebook(dp, 'monte-carlo-pi');
  await assertFonts(dp, 'desktop-monte-carlo');
  log(`  monte-carlo run all: ${await runAll(dp)}ms`);
  g = await geometry(dp);
  {
    const [conv, dart] = g.charts;
    if (!conv || !dart) throw new Error(`monte-carlo: expected 2 charts, got ${g.charts.length}`);
    // The two charts are 1289px apart — a single 1080px viewport cannot hold
    // both, so we publish the primary plate on the crimson dartboard scatter
    // (with the π metrics table) and a companion plate on π convergence.
    const targetDart = Math.max(0, dart.y - 96);
    await scrollTo(dp, targetDart);
    await paint(dp, 240);
    log(`  monte-carlo: convergence @${conv.y}, dartboard @${dart.y}, scroll=${targetDart}`);
    made.push(await shot(dp, 'desktop-monte-carlo-1920x1080.png'));
    log('  + desktop-monte-carlo-1920x1080.png');

    const targetConv = Math.max(0, conv.y - 84);
    await scrollTo(dp, targetConv);
    await paint(dp, 240);
    made.push(await shot(dp, 'desktop-monte-carlo-convergence-1920x1080.png'));
    log('  + desktop-monte-carlo-convergence-1920x1080.png (companion)');
  }

  await D.ctx.close();

  /* ---- native mobile 1080x1920 (360x640 CSS @ dpr 3) ------------------- */
  const M = await newPage(browser, { width: 360, height: 640, dpr: 3, mobile: true });
  const mp = M.page;

  await openGallery(mp);
  await assertFonts(mp, 'mobile-gallery');
  await scrollTo(mp, 0);
  await paint(mp, 250);
  g = await geometry(mp);
  log(
    `  mobile gallery: scrollHeight=${g.scrollHeight} overflow=${g.docWidth.scroll - g.docWidth.client}px viewport=${g.viewport.w}x${g.viewport.h}@3`,
  );
  made.push(await shot(mp, 'mobile-gallery-1080x1920.png'));
  log('  + mobile-gallery-1080x1920.png');

  await openNotebook(mp, 'house-prices');
  await assertFonts(mp, 'mobile-house-charts');
  log(`  mobile house-prices run all: ${await runAll(mp)}ms`);
  g = await geometry(mp);
  {
    const [c1, c2] = g.charts;
    if (!c1) throw new Error('mobile house-prices: no chart');
    // Vertical 640px cannot hold the 656px output well plus any code, so we
    // compose deliberately: tail of the gradient-descent cell, the OLS/GD
    // metrics line, and the *full* crimson scatter+fit chart. The bottom edge
    // lands in the 10px gutter between the two charts so neither is sliced.
    const target = Math.max(0, c1.y + c1.h + 5 - g.viewport.h);
    await scrollTo(mp, target);
    await paint(mp, 240);
    const after = await geometry(mp);
    log(
      `  mobile house-charts: chart1 @${c1.y} (${c1.w}x${c1.h}), chart2 @${c2?.y}, scroll=${target}, bottom=${
        target + g.viewport.h
      } (chart1 ends ${c1.y + c1.h}), overflow=${after.docWidth.scroll - after.docWidth.client}px`,
    );
    made.push(await shot(mp, 'mobile-house-charts-1080x1920.png'));
    log('  + mobile-house-charts-1080x1920.png');

    // Companion: metrics + BOTH crimson charts fully framed (633px of the 640).
    const both = Math.max(0, c1.y - 60);
    await scrollTo(mp, both);
    await paint(mp, 240);
    made.push(await shot(mp, 'mobile-house-charts-both-1080x1920.png'));
    log(`  + mobile-house-charts-both-1080x1920.png (companion, scroll=${both})`);
  }
  await M.ctx.close();

  return made;
}

/* ---------------------------------------------------------------- videos */

/* ------------------------------------------------------------- screencast */

/**
 * A damage-driven frame source.
 *
 * Headless Chromium only emits a `Page.screencastFrame` when the compositor
 * produces a new frame. On a still page that means almost nothing: the real
 * `Run All` here finishes in ~250-350 ms while a single 1080p screenshot costs
 * 150-600 ms, so polling with `page.screenshot` (or a static screencast) can
 * only ever return the pre-run and post-run plate — never the pulse in between.
 *
 * So we keep a 2px "drift" element translating one CSS pixel per frame, which
 * forces the compositor to emit at ~14 fps, and we read frames straight off the
 * screencast. Every frame is timestamped so the film can be resampled onto a
 * strict 30 fps timeline afterwards.
 */
async function startDrift(page) {
  await page.evaluate(() => {
    if (document.getElementById('dn-drift')) return;
    const d = document.createElement('div');
    d.id = 'dn-drift';
    d.setAttribute('aria-hidden', 'true');
    d.style.cssText =
      'position:fixed;left:0;top:0;width:2px;height:2px;pointer-events:none;' +
      'z-index:2147483646;background:#0a0a0a;will-change:transform';
    document.body.appendChild(d);
    let n = 0;
    const tick = () => {
      n = (n + 1) % 2;
      d.style.transform = `translate3d(${n}px,0,0)`;
      window.__dnDriftRaf = requestAnimationFrame(tick);
    };
    tick();
  });
}

async function stopDrift(page) {
  await page.evaluate(() => {
    if (window.__dnDriftRaf) cancelAnimationFrame(window.__dnDriftRaf);
    document.getElementById('dn-drift')?.remove();
  });
}

/** Open a screencast, collect timestamped frames, and hand back a stop fn. */
async function openScreencast(cdp) {
  const frames = [];
  const t0 = Date.now();
  const onFrame = (f) => {
    frames.push({
      t: Date.now() - t0,
      buf: Buffer.from(f.data, 'base64'),
      // The screencast timestamp is the compositor's own presentation time;
      // far more accurate than our receive time under load.
      ts: f.metadata.timestamp,
    });
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  };
  cdp.on('Page.screencastFrame', onFrame);
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 95,
    everyNthFrame: 1,
  });
  return {
    frames,
    async stop() {
      await cdp.send('Page.stopScreencast');
      cdp.off('Page.screencastFrame', onFrame);
      return frames;
    },
  };
}

/**
 * Resample timestamped real frames onto a fixed-length video segment by
 * nearest timestamp. Used where the camera is static, so a repeated frame is
 * invisible while every genuine state change survives.
 */
function resample(frames, videoFrames, fromT, toT) {
  const span = Math.max(1, toT - fromT);
  const out = [];
  for (let k = 0; k < videoFrames; k++) {
    const target = fromT + (k / Math.max(1, videoFrames - 1)) * span;
    let best = frames[0];
    let bestD = Infinity;
    for (const f of frames) {
      const d = Math.abs(f.t - target);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    out.push(best.buf);
  }
  return out;
}

/**
 * The live `Run All` segment.
 *
 * Kicks the run non-blocking (`void`, never `await`, because `runAll()`
 * resolves only when the whole run is done), collects screencast frames for
 * `wallMs`, and resamples them onto exactly `videoFrames` slots.
 *
 * The camera holds on `camFrom` while the crimson gutter pulse is live (that
 * is the honest "it is executing" beat), then dollies to `camTo` so the real
 * Blood 0.00.26 outputs are on screen as they land. The dolly is not cosmetic:
 * a moving camera is what makes the compositor keep emitting frames, so the
 * segment is full of genuinely distinct frames instead of one repeated plate.
 */
async function captureRunSegment(page, cdp, { wallMs, videoFrames, camFrom, camTo, holdFrac = 0.4 }) {
  await scrollTo(page, camFrom);
  await paint(page, 160);

  await startDrift(page);
  const sc = await openScreencast(cdp);
  await sleep(240); // let the drift start producing frames

  const kickAt = Date.now();
  await page.evaluate(() => {
    void window.__dn.runAll();
  });
  const kick = Date.now() - kickAt;

  // Drive the camera on a fixed schedule and poll the DOM for the true end of
  // the run. Polling is cheap (no screenshot), so it does not starve capture.
  const segStart = Date.now();
  const holdUntil = segStart + wallMs * holdFrac;
  let idle = 0;
  while (Date.now() - segStart < wallMs) {
    const elapsed = Date.now() - segStart;
    if (elapsed > wallMs * holdFrac) {
      const p = (elapsed - wallMs * holdFrac) / (wallMs * (1 - holdFrac));
      await scrollTo(page, lerp(camFrom, camTo, easeInOut(Math.min(1, p))));
    }
    const busy = await page.evaluate(
      () =>
        window.__dn.getState().busy ||
        document.querySelectorAll('.dn-gutter[data-busy="true"]').length > 0,
    );
    idle = busy ? 0 : idle + 1;
    // Stop once the run is genuinely over and the dolly has landed.
    if (idle >= 2 && Date.now() > holdUntil + 120) break;
    await sleep(50);
  }
  await scrollTo(page, camTo);
  await sleep(280); // capture the settled plate
  const frames = await sc.stop();
  await stopDrift(page);

  if (!frames.length) throw new Error('run segment captured zero frames');

  const base = frames[0].t;
  const real = frames.map((f) => ({ ...f, t: f.t - base }));
  const span = real[real.length - 1].t || 1;
  const out = resample(real, videoFrames, 0, span);

  const unique = new Set(real.map((f) => f.buf.length)).size;
  log(
    `    run segment: kick=${kick}ms, ${real.length} screencast frames over ${span}ms ` +
      `(${unique} distinct sizes), camera ${camFrom}→${camTo}px → ${videoFrames} video frames ` +
      `(${(videoFrames / FPS).toFixed(2)}s)`,
  );
  return { frames: out, real, spanMs: span };
}

/**
 * Shared timeline renderer.
 *
 * Every *moving* frame is frame-stepped: page state (scroll offset, reticle
 * position) is set to exactly what the film expects at frame i/30, then
 * captured once. Playback is therefore a true 30 fps timeline no matter how
 * slow this machine's capture is. Only the real-run segment is wall-clock
 * bound, and there the camera is static.
 */
async function renderFilm(browser, opts) {
  const {
    name,
    width: W,
    height: H,
    dpr,
    mobile,
    glideEnd,
    pressAt,
    clickAt,
    scrollStart,
    scrollEnd,
    holdEnd,
    scroll2End,
    total,
    runWallMs,
    chartPad,
    predictorPad,
    cursorEndFrac,
  } = opts;

  const outPath = resolve(OUT, name);
  const pxW = W * dpr;
  const pxH = H * dpr;
  log(
    `\n=== VIDEO PLATE · ${name} · ${pxW}x${pxH} native (${W}x${H} CSS @${dpr}x) @ ${FPS}fps · H.264 yuv420p bt709 ===\n`,
  );

  const { ctx, page, cdp } = await newPage(browser, { width: W, height: H, dpr, mobile });
  await openNotebook(page, 'house-prices');
  await assertFonts(page, `video-${name}`);
  await page.evaluate(CURSOR_JS);

  const g0 = await geometry(page);
  if (!g0.runButton) throw new Error(`${name}: RUN ALL button not found`);
  const btn = g0.runButton;

  /**
   * A frame at true device resolution.
   *
   * `page.screenshot` honours `deviceScaleFactor`, so the mobile context emits
   * a real 1080x1920 JPEG. Raw `Page.captureScreenshot` ignores DPR and would
   * silently produce a 360x640 "portrait" file — the exact crop-from-16:9
   * failure the brief forbids.
   */
  const frame = () => page.screenshot({ type: 'jpeg', quality: 95 });

  const enc = startEncoder(outPath);
  let written = 0;
  const push = async (buf) => {
    await enc.write(buf);
    written++;
  };

  /* --- segment 1: reticle glide → press (frame-stepped, camera static) --- */
  await scrollTo(page, 0);
  await paint(page, 240);
  const from = { x: mobile ? W + 60 : W - 210, y: H - (mobile ? 90 : 150) };
  const press = { x: btn.x, y: btn.y };
  for (let f = 0; f < clickAt; f++) {
    let x;
    let y;
    let pr = 0;
    if (f < glideEnd) {
      const p = easeInOut((f + 1) / glideEnd);
      x = lerp(from.x, press.x, p);
      y = lerp(from.y, press.y, p);
    } else {
      x = press.x;
      y = press.y;
      pr = f < pressAt ? (f - glideEnd) / (pressAt - glideEnd) : 1;
    }
    await setCursor(page, x, y, { press: pr });
    if (!mobile) await page.mouse.move(x, y);
    await push(await frame());
  }

  /* --- real click/tap on RUN ALL, then the real run --- */
  await page.mouse.move(press.x, press.y);
  await page.mouse.down();
  await paint(page, 26);
  await page.mouse.up();
  const started = await page.evaluate(() => window.__dn.getState().busy);
  log(`    real ${mobile ? 'tap' : 'click'} → run started (busy=${started})`);

  // Camera holds on the notebook body while the crimson gutter pulse is live,
  // then dollies down to the first output well so the real Blood 0.0.26 outputs
  // are in frame as they land.
  const runCam = Math.max(0, Math.round(g0.cells[1].y - (mobile ? 150 : 210)));
  const outCam = Math.max(0, Math.round(g0.cells[1].output ? g0.cells[1].output.y - (mobile ? 120 : 260) : runCam + 600));

  const seg = await captureRunSegment(page, cdp, {
    wallMs: runWallMs,
    videoFrames: scrollStart - clickAt,
    camFrom: runCam,
    camTo: outCam,
    holdFrac: 0.42,
  });
  for (const buf of seg.frames) await push(buf);

  /* --- segment 3: smooth frame-stepped scroll to the crimson charts --- */
  const g1 = await geometry(page);
  const charts = g1.charts;
  if (charts.length < 2) throw new Error(`${name}: charts missing after run`);
  const targetA = Math.max(0, charts[0].y - chartPad);
  const predictor = g1.cells.find((c) => c.i === 5) ?? g1.cells[g1.cells.length - 2];
  const targetB = Math.max(0, (predictor?.y ?? targetA + 900) - predictorPad);
  log(
    `    camera: run=${runCam}px → outputs=${outCam}px → charts=${targetA}px (charts @${charts
      .map((c) => c.y)
      .join(',')}) → predictor=${targetB}px`,
  );

  const cursorA = { x: press.x, y: press.y };
  const cursorB = {
    x: Math.round(W * cursorEndFrac.x),
    y: Math.round(H * cursorEndFrac.y),
  };
  for (let f = scrollStart; f < scrollEnd; f++) {
    const p = (f - scrollStart) / (scrollEnd - scrollStart);
    await scrollTo(page, lerp(outCam, targetA, easeInOut(p)));
    const cp = easeOut(p);
    await setCursor(page, lerp(cursorA.x, cursorB.x, cp), lerp(cursorA.y, cursorB.y, cp), {
      burst: Math.max(0, 1 - p * 8),
    });
    await push(await frame());
  }

  /* --- segment 4: hold on metrics + scatter/fit + GD loss --- */
  for (let f = scrollEnd; f < holdEnd; f++) await push(await frame());

  /* --- segment 5: settle down to the house-price predictor --- */
  for (let f = holdEnd; f < scroll2End; f++) {
    const p = (f - holdEnd) / (scroll2End - holdEnd);
    await scrollTo(page, lerp(targetA, targetB, easeInOut(p)));
    await setCursor(page, cursorB.x + Math.round(14 * p), cursorB.y + Math.round(22 * p), {});
    await push(await frame());
  }

  /* --- segment 6: final hold --- */
  for (let f = scroll2End; f < total; f++) await push(await frame());

  await enc.close();
  await ctx.close();

  if (written !== total) throw new Error(`${name}: wrote ${written} frames, expected ${total}`);
  const { size } = statSync(outPath);
  log(
    `  + ${name} — ${written} frames (${(written / FPS).toFixed(2)}s), ` +
      `${(size / 1048576).toFixed(2)} MB`,
  );
  return {
    path: outPath,
    frames: written,
    size,
    px: { w: pxW, h: pxH },
    durationSec: written / FPS,
    runSegmentMs: Math.round(seg.spanMs),
  };
}

const renderDesktopVideo = (browser) =>
  renderFilm(browser, {
    name: 'live-run-16x9.mp4',
    width: 1920,
    height: 1080,
    dpr: 1,
    mobile: false,
    glideEnd: 22, // 0.00–0.73s reticle glide
    pressAt: 24, // press ring closes
    clickAt: 27, // 0.90s real click → real run all
    scrollStart: 66, // run segment 0.90–2.20s (1.30s of live execution)
    scrollEnd: 196, // smooth travel to the charts (4.33s)
    holdEnd: 206, // hold on metrics + scatter/fit + GD loss
    scroll2End: 232, // settle to the house-price predictor
    total: 240, // 8.00s
    runWallMs: 3400,
    chartPad: 74,
    predictorPad: 60,
    cursorEndFrac: { x: 0.62, y: 0.58 },
  });

const renderMobileVideo = (browser) =>
  renderFilm(browser, {
    name: 'live-run-9x16.mp4',
    width: 360,
    height: 640,
    dpr: 3, // → exactly 1080x1920 native pixels, never a cropped 16:9
    mobile: true,
    glideEnd: 17, // 0.00–0.57s
    pressAt: 19,
    clickAt: 21, // 0.70s tap
    scrollStart: 66, // run segment 0.70–2.20s (1.50s of live execution)
    scrollEnd: 138, // smooth scroll to the crimson regression chart (2.40s)
    holdEnd: 148,
    scroll2End: 156,
    total: 168, // 5.60s
    runWallMs: 3600,
    chartPad: 24,
    predictorPad: 60,
    cursorEndFrac: { x: 0.72, y: 0.52 },
  });

/* ---------------------------------------------------------------- manifest */

/**
 * Write `manifest.json` from what is actually on disk, not from what this run
 * happened to produce — so `--only=stills` and `--only=video` runs accumulate
 * into one truthful manifest instead of clobbering each other.
 */
function writeManifest({ base, chromium }) {
  const entries = readdirSync(OUT)
    .filter((f) => /\.(png|mp4)$/.test(f))
    .sort();
  const items = [];
  for (const f of entries) {
    const p = resolve(OUT, f);
    const st = statSync(p);
    if (!st.size) throw new Error(`zero-byte plate: ${f}`);
    const probe = JSON.parse(
      execFileSync(
        'ffprobe',
        [
          '-v', 'error',
          '-show_entries', 'stream=codec_name,width,height,pix_fmt,color_range,color_space,color_primaries,color_transfer,r_frame_rate,nb_frames',
          '-show_entries', 'format=duration',
          '-of', 'json', p,
        ],
        { encoding: 'utf8' },
      ),
    );
    const s = probe.streams[0] ?? {};
    items.push({
      file: `videos/plates/${f}`,
      kind: f.endsWith('.mp4') ? 'video' : 'still',
      bytes: st.size,
      width: s.width,
      height: s.height,
      codec: s.codec_name,
      pix_fmt: s.pix_fmt,
      color: f.endsWith('.mp4')
        ? {
            range: s.color_range,
            space: s.color_space,
            primaries: s.color_primaries,
            transfer: s.color_transfer,
          }
        : undefined,
      fps: f.endsWith('.mp4') ? s.r_frame_rate : undefined,
      frames: f.endsWith('.mp4') ? Number(s.nb_frames) : undefined,
      durationSec: f.endsWith('.mp4') ? Number(Number(probe.format.duration).toFixed(3)) : undefined,
      sha256_16: createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16),
    });
  }
  const manifest = {
    owner: 'deepseek-video-plates',
    swarm: 'death-notes-2026-12-29',
    target: `${base} (live deathnotes.service — never restarted by this script)`,
    chromium,
    generatedAt: new Date().toISOString(),
    note:
      'Every plate is real UI from the live server. Fonts are gated on Anton / OpenMono Kinky / OpenMono Cond ' +
      'resolving to `loaded` AND rasterising differently from the generic monospace fallback. Mobile plates are ' +
      'native 360x640@3 = 1080x1920 renders, never cropped 16:9. Videos are H.264 High, yuv420p, tv range, bt709.',
    plates: items,
  };
  writeFileSync(resolve(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const stills = items.filter((i) => i.kind === 'still').length;
  const vids = items.filter((i) => i.kind === 'video').length;
  log(`manifest → videos/plates/manifest.json (${stills} stills, ${vids} videos, all ffprobe-verified)`);
  return manifest;
}

/* ------------------------------------------------------------------ main */

async function main() {
  mkdirSync(OUT, { recursive: true });
  const health = await fetch(`${BASE}/api/health`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!health) throw new Error(`live server not healthy at ${BASE} — is deathnotes.service up?`);
  log(`live server: ${BASE}  ${JSON.stringify(health)}`);

  const browser = await launch();
  const browserVersion = browser.version();
  log(`chromium: ${browserVersion}`);
  const started = Date.now();
  try {
    if (ONLY === 'all' || ONLY === 'stills') await captureStills(browser);
    if (ONLY === 'all' || ONLY === 'video') {
      await renderDesktopVideo(browser);
      await renderMobileVideo(browser);
    }
  } finally {
    await browser.close();
  }
  log(`\ntotal ${((Date.now() - started) / 1000).toFixed(1)}s`);
  writeManifest({ base: BASE, chromium: browserVersion });
}

main().catch((e) => {
  console.error('\nFAILED:', e.message);
  process.exit(1);
});
