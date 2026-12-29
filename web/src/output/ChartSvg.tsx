/**
 * Inline SVG chart renderer for `application/vnd.deathnotes.chart+json`.
 *
 * Everything is drawn in the blood-lang.org palette: a `#050505` well, `#1d1d1d`
 * gridlines, `#8a8a8a` ticks, crimson `#dc1f3a` primary series with the official
 * `#b8162e → #dc1f3a → #e8324c` bar gradient, `#f4f2ee` ink secondary series and
 * `#686868` muted series. No rainbow, no rounded corners, no glow.
 *
 * The viewBox is measured from the container so 1 SVG unit == 1 CSS pixel: ticks
 * stay legible at 390px and the chart is crisp at devicePixelRatio 2.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { ChartSeriesSpec, ChartSpec } from '../types';

/* ------------------------------------------------------------------ *
 * palette
 * ------------------------------------------------------------------ */

const INK_WELL = '#050505';
const INK_GRID = '#1d1d1d';
const INK_AXIS = '#343230';
const INK_TICK = '#8a8a8a';
const INK_MUTED = '#686868';
const INK_PRIMARY = '#dc1f3a';
const INK_SECONDARY = '#f4f2ee';
const INK_TEXT = '#c9c6c0';
const BAR_GRADIENT = ['#b8162e', '#dc1f3a', '#e8324c'] as const;

const COLOR_TOKENS: Record<string, string> = {
  accent: INK_PRIMARY,
  ink: INK_SECONDARY,
  muted: INK_MUTED,
};

const SERIES_CYCLE = [INK_PRIMARY, INK_SECONDARY, INK_MUTED];
const DASH_CYCLE = [undefined, '6 4', '2 3', '9 3 2 3'] as const;

type SeriesStyle = 'points' | 'line' | 'dashed' | 'bar';

/* ------------------------------------------------------------------ *
 * normalization
 * ------------------------------------------------------------------ */

export interface NormalizedSeries {
  name: string;
  style: SeriesStyle;
  color: string;
  dash: string | undefined;
  points: Array<[number, number]>;
}

function isFinitePoint(point: unknown): point is [number, number] {
  return (
    Array.isArray(point) &&
    point.length >= 2 &&
    typeof point[0] === 'number' &&
    typeof point[1] === 'number' &&
    Number.isFinite(point[0]) &&
    Number.isFinite(point[1])
  );
}

function defaultStyleFor(kind: ChartSpec['kind']): SeriesStyle {
  if (kind === 'bar') return 'bar';
  if (kind === 'line') return 'line';
  return 'points';
}

function normalizeStyle(raw: unknown, fallback: SeriesStyle): SeriesStyle {
  return raw === 'points' || raw === 'line' || raw === 'dashed' || raw === 'bar' ? raw : fallback;
}

/**
 * Accept both wire shapes:
 *   { series: [{ name, points: [[x, y], ...] }] }        (canonical)
 *   { x: [..], series: [{ name, y: [..] }] }             (legacy / hand-written)
 */
export function normalizeChartSeries(spec: ChartSpec): NormalizedSeries[] {
  const baseStyle = defaultStyleFor(spec.kind);
  const xs = Array.isArray(spec.x) ? spec.x : [];
  const rawSeries: ChartSeriesSpec[] = Array.isArray(spec.series) ? spec.series : [];

  return rawSeries.map((series, index) => {
    const points: Array<[number, number]> = [];
    if (Array.isArray(series?.points) && series.points.length > 0) {
      for (const point of series.points) {
        if (isFinitePoint(point)) points.push([point[0], point[1]]);
      }
    } else if (Array.isArray(series?.y)) {
      series.y.forEach((value, i) => {
        const x = typeof xs[i] === 'number' ? xs[i] : i;
        if (typeof value === 'number' && Number.isFinite(value) && Number.isFinite(x)) {
          points.push([x, value]);
        }
      });
    }

    const style = normalizeStyle(series?.style, baseStyle);
    const token = typeof series?.color === 'string' ? COLOR_TOKENS[series.color] : undefined;
    const color = token ?? SERIES_CYCLE[index % SERIES_CYCLE.length];
    const dash = style === 'dashed' ? DASH_CYCLE[1] : DASH_CYCLE[Math.floor(index / SERIES_CYCLE.length) % DASH_CYCLE.length];

    return {
      name: typeof series?.name === 'string' && series.name ? series.name : `series ${index + 1}`,
      style,
      color,
      dash,
      points,
    };
  });
}

