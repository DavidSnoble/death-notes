const START_RE = /^__DN_CELL_START_([A-Za-z0-9_]+)__$/;
const END_RE = /^__DN_CELL_END_([A-Za-z0-9_]+)__$/;
const MIME_RE = /^__DN_MIME__:([^:]+):(.*)$/;
const MIME_B64_RE = /^__DN_MIME_B64__:([^:]+):(.*)$/;
const AT_RE = /at\s+([^:\s]+):(\d+):(\d+)/;
const REJECTED_RE = /rejected\s+([a-z0-9_]+):/;

const JSON_MIMES = new Set([
  'application/json',
  'application/vnd.deathnotes.table+json',
  'application/vnd.deathnotes.chart+json',
  'application/vnd.deathnotes.diagnostic+json',
]);

export function parseDiagnosticString(rendered, lineMap = {}) {
  const text = String(rendered ?? '');
  const at = text.match(AT_RE);
  const rejected = text.match(REJECTED_RE);
  const code = rejected ? rejected[1] : 'error';
  let message = text.split('\n')[0] || text;
  const msgMatch = text.match(/rejected\s+[a-z0-9_]+:\s*(.*?)(?:\s+\([^)]+\))?\s+at\s+/);
  if (msgMatch) message = msgMatch[1].trim();

  let cellId = null;
  let line = 1;
  let column = 1;
  let file = null;
  if (at) {
    file = at[1];
    const fileLine = Number(at[2]);
    column = Number(at[3]);
    line = fileLine;
    const mapped = lineMap[fileLine] || lineMap[String(fileLine)];
    if (mapped && (file === 'main.blood' || file.endsWith('/main.blood') || file === 'main')) {
      cellId = mapped.cellId;
      line = mapped.cellLine;
      // Body statements are emitted with a 4-space indent; hoisted items keep original columns.
      if (mapped.kind === 'stmt' && column > 4) column -= 4;
      if (column < 1) column = 1;
    } else if (file === 'dn.blood' || file.endsWith('/dn.blood')) {
      cellId = null;
    }
  }

  const severity = /warning/i.test(text) && !/rejected/.test(text) ? 'warning' : 'error';
  return {
    severity,
    code,
    message,
    cellId,
    line,
    column,
    rendered: text,
    file,
  };
}

export function parseDiagnostics(input, lineMap = {}) {
  const diagnostics = [];
  const pushRendered = (rendered) => {
    if (!rendered || !String(rendered).trim()) return;
    diagnostics.push(parseDiagnosticString(rendered, lineMap));
  };

  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const list = input.diagnostics;
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === 'string') pushRendered(item);
        else if (item && typeof item === 'object') {
          if (item.rendered) diagnostics.push(parseDiagnosticString(item.rendered, lineMap));
          else diagnostics.push(item);
        }
      }
      return diagnostics;
    }
  }

  const text = String(input ?? '');
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parseDiagnostics(parsed, lineMap);
  } catch {
    // not JSON
  }

  const chunks = text.split(/\n(?=\[(?:load|check|lint|build)\])/);
  if (chunks.length > 1 || AT_RE.test(text) || REJECTED_RE.test(text)) {
    for (const chunk of chunks) pushRendered(chunk.trim());
    return diagnostics;
  }
  return diagnostics;
}

