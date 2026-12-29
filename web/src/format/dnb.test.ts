import { describe, expect, it } from 'vitest';
import type { NotebookDoc } from '../types';
import {
  CELL_ID_PATTERN,
  NotebookFormatError,
  SLUG_PATTERN,
  createBlankNotebook,
  createCellId,
  exportToBlood,
  hashNotebookSource,
  isCellId,
  parseNotebook,
  serializeNotebook,
  slugifyTitle,
} from './dnb';
import { SHARE_MAX_LENGTH, buildShareUrl, decodeShareHash, encodeShareHash } from './share';

const MINIMAL = {
  schemaVersion: 1,
  kind: 'deathnote',
  metadata: {
    title: 'Hello Blood',
    slug: 'hello-blood',
    description: 'Write a line to stdout.',
    author: 'Death Notes',
    tags: ['intro'],
    bloodVersion: '0.0.26',
    createdAt: '2026-12-29T21:00:00Z',
  },
  cells: [
    {
      id: 'c_hello001',
      type: 'markdown',
      source: '# Hello Blood\n\nRun the next cell with **Shift+Enter**.',
    },
    {
      id: 'c_hello002',
      type: 'code',
      source: 'std.sys.Stdio.write_out("hello from blood\\n")?\n',
    },
  ],
};

describe('parseNotebook', () => {
  it('parses the minimal notebook', () => {
    const doc = parseNotebook(MINIMAL);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.kind).toBe('deathnote');
    expect(doc.metadata.slug).toBe('hello-blood');
    expect(doc.metadata.tags).toEqual(['intro']);
    expect(doc.cells).toHaveLength(2);
    expect(doc.cells[1].type).toBe('code');
    expect(doc.cells[1].source).toContain('hello from blood');
  });

  it('round-trips .dnb.json byte-stably in source mode', () => {
    const doc = parseNotebook(JSON.stringify(MINIMAL));
    const first = serializeNotebook(doc, 'source');
    const second = serializeNotebook(parseNotebook(first), 'source');
    expect(second).toBe(first);
    expect(first.endsWith('\n')).toBe(true);
    expect(first).not.toContain('\r');
    // 2-space indent
    expect(first).toContain('\n  "schemaVersion": 1,');
    // No runtime fields in source mode
    expect(first).not.toContain('"outputs"');
    expect(first).not.toContain('"executionCount"');
    expect(first).not.toContain('"status"');
  });

  it('accepts source as a string[] and rewrites it as a string (Jupyter import)', () => {
    const jupyterish = {
      ...MINIMAL,
      cells: [
        { id: 'c_aaa11111', type: 'code', source: ['let x = 1\n', 'x\n'] },
        { id: 'c_bbb22222', type: 'code', source: ['line one', 'line two'] },
      ],
    };
    const doc = parseNotebook(jupyterish);
    expect(doc.cells[0].source).toBe('let x = 1\nx\n');
    // No trailing newlines in the array -> join with \n instead of concatenating.
    expect(doc.cells[1].source).toBe('line one\nline two');
    const serialized = serializeNotebook(doc, 'source');
    expect(serialized).toContain('"source": "let x = 1\\nx\\n"');
  });

  it('assigns stable ids when cells have none, and unique ids when duplicated', () => {
    const doc = parseNotebook({
      ...MINIMAL,
      cells: [
        { type: 'markdown', source: '# one' },
        { type: 'code', source: 'let a = 1' },
        { id: 'c_dupe0001', type: 'code', source: 'dup' },
        { id: 'c_dupe0001', type: 'code', source: 'dup again' },
      ],
    });
    for (const cell of doc.cells) expect(CELL_ID_PATTERN.test(cell.id)).toBe(true);
    const ids = doc.cells.map((cell) => cell.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Deterministic across parses of identical bytes.
    const again = parseNotebook({
      ...MINIMAL,
      cells: [
        { type: 'markdown', source: '# one' },
        { type: 'code', source: 'let a = 1' },
      ],
    });
    expect(again.cells[0].id).toBe(doc.cells[0].id);
    expect(again.cells[1].id).toBe(doc.cells[1].id);
  });

  it('rejects schemaVersion 2 with a clear message', () => {
    expect(() => parseNotebook({ ...MINIMAL, schemaVersion: 2 })).toThrow(NotebookFormatError);
    try {
      parseNotebook({ ...MINIMAL, schemaVersion: 2 });
    } catch (error) {
      const formatError = error as NotebookFormatError;
      expect(formatError.reason).toBe('unsupported_schema');
      expect(formatError.message).toContain('schemaVersion 2');
    }
  });

  it('rejects a non-notebook JSON document', () => {
    expect(() => parseNotebook('{"hello":"world"}')).toThrow(NotebookFormatError);
    expect(() => parseNotebook('not json at all')).toThrow(NotebookFormatError);
    try {
      parseNotebook('not json at all');
    } catch (error) {
      expect((error as NotebookFormatError).reason).toBe('invalid_json');
    }
  });

  it('normalizes a foreign executionCount of 0 to absent (schema minimum is 1)', () => {
    const doc = parseNotebook({
      ...MINIMAL,
      cells: [{ id: 'c_zero0001', type: 'code', source: 'x', executionCount: 0, status: 'idle' }],
    });
    expect(doc.cells[0].executionCount).toBeUndefined();
    expect(serializeNotebook(doc, 'session')).not.toContain('"executionCount": 0');
  });

  it('keeps session-mode runtime fields but omits idle defaults', () => {
    const doc = parseNotebook({
      ...MINIMAL,
      cells: [
        {
          id: 'c_run00001',
          type: 'code',
          source: 'x',
          outputs: [{ outputType: 'stream', data: { 'text/plain': 'hi\n' } }],
          executionCount: 3,
          durationMs: 142,
          status: 'ok',
        },
        { id: 'c_run00002', type: 'code', source: 'y', executionCount: null, status: 'idle', outputs: [] },
      ],
    });
    const session = serializeNotebook(doc, 'session');
    expect(session).toContain('"executionCount": 3');
    expect(session).toContain('"durationMs": 142');
    expect(session).toContain('"status": "ok"');
    expect(session).toContain('"outputs"');
    // idle cell keeps nothing runtime
    const idleCell = session.slice(session.indexOf('c_run00002'));
    expect(idleCell).not.toContain('"outputs"');
    expect(idleCell).not.toContain('"executionCount"');
    expect(idleCell).not.toContain('"status"');
  });
});

