import { describe, expect, it } from 'vitest';
import type { ChartSpec, NotebookCell, NotebookDoc } from '../types';
import {
  DATA_FILE_NAME_PATTERN,
  MAX_DATA_FILES,
  createBlankNotebook,
  hashNotebookProgram,
  hashNotebookSource,
  isDataFileName,
  normalizeNotebookFiles,
  parseNotebook,
  serializeNotebook,
} from './dnb';
import { exportToHtmlReport, highlightBlood } from './htmlExport';
import {
  extractCellSymbols,
  extractNotebookSymbols,
  notebookSymbolMap,
} from './symbols';
import { renderChartSvgString, renderTableHtml } from '../output/staticRender';
import { protectMath, renderMarkdown, sanitizeHtml } from '../output/sanitize';

/* ------------------------------------------------------------------ *
 * fixtures
 * ------------------------------------------------------------------ */

const BASE = {
  schemaVersion: 1,
  kind: 'deathnote',
  metadata: {
    title: 'Data Files',
    slug: 'data-files',
    description: 'Attached CSVs.',
    author: 'Death Notes',
    tags: ['data'],
    bloodVersion: '0.0.26',
    createdAt: '2026-12-29T21:00:00Z',
  },
  cells: [
    { id: 'c_aaaaaaaa', type: 'markdown', source: '# Data\n' },
    { id: 'c_bbbbbbbb', type: 'code', source: 'let rows = dn_read_data("cities.csv")?\n' },
  ],
};

const WITH_FILES = {
  ...BASE,
  files: [
    { name: 'cities.csv', content: 'city,pop\nLisbon,545000\nPorto,231800\n' },
    { name: 'meta.json', content: '{"source":"manual"}\n' },
  ],
};

/* ------------------------------------------------------------------ *
 * files: parse / serialize
 * ------------------------------------------------------------------ */

describe('attached data files', () => {
  it('parses an optional files array', () => {
    const doc = parseNotebook(WITH_FILES);
    expect(doc.files).toHaveLength(2);
    expect(doc.files?.[0].name).toBe('cities.csv');
    expect(doc.files?.[1].content).toContain('manual');
  });

  it('omits files entirely when the key is absent', () => {
    const doc = parseNotebook(BASE);
    expect(doc.files).toBeUndefined();
    expect(serializeNotebook(doc, 'source')).not.toContain('"files"');
  });

  it('round-trips files byte-stably in both modes', () => {
    for (const mode of ['source', 'session'] as const) {
      const first = serializeNotebook(parseNotebook(WITH_FILES), mode);
      const second = serializeNotebook(parseNotebook(first), mode);
      expect(second).toBe(first);
      expect(first).toContain('"cities.csv"');
    }
  });

  it('never serializes an empty files array', () => {
    const doc = createBlankNotebook('0.0.26');
    doc.files = [];
    expect(serializeNotebook(doc, 'source')).not.toContain('"files"');
    const parsed = parseNotebook({ ...BASE, files: [] });
    expect(parsed.files).toBeUndefined();
  });

  it('rejects path traversal, hidden files and separators', () => {
    for (const bad of ['../etc/passwd', 'a/b.csv', 'a\\b.csv', '.env', '..', '.', 'name with space', 'x\u0000y', '']) {
      expect(isDataFileName(bad)).toBe(false);
    }
    for (const good of ['cities.csv', 'a.b-c_d.txt', 'DATA1.JSON', 'x']) {
      expect(isDataFileName(good)).toBe(true);
    }
    expect(DATA_FILE_NAME_PATTERN.test('cities.csv')).toBe(true);
  });

  it('drops hostile entries, dedupes by name and caps the count', () => {
    const files = normalizeNotebookFiles([
      { name: '../escape.csv', content: 'nope' },
      { name: 'ok.csv', content: 'a,b\n' },
      { name: 'ok.csv', content: 'a,b\n1,2\n' },
      { name: 'noname' },
      { name: 'bad.json', content: 42 },
      { name: 'x'.repeat(200), content: 'too long a name' },
    ]);
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual({ name: 'ok.csv', content: 'a,b\n1,2\n' });

    const many = Array.from({ length: MAX_DATA_FILES + 5 }, (_, i) => ({ name: `f${i}.csv`, content: 'a\n' }));
    expect(normalizeNotebookFiles(many)).toHaveLength(MAX_DATA_FILES);
  });

  it('enforces the total byte budget', () => {
    // Each body is capped at 1e6 chars, so three of them exceed the 2 MiB total.
    const big = 'x'.repeat(1_000_000);
    const files = normalizeNotebookFiles([
      { name: 'a.csv', content: big },
      { name: 'b.csv', content: big },
      { name: 'c.csv', content: big },
    ]);
    expect(files.map((file) => file.name)).toEqual(['a.csv', 'b.csv']);
    expect(normalizeNotebookFiles([{ name: 'a.csv', content: 'small' }])).toHaveLength(1);
  });

  it('folds files into both hashes', () => {
    const without = parseNotebook(BASE);
    const withFiles = parseNotebook(WITH_FILES);
    expect(hashNotebookSource(withFiles)).not.toBe(hashNotebookSource(without));

    const program = withFiles.cells.map((cell) => ({ id: cell.id, type: cell.type, source: cell.source }));
    expect(hashNotebookProgram(program, withFiles.files)).not.toBe(hashNotebookProgram(program));
    // Same inputs -> same key, so the wasm cache is stable.
    expect(hashNotebookProgram(program, withFiles.files)).toBe(hashNotebookProgram(program, withFiles.files));
  });

  it('keeps the program hash independent of metadata', () => {
    const program = (BASE.cells as NotebookCell[]).map((cell) => ({ id: cell.id, type: cell.type, source: cell.source }));
    const renamed = { ...BASE, metadata: { ...BASE.metadata, title: 'Renamed', slug: 'renamed' } };
    const renamedProgram = (renamed.cells as NotebookCell[]).map((cell) => ({
      id: cell.id,
      type: cell.type,
      source: cell.source,
    }));
    expect(hashNotebookProgram(renamedProgram)).toBe(hashNotebookProgram(program));
    expect(hashNotebookSource(parseNotebook(renamed))).not.toBe(hashNotebookSource(parseNotebook(BASE)));
  });
});

