import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CellOutput, ChartSpec, Diagnostic, TableSpec } from '../types';
import { ChartSvg, formatExact, formatTick, normalizeChartSeries } from './ChartSvg';
import { MAX_TABLE_ROWS, TableView, formatCellValue } from './TableView';
import { MIME_PRIORITY, OutputRenderer, pickMime } from './OutputRenderer';
import { escapeHtml, renderMarkdown, sanitizeHtml, sanitizeSvg } from './sanitize';

/* ------------------------------------------------------------------ *
 * sanitize
 * ------------------------------------------------------------------ */

describe('sanitize', () => {
  it('escapeHtml escapes the five dangerous characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('sanitizeHtml strips scripts, iframes and event handlers (fallback tokenizer, no DOM)', () => {
    const dirty = '<div onclick="steal()">ok</div><script>alert(1)</script><iframe src="https://x"></iframe>';
    const clean = sanitizeHtml(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('<iframe');
    expect(clean).not.toContain('onclick');
    expect(clean).toContain('ok');
  });

  it('sanitizeHtml strips javascript: URLs and keeps safe attributes', () => {
    const clean = sanitizeHtml('<a href="javascript:alert(1)" class="x">go</a><img src="https://ok/x.png" onerror="x()">');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('onerror');
    expect(clean).toContain('class="x"');
  });

  it('sanitizeSvg strips script and foreignObject but keeps shapes', () => {
    const dirty =
      '<svg viewBox="0 0 10 10"><script>alert(1)</script><foreignObject><b>x</b></foreignObject><circle cx="5" cy="5" r="4" fill="#dc1f3a"/></svg>';
    const clean = sanitizeSvg(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('foreignObject');
    expect(clean).toContain('circle');
    expect(clean).toContain('#dc1f3a');
  });

  it('renderMarkdown produces safe HTML from markdown', () => {
    const html = renderMarkdown('# Title\n\n**bold** and `<code>`\n\n<script>alert(1)</script>');
    expect(html).toContain('<h1');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).not.toContain('<script');
    expect(renderMarkdown('')).toBe('');
  });
});

/* ------------------------------------------------------------------ *
 * chart helpers
 * ------------------------------------------------------------------ */

describe('chart normalization', () => {
  it('reads the canonical points shape', () => {
    const spec: ChartSpec = {
      kind: 'scatter',
      series: [{ name: 'homes', points: [[1200, 240000], [1500, 310000]] }],
    };
    const series = normalizeChartSeries(spec);
    expect(series).toHaveLength(1);
    expect(series[0].name).toBe('homes');
    expect(series[0].style).toBe('points');
    expect(series[0].color).toBe('#dc1f3a');
    expect(series[0].points).toEqual([[1200, 240000], [1500, 310000]]);
  });

  it('normalizes the legacy { x: [], series: [{ y: [] }] } shape', () => {
    const spec: ChartSpec = {
      kind: 'line',
      x: [1, 2, 3],
      series: [{ name: 'fit', y: [10, 20, 30] }],
    };
    const series = normalizeChartSeries(spec);
    expect(series[0].points).toEqual([[1, 10], [2, 20], [3, 30]]);
    expect(series[0].style).toBe('line');
  });

  it('falls back to the index when x is missing and drops non-finite points', () => {
    const spec = {
      kind: 'line',
      series: [{ name: 'a', y: [5, Number.NaN, 7] }],
    } as unknown as ChartSpec;
    expect(normalizeChartSeries(spec)[0].points).toEqual([[0, 5], [2, 7]]);
  });

  it('honours explicit style and color tokens and never invents a rainbow', () => {
    const spec: ChartSpec = {
      kind: 'bar',
      series: [
        { name: 'obs', style: 'points', color: 'muted', points: [[0, 1]] },
        { name: 'fit', style: 'dashed', color: 'ink', points: [[0, 2]] },
      ],
    };
    const series = normalizeChartSeries(spec);
    expect(series[0].style).toBe('points');
    expect(series[0].color).toBe('#686868');
    expect(series[1].style).toBe('dashed');
    expect(series[1].color).toBe('#f4f2ee');
    expect(series[1].dash).toBe('6 4');
  });

  it('formats ticks compactly and tooltips exactly', () => {
    expect(formatTick(0)).toBe('0');
    expect(formatTick(240000)).toBe('240k');
    expect(formatTick(1500000)).toBe('1.5M');
    expect(formatTick(3.14159)).toBe('3.14');
    expect(formatTick(0.00042)).toBe('0.00042');
    expect(formatTick(0.0000021)).toBe('2.1e-6');
    expect(formatExact(240000)).toBe('240,000');
    expect(formatExact(3.14159265)).toBe('3.1416');
    expect(formatExact(1234.5)).toBe('1,234.5');
    expect(formatExact(0)).toBe('0');
  });
});

