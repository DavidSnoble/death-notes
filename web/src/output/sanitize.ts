/**
 * Output sanitization + Markdown/LaTeX rendering.
 *
 * Every byte of `text/html`, `image/svg+xml` and `text/markdown` coming out of a
 * notebook is untrusted: the kernel runs arbitrary user code. DOMPurify does the
 * real work in the browser; when there is no DOM (unit tests, SSR) we fall back
 * to a conservative tokenizer that keeps text and drops anything dangerous, so a
 * missing DOM can never turn into an XSS hole.
 *
 * Math: `$$...$$` (display) and `$...$` (inline) are rendered with KaTeX.
 * Three rules keep that safe and correct:
 *
 *  1. Fenced code blocks and inline `` `code` `` spans are protected first, so
 *     `$PATH` in a shell snippet or `$x$` in a code example is never math.
 *  2. Math is lifted out into inert alphanumeric placeholder tokens *before*
 *     Markdown runs, so KaTeX markup never travels through marked (which would
 *     eat the `_`/`^`/`\` in a TeX expression).
 *  3. The Markdown is sanitized while it still contains only tokens. KaTeX's
 *     output is then generated locally from the TeX string and validated by
 *     `sanitizeKatex`, which allows only the tags, classes and inline styles
 *     KaTeX actually emits. Nothing from an untrusted document reaches that
 *     markup, and `trust: false` keeps `\href`/`\url` inert.
 */

import DOMPurify from 'dompurify';
import type { Config } from 'dompurify';
import katex from 'katex';
import { marked } from 'marked';

export const FORBIDDEN_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'base',
  'link',
  'meta',
  'noscript',
  'template',
  'frame',
  'frameset',
  'applet',
] as const;

export const FORBIDDEN_SVG_TAGS = [
  'script',
  'foreignObject',
  'iframe',
  'object',
  'embed',
  'animate',
  'set',
  'handler',
  'listener',
] as const;

/* ------------------------------------------------------------------ *
 * DOMPurify wiring
 * ------------------------------------------------------------------ */

type Purifier = typeof DOMPurify;

let cachedPurifier: Purifier | null | undefined;

/**
 * CSS a notebook has no business writing. KaTeX only ever emits geometry
 * (`height`, `top`, `left`, `margin-left`, `padding-left`, `width`, `min-width`,
 * `vertical-align`, `border-bottom-width`, `position`, `color`), so a value that
 * references an external resource or a CSS expression is always hostile.
 */
const UNSAFE_STYLE_VALUE = /(?:url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding|\\[0-9a-f])/i;

export function isSafeStyleValue(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.length > 512) return false;
  if (UNSAFE_STYLE_VALUE.test(value)) return false;
  // KaTeX styles are geometry only: numbers, units, keywords, colors, `calc()`.
  return !/[<>{}]/.test(value);
}

/**
 * Keep the safe declarations of a `style` attribute and drop the hostile ones.
 *
 * All-or-nothing was too blunt: one bad declaration would blank out the
 * `height`/`vertical-align` KaTeX needs to lay a fraction out. Declaration-level
 * filtering keeps the geometry and still refuses `url()`, `expression()` and
 * anything else that could reach the network.
 */
export function scrubStyleValue(value: string): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  const kept: string[] = [];
  for (const declaration of value.split(';')) {
    const trimmed = declaration.trim();
    if (trimmed === '') continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const property = trimmed.slice(0, colon).trim().toLowerCase();
    const propertyValue = trimmed.slice(colon + 1).trim();
    if (!/^[a-z-]+$/.test(property)) continue;
    if (!isSafeStyleValue(propertyValue)) continue;
    kept.push(`${property}:${propertyValue}`);
  }
  return kept.join(';');
}

/**
 * Elements whose `src`/`href` fetches on render (not on click). A remote
 * reference in one of these is a network request the document did not ask for,
 * and an SVG `<use href="https://evil/sprite.svg#x">` is a real exfiltration
 * channel. Only same-document fragments (`#id`) and inline `data:` URIs are
 * allowed here.
 */
