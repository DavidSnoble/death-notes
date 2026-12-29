/**
 * Output sanitization.
 *
 * Every byte of `text/html`, `image/svg+xml` and `text/markdown` coming out of a
 * notebook is untrusted: the kernel runs arbitrary user code. DOMPurify does the
 * real work in the browser; when there is no DOM (unit tests, SSR) we fall back
 * to a conservative tokenizer that keeps text and drops anything dangerous, so a
 * missing DOM can never turn into an XSS hole.
 */

import DOMPurify from 'dompurify';
import type { Config } from 'dompurify';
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
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-opacity',
  'transform',
  'viewBox',
  'viewbox',
  'points',
  'x1',
  'y1',
  'x2',
  'y2',
  'dx',
  'dy',
  'text-anchor',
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
      if (lower === 'href' || lower === 'src' || lower === 'xlink:href') {
        if (UNSAFE_SCHEME.test(attrValue)) continue;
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

/**
 * Markdown -> sanitized HTML. Used for markdown cells and `text/markdown`
 * output, so the result is always safe to inject.
 */
export function renderMarkdown(md: string): string {
  if (typeof md !== 'string' || md.trim() === '') return '';
  configureMarked();
  let html: string;
  try {
    html = marked.parse(md, { async: false }) as string;
  } catch {
    return sanitizeHtml(`<p>${escapeHtml(md)}</p>`);
  }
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
