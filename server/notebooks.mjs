import { readdir, readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FEATURED = ['house-prices', 'csv-explorer', 'services', 'monte-carlo-pi', 'tour'];

export function notebooksDir() {
  return resolve(process.env.NOTEBOOKS_DIR || './notebooks');
}

export function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug);
}

function summaryFromDoc(doc, slug) {
  const meta = doc?.metadata || {};
  return {
    slug: meta.slug || slug,
    title: meta.title || slug,
    description: meta.description || '',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    bloodVersion: meta.bloodVersion || '0.0.26',
    cellCount: Array.isArray(doc?.cells) ? doc.cells.length : 0,
  };
}

function featuredRank(slug) {
  const i = FEATURED.indexOf(slug);
  return i === -1 ? FEATURED.length : i;
}

export async function listNotebooks(dir = notebooksDir()) {
  let names = [];
  try {
    names = await readdir(dir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
  const notebooks = [];
  for (const name of names) {
    if (!name.endsWith('.dnb.json')) continue;
    const slug = name.slice(0, -'.dnb.json'.length);
    if (!isValidSlug(slug)) continue;
    try {
      const raw = await readFile(join(dir, name), 'utf8');
      const doc = JSON.parse(raw);
      notebooks.push(summaryFromDoc(doc, slug));
    } catch {
      // skip unreadable catalog entries
    }
  }
  notebooks.sort((a, b) => {
    const ra = featuredRank(a.slug);
    const rb = featuredRank(b.slug);
    if (ra !== rb) return ra - rb;
    return a.slug.localeCompare(b.slug);
  });
  return notebooks;
}

export async function loadNotebook(slug, dir = notebooksDir()) {
  if (!isValidSlug(slug)) {
    const err = new Error('invalid slug');
    err.status = 400;
    err.code = 'invalid_slug';
    throw err;
  }
  const path = join(dir, `${slug}.dnb.json`);
  const resolved = resolve(path);
  const root = resolve(dir);
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    const err = new Error('invalid slug');
    err.status = 400;
    err.code = 'invalid_slug';
    throw err;
  }
  try {
    const raw = await readFile(resolved, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) {
      const err = new Error('not found');
      err.status = 404;
      err.code = 'not_found';
      throw err;
    }
    throw e;
  }
}
