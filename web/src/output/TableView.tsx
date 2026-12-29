/**
 * Hairline table renderer for `application/vnd.deathnotes.table+json`.
 *
 * blood-lang.org table language: `#666` 11px headers over a `#262626` rule,
 * `#c8c8c8` cells over `#151515` row rules, `tabular-nums`, numbers right
 * aligned. The wrapper scrolls on its own so a wide table never widens the page
 * at 390px. Rows are capped at 500 with a summary footer.
 */

import type { CSSProperties } from 'react';
import type { TableColumnSpec, TableSpec } from '../types';

export const MAX_TABLE_ROWS = 500;

const HEADER_RULE = '#262626';
const ROW_RULE = '#151515';
const HEADER_INK = '#666';
const CELL_INK = '#c8c8c8';
const MUTED_INK = '#686868';

const wrapStyle: CSSProperties = {
  width: '100%',
  maxWidth: '100%',
  overflowX: 'auto',
  background: '#050505',
  border: '1px solid #1f1f1f',
  borderRadius: 0,
  WebkitOverflowScrolling: 'touch',
  boxSizing: 'border-box',
};

const tableStyle: CSSProperties = {
  borderCollapse: 'collapse',
  borderSpacing: 0,
  minWidth: '100%',
  width: 'max-content',
  fontFamily: 'var(--bs-text, "OpenMono Kinky", ui-monospace, monospace)',
  fontSize: 12,
  lineHeight: 1.55,
  color: CELL_INK,
  fontVariantNumeric: 'tabular-nums lining-nums',
  fontFeatureSettings: '"calt" 1',
};

const headerCellStyle: CSSProperties = {
  padding: '7px 12px',
  textAlign: 'left',
  fontWeight: 500,
  fontSize: 11,
  letterSpacing: '0.04em',
  color: HEADER_INK,
  borderBottom: `1px solid ${HEADER_RULE}`,
  whiteSpace: 'nowrap',
  background: '#050505',
  position: 'sticky',
  top: 0,
};

const cellStyle: CSSProperties = {
  padding: '5px 12px',
  borderBottom: `1px solid ${ROW_RULE}`,
  whiteSpace: 'nowrap',
  color: CELL_INK,
};

export interface TableViewProps {
  spec: TableSpec;
  className?: string;
}

interface ResolvedColumn {
  key: string;
  label: string;
  type?: string;
  numeric: boolean;
  /** Position in the declared column list — the index to use for array rows. */
  index: number;
}

const NUMERIC_TYPE = /^(?:u8|u16|u32|u64|i8|i16|i32|i64|f32|f64|int|float|number|decimal|num)$/i;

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
    // Infer from the first object row, or index the first array row.
    const first = rows[0];
    if (Array.isArray(first)) {
      for (let i = 0; i < first.length; i += 1) {
        columns.push({ key: String(i), label: String(i), numeric: false, index: i });
      }
    } else if (first && typeof first === 'object') {
      let i = 0;
      for (const key of Object.keys(first as Record<string, unknown>)) {
        columns.push({ key, label: key, numeric: false, index: i });
        i += 1;
      }
    }
  }

  // Upgrade numeric alignment from the data itself when no type was declared.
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

function readCell(row: Record<string, unknown> | unknown[], column: ResolvedColumn): unknown {
  if (Array.isArray(row)) return row[column.index];
  return row?.[column.key];
}

export function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    if (Number.isInteger(value)) return value.toLocaleString('en-US');
    const abs = Math.abs(value);
    if (abs !== 0 && (abs >= 1e7 || abs < 1e-4)) return value.toExponential(4);
    return value.toLocaleString('en-US', { maximumFractionDigits: abs >= 1 ? 4 : 6 });
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function TableView({ spec, className }: TableViewProps) {
  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  const columns = resolveColumns(spec, rows);
  const visibleRows = rows.slice(0, MAX_TABLE_ROWS);
  const hidden = rows.length - visibleRows.length;
  const title = typeof spec.title === 'string' ? spec.title : '';

  if (columns.length === 0) {
    return (
      <div data-dn="table" className={className} style={{ ...wrapStyle, padding: '10px 12px' }}>
        <span style={{ fontSize: 11, color: MUTED_INK }}>empty table</span>
      </div>
    );
  }

  return (
    <div data-dn="table" className={className} style={wrapStyle}>
      {title ? (
        <div
          style={{
            padding: '8px 12px 4px',
            fontFamily: 'var(--bs-cond, "OpenMono Cond", var(--bs-text, monospace))',
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            color: '#f2f2f2',
          }}
        >
          {title}
        </div>
      ) : null}
      <table style={tableStyle}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                style={{ ...headerCellStyle, textAlign: column.numeric ? 'right' : 'left' }}
                title={column.type ? `${column.label}: ${column.type}` : column.label}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((column) => {
                const value = readCell(row, column);
                return (
                  <td
                    key={column.key}
                    style={{
                      ...cellStyle,
                      textAlign: column.numeric ? 'right' : 'left',
                      color: value === null || value === undefined ? MUTED_INK : CELL_INK,
                    }}
                  >
                    {formatCellValue(value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {visibleRows.length === 0 ? (
        <div style={{ padding: '8px 12px', fontSize: 11, color: MUTED_INK }}>no rows</div>
      ) : null}
      {hidden > 0 ? (
        <div
          style={{
            padding: '6px 12px 7px',
            fontSize: 10.5,
            color: MUTED_INK,
            fontStyle: 'italic',
            borderTop: `1px solid ${ROW_RULE}`,
          }}
        >
          {hidden.toLocaleString('en-US')} more row{hidden === 1 ? '' : 's'} not shown
        </div>
      ) : null}
    </div>
  );
}

export default TableView;