/* ------------------------------------------------------------------ *
 * ticks + number formatting
 * ------------------------------------------------------------------ */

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

interface Scale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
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
    // Guard against -0 and floating dust like 0.30000000000000004.
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : Number(value.toFixed(12)));
  }
  return { min: start, max: end, step, ticks };
}

function trimNumber(value: number, decimals: number): string {
  const rounded = Number(value.toFixed(decimals));
  return String(rounded);
}

/** Compact tick label: 240000 -> "240k", 0.00042 -> "0.0004". */
export function formatTick(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs >= 1e9) return `${trimNumber(value / 1e9, 2)}B`;
  if (abs >= 1e6) return `${trimNumber(value / 1e6, 2)}M`;
  if (abs >= 1e4) return `${trimNumber(value / 1e3, 1)}k`;
  if (abs >= 1) return trimNumber(value, abs >= 100 ? 0 : abs >= 10 ? 1 : 2);
  if (abs >= 1e-4) return trimNumber(value, abs >= 1e-2 ? 4 : 5);
  return value.toExponential(1);
}

/** Exact label for the hover tooltip: full precision, thousands grouped. */
export function formatExact(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-4)) return value.toExponential(4);
  const decimals = Number.isInteger(value) ? 0 : abs >= 1 ? 4 : 6;
  const [whole, fraction] = value.toFixed(decimals).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (!fraction) return grouped;
  const trimmed = fraction.replace(/0+$/, '');
  return trimmed ? `${grouped}.${trimmed}` : grouped;
}

/* ------------------------------------------------------------------ *
 * component
 * ------------------------------------------------------------------ */

export interface ChartSvgProps {
  spec: ChartSpec;
  height?: number;
  className?: string;
}

const PAD_LEFT = 58;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 42;
const MIN_WIDTH = 260;
const FALLBACK_WIDTH = 720;

const containerStyle: CSSProperties = {
  position: 'relative',
  width: '100%',
  background: INK_WELL,
  border: '1px solid #1f1f1f',
  borderRadius: 0,
  padding: '10px 10px 8px',
  boxSizing: 'border-box',
};

const legendStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px 14px',
  alignItems: 'center',
  margin: '0 0 6px',
  padding: 0,
  listStyle: 'none',
  fontFamily: 'var(--bs-text, "OpenMono Kinky", ui-monospace, monospace)',
  fontSize: 10.5,
  lineHeight: 1.4,
  letterSpacing: '0.02em',
  color: INK_TICK,
};

const tooltipStyle: CSSProperties = {
  position: 'absolute',
  zIndex: 3,
  pointerEvents: 'none',
  minWidth: 96,
  maxWidth: 240,
  padding: '6px 8px',
  background: '#131211',
  border: '1px solid #343230',
  borderRadius: 0,
  boxShadow: 'none',
  fontFamily: 'var(--bs-text, "OpenMono Kinky", ui-monospace, monospace)',
  fontSize: 10.5,
  lineHeight: 1.5,
  color: INK_TEXT,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
};

function useContainerWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(FALLBACK_WIDTH);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const next = node.clientWidth;
      if (next > 0) setWidth(Math.max(MIN_WIDTH, Math.round(next)));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

interface HoverState {
  seriesIndex: number;
  pointIndex: number;
  x: number;
  y: number;
  cx: number;
  cy: number;
}