const FETCHING_TAGS = new Set([
  'img',
  'image',
  'use',
  'feimage',
  'video',
  'audio',
  'source',
  'track',
  'iframe',
  'embed',
  'object',
]);

function isLocalReference(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.startsWith('#')) return true;
  return /^data:/i.test(trimmed);
}

/** True when this element+attribute pair would trigger a remote fetch. */
export function isRemoteFetch(tagName: string, attrName: string, value: string): boolean {
  const tag = tagName.toLowerCase();
  const attr = attrName.toLowerCase();
  if (attr !== 'src' && attr !== 'href' && attr !== 'xlink:href' && attr !== 'poster' && attr !== 'data') {
    return false;
  }
  if (!FETCHING_TAGS.has(tag)) return false;
  if (isLocalReference(value)) return false;
  return true;
}


function getPurifier(): Purifier | null {
  if (cachedPurifier !== undefined) return cachedPurifier;
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !DOMPurify.isSupported) {
      cachedPurifier = null;
      return cachedPurifier;
    }
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      const element = node as Element;
      if (typeof element.getAttribute !== 'function') return;
      // Defense in depth: DOMPurify already rejects javascript: URLs, but a
      // target=_blank without rel=noopener is still a tab-nabbing footgun.
      if (element.getAttribute('target') === '_blank') {
        element.setAttribute('rel', 'noopener noreferrer');
      }
      // A remote src/href on a fetching element is a network request the report
      // or page never asked for. Keep only fragments and inline data URIs.
      for (const attr of ['src', 'href', 'xlink:href', 'poster']) {
        const value = element.getAttribute(attr);
        if (value === null) continue;
        if (isRemoteFetch(element.tagName, attr, value)) element.removeAttribute(attr);
      }
      // Inline styles are allowed for KaTeX geometry only; drop anything that
      // could reach the network or smuggle a CSS expression.
      const style = element.getAttribute('style');
      if (style !== null) {
        const scrubbed = scrubStyleValue(style);
        if (scrubbed === '') element.removeAttribute('style');
        else if (scrubbed !== style) element.setAttribute('style', scrubbed);
      }
    });
    cachedPurifier = DOMPurify;
  } catch {
    cachedPurifier = null;
  }
  return cachedPurifier;
}

/* ------------------------------------------------------------------ *
 * Fallback tokenizer (no DOM)
 * ------------------------------------------------------------------ */

const TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^<>]*?)?)\/?>/g;
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>`]+))/g;
const EVENT_ATTR = /^on[a-z]+$/i;
const UNSAFE_SCHEME = /^\s*(?:javascript|vbscript|data:text\/html|file)\s*:/i;

/** Attributes that never carry executable payloads, kept in fallback mode. */
const SAFE_ATTRS = new Set([
  'class',
  'id',
  'title',
  'style',
  'width',
  'height',
  'x',
  'y',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'fill',
  'fill-opacity',
  'fill-rule',
  'clip-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-opacity',
  'transform',
  'shape-rendering',
  'preserveAspectRatio',
  'viewBox',
  'viewbox',
  'xmlns',
  'points',
  'x1',
  'y1',
  'x2',
  'y2',
  'dx',
  'dy',
  'text-anchor',
  'textLength',
  'lengthAdjust',
  'dominant-baseline',
  'font-family',
  'font-size',
  'font-weight',
  'opacity',
  'colspan',
  'rowspan',
  'align',
  'scope',
  'role',
  'aria-label',
  'aria-hidden',
  // MathML (KaTeX `output: 'mathml'`) — inert presentation attributes.
  'xmlns',
  'encoding',
  'mathvariant',
  'displaystyle',
  'scriptlevel',
  'linethickness',
  'stretchy',
  'symmetric',
  'fence',
  'separator',
  'columnalign',
  'rowspacing',
  'columnspacing',
  'accent',
  'accentunder',
  'largeop',
  'movablelimits',
  'lspace',
  'rspace',
  'notation',
  'form',
  'display',
  'alttext',
  'minsize',
  'maxsize',
]);

function fallbackSanitize(html: string, forbidden: readonly string[], keepTags: boolean): string {
  const forbiddenSet = new Set(forbidden.map((tag) => tag.toLowerCase()));
  const withoutDangerousContainers = html.replace(
    /<(script|iframe|object|embed|noscript|template|style|foreignObject|animate|set)\b[\s\S]*?<\/\1\s*>/gi,
    '',
  );
  return withoutDangerousContainers.replace(TAG_RE, (match, rawName: string, rawAttrs: string) => {
    const name = rawName.toLowerCase();
    if (forbiddenSet.has(name)) return '';
    if (!keepTags) return '';
    const isClosing = match.startsWith('</');
    if (isClosing) return `</${name}>`;

    const kept: string[] = [];
    ATTR_RE.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = ATTR_RE.exec(rawAttrs)) !== null) {
      const attrName = attrMatch[1];
      const attrValue = attrMatch[3] ?? attrMatch[4] ?? attrMatch[5] ?? '';
      const lower = attrName.toLowerCase();
      if (EVENT_ATTR.test(lower)) continue;
      if (lower === 'style') {
        const scrubbed = scrubStyleValue(attrValue);
        if (scrubbed === '') continue;
        kept.push(`style="${scrubbed.replace(/"/g, '&quot;')}"`);
        continue;
      }
      if (lower === 'href' || lower === 'src' || lower === 'xlink:href' || lower === 'poster') {
        if (UNSAFE_SCHEME.test(attrValue)) continue;
        if (isRemoteFetch(name, lower, attrValue)) continue;
        kept.push(`${lower}="${attrValue.replace(/"/g, '&quot;')}"`);
        continue;
      }
      if (!SAFE_ATTRS.has(attrName) && !SAFE_ATTRS.has(lower)) continue;
      kept.push(`${attrName}="${attrValue.replace(/"/g, '&quot;')}"`);
    }
    const selfClosing = match.endsWith('/>') ? ' /' : '';
    return `<${name}${kept.length > 0 ? ` ${kept.join(' ')}` : ''}${selfClosing}>`;
  });
}

/* ------------------------------------------------------------------ *
 * public API
 * ------------------------------------------------------------------ */

const HTML_CONFIG: Config = {
  FORBID_TAGS: [...FORBIDDEN_TAGS],
  FORBID_ATTR: ['srcdoc', 'formaction', 'xlink:href', 'ping'],
  ALLOW_DATA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  USE_PROFILES: { html: true },
};

const SVG_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: [...FORBIDDEN_SVG_TAGS],
  FORBID_ATTR: ['srcdoc', 'ping', 'onbegin', 'onend', 'onrepeat'],
  ALLOW_DATA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
};

/** Sanitize untrusted HTML from `text/html` output. */
export function sanitizeHtml(html: string): string {
  if (typeof html !== 'string' || html.length === 0) return '';
  const purifier = getPurifier();
  if (!purifier) return fallbackSanitize(html, FORBIDDEN_TAGS, true);
  try {
    return purifier.sanitize(html, HTML_CONFIG) as unknown as string;
  } catch {
    return fallbackSanitize(html, FORBIDDEN_TAGS, true);
  }
}

/**
 * Sanitize an SVG document for inline rendering. Keeps shapes, paths and text;
 * drops scripts, foreignObject, animation hooks and external references.
 */
export function sanitizeSvg(svg: string): string {
  if (typeof svg !== 'string' || svg.length === 0) return '';
  const purifier = getPurifier();
  if (!purifier) return fallbackSanitize(svg, FORBIDDEN_SVG_TAGS, true);
  try {
    return purifier.sanitize(svg, SVG_CONFIG) as unknown as string;
  } catch {
    return fallbackSanitize(svg, FORBIDDEN_SVG_TAGS, true);
  }
}

