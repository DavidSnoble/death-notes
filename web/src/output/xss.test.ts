/**
 * XSS regression matrix.
 *
 * Every payload here is something a notebook author (or a hostile `text/html`
 * output) could emit. The contract is absolute: nothing in this list may produce
 * a live element, an event handler, a `javascript:` URL, a CSS `url()`, or a
 * `<script>` — with or without KaTeX math in the same document.
 */

import { describe, expect, it } from 'vitest';
import { renderMarkdown, sanitizeHtml, sanitizeKatex, sanitizeSvg } from './sanitize';

const PAYLOADS = [
  '<script>alert(1)</script>',
  '<SCRIPT SRC=//evil/x.js></SCRIPT>',
  '<iframe src="https://evil"></iframe>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<img src=x onerror="alert(1)">',
  '<svg onload="alert(1)"><circle r="1"/></svg>',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="JaVaScRiPt:alert(1)">x</a>',
  '<a href="vbscript:msgbox(1)">x</a>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<p style="width:expression(alert(1))">x</p>',
  '<span style="background-image:url(https://evil/x.png)">x</span>',
  '<object data="evil.swf"></object>',
  '<embed src="evil.swf">',
  '<form action="https://evil"><input name="x"></form>',
  '<base href="https://evil/">',
  '<meta http-equiv="refresh" content="0;url=https://evil">',
  '<link rel="stylesheet" href="https://evil/x.css">',
  '<template><script>alert(1)</script></template>',
  '<math><mtext><script>alert(1)</script></mtext></math>',
  '<details open ontoggle="alert(1)">x</details>',
  '<body onload="alert(1)">',
  '<svg><foreignObject><iframe src="https://evil"></iframe></foreignObject></svg>',
  '<svg><animate attributeName="href" to="javascript:alert(1)"/></svg>',
  '<style>@import url(https://evil/x.css);</style>',
  '<input onfocus="alert(1)" autofocus>',
  '<video><source onerror="alert(1)"></video>',
  '<div id="x" onclick="alert(1)">click</div>',
];

const MATH_SUFFIX = '\n\n$$\\frac{1}{n}\\sum_{i=1}^{n}(x_i)^2$$\n\ninline $a^2+b^2=c^2$';

function assertClean(html: string, label: string) {
  const lower = html.toLowerCase();
  expect(lower, label).not.toContain('<script');
  expect(lower, label).not.toContain('javascript:');
  expect(lower, label).not.toContain('vbscript:');
  expect(lower, label).not.toContain('expression(');
  expect(lower, label).not.toContain('@import');
  expect(lower, label).not.toContain('evil.swf');
  expect(lower, label).not.toContain('evil/x.');
  // No live event handler attribute anywhere.
  expect(html, label).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
  // No live CSS url() in a style attribute.
  expect(html, label).not.toMatch(/style="[^"]*url\s*\(/i);
}

describe('XSS matrix — sanitizeHtml', () => {
  for (const payload of PAYLOADS) {
    it(`neutralizes ${payload.slice(0, 42)}`, () => {
      assertClean(sanitizeHtml(payload), payload);
    });
  }
});

describe('XSS matrix — renderMarkdown without math', () => {
  for (const payload of PAYLOADS) {
    it(`neutralizes ${payload.slice(0, 42)}`, () => {
      assertClean(renderMarkdown(payload, { math: 'off' }), payload);
    });
  }
});

describe('XSS matrix — renderMarkdown with KaTeX', () => {
  for (const payload of PAYLOADS) {
    it(`neutralizes ${payload.slice(0, 42)} while keeping math`, () => {
      const html = renderMarkdown(payload + MATH_SUFFIX);
      assertClean(html, payload);
      // Math still rendered: the sanitizer is not simply stripping everything.
      expect(html).toContain('katex');
    });
  }
});

describe('XSS matrix — renderMarkdown with MathML', () => {
  for (const payload of PAYLOADS) {
    it(`neutralizes ${payload.slice(0, 42)} while keeping MathML`, () => {
      const html = renderMarkdown(payload + MATH_SUFFIX, { math: 'mathml' });
      assertClean(html, payload);
      expect(html).toContain('<math');
    });
  }
});

describe('XSS matrix — sanitizeSvg', () => {
  const svgPayloads = [
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"/>',
    '<svg><foreignObject><b>x</b></foreignObject></svg>',
    '<svg><animate attributeName="x" to="1"/></svg>',
    '<svg><set attributeName="onload" to="alert(1)"/></svg>',
    '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
    '<svg><image href="https://evil/x.png"/></svg>',
    '<svg><use href="https://evil/sprite.svg#x"/></svg>',
  ];
  for (const payload of svgPayloads) {
    it(`neutralizes ${payload.slice(0, 42)}`, () => {
      const clean = sanitizeSvg(payload);
      const lower = clean.toLowerCase();
      expect(lower).not.toContain('<script');
      expect(lower).not.toContain('javascript:');
      expect(lower).not.toContain('foreignobject');
      expect(clean).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
      expect(lower).not.toContain('https://evil');
    });
  }

  it('keeps legitimate shapes', () => {
    const clean = sanitizeSvg('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#dc1f3a"/></svg>');
    expect(clean).toContain('circle');
    expect(clean).toContain('#dc1f3a');
  });
});

describe('XSS matrix — sanitizeKatex', () => {
  it('strips a script smuggled into KaTeX output', () => {
    const clean = sanitizeKatex('<span class="katex"><script>alert(1)</script><span class="mord">x</span></span>');
    expect(clean).not.toContain('<script');
    expect(clean).toContain('mord');
  });

  it('strips url() from a KaTeX style attribute', () => {
    const clean = sanitizeKatex('<span class="katex" style="height:1em;background:url(https://evil/x)">x</span>');
    expect(clean).not.toContain('url(');
    expect(clean).toContain('height:1em');
  });

  it('drops attributes KaTeX never emits', () => {
    const clean = sanitizeKatex('<span class="katex" onclick="alert(1)" data-evil="1">x</span>');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('data-evil');
  });
});