/* ------------------------------------------------------------------ *
 * KaTeX math
 * ------------------------------------------------------------------ */

describe('KaTeX math rendering', () => {
  it('renders display math into a .dn-math-display wrapper', () => {
    const html = renderMarkdown('Before\n\n$$\\hat{y} = \\beta_0 + \\beta_1 x$$\n\nAfter');
    expect(html).toContain('<div class="dn-math-display">');
    expect(html).toContain('class="katex"');
    expect(html).toContain('katex-display');
    // The paragraph wrapper around a display block must be gone.
    expect(html).not.toMatch(/<p>\s*<div class="dn-math-display">/);
    expect(html).toContain('<p>Before</p>');
    expect(html).toContain('<p>After</p>');
  });

  it('renders inline math inside a paragraph', () => {
    const html = renderMarkdown('The identity $a^2 + b^2 = c^2$ holds.');
    expect(html).toContain('<span class="dn-math-inline">');
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('dn-math-display');
    expect(html).toMatch(/<p>The identity <span class="dn-math-inline">/);
  });

  it('leaves currency untouched', () => {
    const html = renderMarkdown('A $380k house with $1.2k/mo rent, and $450k nearby.');
    expect(html).toContain('$380k');
    expect(html).toContain('$1.2k/mo');
    expect(html).toContain('$450k');
    expect(html).not.toContain('class="katex"');
  });

  it('leaves fenced code and inline code untouched', () => {
    const fenced = renderMarkdown('```bash\necho $HOME and $PATH $x$\n```');
    expect(fenced).toContain('$HOME');
    expect(fenced).toContain('$x$');
    expect(fenced).not.toContain('katex');

    const inline = renderMarkdown('Use `$x$` for math, not `$PATH`.');
    expect(inline).toContain('<code>$x$</code>');
    expect(inline).toContain('<code>$PATH</code>');
    expect(inline).not.toContain('katex');
  });

  it('honours escaped dollars and unclosed delimiters', () => {
    expect(renderMarkdown('Costs \\$5 total.')).toContain('$5');
    expect(renderMarkdown('Unclosed $ dollar')).not.toContain('katex');
    expect(renderMarkdown('Spaced $ not math $ here')).not.toContain('katex');
  });

  it('does not treat an empty pair as math', () => {
    expect(renderMarkdown('Empty $$$ here')).not.toContain('katex');
  });

  it('survives a TeX syntax error without throwing', () => {
    const html = renderMarkdown('Bad $\\notacommand{$ math');
    expect(typeof html).toBe('string');
    expect(html).not.toContain('<script');
  });

  it('can emit MathML for the offline report', () => {
    const html = renderMarkdown('$$x^2$$', { math: 'mathml' });
    expect(html).toContain('<math');
    expect(html).toContain('MathML');
    expect(html).not.toContain('katex-html');
  });

  it('protectMath reports the slots it lifted out', () => {
    const { text, slots } = protectMath('a $x$ b $$y$$ c `$z$`');
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ tex: 'x', display: false });
    expect(slots[1]).toMatchObject({ tex: 'y', display: true });
    expect(text).toContain('`$z$`');
    expect(text).not.toContain('$x$');
  });

  it('keeps every XSS vector blocked with math present', () => {
    const attacks = [
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '<iframe src="https://evil"></iframe>',
      '<a href="javascript:alert(1)">x</a>',
      '<svg onload="alert(1)"><circle r="1"/></svg>',
      '<div style="background:url(javascript:alert(1))">x</div>',
      '<p style="width:expression(alert(1))">x</p>',
      '<object data="evil.swf"></object>',
      '<math><mtext><script>alert(1)</script></mtext></math>',
      '<span style="background-image:url(https://evil/x)">x</span>',
    ];
    for (const attack of attacks) {
      const withMath = renderMarkdown(`$x^2$\n\n${attack}\n\n$$\\frac{a}{b}$$`);
      expect(withMath).not.toContain('<script');
      expect(withMath).not.toContain('onerror');
      expect(withMath).not.toContain('onload');
      expect(withMath).not.toContain('javascript:');
      expect(withMath).not.toContain('expression(');
      expect(withMath).not.toContain('evil.swf');
      expect(withMath).toContain('class="katex"');
    }
  });

  it('sanitizeHtml keeps KaTeX geometry styles but drops url()', () => {
    const clean = sanitizeHtml('<span class="katex" style="height:1em;top:-2em">x</span>');
    expect(clean).toContain('height:1em');
    const dirty = sanitizeHtml('<span class="katex" style="background:url(https://evil/x.png)">x</span>');
    expect(dirty).not.toContain('url(');
  });

  it('never lets \\href reach the network', () => {
    const html = renderMarkdown('$\\href{javascript:alert(1)}{click}$');
    // trust:false turns \href into inert error text; no anchor is produced and
    // the javascript: scheme never survives into the markup.
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('katex');
  });
});