/* ------------------------------------------------------------------ *
 * KaTeX
 * ------------------------------------------------------------------ */

/** Tags KaTeX emits for `output: 'html'` and `output: 'mathml'`. */
const KATEX_TAGS = [
  'span',
  'svg',
  'path',
  'g',
  'line',
  'rect',
  'circle',
  'use',
  'defs',
  'math',
  'semantics',
  'annotation',
  'annotation-xml',
  'mrow',
  'mi',
  'mn',
  'mo',
  'mtext',
  'mspace',
  'ms',
  'mfrac',
  'msqrt',
  'mroot',
  'mstyle',
  'merror',
  'mpadded',
  'mphantom',
  'menclose',
  'mfenced',
  'mtable',
  'mtr',
  'mtd',
  'mlabeledtr',
  'munder',
  'mover',
  'munderover',
  'msub',
  'msup',
  'msubsup',
  'mmultiscripts',
  'mprescripts',
  'none',
  'mline',
  'msup',
] as const;

/** Attributes KaTeX emits: classes, geometry styles, path data, MathML hooks. */
const KATEX_ATTRS = [
  'class',
  'style',
  'aria-hidden',
  'role',
  'd',
  'viewBox',
  'preserveAspectRatio',
  'xmlns',
  'width',
  'height',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'transform',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'encoding',
  'mathvariant',
  'displaystyle',
  'scriptlevel',
  'linethickness',
  'stretchy',
  'symmetric',
  'fence',
  'separator',
  'columnalign',
  'rowspacing',
  'columnspacing',
  'accent',
  'accentunder',
  'largeop',
  'movablelimits',
  'lspace',
  'rspace',
  'notation',
  'form',
  'display',
  'dir',
  'alttext',
  'minsize',
  'maxsize',
] as const;

const KATEX_CONFIG: Config = {
  ALLOWED_TAGS: [...KATEX_TAGS],
  ALLOWED_ATTR: [...KATEX_ATTRS],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  KEEP_CONTENT: true,
};

/**
 * Validate KaTeX output before it is injected.
 *
 * KaTeX output is generated locally (never from document HTML), so this is
 * defense in depth: it pins the result to the exact element/attribute surface
 * KaTeX needs and strips inline styles that could reach the network.
 */
export function sanitizeKatex(html: string): string {
  if (typeof html !== 'string' || html.length === 0) return '';
  const purifier = getPurifier();
  if (!purifier) return fallbackSanitize(html, FORBIDDEN_TAGS, true);
  try {
    const clean = purifier.sanitize(html, KATEX_CONFIG) as unknown as string;
    return clean;
  } catch {
    return fallbackSanitize(html, FORBIDDEN_TAGS, true);
  }
}

export type MathOutput = 'html' | 'mathml' | 'off';

function renderTex(tex: string, displayMode: boolean, output: Exclude<MathOutput, 'off'>): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      output,
      // `trust: false` is the default; stated explicitly because it is what
      // keeps `\href{javascript:...}` and `\includegraphics` inert.
      trust: false,
      strict: 'ignore',
      errorColor: '#ff4258',
      macros: { '\\RR': '\\mathbb{R}' },
    });
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 * math extraction
 * ------------------------------------------------------------------ */

interface MathSlot {
  token: string;
  tex: string;
  display: boolean;
}

interface ProtectResult {
  text: string;
  slots: MathSlot[];
}

const TOKEN_BASE = 'dnxmath';
const TOKEN_SUFFIX = 'zq';

function makeToken(index: number, base: string): string {
  return `${base}${index}${TOKEN_SUFFIX}`;
}

function isFenceStart(md: string, index: number): { marker: string; length: number } | null {
  const atLineStart = index === 0 || md[index - 1] === '\n';
  if (!atLineStart) return null;
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(md.slice(index, index + 8));
  if (!match) return null;
  return { marker: match[1][0], length: match[1].length };
}