describe('ChartSvg rendering', () => {
  const spec: ChartSpec = {
    kind: 'scatter',
    title: 'price vs sqft',
    xLabel: 'sqft',
    yLabel: 'price',
    refLineY: { value: 3.1416, label: 'π = 3.1416' },
    series: [
      { name: 'observed', style: 'points', points: [[1200, 240000], [1500, 310000], [1800, 300000]] },
      { name: 'fit', style: 'line', color: 'accent', points: [[1200, 238000], [1800, 360000]] },
    ],
  };

  it('renders an inline SVG with the locked palette and data-dn hook', () => {
    const html = renderToStaticMarkup(<ChartSvg spec={spec} />);
    expect(html).toContain('data-dn="chart"');
    expect(html).toContain('<svg');
    expect(html).toContain('viewBox=');
    expect(html).toContain('#dc1f3a');
    expect(html).toContain('#050505');
    // legend entries
    expect(html).toContain('observed');
    expect(html).toContain('fit');
    // axis labels + reference line label
    expect(html).toContain('sqft');
    expect(html).toContain('price');
    expect(html).toContain('π = 3.1416');
    // no rainbow
    for (const bad of ['#00ff00', '#0000ff', '#ffcc00', '#8a2be2']) {
      expect(html.toLowerCase()).not.toContain(bad);
    }
  });

  it('renders bars with the official crimson gradient', () => {
    const bar: ChartSpec = {
      kind: 'bar',
      series: [{ name: 'gains', style: 'bar', points: [[0, 12], [1, 30], [2, 18]] }],
    };
    const html = renderToStaticMarkup(<ChartSvg spec={bar} />);
    expect(html).toContain('linearGradient');
    expect(html).toContain('#b8162e');
    expect(html).toContain('#e8324c');
    expect(html).toContain('<rect');
  });

  it('renders a "no data" state instead of throwing', () => {
    const html = renderToStaticMarkup(<ChartSvg spec={{ kind: 'line', series: [] }} />);
    expect(html).toContain('no data');
  });
});

/* ------------------------------------------------------------------ *
 * table
 * ------------------------------------------------------------------ */

describe('TableView', () => {
  const objectRows: TableSpec = {
    title: 'homes',
    columns: [
      { key: 'sqft', label: 'sqft', type: 'u64' },
      { key: 'price', label: 'price', type: 'f64' },
      { key: 'city', label: 'city' },
    ],
    rows: [
      { sqft: 1200, price: 240000.0, city: 'Lisbon' },
      { sqft: 1500, price: 310000.5, city: 'Porto' },
    ],
  };

  it('renders object rows with right-aligned numeric columns', () => {
    const html = renderToStaticMarkup(<TableView spec={objectRows} />);
    expect(html).toContain('data-dn="table"');
    expect(html).toContain('overflow-x:auto');
    expect(html).toContain('tabular-nums');
    expect(html).toContain('240,000');
    expect(html).toContain('310,000.5');
    expect(html).toContain('Lisbon');
    expect(html).toContain('text-align:right');
  });

  it('renders array rows and infers columns when none are declared', () => {
    const spec: TableSpec = {
      columns: ['n', 'pi_estimate'],
      rows: [[100, 3.1], [4000, 3.17]],
    };
    const html = renderToStaticMarkup(<TableView spec={spec} />);
    expect(html).toContain('pi_estimate');
    expect(html).toContain('3.17');
    expect(html).toContain('4,000');
  });

  it('caps rows at 500 and summarizes the remainder', () => {
    const rows = Array.from({ length: 512 }, (_, i) => [i, i * 2]);
    const html = renderToStaticMarkup(<TableView spec={{ columns: ['a', 'b'], rows }} />);
    expect(html).toContain('12 more rows');
    expect(html.match(/<tr>/g)?.length).toBe(MAX_TABLE_ROWS + 1); // + header row
  });

  it('formats cell values defensively', () => {
    expect(formatCellValue(null)).toBe('—');
    expect(formatCellValue(undefined)).toBe('—');
    expect(formatCellValue(true)).toBe('true');
    expect(formatCellValue(1234567)).toBe('1,234,567');
    expect(formatCellValue('x')).toBe('x');
    expect(formatCellValue({ a: 1 })).toBe('{"a":1}');
  });
});