/* ------------------------------------------------------------------ *
 * symbols
 * ------------------------------------------------------------------ */

describe('extractNotebookSymbols', () => {
  const cells = [
    {
      id: 'c_aaaaaaaa',
      type: 'code' as const,
      source: [
        '// fn ghost() is only a comment',
        'struct Point {',
        '    x: f64,',
        '    y: f64,',
        '}',
        '',
        'pub fn manhattan(p: Point) -> f64 {',
        '    let inner = 1.0',
        '    p.x + p.y + inner',
        '}',
        '',
        'enum Shape { Circle(f64), Square(f64) }',
        'service Logger { fn log(msg: str) }',
        'layer StdoutLogger provides Logger {',
        '    fn log(msg: str) {}',
        '}',
        'const TAU: f64 = 6.283185307179586',
        'type Meters = f64',
        'let greeting = "fn not_a_symbol()"',
      ].join('\n'),
    },
    {
      id: 'c_bbbbbbbb',
      type: 'code' as const,
      source: 'fn helper() -> u64 { 1 }\nlet greeting = "shadowed"',
    },
    { id: 'c_cccccccc', type: 'markdown' as const, source: '# fn not_code()' },
  ];

  it('finds every declaration kind at depth 0', () => {
    const symbols = extractNotebookSymbols(cells);
    const byName = new Map(symbols.map((symbol) => [symbol.name, symbol]));
    expect(byName.get('Point')?.kind).toBe('struct');
    expect(byName.get('manhattan')?.kind).toBe('fn');
    expect(byName.get('Shape')?.kind).toBe('enum');
    expect(byName.get('Logger')?.kind).toBe('service');
    expect(byName.get('StdoutLogger')?.kind).toBe('layer');
    expect(byName.get('TAU')?.kind).toBe('const');
    expect(byName.get('Meters')?.kind).toBe('type');
    expect(byName.get('greeting')?.kind).toBe('let');
    expect(byName.get('helper')?.kind).toBe('fn');
  });

  it('ignores comments, strings and nested declarations', () => {
    const names = extractNotebookSymbols(cells).map((symbol) => symbol.name);
    expect(names).not.toContain('ghost');
    expect(names).not.toContain('not_a_symbol');
    expect(names).not.toContain('not_code');
    expect(names).not.toContain('inner');
    // The `fn log` inside the layer body must not be a symbol.
    expect(names.filter((name) => name === 'log')).toHaveLength(0);
  });

  it('reports cell ids, indices and one-based lines', () => {
    const symbols = extractNotebookSymbols(cells);
    const manhattan = symbols.find((symbol) => symbol.name === 'manhattan');
    expect(manhattan?.cellId).toBe('c_aaaaaaaa');
    expect(manhattan?.cellIndex).toBe(0);
    expect(manhattan?.line).toBe(7);
    const helper = symbols.find((symbol) => symbol.name === 'helper');
    expect(helper?.cellIndex).toBe(1);
    expect(helper?.line).toBe(1);
  });

  it('builds a signature and mirrors it into detail', () => {
    const symbols = extractNotebookSymbols(cells);
    const manhattan = symbols.find((symbol) => symbol.name === 'manhattan');
    expect(manhattan?.signature).toBe('pub fn manhattan(p: Point) -> f64');
    expect(manhattan?.detail).toBe(manhattan?.signature);
    expect(symbols.find((symbol) => symbol.name === 'Point')?.signature).toBe('struct Point');
  });

  it('scans a single cell and tolerates junk input', () => {
    expect(extractCellSymbols(cells[0], 0).length).toBeGreaterThan(5);
    expect(extractCellSymbols(cells[2], 2)).toEqual([]);
    expect(extractNotebookSymbols([])).toEqual([]);
    expect(extractNotebookSymbols(null as unknown as [])).toEqual([]);
  });

  it('lets the last definition win in the completion map', () => {
    const map = notebookSymbolMap(cells);
    expect(map.get('greeting')?.cellId).toBe('c_bbbbbbbb');
    const uniqueNames = new Set(extractNotebookSymbols(cells).map((symbol) => symbol.name));
    expect(map.size).toBe(uniqueNames.size);
    expect(map.size).toBeLessThan(extractNotebookSymbols(cells).length);
  });

  it('keeps a user-declared main visible', () => {
    const symbols = extractNotebookSymbols([{ id: 'c_dddddddd', type: 'code', source: 'fn main() -> u8 { 0 }' }]);
    expect(symbols).toHaveLength(1);
    expect(symbols[0]).toMatchObject({ name: 'main', kind: 'fn' });
  });

  it('skips attributes and visibility prefixes', () => {
    const symbols = extractNotebookSymbols([
      {
        id: 'c_eeeeeeee',
        type: 'code',
        source: '@derive(Copy, Show)\nstruct Vec2 { x: f64 }\n\npub linear fn borrow() -> f64 { 0.0 }',
      },
    ]);
    expect(symbols.map((symbol) => symbol.name)).toEqual(['Vec2', 'borrow']);
  });

  it('handles block comments without inventing symbols', () => {
    const symbols = extractNotebookSymbols([
      {
        id: 'c_ffffffff',
        type: 'code',
        source: '/* fn hidden() {\n   struct AlsoHidden {}\n*/\nfn visible() {}',
      },
    ]);
    expect(symbols.map((symbol) => symbol.name)).toEqual(['visible']);
  });
});