describe('exportToBlood', () => {
  it('emits a standalone program with header, namespace, markdown comments and cell markers', () => {
    const doc = parseNotebook(MINIMAL);
    const blood = exportToBlood(doc);

    expect(blood).toContain('// Death Notes export');
    expect(blood).toContain('// title: Hello Blood');
    expect(blood).toContain('// slug: hello-blood');
    expect(blood).toContain('// schemaVersion: 1');
    expect(blood).toContain('// bloodVersion: 0.0.26');
    expect(blood).toContain('namespace notebook');
    expect(blood).toContain('// --- cell c_hello001 (markdown) ---');
    expect(blood).toContain('// # Hello Blood');
    expect(blood).toContain('// --- cell c_hello002 ---');
    expect(blood).toContain('std.sys.Stdio.write_out("hello from blood\\n")?');
    expect(blood).toContain('pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError } {');
    expect(blood.endsWith('}\n')).toBe(true);
    // No MIME wire detail leaks into the user export.
    expect(blood).not.toContain('__DN_MIME__');
  });

  it('hoists declarations out of main and stitches statements inside it', () => {
    const doc = parseNotebook({
      ...MINIMAL,
      cells: [
        {
          id: 'c_hoist001',
          type: 'code',
          source: 'pub fn mse(y: f64, yhat: f64) -> f64 {\n    let d = y - yhat\n    d * d\n}\n',
        },
        { id: 'c_hoist002', type: 'code', source: 'let m = mse(2.0, 1.0)\n' },
      ],
    });
    const blood = exportToBlood(doc);
    const mainIndex = blood.indexOf('pub fn main()');
    expect(mainIndex).toBeGreaterThan(0);
    expect(blood.indexOf('pub fn mse')).toBeGreaterThan(0);
    expect(blood.indexOf('pub fn mse')).toBeLessThan(mainIndex);
    expect(blood.slice(mainIndex)).toContain('let m = mse(2.0, 1.0)');
  });

  it('warns instead of exporting a user-defined main', () => {
    const doc = parseNotebook({
      ...MINIMAL,
      cells: [{ id: 'c_main0001', type: 'code', source: 'fn main() {\n    0\n}\n' }],
    });
    const blood = exportToBlood(doc);
    expect(blood).toContain('// warning:');
    expect(blood.match(/pub fn main\(\)/g)).toHaveLength(1);
  });
});