/** Index just past the closing fence, or the end of the document. */
function skipFencedBlock(md: string, from: number, fence: { marker: string; length: number }): number {
  let index = from;
  while (index < md.length) {
    const lineEnd = md.indexOf('\n', index);
    const stop = lineEnd === -1 ? md.length : lineEnd;
    const line = md.slice(index, stop);
    const close = new RegExp(`^ {0,3}\\${fence.marker}{${fence.length},}\\s*$`).test(line);
    if (close) return lineEnd === -1 ? md.length : lineEnd + 1;
    index = lineEnd === -1 ? md.length : lineEnd + 1;
  }
  return md.length;
}

/** Index just past a closing backtick run of the same length, or -1. */
function skipInlineCode(md: string, from: number, runLength: number): number {
  let index = from;
  while (index < md.length) {
    const next = md.indexOf('`', index);
    if (next === -1) return -1;
    let end = next;
    while (end < md.length && md[end] === '`') end += 1;
    if (end - next === runLength) return end;
    index = end;
  }
  return -1;
}

/** Find the closing `$$`, or -1 when the display block is unterminated. */
function findDisplayClose(md: string, from: number): number {
  return md.indexOf('$$', from);
}

/**
 * Find a closing `$` for inline math. Rejects the currency-shaped cases:
 * an empty body, leading/trailing space, a newline in the body, an escaped
 * closer, and a closer immediately followed by a digit (`$380k and $450k`).
 */
function findInlineClose(md: string, from: number): number {
  let index = from;
  const limit = Math.min(md.length, from + 1200);
  while (index < limit) {
    const ch = md[index];
    if (ch === '\n') {
      // Inline math never spans a paragraph break; one soft line break is fine.
      if (md[index + 1] === '\n') return -1;
      index += 1;
      continue;
    }
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '$') {
      const body = md.slice(from, index);
      if (body.length === 0) return -1;
      if (body !== body.trim()) return -1;
      const after = md[index + 1];
      if (after !== undefined && /[0-9]/.test(after)) return -1;
      return index;
    }
    index += 1;
  }
  return -1;
}

/**
 * Lift math out of Markdown while leaving fenced code and inline code alone.
 * Returns the Markdown with inert tokens plus the slots to render later.
 */
export function protectMath(md: string): ProtectResult {
  const slots: MathSlot[] = [];
  const base = md.includes(TOKEN_BASE) ? `${TOKEN_BASE}x` : TOKEN_BASE;
  let out = '';
  let index = 0;

  const pushSlot = (tex: string, display: boolean): string => {
    const token = makeToken(slots.length, base);
    slots.push({ token, tex, display });
    return token;
  };

  while (index < md.length) {
    const ch = md[index];

    if (ch === '`') {
      const fence = isFenceStart(md, index);
      if (fence) {
        const end = skipFencedBlock(md, index, fence);
        out += md.slice(index, end);
        index = end;
        continue;
      }
      let run = index;
      while (run < md.length && md[run] === '`') run += 1;
      const runLength = run - index;
      const close = skipInlineCode(md, run, runLength);
      if (close === -1) {
        out += md.slice(index, run);
        index = run;
        continue;
      }
      out += md.slice(index, close);
      index = close;
      continue;
    }

    if (ch === '~' && isFenceStart(md, index)) {
      const fence = isFenceStart(md, index);
      if (fence) {
        const end = skipFencedBlock(md, index, fence);
        out += md.slice(index, end);
        index = end;
        continue;
      }
    }

    if (ch === '\\' && md[index + 1] === '$') {
      out += '\\$';
      index += 2;
      continue;
    }

    if (ch === '$' && md[index + 1] === '$') {
      const close = findDisplayClose(md, index + 2);
      if (close === -1) {
        out += '$$';
        index += 2;
        continue;
      }
      const tex = md.slice(index + 2, close).trim();
      if (tex.length === 0) {
        out += md.slice(index, close + 2);
        index = close + 2;
        continue;
      }
      out += `\n\n${pushSlot(tex, true)}\n\n`;
      index = close + 2;
      continue;
    }

    if (ch === '$') {
      const next = md[index + 1];
      // An opener must be followed by content, not by whitespace or another `$`.
      // `\$` is consumed by the escape branch above, so a backslash here is a
      // legitimate TeX command (`$\alpha$`).
      const openable = next !== undefined && next !== '$' && !/\s/.test(next);
      if (!openable) {
        out += ch;
        index += 1;
        continue;
      }
      const close = findInlineClose(md, index + 1);
      if (close === -1) {
        out += ch;
        index += 1;
        continue;
      }
      const tex = md.slice(index + 1, close);
      out += pushSlot(tex, false);
      index = close + 1;
      continue;
    }

    out += ch;
    index += 1;
  }

  return { text: out, slots };
}

