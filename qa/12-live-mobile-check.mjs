/**
 * Wave 3 live mobile check — deathnotes.dsnoble.com origin (127.0.0.1:8819)
 *
 * Targets the LIVE systemd-managed server. Asserts:
 *   1. documentElement.scrollWidth <= 390 (zero horizontal overflow)
 *   2. the RUN ALL button's right edge is fully inside the 390px viewport
 *      (getBoundingClientRect().right <= 390 with zero clipping)
 *   3. zero console errors / pageerrors / failed requests
 *
 * Writes qa/12-live-mobile-header-fixed.png
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = '/home/dsnoble/.t3/scratch/2026-12-29-i-want-you-to-swarm-579476be';
const BASE = process.env.DN_BASE || 'http://127.0.0.1:8819';
const CHROMIUM = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
const OUT = resolve(ROOT, 'qa/12-live-mobile-header-fixed.png');
const VIEWPORT = { width: 390, height: 844 };

const require = createRequire(resolve(ROOT, 'noop.cjs'));
const { chromium } = require('/home/dsnoble/.npm/_npx/e41f203b7505f1fb/node_modules/playwright');

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('requestfailed', (r) => failedRequests.push(`${r.url()} ${r.failure()?.errorText}`));

console.log(`\nDEATH NOTES · live mobile check @ ${BASE} · ${VIEWPORT.width}x${VIEWPORT.height}\n`);

await page.goto(`${BASE}/n/house-prices`, { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForSelector('text=RUN ALL', { timeout: 30000 });
await page.waitForTimeout(600);

// Run the notebook so the screenshot shows real output, matching QA gate conditions.
const runAll = page.getByRole('button', { name: /RUN ALL/i }).first();
await runAll.click();
await page.waitForTimeout(6000);

// ---- geometry -------------------------------------------------------------
const geo = await page.evaluate(() => {
  const de = document.documentElement;
  const btn = [...document.querySelectorAll('button')]
    .find((b) => /RUN ALL/i.test(b.textContent || ''));
  const r = btn ? btn.getBoundingClientRect() : null;
  // widest element on the page, to prove nothing else overflows either
  let worst = null;
  for (const el of document.querySelectorAll('body *')) {
    const b = el.getBoundingClientRect();
    if (b.width === 0 && b.height === 0) continue;
    if (!worst || b.right > worst.right) {
      worst = { right: Math.round(b.right * 100) / 100, tag: el.tagName, cls: String(el.className).slice(0, 60) };
    }
  }
  return {
    scrollWidth: de.scrollWidth,
    clientWidth: de.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
    runAll: r && {
      left: Math.round(r.left * 100) / 100,
      right: Math.round(r.right * 100) / 100,
      width: Math.round(r.width * 100) / 100,
      top: Math.round(r.top * 100) / 100,
      bottom: Math.round(r.bottom * 100) / 100,
      fullyInside: r.left >= 0 && r.right <= window.innerWidth,
    },
    worst,
  };
});

console.log('  geometry:', JSON.stringify(geo, null, 0));

check(
  'documentElement.scrollWidth <= 390 (no horizontal overflow)',
  geo.scrollWidth <= VIEWPORT.width,
  `scrollWidth=${geo.scrollWidth} clientWidth=${geo.clientWidth}`,
);
check(
  'body.scrollWidth <= 390',
  geo.bodyScrollWidth <= VIEWPORT.width,
  `bodyScrollWidth=${geo.bodyScrollWidth}`,
);
check(
  'RUN ALL button is fully inside the 390px viewport (zero right-edge clipping)',
  !!geo.runAll && geo.runAll.right <= VIEWPORT.width && geo.runAll.left >= 0,
  geo.runAll
    ? `left=${geo.runAll.left} right=${geo.runAll.right} width=${geo.runAll.width} (viewport 390)`
    : 'button not found',
);
check(
  'no element extends past the viewport right edge',
  geo.worst.right <= VIEWPORT.width,
  `widest right=${geo.worst.right} <${geo.worst.tag}.${geo.worst.cls}>`,
);
check('zero console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | ') || '0');
check('zero pageerrors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | ') || '0');
check('zero failed requests', failedRequests.length === 0, failedRequests.slice(0, 3).join(' | ') || '0');

mkdirSync(resolve(ROOT, 'qa'), { recursive: true });
await page.screenshot({ path: OUT, fullPage: true });
console.log(`\n  screenshot -> ${OUT}`);

await browser.close();

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed\n`);
process.exit(failed.length === 0 ? 0 : 1);
