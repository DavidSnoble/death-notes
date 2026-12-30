/**
 * Static (string) renderers for `chart+json` and `table+json`.
 *
 * `ChartSvg.tsx` and `TableView.tsx` are React components with hover state and
 * container measurement. The offline HTML report is built as a plain string in
 * a non-DOM context, so it needs the same visual language without React.
 *
 * Both renderers share the interactive components' palette and axis maths so a
 * report and a live notebook are visually identical. The chart is a clean static
 * SVG: no tooltip, no pointer handlers, an explicit pixel viewBox (so it prints
 * correctly) and `overflow-x: auto` on the wrapper for 390px screens.
 */

import type { ChartSpec, TableColumnSpec, TableSpec } from '../types';
import { formatExact, formatTick, normalizeChartSeries } from './ChartSvg';
import { MAX_TABLE_ROWS, formatCellValue } from './TableView';
import { escapeHtml } from './sanitize';

/* ------------------------------------------------------------------ *
 * palette (locked to blood-lang.org)
 * ------------------------------------------------------------------ */

const WELL = '#050505';
const GRID = '#1d1d1d';
const AXIS = '#343230';
const TICK = '#8a8a8a';
const MUTED = '#686868';
const PRIMARY = '#dc1f3a';
const SECONDARY = '#f4f2ee';
const TEXT = '#c9c6c0';
const RULE = '#1f1f1f';
const HEADER_RULE = '#262626';
const ROW_RULE = '#151515';
const HEADER_INK = '#666';
const CELL_INK = '#c8c8c8';

const MONO = '"OpenMono Kinky", "IBM Plex Mono", ui-monospace, monospace';
const COND = '"OpenMono Cond", "OpenMono Kinky", ui-monospace, monospace';

/* ------------------------------------------------------------------ *
 * scale maths (mirrors ChartSvg)
 * ------------------------------------------------------------------ */

interface Scale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

function niceNum(range: number, round: boolean): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const exponent = Math.floor(Math.log10(range));
  const fraction = range / 10 ** exponent;
  let nice: number;
  if (round) {
    if (fraction < 1.5) nice = 1;
    else if (fraction < 3) nice = 2;
    else if (fraction < 7) nice = 5;
    else nice = 10;
  } else if (fraction <= 1) nice = 1;
  else if (fraction <= 2) nice = 2;
  else if (fraction <= 5) nice = 5;
  else nice = 10;
  return nice * 10 ** exponent;
}

function buildScale(min: number, max: number, targetTicks: number, includeZero: boolean): Scale {
  let lo = Number.isFinite(min) ? min : 0;
  let hi = Number.isFinite(max) ? max : 1;
  if (includeZero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (hi - lo < 1e-12) {
    const pad = Math.abs(hi) > 1e-9 ? Math.abs(hi) * 0.1 : 1;
    lo -= pad;
    hi += pad;
  }
  const range = niceNum(hi - lo, false);
  const step = niceNum(range / Math.max(1, targetTicks - 1), true);
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  const count = Math.min(40, Math.round((end - start) / step));
  for (let i = 0; i <= count; i += 1) {
    const value = start + i * step;
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : Number(value.toFixed(12)));
  }
  return { min: start, max: end, step, ticks };
}

function round(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
}

/* ------------------------------------------------------------------ *
 * chart
 * ------------------------------------------------------------------ */

export interface ChartSvgOptions {
  /** Pixel width of the drawing area. Defaults to 720. */
  width?: number;
  /** Pixel height of the drawing area. Defaults to 320. */
  height?: number;
}

const PAD_LEFT = 58;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 42;

/**
 * A self-contained `<svg>` string for a chart spec. Deterministic: the same spec
 * always produces byte-identical markup, so report output is diff-friendly.
 */