function tryParseJson(payload) {
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

function decodeB64(b64) {
  try {
    return Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function displayOutput(mime, payload) {
  const data = { 'text/plain': payload };
  if (JSON_MIMES.has(mime)) data[mime] = tryParseJson(payload);
  else data[mime] = payload;
  return { outputType: 'display', data };
}

export function parseStdout(stdout) {
  const text = String(stdout ?? '');
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const cells = new Map();
  const order = [];
  let current = null;
  const noise = [];

  const ensure = (id) => {
    if (!cells.has(id)) {
      cells.set(id, { cellId: id, stdout: '', stderr: '', displays: [], lines: [] });
      order.push(id);
    }
    return cells.get(id);
  };

  for (const line of lines) {
    const start = line.match(START_RE);
    if (start) {
      current = start[1];
      ensure(current);
      continue;
    }
    const end = line.match(END_RE);
    if (end) {
      current = null;
      continue;
    }
    if (!current) {
      if (line) noise.push(line);
      continue;
    }
    const bucket = ensure(current);
    const mime = line.match(MIME_RE);
    if (mime) {
      bucket.displays.push({ mime: mime[1], payload: mime[2] });
      continue;
    }
    const mimeB64 = line.match(MIME_B64_RE);
    if (mimeB64) {
      bucket.displays.push({ mime: mimeB64[1], payload: decodeB64(mimeB64[2]), base64: true });
      continue;
    }
    bucket.lines.push(line);
  }

  for (const id of order) {
    const bucket = cells.get(id);
    bucket.stdout = bucket.lines.join('\n');
    if (bucket.stdout) bucket.stdout += '\n';
  }

  return { cells, order, noise, raw: text };
}

export function cellOutputsFromParsed(parsedCell, extras = {}) {
  const outputs = [];
  const stdout = parsedCell?.stdout ?? extras.stdout ?? '';
  const stderr = extras.stderr ?? parsedCell?.stderr ?? '';
  if (stdout) {
    outputs.push({ outputType: 'stream', data: { 'text/plain': stdout } });
  }
  for (const disp of parsedCell?.displays ?? []) {
    outputs.push(displayOutput(disp.mime, disp.payload));
  }
  if (stderr) {
    outputs.push({
      outputType: 'stderr',
      data: { 'text/stderr': stderr, 'text/plain': stderr },
    });
  }
  for (const diag of extras.diagnostics ?? []) {
    outputs.push({
      outputType: 'diagnostic',
      data: {
        'application/vnd.deathnotes.diagnostic+json': diag,
        'text/plain': diag.rendered || diag.message,
      },
    });
  }
  if (extras.error) {
    outputs.push({
      outputType: 'error',
      data: { 'text/plain': extras.error },
    });
  }
  return outputs;
}

export function buildCellResults({
  cellIds,
  parsed,
  stderr = '',
  diagnostics = [],
  status = 'ok',
  durationMs = 0,
  error = null,
}) {
  const results = [];
  const diagByCell = new Map();
  for (const d of diagnostics) {
    const key = d.cellId ?? '_';
    if (!diagByCell.has(key)) diagByCell.set(key, []);
    diagByCell.get(key).push(d);
  }

  const ids = cellIds?.length ? cellIds : parsed?.order ?? [];
  for (const cellId of ids) {
    const bucket = parsed?.cells?.get(cellId) ?? {
      cellId,
      stdout: '',
      stderr: '',
      displays: [],
    };
    const cellDiags = diagByCell.get(cellId) ?? [];
    const cellStatus =
      status === 'cancelled'
        ? 'cancelled'
        : cellDiags.some((d) => d.severity === 'error') || (error && status !== 'ok')
          ? 'error'
          : status;
    const outputs = cellOutputsFromParsed(bucket, {
      diagnostics: cellDiags,
      error: cellStatus === 'error' && cellDiags.length === 0 ? error : null,
    });
    results.push({
      cellId,
      status: cellStatus === 'ok' || cellStatus === 'error' || cellStatus === 'cancelled' ? cellStatus : 'error',
      stdout: bucket.stdout || '',
      stderr: '',
      durationMs,
      outputs,
      diagnostics: cellDiags,
    });
  }

  if (stderr && results.length) {
    const last = results[results.length - 1];
    last.stderr = stderr;
    last.outputs.push({
      outputType: 'stderr',
      data: { 'text/stderr': stderr, 'text/plain': stderr },
    });
  }

  const orphan = diagByCell.get('_') ?? [];
  return { cellResults: results, orphanDiagnostics: orphan };
}

export function remapMainColumns(diagnostic) {
  return diagnostic;
}