/* ------------------------------------------------------------------ *
 * html report
 * ------------------------------------------------------------------ */

describe('exportToHtmlReport', () => {
  const doc = parseNotebook({
    ...WITH_FILES,
    cells: [
      {
        id: 'c_aaaaaaaa',
        type: 'markdown',
        source:
          '# Model\n\n$$\\hat{y} = \\beta_0 + \\beta_1 x_{\\text{sqft}}$$\n\nInline $a^2$ and a $380k price.\n\n| a | b |\n| - | - |\n| 1 | 2 |',
      },
      {
        id: 'c_bbbbbbbb',
        type: 'code',
        source: 'fn manhattan(p: Point) -> f64 {\n    // sum\n    p.x + p.y\n}\n',
        executionCount: 3,
        durationMs: 14,
        outputs: [
          { outputType: 'stream', data: { 'text/plain': 'rmse = 3.07\n' } },
          {
            outputType: 'display',
            data: {
              'text/plain': 'chart',
              'application/vnd.deathnotes.chart+json': {
                kind: 'scatter',
                title: 'fit',
                series: [{ name: 'observed', style: 'points', points: [[1, 2], [2, 3]] }],
              },
            },
          },
          {
            outputType: 'display',
            data: {
              'text/plain': 'table',
              'application/vnd.deathnotes.table+json': {
                columns: [{ key: 'n', label: 'n', type: 'u64' }],
                rows: [{ n: 1000 }],
              },
            },
          },
          { outputType: 'stderr', data: { 'text/stderr': 'warn\n' } },
          {
            outputType: 'diagnostic',
            data: {
              'application/vnd.deathnotes.diagnostic+json': {
                severity: 'error',
                code: 'type_mismatch',
                message: 'expected `u64`, found `str`',
                cellId: 'c_bbbbbbbb',
                line: 2,
                column: 5,
                rendered: 'rejected type_mismatch at main.blood:2:5',
              },
            },
          },
        ],
      },
    ],
  }) as NotebookDoc;

  it('produces one self-contained document with no script or network refs', () => {
    const html = exportToHtmlReport(doc, { generatedAt: '2026-12-30T00:00:00Z' });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html.trimEnd().endsWith('</html>')).toBe(true);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<link');
    expect(html).not.toMatch(/src="https?:/);
    // Only the two footer links are external references.
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs).toEqual(['https://deathnotes.dsnoble.com', 'https://blood-lang.org']);
  });

  it('uses the blood-lang.org tokens and print styles', () => {
    const html = exportToHtmlReport(doc);
    for (const token of ['#0a0a0a', '#131211', '#050505', '#dc1f3a']) {
      expect(html).toContain(token);
    }
    // Square corners everywhere: the report declares no border-radius at all.
    expect(html).not.toContain('border-radius');
    // And no green chrome.
    for (const green of ['#00ff00', '#0f0', '#22c55e', '#16a34a']) {
      expect(html.toLowerCase()).not.toContain(green);
    }
    expect(html).toContain('@page');
    expect(html).toContain('@media print');
    expect(html).toContain('break-inside: avoid');
  });

  it('renders math as MathML, keeps currency, escapes code', () => {
    const html = exportToHtmlReport(doc);
    expect(html).toContain('<div class="dn-math-display">');
    expect(html).toContain('<math');
    expect(html).toContain('$380k');
    expect(html).toContain('t-keyword');
    expect(html).toContain('t-comment');
    expect(html).toContain('&gt;');
  });

  it('renders charts, tables, stdout, stderr and diagnostics', () => {
    const html = exportToHtmlReport(doc);
    expect(html).toContain('data-dn="chart"');
    expect(html).toContain('<svg');
    expect(html).toContain('viewBox=');
    expect(html).toContain('data-dn="table"');
    expect(html).toContain('1,000');
    expect(html).toContain('rmse = 3.07');
    expect(html).toContain('class="dn-stderr"');
    expect(html).toContain('type_mismatch');
    expect(html).toContain('line 2:5');
    expect(html).toContain('[3]');
    expect(html).toContain('14 ms');
  });

  it('lists attached data files with sizes', () => {
    const html = exportToHtmlReport(doc);
    expect(html).toContain('data files');
    expect(html).toContain('cities.csv');
    expect(html).toContain('meta.json');
  });

  it('honours includeCode / includeOutputs', () => {
    const body = (html: string) => html.slice(html.indexOf('<main>'), html.indexOf('</main>'));

    const noCode = body(exportToHtmlReport(doc, { includeCode: false }));
    expect(noCode).not.toContain('t-keyword');
    expect(noCode).not.toContain('dn-code');
    expect(noCode).toContain('rmse = 3.07');

    const noOutputs = body(exportToHtmlReport(doc, { includeOutputs: false }));
    expect(noOutputs).toContain('t-keyword');
    expect(noOutputs).not.toContain('rmse = 3.07');
    expect(noOutputs).not.toContain('data-dn="chart"');
  });

  it('survives XSS payloads in markdown and code', () => {
    const hostile = parseNotebook({
      ...BASE,
      cells: [
        {
          id: 'c_aaaaaaaa',
          type: 'markdown',
          source: '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n[go](javascript:alert(3))',
        },
        {
          id: 'c_bbbbbbbb',
          type: 'code',
          source: 'let s = "</code></pre><script>alert(4)</script>"',
          outputs: [{ outputType: 'stream', data: { 'text/plain': '</pre><img src=x onerror=alert(5)>' } }],
        },
      ],
    });
    const html = exportToHtmlReport(hostile);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('javascript:');
    // Anything that looks like a handler survives only as escaped text.
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
  });

  it('escapes every attacker-controlled interpolation in the header', () => {
    const hostile = parseNotebook({
      ...BASE,
      metadata: {
        ...BASE.metadata,
        title: '</title><script>alert(1)</script>',
        author: '"><img src=x onerror=alert(2)>',
        description: '<script>alert(3)</script>',
      },
      files: [{ name: 'ok.csv', content: 'a\n' }],
    });
    const html = exportToHtmlReport(hostile);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
  });

  it('keeps the document small enough to email', () => {
    const html = exportToHtmlReport(doc);
    expect(html.length).toBeLessThan(120_000);
  });

  it('highlightBlood tokenizes without leaking markup', () => {
    const html = highlightBlood('let x = "a<b" // <c>');
    expect(html).toContain('t-keyword');
    expect(html).toContain('t-string');
    expect(html).toContain('t-comment');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<c>');
    expect(html).toContain('&lt;');
  });
});

