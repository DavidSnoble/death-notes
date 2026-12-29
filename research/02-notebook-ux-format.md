# Death Notes — Notebook UX, Format, Editor, Outputs, Kernel Contract

**Role:** `grok-notebook-ux`  
**Swarm:** `death-notes-2026-12-29`  
**Status:** Wave 0 research spec  
**Audience:** implementers of the Death Notes web app  
**Language:** Blood `0.0.26` (`anomalyco/blood`, official site [https://blood-lang.org](https://blood-lang.org))  
**Owned file:** `research/02-notebook-ux-format.md`

This spec locks the notebook document format, browser persistence, interactive UX, editor, rich-output renderer, and the frontend/backend HTTP contract. Kernel stitching and process isolation belong to `grok-blood-arch`; visual tokens belong to `grok-bloodlang-design`; example cell source belongs to `grok-blood-examples`. Peer answers received during Wave 0 are folded in below.

---

## 0. Non-negotiable facts

1. Official language site is **`https://blood-lang.org`**. `https://bloodlang.org` returned HTTP 500 / DNS failure during scouting. UI copy, about links, and syntax docs point at `blood-lang.org`.
2. Local compiler probed for this spec: `blood 0.0.26 (#9278c48e, store vintage #33f2e756)`.
3. Blood 0.0.26 is **not** an algebraic-effect notebook language. Do **not** highlight or document `effect`, `perform`, `handle`, `resume`, `module`, `region`, or `let mut` as current keywords.
4. Current effect surface is services: `needs { S }`, `provide { L } { .. }`, `service`, `layer`, `bundle`, `fails` / `fail` / `try` / `catch`.
5. Print path: `std.sys.Stdio.write_out(s)?`. Kernel synthesizes `pub fn main() needs { std.sys.Stdio } fails { std.sys.IoError }`. **User cells must not declare `fn main`** (`grok-blood-arch`).
6. Execution host is **server-side native `blood 0.0.26`** (`--dev`). WASM is a future adapter with the same JSON shapes, not v1.
7. `blood --json --format=json check` currently returns `diagnostics` as **rendered strings**, not structured spans. Example:

   ```text
   [check] rejected type_mismatch: expected `u64`, found `str` (probe.main) at main.blood:6:20 (expr 3)
    --> main.blood:6:20
     |
   6 |     let x = add(1, "two")
   ```

   The kernel **must** parse these into cell-local diagnostics before they reach the UI. Line numbers in compiler output are **stitched-file** lines; map with `cellLineRanges`.
8. Design chrome consumes locked tokens from `research/03-bloodlang-design-system.md`. Do not invent a second palette. No green success color. Radius `0`. Fonts: OpenMono Kinky body/code, OpenMono Cond headings, Anton wordmark.

   ```css
   :root {
     --dn-bg: var(--bs-ground, #0a0a0a);
     --dn-surface: var(--bs-surface, #131211);
     --dn-well: #050505;
     --dn-fg: var(--bs-ink, #f4f2ee);
     --dn-muted: #8a8a8a;
     --dn-accent: var(--bs-red, #dc1f3a);
     --dn-warn: var(--bs-red-bright, #ff4258);
     --dn-border: var(--bs-rule-strong, #343230);
     --dn-mono: "OpenMono Kinky", "IBM Plex Mono", ui-monospace, monospace;
     --dn-radius: 0;
   }
   ```

---

## 1. Prior-art comparison and format choice

| System | On-disk form | Git | Outputs in file | Human edit | Lesson for Death Notes |
|---|---|---|---|---|---|
| Jupyter `.ipynb` | JSON, `nbformat` 4.x | Poor: base64 outputs, execution counts, list-of-strings `source` | Yes | Painful | Keep MIME-bundle idea; drop list-of-strings, volatile UI metadata, and required outputs |
| Marimo | Plain `.py` (cells as functions) | Excellent | No (cache in `__marimo__/`) | Excellent | Git-friendliness and “notebook is a program”; Blood still needs a structured cell list + optional outputs |
| Starboard | Plaintext percent format `.nb` / `.sbnb` | Excellent | No | Excellent | YAML frontmatter + cell delimiters; Blood comments are `//`, so a percent format is possible later, not v1 |
| Observable | HTML `<notebook>` + one `<script>` per cell | Good | No | Good | Stable cell `id`, markdown vs code types; HTML is a poor Blood source container |
| Livebook `.livemd` | Valid Markdown + HTML comments | Excellent | Optional text | Excellent | Title heading + markdown/code split; comments-as-metadata is clever but weak for rich JSON outputs |
| blood.tools playground / bloodwork / blood-repl / bloodnote | Single file or native desktop | n/a | n/a | Editor only | No browser notebook document. Death Notes differentiates on `.dnb.json`, cells, markdown, persistence, share/reset |

**Decision:** Death Notes v1 uses **pretty, versioned JSON** as the canonical notebook document, with strict serialization rules that keep git diffs small. A standalone `.blood` export covers “this notebook is a program.” A future `.dnb.md` percent/markdown twin is out of scope for schemaVersion 1.

Why JSON anyway:

- Cells have stable ids, types, and optional rich outputs (tables, chart specs, SVG).
- The browser app, REST API, and localStorage all want one document model.
- Git pain in `.ipynb` comes from *serialization choices*, not from JSON itself. Death Notes forbids those choices.

Canonical extension: **`.dnb.json`**  
Import aliases: **`.dnb`**, **`.deathnote.json`** (same JSON bytes)  
MIME: `application/vnd.deathnotes.notebook+json`  
Program export: **`.blood`**

---

## 2. Document schema (`schemaVersion: 1`)

### 2.1 Serialization rules (git-friendly)

Writers **must**:

- UTF-8, `\n` newlines, trailing newline at EOF
- 2-space indent
- Object keys in the order listed in this spec
- `source` as a **single JSON string**, never Jupyter’s `string[]`
- Omit keys whose value is the default (`outputs: []`, `executionCount: null`, `durationMs: null`, `status: "idle"`, empty `tags`)
- Never store editor UI state (`collapsed`, `scrolled`, cursor, scrollTop)
- Never store base64 PNG/JPEG in curated git examples; charts are specs, figures are SVG
- Keep cell `id` stable across edits; generate a new id only on create/duplicate

Readers **must**:

- Accept missing optional fields and fill defaults
- Reject unknown `schemaVersion` greater than 1 with a clear error
- Accept import of `.dnb.json`, `.dnb`, and `.deathnote.json`
- Ignore unknown extra keys (forward compatible) but round-trip them under `metadata.extra` if present at top level

Two export modes:

| Mode | Used by | Contents |
|---|---|---|
| `source` | git, curated examples, “Export .dnb.json (source)” | metadata + cells with `id`, `type`, `source` only |
| `session` | localStorage, “Export .dnb.json (with outputs)” | full runtime fields |

Default download from the toolbar is `session`. Curated notebooks committed to the repo use `source`.

### 2.2 Top-level object

```json
{
  "schemaVersion": 1,
  "kind": "deathnote",
  "metadata": {
    "title": "Linear regression on house prices",
    "slug": "house-prices-linear-regression",
    "description": "Fit a line to a tiny house-price table in pure Blood.",
    "author": "Death Notes",
    "tags": ["regression", "stdlib", "charts"],
    "bloodVersion": "0.0.26",
    "createdAt": "2026-12-29T21:00:00Z",
    "updatedAt": "2026-12-29T21:00:00Z"
  },
  "cells": []
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `schemaVersion` | `1` | yes | integer |
| `kind` | `"deathnote"` | yes | distinguishes random JSON |
| `metadata.title` | string | yes | 1–120 chars |
| `metadata.slug` | string | yes | `^[a-z0-9]+(?:-[a-z0-9]+)*$`, unique in the curated catalog |
| `metadata.description` | string | yes | may be `""` |
| `metadata.author` | string | yes | may be `""` |
| `metadata.tags` | string[] | no | lowercase, unique, max 12 |
| `metadata.bloodVersion` | string | yes | compiler the notebook was authored against |
| `metadata.createdAt` | ISO-8601 UTC | yes | |
| `metadata.updatedAt` | ISO-8601 UTC | no | writer sets on save |
| `cells` | Cell[] | yes | ordered, min 1 |

### 2.3 Cell object

```json
{
  "id": "c_7f3a91c2",
  "type": "code",
  "source": "pub fn mse(y: f64, yhat: f64) -> f64 {\n    let d = y - yhat\n    d * d\n}\n",
  "outputs": [],
  "executionCount": null,
  "durationMs": null,
  "status": "idle"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | `^c_[a-z0-9]{8,16}$`, unique in the notebook |
| `type` | `"code"` \| `"markdown"` | yes | no raw cells in v1 |
| `source` | string | yes | may be `""` |
| `outputs` | Output[] | no | code cells only; markdown cells omit |
| `executionCount` | integer \| null | no | Jupyter-style; `null` = never run |
| `durationMs` | integer \| null | no | last compile+run wall time |
| `status` | CellStatus | no | default `"idle"` |

`CellStatus`:

```text
idle | queued | running | ok | error | cancelled
```

Markdown cells never execute. Their `source` is GitHub-flavored Markdown. Toggle edit/preview is UI state, not stored.

### 2.4 Output object

Every output is a MIME bundle with a required `text/plain` fallback:

```json
{
  "outputType": "display",
  "data": {
    "text/plain": "mse = 12.5",
    "application/vnd.deathnotes.chart+json": {
      "kind": "scatter",
      "title": "price vs sqft",
      "xLabel": "sqft",
      "yLabel": "price",
      "series": [{ "name": "homes", "points": [[1200, 240000], [1500, 310000]] }]
    }
  }
}
```

| `outputType` | Meaning |
|---|---|
| `stream` | stdout chunk; `data["text/plain"]` |
| `stderr` | stderr / compiler text; `data["text/plain"]` |
| `diagnostic` | structured Blood diagnostic; see §6 |
| `display` | rich result; renderer picks the richest MIME it understands |
| `error` | runtime trap / kernel failure |

`data` keys allowed in v1:

| MIME | Renderer |
|---|---|
| `text/plain` | monospace pre, wrap, preserve spaces |
| `text/stderr` | same, error color |
| `application/vnd.deathnotes.diagnostic+json` | diagnostic card + gutter marker |
| `text/html` | sanitized HTML (DOMPurify; no script, no iframe, no event handlers) |
| `image/svg+xml` | inline SVG after sanitize (no `<script>`, no external href) |
| `text/markdown` | same Markdown renderer as markdown cells |
| `application/vnd.deathnotes.table+json` | HTML table, sticky header, numeric columns right-aligned |
| `application/vnd.deathnotes.chart+json` | interactive SVG chart (§6.3) |
| `application/json` | pretty-printed JSON fallback (`grok-blood-arch` allows this) |

Unknown MIME types fall back to `text/plain` if present, else a one-line “unsupported output” chip.

Kernel stdout wire format (not shown raw in the UI): `__DN_CELL_START_<id>__` / `__DN_CELL_END_<id>__` and `__DN_MIME__:<mime>:<payload>`. The API adapter converts those lines into `Output` objects before SSE.

### 2.5 JSON Schema (normative excerpt)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://deathnotes.dsnoble.com/schema/dnb-1.json",
  "type": "object",
  "required": ["schemaVersion", "kind", "metadata", "cells"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "kind": { "const": "deathnote" },
    "metadata": {
      "type": "object",
      "required": ["title", "slug", "description", "author", "bloodVersion", "createdAt"],
      "properties": {
        "title": { "type": "string", "minLength": 1, "maxLength": 120 },
        "slug": { "type": "string", "pattern": "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
        "description": { "type": "string" },
        "author": { "type": "string" },
        "tags": { "type": "array", "items": { "type": "string" }, "uniqueItems": true, "maxItems": 12 },
        "bloodVersion": { "type": "string" },
        "createdAt": { "type": "string" },
        "updatedAt": { "type": "string" }
      }
    },
    "cells": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "required": ["id", "type", "source"],
        "properties": {
          "id": { "type": "string", "pattern": "^c_[a-z0-9]{8,16}$" },
          "type": { "enum": ["code", "markdown"] },
          "source": { "type": "string" },
          "outputs": { "type": "array" },
          "executionCount": { "type": ["integer", "null"], "minimum": 1 },
          "durationMs": { "type": ["integer", "null"], "minimum": 0 },
          "status": { "enum": ["idle", "queued", "running", "ok", "error", "cancelled"] }
        }
      }
    }
  }
}
```

### 2.6 Minimal valid notebook

```json
{
  "schemaVersion": 1,
  "kind": "deathnote",
  "metadata": {
    "title": "Hello Blood",
    "slug": "hello-blood",
    "description": "Write a line to stdout.",
    "author": "Death Notes",
    "tags": ["intro"],
    "bloodVersion": "0.0.26",
    "createdAt": "2026-12-29T21:00:00Z"
  },
  "cells": [
    {
      "id": "c_hello001",
      "type": "markdown",
      "source": "# Hello Blood\n\nRun the next cell with **Shift+Enter**."
    },
    {
      "id": "c_hello002",
      "type": "code",
      "source": "std.sys.Stdio.write_out(\"hello from blood\\n\")?\n"
    }
  ]
}
```

---

## 3. Import, export, `.blood` program export

### 3.1 Import `.dnb.json`

1. Parse JSON. Fail with a toast if invalid.
2. Validate `schemaVersion` and `kind`.
3. Normalize cells: assign missing ids, coerce `source` arrays to strings if a foreign file sneaks in, drop unknown cell types with a warning.
4. Open as a **local fork**: slug becomes `local-<originalSlug or imported>`, `forkedFrom` recorded in localStorage, never overwrite a curated original.

### 3.2 Export `.dnb.json`

Filename: `{slug}.dnb.json`.  
`source` mode strips runtime fields. `session` mode keeps outputs.

### 3.3 Export standalone `.blood`

Goal: a file a user can `blood check` / `blood run` after dropping it into a Blood package. The exporter does **not** invent a kernel protocol; it emits readable Blood plus cell markers.

Algorithm:

1. Emit a header:

   ```blood
   // Death Notes export
   // title: Hello Blood
   // slug: hello-blood
   // schemaVersion: 1
   // bloodVersion: 0.0.26
   ```

2. Emit `namespace notebook` (kernel lock: one namespace, `package.blood` entry `notebook.main`).
3. Hoist declaration items from code cells: `fn` / `struct` / `enum` / `const` / `type` / `service` / `layer` / `impl` / `trait`. Prefix each hoisted block with `// --- cell {id} ---`.
4. Markdown cells become `//` comments.
5. Stitch remaining executable statements, in cell order, into:

   ```blood
   pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError } {
       // --- cell {id} ---
       ...
       0
   }
   ```

6. Reject / strip any user `fn main` in cells and emit `// warning: cell {id} declared main; kernel synthesizes notebook.main`.
7. Module-scope `let` is a Blood parse error; those bindings belong in the synthesized `main`.

The `.blood` export should match the kernel stitch closely enough that `blood run` of the export behaves like Run All. Display MIME wire lines (`__DN_MIME__:...`) are a kernel runtime detail and stay out of the user export unless the cell itself printed them.

### 3.4 Blank notebook template

Title `Untitled`, slug `untitled`, one markdown cell (`# Untitled`) and one empty code cell. `bloodVersion` = `/api/health.bloodVersion`.

---

## 4. Persistence, URL sharing, reset-to-original

Users editing in the browser must not lose work. Curated examples must remain resettable.

Server persistence model (answer for hosting): curated `.dnb.json` files are **read-only** assets served by `GET /api/notebooks` and `GET /api/notebooks/:slug` from `NOTEBOOKS_DIR`. Validate `:slug` as `^[a-z0-9]+(?:-[a-z0-9]+)*$` before joining paths. User edits, blanks, imports, and forks live in **browser localStorage**. The Node service does **not** store user notebooks and needs no `StateDirectory`. Kernel compile/run still needs **ephemeral scratch** (`PrivateTmp` / per-session temp dirs) for Blood packages; that is not durable user data.

### 4.1 localStorage keys

```text
dn.v1.index                  -> { notebooks: [{ id, slug, title, updatedAt, kind }] }
dn.v1.nb.<id>                -> session-mode notebook JSON
dn.v1.orig.<slug>            -> hash of the curated original at last fetch
dn.v1.ui                     -> { lastOpenId, sidebarOpen, mdPreviewByCell }
```

`<id>` is `curated:<slug>` for an opened example, `local:<uuid>` for blanks/imports/forks.

Autosave: debounce **400 ms** after any cell source or structure change. Also save on `visibilitychange` and `beforeunload`. Quota errors surface a persistent banner: “Local save failed — export .dnb.json now.”

### 4.2 Load order

For route `/n/:slug`:

1. Fetch `GET /api/notebooks/:slug` (curated original).
2. If `dn.v1.nb.curated:<slug>` exists **and** its source hash differs from the original, load the local copy and show a chip: **Edited locally**.
3. **Reset to original** deletes `dn.v1.nb.curated:<slug>`, reloads the fetched original, clears outputs, restarts the kernel session.

Blank / import notebooks live only under `local:` ids until exported.

### 4.3 Routes

| Route | Meaning |
|---|---|
| `/` | explorer + last notebook or welcome |
| `/n/:slug` | curated example |
| `/n/local/:id` | local blank, import, or fork |
| `/share` | reads `#z=` payload |

### 4.4 URL sharing

Share copies a URL. Payload is **source-mode** notebook JSON, deflated, base64url, in the hash:

```text
https://<host>/share#z=<base64url(deflate(sourceJson))>
```

Rules:

- Hash, not query, so servers/logs do not store notebook source.
- If compressed payload > **12_000** characters, do not put it in the URL. Toast: “Notebook too large to share as a link — download .dnb.json.”
- Opening `/share#z=...` creates a `local:` fork. It never writes over a curated slug.
- Outputs are omitted from share links (size + stale results).

### 4.5 Fork

**Fork** on a curated notebook copies current cells to `local:<uuid>`, sets title `"{title} (fork)"`, navigates to `/n/local/:id`. Original curated file on disk is untouched.

---

## 5. Interactive UX and keyboard ergonomics

Jupyter-familiar commands, modern always-edit chrome. No modal command mode required (hostile on mobile). A command palette (`Ctrl/Cmd+K`) lists every action.

### 5.1 Layout (desktop ≥ 960 px)

```text
┌──────── sidebar 260px ────────┬──────────── notebook ────────────┐
│ Death Notes                   │ title · kernel pill · timing     │
│ [New] [Import]                │ [Run All] [Stop] [Restart] […]   │
│ examples                      │                                  │
│  hello-blood                  │ [ ] code cell                    │
│  house-prices-…               │     gutter  editor               │
│ local                         │     outputs                      │
│  untitled                     │ [markdown preview]               │
└───────────────────────────────┴──────────────────────────────────┘
```

Sidebar: curated catalog from `GET /api/notebooks`, local notebooks from the index, Import, New.

Toolbar (always visible): Run All, Run Above, Stop, Restart & Clear Outputs, Reset to Original (curated only), Export `.dnb.json`, Export `.blood`, Share, Fork.

Kernel pill: `idle` / `busy` / `dead` plus `bloodVersion`.

### 5.2 Cell chrome

Each code cell:

```text
[3]  142 ms   ▶
     <CodeMirror>
     ── outputs ──
```

Gutter prompt:

| State | Prompt |
|---|---|
| never run | `[ ]` |
| running | `[*]` |
| success | `[n]` where `n = executionCount` |
| error | `[n]` in accent/error color |
| cancelled | `[ ]` plus “cancelled” |

Timing badge: `142 ms` after a finished run (compile+run wall time from the kernel). Hidden while running.

Cell hover/focus actions: run, add code above/below, add markdown above/below, move up/down, duplicate, delete. Markdown cells add **Edit / Preview**.

Diagnostics: crimson underline (`#dc1f3a` / `#ff4258`) on the exact cell-local line/column, plus a diagnostic card in the output area. Clicking a card focuses that line. Success is off-white ink, never green. Focused cell: inset 2px left rail `#dc1f3a`. Kernel pill is a square chip.

### 5.3 Keyboard map

| Shortcut | Action |
|---|---|
| `Shift+Enter` | run cell, advance to next (insert code cell if last) |
| `Ctrl+Enter` / `Cmd+Enter` | run cell in place |
| `Alt+Enter` | run cell, insert code cell below |
| `Ctrl/Cmd+S` | save now + download is **not** implied; persist localStorage |
| `Ctrl/Cmd+K` | command palette |
| `Ctrl/Cmd+Shift+Enter` | Run All |
| `Esc` then `Esc` | Stop / cancel in-flight job |
| `A` / `B` when focus is on cell chrome, not editor | add cell above / below |
| `M` / `Y` on cell chrome | convert markdown / code |
| `D` `D` on cell chrome | delete cell |
| `Ctrl/Cmd+Shift+↑/↓` | move cell |
| `Ctrl/Cmd+/` | toggle `//` comment in code cell |

Inside CodeMirror, typing always edits. `Shift+Enter` is captured by the notebook, not inserted as a newline.

### 5.4 Run semantics (UX contract)

The UI sends the full ordered cell list plus a target. It does **not** stitch Blood itself.

| Action | Request |
|---|---|
| Run cell K | execute cells that the kernel needs so K’s names resolve; display K’s outputs; earlier cells keep prior outputs unless the kernel reports they were re-executed |
| Run All | execute every code cell top to bottom; stream per-cell results |
| Run Above | execute code cells strictly above the focused cell |
| Stop | cancel the in-flight job; running cell → `cancelled` |
| Restart & Clear Outputs | new `sessionId`, all outputs `[]`, all `executionCount` null, all `status` idle |
| Reset to Original | curated only; §4.2 |

While a job is running: Run buttons disable, Stop enables, the active cell shows `[*]`.

**Locked with `grok-blood-arch`:** sequential cumulative stitch + Restart. Blood is compiled and store-backed. Module-scope `let` is a parse error. Run cell K = stitch code cells 1..K, compile, run the whole program. No persistent REPL heap. Namespace `notebook`. Kernel synthesizes `main`. Reactive Marimo/Observable dataflow is out of scope for v1.

### 5.5 Markdown cells

Default view: preview. Click or `Enter` on the cell enters edit. Blur or `Shift+Enter` returns to preview. Markdown is sanitized. No raw HTML execution.

### 5.6 Empty / error / busy states

- Catalog fetch fail: sidebar error + Retry.
- Kernel dead: banner “Kernel unavailable” + Retry health.
- Check/execute timeout: cell `error`, output “timed out after N s”.
- Cancel: cell `cancelled`, outputs preserved from last successful run.

### 5.7 Mobile `390×844`

Hard requirements:

- `document.documentElement.scrollWidth <= 390` (zero horizontal overflow)
- Sidebar is an overlay drawer, closed by default, hamburger in the top bar
- Toolbar wraps to two rows; no horizontally scrolling button strip
- CodeMirror `lineWrapping: true` below 720 px
- Touch targets ≥ 44×44 CSS px
- Cell action icons collapse into a `⋯` menu
- Output tables scroll **inside** the output pane (`overflow-x: auto` on the table wrapper only)
- Charts resize to `min(100%, 390px - 32px)` width
- No hover-only controls

QA gate: Chromium screenshot at `390×844` and desktop `1280×800`, 0 overflow px, 0 console errors.

---

## 6. Rich output renderer and chart spec

### 6.1 Render priority

For a `display` bundle, pick the first present MIME in this order:

1. `application/vnd.deathnotes.chart+json`
2. `application/vnd.deathnotes.table+json`
3. `image/svg+xml`
4. `text/html`
5. `text/markdown`
6. `text/plain`

Always keep `text/plain` in the bundle for copy and accessibility.

### 6.2 Diagnostic object

```json
{
  "severity": "error",
  "code": "type_mismatch",
  "message": "expected `u64`, found `str`",
  "cellId": "c_hello002",
  "line": 6,
  "column": 20,
  "endLine": 6,
  "endColumn": 25,
  "rendered": "[check] rejected type_mismatch: ..."
}
```

`line` / `column` are **1-based and cell-local**. The kernel maps synthesized `main.blood:LINE:COL` back through `cellLineRanges: [{cellId, startLine, endLine}]`: `cellLine = fileLine - startLine + 1`. Inject `// @dnb-cell:<id>` markers so a drifted map can still recover `cellId`. The UI never sees package paths.

Parser for compiler strings (first `at file:line:col` match per diagnostic):

```text
at\s+(?<file>[^\s:]+):(?<line>\d+):(?<col>\d+)
rejected (?P<code>[a-z0-9_]+):
```

### 6.3 Table spec

```json
{
  "columns": [
    { "key": "sqft", "label": "sqft", "type": "u64" },
    { "key": "price", "label": "price", "type": "f64" }
  ],
  "rows": [
    { "sqft": 1200, "price": 240000.0 },
    { "sqft": 1500, "price": 310000.0 }
  ]
}
```

Max 500 rows rendered; remainder summarized as “N more rows”.

### 6.4 Chart spec (interactive SVG)

```json
{
  "kind": "line",
  "title": "fit",
  "xLabel": "sqft",
  "yLabel": "price",
  "series": [
    { "name": "observed", "points": [[1200, 240000], [1500, 310000]] },
    { "name": "fit", "points": [[1200, 238000], [1800, 360000]] }
  ]
}
```

`kind`: `line` | `bar` | `scatter`.

Renderer requirements:

- Inline SVG, crisp at devicePixelRatio 2
- Axes, ticks, title, legend
- Hover/tap tooltip with series name + x/y
- Colors from design tokens (accent + 4 categorical fallbacks derived from fg/muted, not a rainbow)
- No canvas-only charts; SVG is selectable and screenshot-friendly
- Width 100% of the output pane, height 240 desktop / 200 mobile

House-prices example should emit at least one scatter of observations plus a fitted line.

### 6.5 HTML / SVG sanitizer

- HTML: DOMPurify defaults + forbid `style` URLs, `iframe`, `object`, `form`
- SVG: allow shape/text/path; strip `script`, `foreignObject`, event attributes, external `href`

---

## 7. Code editor and Blood highlighting

### 7.1 Choice: CodeMirror 6

| Criterion | CodeMirror 6 | Monaco |
|---|---|---|
| Bundle | ~170 KB gzip with basic setup + one language | ~1.2 MB gzip JS plus CSS/fonts |
| Mobile | First-class touch | Officially not a mobile editor |
| Theming | CSS / HighlightStyle, easy to bind `--bs-*` tokens | VS Code theme model, heavier to restyle |
| Custom language | `StreamLanguage.define` tokenizer | Monarch |
| Build | Modular ESM, fast | Worker + AMD/ESM complexity |

**Lock:** CodeMirror 6 for every code cell. One `EditorView` per visible code cell; destroy views for offscreen cells if notebook length > 40 cells.

Existing Blood assets (`anomalyco/blood` TextMate grammar `source.blood`, `aewing/monaco-blood` Monarch, tree-sitter-blood) are useful references for the keyword list. They do not change the editor choice: Monaco fails the mobile `390×844` gate and costs ~1 MB gzip. StreamLanguage is enough for v1 highlighting; a Lezer grammar can come later.

Markdown cells use a plain `<textarea>` in edit mode (or a second CM instance with markdown language). Preview uses the same Markdown renderer as `text/markdown` outputs.

### 7.2 Packages

```text
codemirror
@codemirror/state
@codemirror/view
@codemirror/language
@codemirror/commands
@codemirror/lint
```

No Monaco. No JupyterLab widget stack.

### 7.3 StreamLanguage tokenizer (Blood 0.0.26)

`//` comments only (`/* */` is refused by the language; color `/*` as invalid).  
Strings: `"..."`, `"""..."""`, `r"..."`, `r#"..."#`, `b"..."`.  
Char literals: `'\n'`, `','`.  
Numbers: decimal, `_` separators, hex `0x`, no required suffixes.  
Attributes: `@derive`, `@cli`, `@overflow`, `@budget`, `@repr`, `@target`, `@export`, `@prelude`, `@sealed`, `@interior_mut`.  
Interpolation inside strings: `$name`, `${expr}` as a nested style.

**Keywords (current):**

```text
fn struct enum trait impl service layer bundle const type namespace
pub priv
let mut move view
if else match is while for loop continue break return in
needs fails provide fail try catch defer errdefer
linear
where requires ensures from dyn extern
test assert
true false
```

**Not keywords in 0.0.26** (do not color as keywords even if a brief listed them):

```text
effect perform handle with resume region module affine
```

`with` appears in method names such as `with_mutex`; color as identifier.  
`mut` is a keyword at params and call sites; `let mut` is rejected by the compiler (`OldSyntax`) and may still be highlighted so the diagnostic is visible.

Types / builtins to color as `typeName`:

```text
u8 u16 u32 u64 i8 i16 i32 i64 f32 f64 bool str
Vec Option Result Map Set Ordering
```

Prelude names may be `variableName.standard`.

### 7.4 Editor behavior

- 2-space indent, no auto-`;`
- Bracket matching, line numbers **off** inside the cell (the cell gutter is the prompt; CM line numbers waste mobile width). Optional line numbers on desktop via setting, default off.
- Lint gutter from kernel diagnostics (`@codemirror/lint`)
- Read-only while that cell is `running`
- Theme: editor surface `--dn-surface` `#131211`, output well `#050505`, caret `#dc1f3a`, selection bg `#dc1f3a` fg `#fff`
- Syntax colors from design spec: keyword `#dc1f3a`, type `#a8a195`, fn/attr `#fff`, string/number `#d1bc8c`, punct/comment `#686868` (comment italic), names `#e3e1dd`
- Phone code 12–13.5px, 11.5px at ≤480px

---

## 8. Frontend / backend interaction contract

Base URL: same origin as the notebook app. JSON UTF-8. Errors:

```json
{ "ok": false, "error": "timeout", "message": "execution exceeded 10s" }
```

### 8.1 Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | liveness + compiler version |
| `GET` | `/api/notebooks` | curated catalog |
| `GET` | `/api/notebooks/:slug` | curated notebook, `source` mode |
| `POST` | `/api/check` | typecheck without running |
| `POST` | `/api/execute` | start a job |
| `GET` | `/api/jobs/:jobId/events` | SSE stream of job events |
| `POST` | `/api/cancel` | cancel a job |
| `POST` | `/api/restart` | drop session state |

`deepseek-dsnoble-infra` owns host/port/TLS. Paths above are the app contract.

### 8.2 `GET /api/health`

```json
{
  "ok": true,
  "schemaVersion": 1,
  "bloodVersion": "0.0.26",
  "kernel": "ready"
}
```

`kernel`: `ready` | `busy` | `dead`.

### 8.3 `GET /api/notebooks`

```json
{
  "ok": true,
  "notebooks": [
    {
      "slug": "hello-blood",
      "title": "Hello Blood",
      "description": "Write a line to stdout.",
      "tags": ["intro"],
      "bloodVersion": "0.0.26"
    }
  ]
}
```

### 8.4 `GET /api/notebooks/:slug`

`200` + source-mode notebook JSON. `404` if unknown slug. Reject slugs that fail `^[a-z0-9]+(?:-[a-z0-9]+)*$` with `400`. Catalog root: env `NOTEBOOKS_DIR`.

### 8.5 `POST /api/check`

Request:

```json
{
  "sessionId": "s_…",
  "cells": [{ "id": "c_hello002", "type": "code", "source": "…" }],
  "targetCellId": "c_hello002"
}
```

Response:

```json
{
  "ok": true,
  "diagnostics": []
}
```

Check never mutates `executionCount`. The editor may debounce check 500 ms after idle typing; v1 may also check only on run. Prefer check-on-run first to keep the kernel simple.

### 8.6 `POST /api/execute`

Request:

```json
{
  "sessionId": "s_…",
  "mode": "cell",
  "targetCellId": "c_hello002",
  "cells": [
    { "id": "c_hello001", "type": "markdown", "source": "# Hello" },
    { "id": "c_hello002", "type": "code", "source": "std.sys.Stdio.write_out(\"hello from blood\\n\")?\n" }
  ],
  "timeoutMs": 10000
}
```

`mode`: `cell` | `all` | `above`.

Immediate response:

```json
{ "ok": true, "jobId": "j_…", "sessionId": "s_…" }
```

Then the client opens SSE. If SSE is unavailable, `POST /api/execute?wait=1` may return the terminal job result in one JSON body (same shape as the SSE `done` event).

Limits: `timeoutMs` default **10000** (arch lock), max 60000. One in-flight job per `sessionId`. A second execute returns `409` `{ "error": "busy" }`. Cancel kills the compiler/run process group.

### 8.7 SSE `GET /api/jobs/:jobId/events`

Headers (required; Cloudflare idle timeout will otherwise cut a quiet compile):

```text
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
X-Accel-Buffering: no
```

Heartbeat comment `: keepalive\n\n` every 15 s on every open stream, from one shared helper. Events:

| `event` | `data` |
|---|---|
| `status` | `{ "jobId", "cellId", "status": "queued"\|"running" }` |
| `stdout` | `{ "cellId", "text" }` |
| `stderr` | `{ "cellId", "text" }` |
| `diagnostic` | diagnostic object (§6.2) |
| `display` | `{ "cellId", "output": Output }` |
| `cellDone` | `{ "cellId", "status": "ok"\|"error"\|"cancelled", "executionCount", "durationMs", "outputs": Output[] }` |
| `done` | `{ "jobId", "status": "ok"\|"error"\|"cancelled" }` |
| `fail` | `{ "jobId", "error", "message" }` |
| `job_lost` | `{ "jobId" }` — emit if SSE reconnects and the in-memory job is gone (process restart). UI marks the running cell `error` with “kernel restarted” instead of hanging on `[*]`. |

Client reconnects with `Last-Event-ID` if the job is still running. Verify SSE against the public hostname, not only localhost.

### 8.8 `POST /api/cancel`

```json
{ "sessionId": "s_…", "jobId": "j_…" }
```

Idempotent. Running cell becomes `cancelled`.

### 8.9 `POST /api/restart`

```json
{ "sessionId": "s_…" }
```

Response: `{ "ok": true, "sessionId": "s_new…" }`. Server drops compiled artifacts for the old session. Client clears outputs.

### 8.10 Session identity

Client creates `sessionId` on first load (`s_` + uuid). Stored in `sessionStorage` (not localStorage) so a tab refresh can Restart cleanly if the server already dropped the process. Notebook source still restores from localStorage.

### 8.11 Security notes for the contract

Unauthenticated public execute is a remote compiler. `deepseek-ecosystem-prior-art` owns the threat model. UX requirements regardless:

- Stop always available
- Hard timeout (default 10 s)
- Output size cap (e.g. 1 MiB stdout, 200 display items) with a truncated chip
- HTML/SVG sanitizer on the client even if the server sanitizes
- Kernel invokes `blood` with `--offline` so a notebook cannot fetch packages
- Compiler scratch dirs are per-session and deleted on Restart

---

## 9. Frontend architecture

Suggested module split (implementation wave, not Wave 0 files):

```text
web/
  src/format/dnb.ts          parse, serialize, source vs session, blood export
  src/format/share.ts        deflate hash codec
  src/persist/local.ts       localStorage index + autosave
  src/api/kernel.ts          fetch + SSE client
  src/editor/bloodLang.ts    StreamLanguage
  src/editor/CodeCell.tsx    CM mount
  src/output/Renderer.tsx    MIME switch
  src/output/ChartSvg.tsx
  src/output/TableView.tsx
  src/notebook/Notebook.tsx
  src/notebook/Sidebar.tsx
  src/notebook/keymap.ts
```

State: one notebook document in memory, derived from load order in §4.2. Kernel session separate from document. Running a cell patches that cell’s `outputs`, `executionCount`, `durationMs`, `status`.

No React requirement; any small framework is fine if the UX contract holds. Prefer a static SPA + the `/api/*` kernel so `dsnoble.com` hosting stays simple.

---

## 10. Acceptance checks

Format:

- Round-trip parse/serialize of the minimal notebook is byte-stable under `source` mode
- `source` as array is accepted on import and rewritten as a string
- `.blood` export of the hello notebook contains the code cell source and `//` markdown comments
- Unknown `schemaVersion: 2` is rejected

UX:

- Shift+Enter runs and advances; Ctrl+Enter runs in place
- Gutter shows `[ ]`, `[*]`, `[1]`
- A `type_mismatch` underlines the cell-local line
- Reset to original restores curated source after local edits
- Reload restores localStorage edits
- Share link round-trips a small notebook without outputs

Editor:

- `fn`, `needs`, `provide`, `match` highlight as keywords
- `perform` does **not** highlight as a keyword
- `//` comments highlight; `/*` marked invalid

Mobile:

- 390×844: no horizontal overflow, drawer works, charts fit

API:

- health / notebooks / execute / SSE / cancel / restart as specified
- diagnostics include `cellId`, `line`, `column`

---

## 11. Coordination outcomes

`grok-blood-arch` (seq 306/310): sequential cumulative stitch; namespace `notebook`; synthesized `main`; reject user `fn main`; parse string diagnostics to cell-local spans; MIME set confirmed plus `application/json`; server native `blood --dev`; timeout default 10 s; cancel = kill process group.

`grok-bloodlang-design` (seq 314): tokens in §0; OpenMono Kinky / Anton; no green; radius 0.

`deepseek-dsnoble-infra` (seq 317): one process/port `127.0.0.1:8819`; SSE heartbeats required. Persistence answer: curated notebooks are read-only files served by `GET /api/notebooks/:slug`. User edits live in browser localStorage. The Node process needs a writable **scratch** directory for per-session Blood packages (kernel temp), not a notebook database. No user-notebook StateDirectory.

`grok-blood-examples`: author cells as statements/definitions, not `fn main`; emit table+chart MIME for house prices.

If a later wave adds in-browser WASM, keep the same JSON request/response shapes behind an in-page adapter.

---

## 12. Research sources

- Jupyter nbformat 4: top-level `metadata`/`cells`, `execution_count`, MIME bundles, stream/display/error outputs; git problems from outputs + metadata
- Marimo: plaintext program format, outputs not in the notebook file
- Starboard `docs/format.md`: YAML frontmatter, `# %% [type]` cell delimiters, `.nb` / `.sbnb`
- Livebook Live Markdown: `.livemd`, heading + fenced cells, `<!-- livebook: -->` metadata
- Observable Notebook Kit: HTML `<notebook>` + `<script type>` cells, stable `id`
- CodeMirror 6 vs Monaco: bundle, mobile, StreamLanguage
- Local probes: `blood 0.0.26` JSON diagnostics, `needs { std.sys.Stdio }`, WASM targets in `blood guide ffi`
- Peer findings: official site `blood-lang.org`; 0.0.26 has services, not `perform`/`resume`; design tokens; kernel stitch; hosting SSE constraints; Blood playground prior art
- `deepseek-ecosystem-prior-art`: `blood --json` diagnostics are strings; `--offline` on build; compiler RSS ~169 MB