export function renderChartSvgString(spec: ChartSpec, options: ChartSvgOptions = {}): string {
  const width = Math.max(260, Math.round(options.width ?? 720));
  const height = Math.max(160, Math.round(options.height ?? 320));
  const series = normalizeChartSeries(spec);
  const hasData = series.some((s) => s.points.length > 0);
  const usesBars = series.some((s) => s.style === 'bar');

  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const s of series) {
    for (const [x, y] of s.points) {
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
    }
  }
  const refLine =
    spec.refLineY && typeof spec.refLineY.value === 'number' && Number.isFinite(spec.refLineY.value)
      ? spec.refLineY
      : null;
  if (refLine) {
    yMin = Math.min(yMin, refLine.value);
    yMax = Math.max(yMax, refLine.value);
  }

  const xScale = Number.isFinite(xMin)
    ? usesBars
      ? buildScale(xMin - Math.abs(xMax - xMin) * 0.06 || xMin - 1, xMax + Math.abs(xMax - xMin) * 0.06 || xMax + 1, 6, false)
      : buildScale(xMin, xMax, 6, false)
    : buildScale(0, 1, 6, false);
  const yScale = Number.isFinite(yMin) ? buildScale(yMin, yMax, 5, usesBars) : buildScale(0, 1, 5, usesBars);

  const plotLeft = PAD_LEFT;
  const plotTop = PAD_TOP;
  const plotWidth = Math.max(10, width - PAD_LEFT - PAD_RIGHT);
  const plotHeight = Math.max(10, height - PAD_TOP - PAD_BOTTOM);

  const sx = (value: number) =>
    round(plotLeft + ((value - xScale.min) / (xScale.max - xScale.min || 1)) * plotWidth);
  const sy = (value: number) =>
    round(plotTop + (1 - (value - yScale.min) / (yScale.max - yScale.min || 1)) * plotHeight);

  const barSeries = series.filter((s) => s.style === 'bar');
  let bandWidth = plotWidth / 8;
  if (usesBars) {
    const values: number[] = [];
    for (const s of barSeries) for (const [x] of s.points) if (!values.includes(x)) values.push(x);
    values.sort((a, b) => a - b);
    if (values.length < 2) {
      bandWidth = plotWidth / Math.max(1, values.length || 1) / 1.6;
    } else {
      let minGap = Infinity;
      for (let i = 1; i < values.length; i += 1) {
        const gap = sx(values[i]) - sx(values[i - 1]);
        if (gap > 0 && gap < minGap) minGap = gap;
      }
      bandWidth = Number.isFinite(minGap) ? minGap : plotWidth / 8;
    }
  }
  const groupWidth = bandWidth * 0.74;
  const barWidth = barSeries.length > 1 ? Math.max(2, groupWidth / barSeries.length) : Math.max(3, groupWidth);
  const zeroBaseline = yScale.min <= 0 && yScale.max >= 0 ? sy(0) : sy(yScale.min);

  const parts: string[] = [];
  const gradientId = 'dn-report-bar';
  const title = typeof spec.title === 'string' ? spec.title : '';
  const subtitle = typeof spec.subtitle === 'string' ? spec.subtitle : '';
  const xLabel = typeof spec.xLabel === 'string' ? spec.xLabel : '';
  const yLabel = typeof spec.yLabel === 'string' ? spec.yLabel : '';

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" role="img" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ` +
      `aria-label="${escapeHtml(`${title || 'chart'}${series.length > 0 ? `: ${series.map((s) => s.name).join(', ')}` : ''}`)}" ` +
      `style="display:block;width:100%;max-width:${width}px;height:auto">`,
  );
  parts.push(
    `<defs><linearGradient id="${gradientId}" x1="0" y1="1" x2="0" y2="0">` +
      `<stop offset="0%" stop-color="#b8162e"/><stop offset="55%" stop-color="#dc1f3a"/><stop offset="100%" stop-color="#e8324c"/>` +
      `</linearGradient></defs>`,
  );
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${WELL}"/>`);

  for (const tick of yScale.ticks) {
    parts.push(
      `<line x1="${plotLeft}" y1="${sy(tick)}" x2="${plotLeft + plotWidth}" y2="${sy(tick)}" ` +
        `stroke="${tick === 0 ? AXIS : GRID}" stroke-width="1" shape-rendering="crispEdges"/>`,
    );
    parts.push(
      `<text x="${plotLeft - 8}" y="${sy(tick)}" text-anchor="end" dominant-baseline="middle" fill="${TICK}" ` +
        `font-size="10" font-family="${escapeHtml(MONO)}">${escapeHtml(formatTick(tick))}</text>`,
    );
  }

  const maxXTicks = Math.max(2, Math.floor(plotWidth / 84));
  const xTickFilter = Math.max(1, Math.ceil(xScale.ticks.length / maxXTicks));
  xScale.ticks.forEach((tick, index) => {
    if (index % xTickFilter !== 0) return;
    parts.push(
      `<text x="${sx(tick)}" y="${plotTop + plotHeight + 16}" text-anchor="middle" fill="${TICK}" ` +
        `font-size="10" font-family="${escapeHtml(MONO)}">${escapeHtml(formatTick(tick))}</text>`,
    );
  });

  parts.push(
    `<line x1="${plotLeft}" y1="${plotTop}" x2="${plotLeft}" y2="${plotTop + plotHeight}" stroke="${AXIS}" stroke-width="1" shape-rendering="crispEdges"/>`,
  );
  parts.push(
    `<line x1="${plotLeft}" y1="${plotTop + plotHeight}" x2="${plotLeft + plotWidth}" y2="${plotTop + plotHeight}" stroke="${AXIS}" stroke-width="1" shape-rendering="crispEdges"/>`,
  );

  if (xLabel) {
    parts.push(
      `<text x="${plotLeft + plotWidth / 2}" y="${height - 8}" text-anchor="middle" fill="${MUTED}" ` +
        `font-size="10" letter-spacing="0.04em" font-family="${escapeHtml(MONO)}">${escapeHtml(xLabel)}</text>`,
    );
  }
  if (yLabel) {
    const cy = plotTop + plotHeight / 2;
    parts.push(
      `<text x="12" y="${cy}" text-anchor="middle" fill="${MUTED}" font-size="10" letter-spacing="0.04em" ` +
        `font-family="${escapeHtml(MONO)}" transform="rotate(-90 12 ${round(cy)})">${escapeHtml(yLabel)}</text>`,
    );
  }

  if (refLine) {
    const y = sy(refLine.value);
    parts.push(
      `<line x1="${plotLeft}" y1="${y}" x2="${plotLeft + plotWidth}" y2="${y}" stroke="${MUTED}" stroke-width="1" stroke-dasharray="4 4"/>`,
    );
    parts.push(
      `<text x="${plotLeft + plotWidth - 4}" y="${y - 5}" text-anchor="end" fill="${MUTED}" font-size="9.5" ` +
        `font-family="${escapeHtml(MONO)}">${escapeHtml(refLine.label ?? formatExact(refLine.value))}</text>`,
    );
  }

  barSeries.forEach((s) => {
    const slot = barSeries.indexOf(s);
    const offset = barSeries.length > 1 ? (slot - (barSeries.length - 1) / 2) * barWidth : 0;
    s.points.forEach(([x, y]) => {
      const top = Math.min(sy(y), zeroBaseline);
      const barHeight = Math.max(1, Math.abs(zeroBaseline - sy(y)));
      const fill = s.color === PRIMARY ? `url(#${gradientId})` : s.color;
      parts.push(
        `<rect x="${round(sx(x) + offset - barWidth / 2)}" y="${round(top)}" width="${round(Math.max(1, barWidth))}" ` +
          `height="${round(barHeight)}" fill="${fill}" fill-opacity="0.92" shape-rendering="crispEdges"/>`,
      );
    });
  });

  series.forEach((s) => {
    if (s.style !== 'line' && s.style !== 'dashed') return;
    const points = s.points.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ');
    parts.push(
      `<polyline points="${points}" fill="none" stroke="${s.color}" stroke-width="${s.style === 'dashed' ? 1.5 : 1.9}" ` +
        `stroke-dasharray="${s.style === 'dashed' ? '5 4' : s.dash ?? 'none'}" stroke-linecap="square" stroke-linejoin="miter" opacity="0.96"/>`,
    );
  });

  series.forEach((s) => {
    if (s.style === 'bar') return;
    for (const [x, y] of s.points) {
      parts.push(`<circle cx="${sx(x)}" cy="${sy(y)}" r="3.1" fill="${s.color}" stroke="${WELL}" stroke-width="1"/>`);
    }
  });

  if (!hasData) {
    parts.push(
      `<text x="${plotLeft + plotWidth / 2}" y="${plotTop + plotHeight / 2}" text-anchor="middle" fill="${MUTED}" ` +
        `font-size="11" font-family="${escapeHtml(MONO)}">no data</text>`,
    );
  }

  parts.push('</svg>');

  const legend =
    series.length > 0
      ? `<ul class="dn-report-legend">${series
          .map((s) => {
            const swatch =
              s.style === 'bar'
                ? `<svg width="16" height="8" aria-hidden="true"><rect x="2" y="1" width="12" height="6" fill="${s.color}"/></svg>`
                : s.style === 'points'
                  ? `<svg width="16" height="8" aria-hidden="true"><circle cx="8" cy="4" r="3" fill="${s.color}"/></svg>`
                  : `<svg width="16" height="8" aria-hidden="true"><line x1="0" y1="4" x2="16" y2="4" stroke="${s.color}" stroke-width="1.75"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/></svg>`;
            return `<li>${swatch}<span>${escapeHtml(s.name)}</span></li>`;
          })
          .join('')}</ul>`
      : '';

  const heading = title
    ? `<div class="dn-report-figure-title">${escapeHtml(title)}</div>${
        subtitle ? `<div class="dn-report-figure-subtitle">${escapeHtml(subtitle)}</div>` : ''
      }`
    : '';

  return (
    `<figure class="dn-report-figure" data-dn="chart">` +
    `${heading}${legend}<div class="dn-report-figure-body">${parts.join('')}</div>` +
    `</figure>`
  );
}