/* ------------------------------------------------------------------ *
 * output renderer
 * ------------------------------------------------------------------ */

describe('OutputRenderer', () => {
  const diag: Diagnostic = {
    severity: 'error',
    code: 'type_mismatch',
    message: 'expected `u64`, found `str`',
    cellId: 'c_hello002',
    line: 6,
    column: 20,
    endLine: 6,
    endColumn: 25,
    rendered: '[check] rejected type_mismatch: expected `u64`, found `str`',
  };

  it('picks the richest available MIME', () => {
    expect(
      pickMime({
        'text/plain': 'x',
        'application/vnd.deathnotes.table+json': { columns: [], rows: [] },
        'application/vnd.deathnotes.chart+json': { kind: 'bar', series: [] },
      }),
    ).toBe('application/vnd.deathnotes.chart+json');
    expect(pickMime({ 'text/plain': 'x', 'image/svg+xml': '<svg/>' })).toBe('image/svg+xml');
    expect(pickMime({ 'text/plain': 'x' })).toBe('text/plain');
    expect(pickMime({})).toBeNull();
    expect(MIME_PRIORITY[0]).toBe('application/vnd.deathnotes.chart+json');
  });

  it('renders chart, table, markdown and json bundles', () => {
    const outputs: CellOutput[] = [
      {
        outputType: 'display',
        data: {
          'text/plain': 'chart',
          'application/vnd.deathnotes.chart+json': {
            kind: 'line',
            series: [{ name: 'fit', points: [[0, 1], [1, 2]] }],
          },
        },
      },
      {
        outputType: 'display',
        data: {
          'text/plain': 'table',
          'application/vnd.deathnotes.table+json': { columns: ['a'], rows: [[1]] },
        },
      },
      { outputType: 'display', data: { 'text/markdown': '## hi', 'text/plain': 'hi' } },
      { outputType: 'display', data: { 'application/json': { a: 1 }, 'text/plain': '{a:1}' } },
    ];
    const html = renderToStaticMarkup(<OutputRenderer outputs={outputs} />);
    expect(html).toContain('data-dn="outputs"');
    expect(html).toContain('data-dn="chart"');
    expect(html).toContain('data-dn="table"');
    expect(html).toContain('<h2');
    expect(html).toContain('&quot;a&quot;: 1');
  });

  it('renders stderr in #ff4258 and diagnostics as cards', () => {
    const html = renderToStaticMarkup(
      <OutputRenderer
        outputs={[
          { outputType: 'stderr', data: { 'text/plain': 'boom' } },
          {
            outputType: 'diagnostic',
            data: { 'application/vnd.deathnotes.diagnostic+json': diag },
          },
        ]}
      />,
    );
    expect(html).toContain('#ff4258');
    expect(html).toContain('boom');
    expect(html).toContain('type_mismatch');
    expect(html).toContain('line 6:20');
    expect(html).toContain('expected `u64`, found `str`');
  });

  it('makes diagnostic cards clickable only when a focus callback exists', () => {
    const outputs: CellOutput[] = [
      { outputType: 'diagnostic', data: { 'application/vnd.deathnotes.diagnostic+json': diag } },
    ];
    const plain = renderToStaticMarkup(<OutputRenderer outputs={outputs} />);
    expect(plain).not.toContain('<button');

    const clickable = renderToStaticMarkup(
      <OutputRenderer outputs={outputs} onFocusDiagnostic={() => {}} />,
    );
    expect(clickable).toContain('<button');
    expect(clickable).toContain('click to jump to line 6:20');
  });

  it('coalesces adjacent stdout chunks and renders nothing for empty output', () => {
    const html = renderToStaticMarkup(
      <OutputRenderer
        outputs={[
          { outputType: 'stream', data: { 'text/plain': 'hello ' } },
          { outputType: 'stream', data: { 'text/plain': 'world' } },
        ]}
      />,
    );
    expect(html.match(/<pre/g)?.length).toBe(1);
    expect(html).toContain('hello world');

    expect(renderToStaticMarkup(<OutputRenderer outputs={[]} />)).toBe('');
  });

  it('falls back to text/plain for unknown MIME bundles', () => {
    const html = renderToStaticMarkup(
      <OutputRenderer
        outputs={[{ outputType: 'display', data: { 'application/x-weird': { a: 1 }, 'text/plain': 'plain fallback' } }]}
      />,
    );
    expect(html).toContain('plain fallback');
  });
});
