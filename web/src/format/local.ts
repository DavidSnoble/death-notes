/**
 * Browser persistence.
 *
 * Curated notebooks are read-only assets served by the kernel. Everything the
 * user writes lives in localStorage under a small, versioned key space:
 *
 *   dn.v1.index        -> { notebooks: LocalNotebookEntry[] }
 *   dn.v1.nb.<id>      -> session-mode notebook JSON
 *   dn.v1.orig.<slug>  -> source hash of the curated original last fetched
 *   dn.v1.ui           -> { lastOpenId, sidebarOpen, mdPreviewByCell }
 *
 * `<id>` is `curated:<slug>` for an opened example and `local:<uuid>` for
 * blanks, imports, forks and share-link opens. Every write is wrapped so a
 * quota failure surfaces as a banner instead of losing the editor.
 */

import type { NotebookDoc } from '../types';
import { hashNotebookSource, parseNotebook, serializeNotebook } from './dnb';

export const LOCAL_KEYS = {
  index: 'dn.v1.index',
  ui: 'dn.v1.ui',
} as const;

export const NOTEBOOK_KEY_PREFIX = 'dn.v1.nb.';
export const ORIGINAL_KEY_PREFIX = 'dn.v1.orig.';
export const SESSION_KEY = 'dn.v1.session';

export type NotebookKind = 'curated' | 'local';

export interface LocalNotebookEntry {
  id: string;
  slug: string;
  title: string;
  updatedAt: string;
  kind: NotebookKind;
}

export type SaveFailureReason = 'quota' | 'unavailable' | 'error';
export type SaveResult = { ok: true } | { ok: false; reason: SaveFailureReason; message: string };

export interface UiState {
  lastOpenId: string | null;
  sidebarOpen: boolean;
  mdPreviewByCell: Record<string, boolean>;
}

const DEFAULT_UI_STATE: UiState = {
  lastOpenId: null,
  sidebarOpen: false,
  mdPreviewByCell: {},
};

export function curatedId(slug: string): string {
  return `curated:${slug}`;
}

export function isCuratedId(id: string): boolean {
  return id.startsWith('curated:');
}

export function slugFromId(id: string): string {
  return isCuratedId(id) ? id.slice('curated:'.length) : id.startsWith('local:') ? id.slice('local:'.length) : id;
}

/**
 * UUID v4. `crypto.randomUUID` only exists in a secure context, so fall back to
 * `crypto.getRandomValues` (available on plain http) and finally Math.random.
 * The shape is always the same, which keeps ids interchangeable across origins.
 */
