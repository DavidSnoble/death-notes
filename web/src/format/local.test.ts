import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBlankNotebook, hashNotebookSource } from './dnb';
import {
  LOCAL_KEYS,
  SESSION_KEY,
  curatedId,
  deleteStoredNotebook,
  getOriginalHash,
  getSessionId,
  isCuratedId,
  isEditedLocally,
  isStorageAvailable,
  listLocalNotebooks,
  loadStoredNotebook,
  newLocalId,
  notebookStorageKey,
  pruneIndex,
  readUiState,
  resetSessionId,
  resetToOriginal,
  saveStoredNotebook,
  setOriginalHash,
  slugFromId,
  writeUiState,
} from './local';

/** Minimal in-memory Storage; `failOn` simulates a quota error. */
class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failOn: ((key: string) => boolean) | null = null;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.failOn?.(key)) {
      const error = new Error('The quota has been exceeded.');
      error.name = 'QuotaExceededError';
      throw error;
    }
    this.map.set(key, value);
  }
}

const globals = globalThis as { localStorage?: Storage; sessionStorage?: Storage };
const saved = { local: globals.localStorage, session: globals.sessionStorage };

let local: MemoryStorage;
let session: MemoryStorage;

beforeEach(() => {
  local = new MemoryStorage();
  session = new MemoryStorage();
  globals.localStorage = local;
  globals.sessionStorage = session;
});

afterEach(() => {
  globals.localStorage = saved.local;
  globals.sessionStorage = saved.session;
});

describe('ids and keys', () => {
  it('uses the documented id and key shapes', () => {
    expect(curatedId('hello-blood')).toBe('curated:hello-blood');
    expect(isCuratedId('curated:hello-blood')).toBe(true);
    expect(isCuratedId('local:x')).toBe(false);
    expect(slugFromId('curated:hello-blood')).toBe('hello-blood');
    expect(slugFromId('local:abc')).toBe('abc');
    expect(notebookStorageKey('curated:x')).toBe('dn.v1.nb.curated:x');
    expect(LOCAL_KEYS.index).toBe('dn.v1.index');
    expect(LOCAL_KEYS.ui).toBe('dn.v1.ui');
  });

  it('generates UUID-shaped local ids even without crypto.randomUUID', () => {
    const original = globalThis.crypto;
    // Simulate a non-secure context: randomUUID is absent.
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: original.getRandomValues.bind(original) },
      configurable: true,
    });
    try {
      const ids = Array.from({ length: 25 }, () => newLocalId());
      for (const id of ids) {
        expect(id).toMatch(/^local:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      }
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });

  it('reports storage availability', () => {
    expect(isStorageAvailable()).toBe(true);
    globals.localStorage = undefined;
    expect(isStorageAvailable()).toBe(false);
  });
});

describe('notebook documents', () => {
  it('round-trips a session-mode notebook with outputs', () => {
    const doc = createBlankNotebook('0.0.26');
    doc.metadata.title = 'Probe';
    doc.cells[1].source = 'let x = 1\n';
    doc.cells[1].outputs = [{ outputType: 'stream', data: { 'text/plain': 'hi\n' } }];
    doc.cells[1].executionCount = 1;
    doc.cells[1].status = 'ok';

    const result = saveStoredNotebook(curatedId('probe'), doc);
    expect(result.ok).toBe(true);

    const loaded = loadStoredNotebook(curatedId('probe'));
    expect(loaded?.metadata.title).toBe('Probe');
    expect(loaded?.cells[1].outputs).toHaveLength(1);
    expect(loaded?.cells[1].executionCount).toBe(1);

    // The index key holds the document, not the bare id.
    expect(local.getItem('dn.v1.nb.curated:probe')).not.toBeNull();
    expect(local.getItem('dn.v1.nb.curated:probe')).toContain('"outputs"');
  });

  it('accepts either a storage key or a bare id', () => {
    const doc = createBlankNotebook();
    saveStoredNotebook('local:abc', doc);
    expect(loadStoredNotebook('dn.v1.nb.local:abc')).not.toBeNull();
    expect(loadStoredNotebook('local:abc')).not.toBeNull();
    deleteStoredNotebook('dn.v1.nb.local:abc');
    expect(loadStoredNotebook('local:abc')).toBeNull();
  });

  it('ignores corrupt or future-schema documents instead of throwing', () => {
    local.setItem('dn.v1.nb.bad', '{not json');
    expect(loadStoredNotebook('bad')).toBeNull();
    local.setItem('dn.v1.nb.future', JSON.stringify({ schemaVersion: 9, kind: 'deathnote', cells: [] }));
    expect(loadStoredNotebook('future')).toBeNull();
  });

  it('reports a quota failure with an actionable message', () => {
    local.failOn = (key) => key.startsWith('dn.v1.nb.');
    const result = saveStoredNotebook('local:q', createBlankNotebook());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('quota');
      expect(result.message).toMatch(/export \.dnb\.json/i);
    }
  });

  it('reports unavailable storage rather than pretending to save', () => {
    globals.localStorage = undefined;
    const result = saveStoredNotebook('local:q', createBlankNotebook());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('unavailable');
  });
});