describe('createBlankNotebook / ids / hashing', () => {
  it('creates a parseable blank notebook with one markdown and one code cell', () => {
    const blank = createBlankNotebook('0.0.26');
    expect(blank.metadata.title).toBe('Untitled');
    expect(blank.metadata.bloodVersion).toBe('0.0.26');
    expect(blank.cells.map((cell) => cell.type)).toEqual(['markdown', 'code']);
    expect(blank.cells[0].source).toContain('# Untitled');
    expect(blank.cells[1].source).toBe('');
    const reparsed = parseNotebook(serializeNotebook(blank, 'session'));
    expect(reparsed.cells).toHaveLength(2);
    expect(reparsed.metadata.slug).toBe('untitled');
  });

  it('generates ids matching ^c_[a-z0-9]{8}$ and unique across calls', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const id = createCellId();
      expect(id).toMatch(/^c_[a-z0-9]{8}$/);
      expect(isCellId(id)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(200);
  });

  it('hashNotebookSource is deterministic and sensitive to cell source', () => {
    const doc = parseNotebook(MINIMAL);
    const a = hashNotebookSource(doc);
    const b = hashNotebookSource(parseNotebook(JSON.stringify(MINIMAL)));
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);

    const edited: NotebookDoc = {
      ...doc,
      cells: doc.cells.map((cell, index) =>
        index === 1 ? { ...cell, source: `${cell.source}// edited\n` } : cell,
      ),
    };
    expect(hashNotebookSource(edited)).not.toBe(a);

    // Runtime fields must not affect the source hash.
    const withOutputs: NotebookDoc = {
      ...doc,
      cells: doc.cells.map((cell, index) =>
        index === 1
          ? { ...cell, outputs: [{ outputType: 'stream', data: { 'text/plain': 'hi' } }], status: 'ok' }
          : cell,
      ),
    };
    expect(hashNotebookSource(withOutputs)).toBe(a);
  });

  it('slugifyTitle produces catalog-safe slugs', () => {
    expect(slugifyTitle('Hello Blood')).toBe('hello-blood');
    expect(slugifyTitle('  Linear regression — house prices!  ')).toBe('linear-regression-house-prices');
    expect(slugifyTitle('***')).toBe('untitled');
    expect(SLUG_PATTERN.test(slugifyTitle('A/B Testing: p-values'))).toBe(true);
  });
});

describe('share links', () => {
  it('round-trips a notebook through encodeShareHash / decodeShareHash', () => {
    const doc = parseNotebook(MINIMAL);
    const encoded = encodeShareHash(doc);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;

    expect(encoded.hash.startsWith('#z=')).toBe(true);
    expect(encoded.hash.length).toBeLessThanOrEqual(SHARE_MAX_LENGTH);
    // base64url alphabet only after the prefix
    expect(encoded.hash.slice(3)).toMatch(/^[A-Za-z0-9_-]+$/);

    const decoded = decodeShareHash(encoded.hash);
    expect(decoded).not.toBeNull();
    if (!decoded) return;

    expect(decoded.metadata.slug).toBe('hello-blood');
    expect(decoded.metadata.title).toBe('Hello Blood');
    expect(decoded.cells.map((cell) => cell.type)).toEqual(['markdown', 'code']);
    expect(decoded.cells[1].source).toBe(doc.cells[1].source);
    // Outputs are dropped by source mode.
    expect(decoded.cells[1].outputs).toBeUndefined();
  });

  it('omits outputs from the payload', () => {
    const doc = parseNotebook({
      ...MINIMAL,
      cells: [
        {
          id: 'c_out00001',
          type: 'code',
          source: 'x',
          outputs: [{ outputType: 'stream', data: { 'text/plain': 'a very long output '.repeat(50) } }],
          executionCount: 7,
          status: 'ok',
        },
      ],
    });
    const encoded = encodeShareHash(doc);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    const decoded = decodeShareHash(encoded.hash);
    expect(decoded?.cells[0].outputs).toBeUndefined();
    expect(decoded?.cells[0].executionCount).toBeUndefined();
  });

  it('accepts bare payloads and full URLs', () => {
    const doc = parseNotebook(MINIMAL);
    const encoded = encodeShareHash(doc);
    if (!encoded.ok) throw new Error('expected encode to succeed');
    const bare = encoded.hash.slice(3);
    expect(decodeShareHash(bare)?.metadata.slug).toBe('hello-blood');
    expect(decodeShareHash(`https://deathnotes.dsnoble.com/share${encoded.hash}`)?.metadata.slug).toBe(
      'hello-blood',
    );
  });

  it('builds an absolute share URL', () => {
    const doc = parseNotebook(MINIMAL);
    const built = buildShareUrl(doc, 'https://deathnotes.dsnoble.com/');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.hash.startsWith('https://deathnotes.dsnoble.com/share#z=')).toBe(true);
  });

  it('refuses oversized notebooks and returns null for garbage hashes', () => {
    const huge: NotebookDoc = parseNotebook({
      ...MINIMAL,
      cells: [
        {
          id: 'c_huge0001',
          type: 'code',
          // Incompressible-ish payload: random-ish tokens, repeated variation.
          source: Array.from({ length: 9000 }, (_, i) => `let v${i} = "${(i * 2654435761) % 4294967296}"`).join(
            '\n',
          ),
        },
      ],
    });
    const encoded = encodeShareHash(huge);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) expect(encoded.reason).toContain('too large');

    expect(decodeShareHash('')).toBeNull();
    expect(decodeShareHash('#z=')).toBeNull();
    expect(decodeShareHash('#z=!!!!not-base64!!!!')).toBeNull();
    expect(decodeShareHash('#z=aGVsbG8gd29ybGQ')).toBeNull();
  });
});