function uuidV4(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex: string[] = [];
  for (let i = 0; i < bytes.length; i += 1) hex.push(bytes[i].toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex
    .slice(8, 10)
    .join('')}-${hex.slice(10, 16).join('')}`;
}

export function newLocalId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  const uuid =
    cryptoObj && typeof cryptoObj.randomUUID === 'function' ? cryptoObj.randomUUID() : uuidV4();
  return `local:${uuid}`;
}

export function notebookStorageKey(id: string): string {
  return `${NOTEBOOK_KEY_PREFIX}${id}`;
}

function originalStorageKey(slug: string): string {
  return `${ORIGINAL_KEY_PREFIX}${slug}`;
}

/** Accept either a full storage key (`dn.v1.nb.<id>`) or a bare notebook id. */
function toStorageKey(keyOrId: string): string {
  return keyOrId.startsWith(NOTEBOOK_KEY_PREFIX) ? keyOrId : notebookStorageKey(keyOrId);
}

function storage(): Storage | null {
  try {
    const candidate = globalThis.localStorage as Storage | undefined;
    if (!candidate) return null;
    const probe = '__dn_probe__';
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

export function isStorageAvailable(): boolean {
  return storage() !== null;
}

function isQuotaError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const name = error.name;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(error.message)
  );
}

function describeFailure(error: unknown): SaveResult {
  if (isQuotaError(error)) {
    return {
      ok: false,
      reason: 'quota',
      message: 'Local save failed — the browser storage quota is full. Export .dnb.json now.',
    };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return { ok: false, reason: 'error', message: `Local save failed: ${detail}` };
}

/* ------------------------------------------------------------------ *
 * notebook documents
 * ------------------------------------------------------------------ */

export function loadStoredNotebook(key: string): NotebookDoc | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(toStorageKey(key));
    if (!raw) return null;
    return parseNotebook(raw);
  } catch {
    return null;
  }
}

export function saveStoredNotebook(key: string, doc: NotebookDoc): SaveResult {
  const store = storage();
  if (!store) {
    return { ok: false, reason: 'unavailable', message: 'Local save unavailable — this browser blocks storage.' };
  }
  const id = key.startsWith(NOTEBOOK_KEY_PREFIX) ? key.slice(NOTEBOOK_KEY_PREFIX.length) : key;
  try {
    store.setItem(toStorageKey(id), serializeNotebook(doc, 'session'));
  } catch (error) {
    return describeFailure(error);
  }
  const indexResult = upsertIndexEntry(id, doc);
  if (!indexResult.ok) return indexResult;
  return { ok: true };
}

export function deleteStoredNotebook(key: string): void {
  const store = storage();
  if (!store) return;
  const id = key.startsWith(NOTEBOOK_KEY_PREFIX) ? key.slice(NOTEBOOK_KEY_PREFIX.length) : key;
  try {
    store.removeItem(toStorageKey(id));
  } catch {
    /* nothing useful to do */
  }
  removeIndexEntry(id);
}

/* ------------------------------------------------------------------ *
 * index
 * ------------------------------------------------------------------ */

interface IndexFile {
  notebooks: LocalNotebookEntry[];
}

function readIndex(store: Storage): IndexFile {
  try {
    const raw = store.getItem(LOCAL_KEYS.index);
    if (!raw) return { notebooks: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { notebooks: [] };
    const notebooks = (parsed as { notebooks?: unknown }).notebooks;
    if (!Array.isArray(notebooks)) return { notebooks: [] };
    const entries: LocalNotebookEntry[] = [];
    for (const entry of notebooks) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.id !== 'string' || typeof record.slug !== 'string') continue;
      entries.push({
        id: record.id,
        slug: record.slug,
        title: typeof record.title === 'string' ? record.title : 'Untitled',
        updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
        kind: record.kind === 'curated' ? 'curated' : 'local',
      });
    }
    return { notebooks: entries };
  } catch {
    return { notebooks: [] };
  }
}

function writeIndex(store: Storage, index: IndexFile): SaveResult {
  try {
    store.setItem(LOCAL_KEYS.index, JSON.stringify(index));
    return { ok: true };
  } catch (error) {
    return describeFailure(error);
  }
}

function upsertIndexEntry(id: string, doc: NotebookDoc): SaveResult {
  const store = storage();
  if (!store) return { ok: false, reason: 'unavailable', message: 'Local save unavailable.' };
  const index = readIndex(store);
  const entry: LocalNotebookEntry = {
    id,
    slug: doc.metadata.slug,
    title: doc.metadata.title,
    updatedAt: doc.metadata.updatedAt ?? new Date().toISOString(),
    kind: isCuratedId(id) ? 'curated' : 'local',
  };
  const at = index.notebooks.findIndex((item) => item.id === id);
  if (at >= 0) index.notebooks[at] = entry;
  else index.notebooks.push(entry);
  return writeIndex(store, index);
}

function removeIndexEntry(id: string): void {
  const store = storage();
  if (!store) return;
  const index = readIndex(store);
  const next = index.notebooks.filter((item) => item.id !== id);
  if (next.length !== index.notebooks.length) writeIndex(store, { notebooks: next });
}

/** Every notebook the browser knows about, most recently updated first. */
export function listLocalNotebooks(): LocalNotebookEntry[] {
  const store = storage();
  if (!store) return [];
  const { notebooks } = readIndex(store);
  return [...notebooks].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** Drop index rows whose document vanished (cleared storage, quota eviction). */
export function pruneIndex(): LocalNotebookEntry[] {
  const store = storage();
  if (!store) return [];
  const { notebooks } = readIndex(store);
  const alive = notebooks.filter((entry) => store.getItem(notebookStorageKey(entry.id)) !== null);
  if (alive.length !== notebooks.length) writeIndex(store, { notebooks: alive });
  return alive;
}

/* ------------------------------------------------------------------ *
 * curated originals
 * ------------------------------------------------------------------ */

export function getOriginalHash(slug: string): string | null {
  const store = storage();
  if (!store) return null;
  try {
    return store.getItem(originalStorageKey(slug));
  } catch {
    return null;
  }
}

export function setOriginalHash(slug: string, hash: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(originalStorageKey(slug), hash);
  } catch {
    /* a missing original hash only means "assume edited" */
  }
}

export function clearOriginalHash(slug: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(originalStorageKey(slug));
  } catch {
    /* ignore */
  }
}

/**
 * True when a curated notebook has a local copy whose source hash differs from
 * the original we last fetched — the "Edited locally" chip.
 */
export function isEditedLocally(slug: string, doc: NotebookDoc): boolean {
  const original = getOriginalHash(slug);
  if (!original) return false;
  return original !== hashNotebookSource(doc);
}

/** Reset to original: forget the local copy, keep the original hash. */
export function resetToOriginal(slug: string): void {
  deleteStoredNotebook(curatedId(slug));
}

/* ------------------------------------------------------------------ *
 * session identity (sessionStorage — a refresh keeps it, a new tab does not)
 * ------------------------------------------------------------------ */

function sessionStorageSafe(): Storage | null {
  try {
    return (globalThis.sessionStorage as Storage | undefined) ?? null;
  } catch {
    return null;
  }
}

function newSessionId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  const uuid =
    cryptoObj && typeof cryptoObj.randomUUID === 'function' ? cryptoObj.randomUUID() : uuidV4();
  return `s_${uuid}`;
}

export function getSessionId(): string {
  const store = sessionStorageSafe();
  if (!store) return newSessionId();
  try {
    const existing = store.getItem(SESSION_KEY);
    if (existing && existing.startsWith('s_')) return existing;
    const created = newSessionId();
    store.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return newSessionId();
  }
}

/** Replace the stored session id (Restart & Clear Outputs). */
export function resetSessionId(): string {
  const created = newSessionId();
  const store = sessionStorageSafe();
  if (!store) return created;
  try {
    store.setItem(SESSION_KEY, created);
  } catch {
    /* fall through with the in-memory id */
  }
  return created;
}

/* ------------------------------------------------------------------ *
 * UI state
 * ------------------------------------------------------------------ */

function normalizeUiState(raw: unknown): UiState {
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_UI_STATE };
  const record = raw as Record<string, unknown>;
  const mdPreview: Record<string, boolean> = {};
  if (typeof record.mdPreviewByCell === 'object' && record.mdPreviewByCell !== null) {
    for (const [key, value] of Object.entries(record.mdPreviewByCell as Record<string, unknown>)) {
      if (typeof value === 'boolean') mdPreview[key] = value;
    }
  }
  return {
    lastOpenId: typeof record.lastOpenId === 'string' ? record.lastOpenId : null,
    sidebarOpen: record.sidebarOpen === true,
    mdPreviewByCell: mdPreview,
  };
}

export function readUiState(): UiState {
  const store = storage();
  if (!store) return { ...DEFAULT_UI_STATE };
  try {
    const raw = store.getItem(LOCAL_KEYS.ui);
    if (!raw) return { ...DEFAULT_UI_STATE };
    return normalizeUiState(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_UI_STATE };
  }
}

export function writeUiState(patch: Partial<UiState>): void {
  const store = storage();
  if (!store) return;
  const next = { ...readUiState(), ...patch };
  try {
    store.setItem(LOCAL_KEYS.ui, JSON.stringify(next));
  } catch {
    /* UI state is disposable */
  }
}