/* ------------------------------------------------------------------ *
 * table
 * ------------------------------------------------------------------ */

interface ResolvedColumn {
  key: string;
  label: string;
  type?: string;
  numeric: boolean;
  index: number;
}

const NUMERIC_TYPE = /^(?:u8|u16|u32|u64|i8|i16|i32|i64|f32|f64|int|float|number|decimal|num)$/i;

function readCell(row: Record<string, unknown> | unknown[], column: ResolvedColumn): unknown {
  if (Array.isArray(row)) return row[column.index];
  return row?.[column.key];
}

function resolveColumns(spec: TableSpec, rows: Array<Record<string, unknown> | unknown[]>): ResolvedColumn[] {
  const declared = Array.isArray(spec.columns) ? spec.columns : [];
  const columns: ResolvedColumn[] = [];

  for (let index = 0; index < declared.length; index += 1) {
    const entry = declared[index];
    if (typeof entry === 'string') {
      columns.push({ key: entry, label: entry, numeric: false, index });
    } else if (entry && typeof entry === 'object') {
      const column = entry as TableColumnSpec;
      const key = typeof column.key === 'string' && column.key ? column.key : `col_${index}`;
      const type = typeof column.type === 'string' ? column.type : undefined;
      columns.push({
        key,
        label: typeof column.label === 'string' && column.label ? column.label : key,
        type,
        numeric: type ? NUMERIC_TYPE.test(type) : false,
        index,
      });
    }
  }

  if (columns.length === 0) {
    const first = rows[0];
    if (Array.isArray(first)) {
      for (let i = 0; i < first.length; i += 1) columns.push({ key: String(i), label: String(i), numeric: false, index: i });
    } else if (first && typeof first === 'object') {
      let i = 0;
      for (const key of Object.keys(first as Record<string, unknown>)) {
        columns.push({ key, label: key, numeric: false, index: i });
        i += 1;
      }
    }
  }

  for (const column of columns) {
    if (column.numeric || column.type) continue;
    let seen = 0;
    let numeric = 0;
    for (const row of rows) {
      if (seen >= 24) break;
      const value = readCell(row, column);
      if (value === null || value === undefined || value === '') continue;
      seen += 1;
      if (typeof value === 'number' && Number.isFinite(value)) numeric += 1;
    }
    column.numeric = seen > 0 && numeric === seen;
  }

  return columns;
}