export function ChartSvg({ spec, height, className }: ChartSvgProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const width = useContainerWidth(hostRef);
  const gradientId = `dn-bar-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [hover, setHover] = useState<HoverState | null>(null);

  const compact = width < 560;
  const chartHeight = height ?? (compact ? 210 : 300);
  const viewWidth = width;
  const viewHeight = chartHeight;

  const series = useMemo(() => normalizeChartSeries(spec), [spec]);
  const hasData = series.some((s) => s.points.length > 0);
  const usesBars = series.some((s) => s.style === 'bar');

  const xScale = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const s of series) {
      for (const [x] of s.points) {
        if (x < min) min = x;
        if (x > max) max = x;
      }
    }
    if (!Number.isFinite(min)) return buildScale(0, 1, compact ? 4 : 6, false);
    if (usesBars) {
      const span = max - min;
      const pad = span > 0 ? span * 0.06 : Math.abs(max) * 0.1 || 1;
      return buildScale(min - pad, max + pad, compact ? 4 : 6, false);
    }
    return buildScale(min, max, compact ? 4 : 6, false);
  }, [series, usesBars, compact]);

  const yScale = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const s of series) {
      for (const [, y] of s.points) {
        if (y < min) min = y;
        if (y > max) max = y;
      }
    }
    const ref = spec.refLineY;
    if (ref && typeof ref.value === 'number' && Number.isFinite(ref.value)) {
      min = Math.min(min, ref.value);
      max = Math.max(max, ref.value);
    }
    if (!Number.isFinite(min)) return buildScale(0, 1, compact ? 4 : 5, usesBars);
    return buildScale(min, max, compact ? 4 : 5, usesBars);
  }, [series, spec.refLineY, usesBars, compact]);

  const plotLeft = PAD_LEFT;
  const plotTop = PAD_TOP;
  const plotWidth = Math.max(10, viewWidth - PAD_LEFT - PAD_RIGHT);
  const plotHeight = Math.max(10, viewHeight - PAD_TOP - PAD_BOTTOM);

  const sx = useCallback(
    (value: number) => plotLeft + ((value - xScale.min) / (xScale.max - xScale.min || 1)) * plotWidth,
    [plotLeft, plotWidth, xScale.max, xScale.min],
  );
  const sy = useCallback(
    (value: number) => plotTop + (1 - (value - yScale.min) / (yScale.max - yScale.min || 1)) * plotHeight,
    [plotHeight, plotTop, yScale.max, yScale.min],
  );

  const barSeries = useMemo(() => series.filter((s) => s.style === 'bar'), [series]);
  const bandWidth = useMemo(() => {
    if (!usesBars) return 0;
    const values: number[] = [];
    for (const s of barSeries) {
      for (const [x] of s.points) if (!values.includes(x)) values.push(x);
    }
    values.sort((a, b) => a - b);
    if (values.length < 2) return plotWidth / Math.max(1, values.length || 1) / 1.6;
    let minGap = Infinity;
    for (let i = 1; i < values.length; i += 1) {
      const gap = sx(values[i]) - sx(values[i - 1]);
      if (gap > 0 && gap < minGap) minGap = gap;
    }
    return Number.isFinite(minGap) ? minGap : plotWidth / 8;
  }, [barSeries, plotWidth, sx, usesBars]);

  const groupWidth = bandWidth * 0.74;
  const barWidth = barSeries.length > 1 ? Math.max(2, groupWidth / barSeries.length) : Math.max(3, groupWidth);
  const zeroBaseline = yScale.min <= 0 && yScale.max >= 0 ? sy(0) : sy(yScale.min);

  const handlePointer = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width <= 0) return;
      const scale = viewWidth / rect.width;
      const px = (event.clientX - rect.left) * scale;
      const py = (event.clientY - rect.top) * scale;

      if (px < plotLeft - 8 || px > plotLeft + plotWidth + 8 || py < plotTop - 8 || py > plotTop + plotHeight + 8) {
        setHover(null);
        return;
      }

      let best: HoverState | null = null;
      let bestDistance = Infinity;

      for (let si = 0; si < series.length; si += 1) {
        const s = series[si];
        for (let pi = 0; pi < s.points.length; pi += 1) {
          const [x, y] = s.points[pi];
          const cx = sx(x);
          const cy = sy(y);
          let distance: number;
          let hit: boolean;
          if (s.style === 'bar') {
            const half = barWidth / 2 + 3;
            const top = Math.min(cy, zeroBaseline);
            const bottom = Math.max(cy, zeroBaseline);
            hit = Math.abs(px - cx) <= half && py >= top - 6 && py <= bottom + 6;
            distance = Math.abs(py - cy) + Math.abs(px - cx) * 0.25;
          } else {
            distance = Math.hypot(px - cx, py - cy);
            hit = distance <= 26;
          }
          if (hit && distance < bestDistance) {
            bestDistance = distance;
            best = { seriesIndex: si, pointIndex: pi, x, y, cx, cy };
          }
        }
      }

      setHover(best);
    },
    [barWidth, plotHeight, plotLeft, plotTop, plotWidth, series, sx, sy, viewWidth, zeroBaseline],
  );

  const clearHover = useCallback(() => setHover(null), []);

  const maxXTicks = Math.max(2, Math.floor(plotWidth / (compact ? 62 : 84)));
  const xTickFilter = Math.max(1, Math.ceil(xScale.ticks.length / maxXTicks));

  const title = typeof spec.title === 'string' ? spec.title : '';
  const subtitle = typeof spec.subtitle === 'string' ? spec.subtitle : '';
  const xLabel = typeof spec.xLabel === 'string' ? spec.xLabel : '';
  const yLabel = typeof spec.yLabel === 'string' ? spec.yLabel : '';
  const refLine = spec.refLineY && Number.isFinite(spec.refLineY.value) ? spec.refLineY : null;

  const activeSeries = hover ? series[hover.seriesIndex] : null;

  const tooltipLeft = hover ? Math.min(Math.max(hover.cx + 14, 6), Math.max(6, viewWidth - 150)) : 0;
  const tooltipTop = hover ? Math.min(Math.max(hover.cy - 12, 6), Math.max(6, viewHeight - 70)) : 0;

  return (
    <div ref={hostRef} data-dn="chart" className={className} style={containerStyle}>
      {title || subtitle ? (
        <div style={{ margin: '0 0 4px', paddingLeft: 2 }}>
          {title ? (
            <div
              style={{
                fontFamily: 'var(--bs-cond, "OpenMono Cond", var(--bs-text, monospace))',
                fontSize: 11.5,
                fontWeight: 500,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                color: '#f2f2f2',
              }}
            >
              {title}
            </div>
          ) : null}
          {subtitle ? (
            <div style={{ fontSize: 10, color: INK_MUTED, fontStyle: 'italic', marginTop: 2 }}>{subtitle}</div>
          ) : null}
        </div>
      ) : null}

      {series.length > 0 ? (
        <ul style={legendStyle} aria-label="chart legend">
          {series.map((s, index) => (
            <li key={`${s.name}-${index}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <svg width={16} height={8} viewBox="0 0 16 8" aria-hidden="true" style={{ flex: 'none' }}>
                {s.style === 'bar' ? (
                  <rect x={2} y={1} width={12} height={6} fill={s.color} />
                ) : s.style === 'points' ? (
                  <circle cx={8} cy={4} r={3} fill={s.color} />
                ) : (
                  <line
                    x1={0}
                    y1={4}
                    x2={16}
                    y2={4}
                    stroke={s.color}
                    strokeWidth={1.75}
                    strokeDasharray={s.dash}
                  />
                )}
              </svg>
              <span style={{ color: INK_TICK }}>{s.name}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <svg
        role="img"
        aria-label={`${title || 'chart'}${series.length > 0 ? `: ${series.map((s) => s.name).join(', ')}` : ''}`}
        width="100%"
        height={viewHeight}
        viewBox={`0 0 ${viewWidth} ${viewHeight}`}
        preserveAspectRatio="none"
        style={{ display: 'block', width: '100%', height: viewHeight, touchAction: 'pan-y' }}
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={clearHover}
        onPointerCancel={clearHover}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor={BAR_GRADIENT[0]} />
            <stop offset="55%" stopColor={BAR_GRADIENT[1]} />
            <stop offset="100%" stopColor={BAR_GRADIENT[2]} />
          </linearGradient>
        </defs>

        <rect x={0} y={0} width={viewWidth} height={viewHeight} fill={INK_WELL} />

        {/* gridlines */}
        {yScale.ticks.map((tick) => (
          <line
            key={`gy-${tick}`}
            x1={plotLeft}
            y1={sy(tick)}
            x2={plotLeft + plotWidth}
            y2={sy(tick)}
            stroke={tick === 0 ? INK_AXIS : INK_GRID}
            strokeWidth={1}
            shapeRendering="crispEdges"
          />
        ))}

        {/* y ticks */}
        {yScale.ticks.map((tick) => (
          <text
            key={`ty-${tick}`}
            x={plotLeft - 8}
            y={sy(tick)}
            textAnchor="end"
            dominantBaseline="middle"
            fill={INK_TICK}
            fontSize={10}
            fontFamily="var(--bs-text, monospace)"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {formatTick(tick)}
          </text>
        ))}

        {/* x ticks */}
        {xScale.ticks.map((tick, index) =>
          index % xTickFilter === 0 ? (
            <text
              key={`tx-${tick}`}
              x={sx(tick)}
              y={plotTop + plotHeight + 16}
              textAnchor="middle"
              fill={INK_TICK}
              fontSize={10}
              fontFamily="var(--bs-text, monospace)"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {formatTick(tick)}
            </text>
          ) : null,
        )}

        {/* axes */}
        <line
          x1={plotLeft}
          y1={plotTop}
          x2={plotLeft}
          y2={plotTop + plotHeight}
          stroke={INK_AXIS}
          strokeWidth={1}
          shapeRendering="crispEdges"
        />
        <line
          x1={plotLeft}
          y1={plotTop + plotHeight}
          x2={plotLeft + plotWidth}
          y2={plotTop + plotHeight}
          stroke={INK_AXIS}
          strokeWidth={1}
          shapeRendering="crispEdges"
        />

        {/* axis labels */}
        {xLabel ? (
          <text
            x={plotLeft + plotWidth / 2}
            y={viewHeight - 8}
            textAnchor="middle"
            fill={INK_MUTED}
            fontSize={10}
            letterSpacing="0.04em"
            fontFamily="var(--bs-text, monospace)"
          >
            {xLabel}
          </text>
        ) : null}
        {yLabel ? (
          <text
            x={12}
            y={plotTop + plotHeight / 2}
            textAnchor="middle"
            fill={INK_MUTED}
            fontSize={10}
            letterSpacing="0.04em"
            fontFamily="var(--bs-text, monospace)"
            transform={`rotate(-90 12 ${plotTop + plotHeight / 2})`}
          >
            {yLabel}
          </text>
        ) : null}

        {/* horizontal reference line, e.g. pi = 3.1416 */}
        {refLine ? (
          <g>
            <line
              x1={plotLeft}
              y1={sy(refLine.value)}
              x2={plotLeft + plotWidth}
              y2={sy(refLine.value)}
              stroke={INK_MUTED}
              strokeWidth={1}
              strokeDasharray="4 4"
            />
            <text
              x={plotLeft + plotWidth - 4}
              y={sy(refLine.value) - 5}
              textAnchor="end"
              fill={INK_MUTED}
              fontSize={9.5}
              fontFamily="var(--bs-text, monospace)"
            >
              {refLine.label ?? formatExact(refLine.value)}
            </text>
          </g>
        ) : null}

        {/* bars first so points and lines sit on top */}
        {barSeries.map((s) => {
          const seriesIndex = series.indexOf(s);
          const slot = barSeries.indexOf(s);
          const offset = barSeries.length > 1 ? (slot - (barSeries.length - 1) / 2) * barWidth : 0;
          return (
            <g key={`bars-${s.name}-${seriesIndex}`}>
              {s.points.map(([x, y], pointIndex) => {
                const cx = sx(x) + offset;
                const top = Math.min(sy(y), zeroBaseline);
                const height = Math.max(1, Math.abs(zeroBaseline - sy(y)));
                const active = hover?.seriesIndex === seriesIndex && hover.pointIndex === pointIndex;
                return (
                  <rect
                    key={`bar-${pointIndex}`}
                    x={cx - barWidth / 2}
                    y={top}
                    width={Math.max(1, barWidth)}
                    height={height}
                    fill={s.color === INK_PRIMARY ? `url(#${gradientId})` : s.color}
                    fillOpacity={s.color === INK_PRIMARY ? (active ? 1 : 0.92) : active ? 0.85 : 0.6}
                    stroke={active ? INK_SECONDARY : 'none'}
                    strokeWidth={active ? 1 : 0}
                    shapeRendering="crispEdges"
                  />
                );
              })}
            </g>
          );
        })}

        {/* lines */}
        {series.map((s, seriesIndex) =>
          s.style === 'line' || s.style === 'dashed' ? (
            <polyline
              key={`line-${s.name}-${seriesIndex}`}
              points={s.points.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')}
              fill="none"
              stroke={s.color}
              strokeWidth={s.style === 'dashed' ? 1.5 : 1.9}
              strokeDasharray={s.style === 'dashed' ? '5 4' : s.dash}
              strokeLinecap="square"
              strokeLinejoin="miter"
              opacity={0.96}
            />
          ) : null,
        )}

        {/* points (drawn after lines so dots stay visible) */}
        {series.map((s, seriesIndex) =>
          s.style === 'points' || s.style === 'line' || s.style === 'dashed'
            ? s.points.map(([x, y], pointIndex) => {
                const active = hover?.seriesIndex === seriesIndex && hover.pointIndex === pointIndex;
                if (s.style !== 'points' && !active) return null;
                return (
                  <circle
                    key={`pt-${seriesIndex}-${pointIndex}`}
                    cx={sx(x)}
                    cy={sy(y)}
                    r={active ? 4.6 : 3.1}
                    fill={s.color}
                    stroke={INK_WELL}
                    strokeWidth={1}
                  />
                );
              })
            : null,
        )}

        {/* crosshair */}
        {hover ? (
          <line
            x1={hover.cx}
            y1={plotTop}
            x2={hover.cx}
            y2={plotTop + plotHeight}
            stroke={INK_AXIS}
            strokeWidth={1}
            strokeDasharray="3 3"
            pointerEvents="none"
          />
        ) : null}

        {!hasData ? (
          <text
            x={plotLeft + plotWidth / 2}
            y={plotTop + plotHeight / 2}
            textAnchor="middle"
            fill={INK_MUTED}
            fontSize={11}
            fontFamily="var(--bs-text, monospace)"
          >
            no data
          </text>
        ) : null}
      </svg>

      {hover && activeSeries ? (
        <div
          data-dn="chart-tooltip"
          style={{ ...tooltipStyle, left: tooltipLeft, top: tooltipTop }}
          role="status"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: INK_TICK }}>
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: 7,
                height: 7,
                background: activeSeries.color,
                flex: 'none',
              }}
            />
            <span style={{ color: INK_SECONDARY }}>{activeSeries.name}</span>
          </div>
          <div style={{ marginTop: 3, color: INK_TICK }}>
            <span style={{ color: INK_MUTED }}>{xLabel || 'x'}</span>{' '}
            <span style={{ color: INK_TEXT }}>{formatExact(hover.x)}</span>
          </div>
          <div style={{ color: INK_TICK }}>
            <span style={{ color: INK_MUTED }}>{yLabel || 'y'}</span>{' '}
            <span style={{ color: INK_TEXT }}>{formatExact(hover.y)}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default ChartSvg;