function slotMarkup(slot: MathSlot, math: Exclude<MathOutput, 'off'>): string {
  const rendered = renderTex(slot.tex, slot.display, math);
  if (!rendered) return `<code>${escapeHtml(slot.display ? `$$${slot.tex}$$` : `$${slot.tex}$`)}</code>`;
  const clean = sanitizeKatex(rendered);
  if (!clean) return `<code>${escapeHtml(slot.display ? `$$${slot.tex}$$` : `$${slot.tex}$`)}</code>`;
  return slot.display
    ? `<div class="dn-math-display">${clean}</div>`
    : `<span class="dn-math-inline">${clean}</span>`;
}

/** Replace math tokens in already-sanitized HTML with rendered KaTeX markup. */
function injectMath(html: string, slots: MathSlot[], math: Exclude<MathOutput, 'off'>): string {
  if (slots.length === 0) return html;
  let out = html;
  // Display math owns its paragraph: marked wrapped the token in <p>..</p>.
  for (const slot of slots) {
    if (!slot.display) continue;
    const markup = slotMarkup(slot, math);
    const paragraph = new RegExp(`<p>\\s*${slot.token}\\s*</p>`, 'g');
    out = out.replace(paragraph, markup);
    out = out.split(slot.token).join(markup);
  }
  for (const slot of slots) {
    if (slot.display) continue;
    if (!out.includes(slot.token)) continue;
    out = out.split(slot.token).join(slotMarkup(slot, math));
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * markdown
 * ------------------------------------------------------------------ */

let markedConfigured = false;

function configureMarked(): void {
  if (markedConfigured) return;
  marked.setOptions({
    gfm: true,
    breaks: false,
    async: false,
  });
  markedConfigured = true;
}

export interface RenderMarkdownOptions {
  /**
   * How to emit math. `html` (default) is KaTeX's HTML output and needs
   * `katex/dist/katex.min.css`. `mathml` is CSS-free and is what the standalone
   * offline report uses. `off` leaves `$...$` as literal text.
   */
  math?: MathOutput;
}

/**
 * Markdown -> sanitized HTML. Used for markdown cells and `text/markdown`
 * output, so the result is always safe to inject.
 */
export function renderMarkdown(md: string, options: RenderMarkdownOptions = {}): string {
  if (typeof md !== 'string' || md.trim() === '') return '';
  const math: MathOutput = options.math ?? 'html';

  if (math === 'off') {
    configureMarked();
    try {
      return sanitizeHtml(marked.parse(md, { async: false }) as string);
    } catch {
      return sanitizeHtml(`<p>${escapeHtml(md)}</p>`);
    }
  }

  const { text, slots } = protectMath(md);
  configureMarked();
  let html: string;
  try {
    html = marked.parse(text, { async: false }) as string;
  } catch {
    return sanitizeHtml(`<p>${escapeHtml(md)}</p>`);
  }
  return injectMath(sanitizeHtml(html), slots, math);
}

/**
 * Sanitize HTML that already contains rendered KaTeX (e.g. a cached Markdown
 * render or a re-hydrated report). Keeps the KaTeX element surface intact.
 */
export function sanitizeMarkdown(html: string): string {
  if (typeof html !== 'string' || html.length === 0) return '';
  return sanitizeHtml(html);
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