/* ------------------------------------------------------------------ *
 * static renderers
 * ------------------------------------------------------------------ */

describe('static renderers', () => {
  it('renders a chart as deterministic static SVG', () => {
    const spec: ChartSpec = {
      kind: 'line',
      title: 'loss',
      xLabel: 'epoch',
      yLabel: 'mse',
      refLineY: { value: 10.64, label: 'target' },
      series: [
        { name: 'gd', style: 'line', points: [[0, 100], [1, 50], [2, 20]] },
        { name: 'bars', style: 'bar', points: [[0, 5], [1, 8]] },
      ],
    };
    const first = renderChartSvgString(spec, { width: 640, height: 280 });
    const second = renderChartSvgString(spec, { width: 640, height: 280 });
    expect(first).toBe(second);
    expect(first).toContain('viewBox="0 0 640 280"');
    expect(first).toContain('data-dn="chart"');
    expect(first).toContain('#dc1f3a');
    expect(first).toContain('dn-report-bar');
    expect(first).toContain('loss');
    expect(first).toContain('epoch');
    expect(first).toContain('target');
    for (const banned of ['#00ff00', '#0000ff', '#ffcc00', 'onmouseover']) {
      expect(first.toLowerCase()).not.toContain(banned);
    }
  });

  it('renders an empty chart as a no-data state', () => {
    const html = renderChartSvgString({ kind: 'line', series: [] });
    expect(html).toContain('no data');
  });

  it('renders a table with numeric alignment and a row cap', () => {
    const html = renderTableHtml({
      title: 'stats',
      columns: [{ key: 'n', label: 'n', type: 'u64' }, { key: 'label', label: 'label' }],
      rows: [{ n: 1234567, label: '<b>x</b>' }],
    });
    expect(html).toContain('class="dn-num"');
    expect(html).toContain('1,234,567');
    expect(html).toContain('&lt;b&gt;');
    expect(html).toContain('<caption>stats</caption>');

    const many = renderTableHtml({
      columns: ['i'],
      rows: Array.from({ length: 512 }, (_, i) => [i]),
    });
    expect(many).toContain('12 more rows');
  });

  it('renders an empty table state', () => {
    expect(renderTableHtml({ columns: [], rows: [] })).toContain('empty table');
  });
});