describe('index', () => {
  it('lists notebooks newest-first and keeps curated/local kinds', () => {
    const a = createBlankNotebook();
    a.metadata.title = 'Older';
    a.metadata.updatedAt = '2026-12-01T00:00:00Z';
    const b = createBlankNotebook();
    b.metadata.title = 'Newer';
    b.metadata.updatedAt = '2026-12-29T00:00:00Z';

    saveStoredNotebook(curatedId('older'), a);
    saveStoredNotebook('local:newer', b);

    const entries = listLocalNotebooks();
    expect(entries.map((e) => e.title)).toEqual(['Newer', 'Older']);
    expect(entries.find((e) => e.id === curatedId('older'))?.kind).toBe('curated');
    expect(entries.find((e) => e.id === 'local:newer')?.kind).toBe('local');
  });

  it('updates an existing entry instead of duplicating it', () => {
    const doc = createBlankNotebook();
    saveStoredNotebook('local:same', doc);
    saveStoredNotebook('local:same', { ...doc, metadata: { ...doc.metadata, title: 'Renamed' } });
    const entries = listLocalNotebooks();
    expect(entries).toHaveLength(1);
    expect(entries[0].title).toBe('Renamed');
  });

  it('prunes index rows whose document vanished', () => {
    saveStoredNotebook('local:ghost', createBlankNotebook());
    local.removeItem(notebookStorageKey('local:ghost'));
    expect(pruneIndex()).toHaveLength(0);
    expect(listLocalNotebooks()).toHaveLength(0);
  });
});

describe('curated originals', () => {
  it('detects local edits against the stored original hash', () => {
    const doc = createBlankNotebook();
    setOriginalHash('probe', 'abc123');
    expect(getOriginalHash('probe')).toBe('abc123');
    expect(isEditedLocally('probe', doc)).toBe(true);

    setOriginalHash('probe', hashNotebookSource(doc));
    expect(isEditedLocally('probe', doc)).toBe(false);
  });

  it('resetToOriginal drops the local copy but keeps the original hash', () => {
    const doc = createBlankNotebook();
    saveStoredNotebook(curatedId('probe'), doc);
    setOriginalHash('probe', 'hash');
    resetToOriginal('probe');
    expect(loadStoredNotebook(curatedId('probe'))).toBeNull();
    expect(getOriginalHash('probe')).toBe('hash');
  });
});

describe('session identity and ui state', () => {
  it('keeps the session id stable and rotates it on reset', () => {
    const first = getSessionId();
    expect(first.startsWith('s_')).toBe(true);
    expect(getSessionId()).toBe(first);

    const second = resetSessionId();
    expect(second).not.toBe(first);
    expect(getSessionId()).toBe(second);
    // sessionStorage, never localStorage
    expect(local.getItem(SESSION_KEY)).toBeNull();
    expect(session.getItem(SESSION_KEY)).toBe(second);
  });

  it('patches ui state without clobbering other fields', () => {
    expect(readUiState()).toEqual({ lastOpenId: null, sidebarOpen: false, mdPreviewByCell: {} });
    writeUiState({ lastOpenId: 'curated:x', sidebarOpen: true, mdPreviewByCell: { c_a: false } });
    writeUiState({ sidebarOpen: false });
    const ui = readUiState();
    expect(ui.lastOpenId).toBe('curated:x');
    expect(ui.sidebarOpen).toBe(false);
    expect(ui.mdPreviewByCell).toEqual({ c_a: false });
  });

  it('survives corrupt ui state', () => {
    local.setItem(LOCAL_KEYS.ui, '{{bad');
    expect(readUiState()).toEqual({ lastOpenId: null, sidebarOpen: false, mdPreviewByCell: {} });
  });
});