/** A static HTML table matching `TableView`, capped at `MAX_TABLE_ROWS`. */
export function renderTableHtml(spec: TableSpec): string {
  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  const columns = resolveColumns(spec, rows);
  const title = typeof spec.title === 'string' ? spec.title : '';

  if (columns.length === 0) {
    return `<div class="dn-report-table" data-dn="table"><div class="dn-report-table-empty">empty table</div></div>`;
  }

  const visible = rows.slice(0, MAX_TABLE_ROWS);
  const hidden = rows.length - visible.length;

  const head = columns
    .map(
      (column) =>
        `<th scope="col"${column.numeric ? ' class="dn-num"' : ''}>${escapeHtml(column.label)}</th>`,
    )
    .join('');

  const body = visible
    .map((row) => {
      const cells = columns
        .map((column) => {
          const text = escapeHtml(formatCellValue(readCell(row, column)));
          return column.numeric ? `<td class="dn-num">${text}</td>` : `<td>${text}</td>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');

  const caption = title ? `<caption>${escapeHtml(title)}</caption>` : '';
  const footer =
    hidden > 0
      ? `<div class="dn-report-table-note">${hidden.toLocaleString('en-US')} more ${hidden === 1 ? 'row' : 'rows'} not shown</div>`
      : '';

  return (
    `<div class="dn-report-table" data-dn="table">` +
    `<div class="dn-report-table-scroll"><table>${caption}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>` +
    `${footer}</div>`
  );
}

/** Exported for tests: the exact palette the report uses. */
export const STATIC_RENDER_PALETTE = {
  well: WELL,
  grid: GRID,
  axis: AXIS,
  tick: TICK,
  muted: MUTED,
  primary: PRIMARY,
  secondary: SECONDARY,
  text: TEXT,
  rule: RULE,
  headerRule: HEADER_RULE,
  rowRule: ROW_RULE,
  headerInk: HEADER_INK,
  cellInk: CELL_INK,
  mono: MONO,
  cond: COND,
} as const;
