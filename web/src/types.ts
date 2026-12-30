export type CellType = 'code' | 'markdown';

export type CellStatus = 'idle' | 'queued' | 'running' | 'ok' | 'error' | 'cancelled';

export interface Diagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  cellId: string | null;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  rendered: string;
}

export interface TableColumnSpec {
  key: string;
  label: string;
  type?: string;
}

export interface TableSpec {
  title?: string;
  columns: Array<string | TableColumnSpec>;
  rows: Array<Record<string, unknown> | unknown[]>;
}

export interface ChartSeriesSpec {
  name: string;
  style?: 'points' | 'line' | 'dashed' | 'bar';
  color?: 'accent' | 'muted' | 'ink';
  points?: Array<[number, number]>;
  y?: number[];
}

export interface ChartSpec {
  kind: 'scatter' | 'line' | 'bar';
  title?: string;
  subtitle?: string;
  xLabel?: string;
  yLabel?: string;
  x?: number[];
  refLineY?: { value: number; label?: string };
  series: ChartSeriesSpec[];
}

export type OutputType = 'stream' | 'stderr' | 'diagnostic' | 'display' | 'error';

export interface CellOutput {
  outputType: OutputType;
  data: {
    'text/plain'?: string;
    'text/stderr'?: string;
    'text/html'?: string;
    'text/markdown'?: string;
    'image/svg+xml'?: string;
    'application/json'?: unknown;
    'application/vnd.deathnotes.diagnostic+json'?: Diagnostic;
    'application/vnd.deathnotes.table+json'?: TableSpec;
    'application/vnd.deathnotes.chart+json'?: ChartSpec;
    [mime: string]: unknown;
  };
}

export interface NotebookCell {
  id: string;
  type: CellType;
  source: string;
  outputs?: CellOutput[];
  executionCount?: number | null;
  durationMs?: number | null;
  status?: CellStatus;
}

export interface NotebookMetadata {
  title: string;
  slug: string;
  description: string;
  author: string;
  tags?: string[];
  bloodVersion: string;
  createdAt: string;
  updatedAt?: string;
  extra?: Record<string, unknown>;
}

export interface NotebookFile {
  name: string;
  content: string;
}

export interface NotebookDoc {
  schemaVersion: 1;
  kind: 'deathnote';
  metadata: NotebookMetadata;
  files?: NotebookFile[];
  cells: NotebookCell[];
}

export interface NotebookSummary {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  bloodVersion: string;
  cellCount?: number;
}

export interface HealthResponse {
  ok: boolean;
  schemaVersion: number;
  bloodVersion: string;
  kernel: 'ready' | 'busy' | 'dead';
  sandbox?: string;
}

export type ExecuteMode = 'cell' | 'all' | 'above';

export interface ExecuteRequest {
  sessionId: string;
  mode: ExecuteMode;
  targetCellId?: string;
  cells: Array<{ id: string; type: CellType; source: string }>;
  files?: NotebookFile[];
  timeoutMs?: number;
}

export interface CellDoneEvent {
  cellId: string;
  status: 'ok' | 'error' | 'cancelled';
  executionCount: number | null;
  durationMs: number;
  outputs: CellOutput[];
  diagnostics?: Diagnostic[];
}

export interface KernelEventHandlers {
  onStatus?: (ev: { jobId: string; cellId: string; status: 'queued' | 'running' }) => void;
  onStdout?: (ev: { cellId: string; text: string }) => void;
  onStderr?: (ev: { cellId: string; text: string }) => void;
  onDiagnostic?: (ev: Diagnostic) => void;
  onDisplay?: (ev: { cellId: string; output: CellOutput }) => void;
  onCellDone?: (ev: CellDoneEvent) => void;
  onDone?: (ev: { jobId: string; status: 'ok' | 'error' | 'cancelled'; cached?: boolean; compileMs?: number; runMs?: number }) => void;
  onFail?: (ev: { jobId: string; error: string; message: string }) => void;
  onJobLost?: (ev: { jobId: string }) => void;
}
