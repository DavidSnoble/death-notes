# Death Notes — Locked Architecture & Implementation Contract (v1)

**Project:** Death Notes — Open-source Jupyter-style interactive notebooks for the **Blood programming language** (`https://blood-lang.org`, `blood 0.0.26`).
**Swarm ID:** `death-notes-2026-12-29`
**Workspace:** `/home/dsnoble/.t3/scratch/2026-12-29-i-want-you-to-swarm-579476be`
**Target Hostname:** `https://deathnotes.dsnoble.com` (loopback origin `http://127.0.0.1:8819`)

---

## 1. Non-Negotiable Ground Truths (Verified in Wave 0)

1. **Official Blood Site:** `https://blood-lang.org` (with hyphen; `bloodlang.org` does not resolve). Never link to `bloodlang.org`.
2. **Blood 0.0.26 Language Surface (compiler-verified):**
   - Printing: `std.sys.Stdio.write_out("...\n")?` with `needs { std.sys.Stdio } fails { std.sys.IoError }`. (`println_str` does NOT exist.)
   - Effects are typed services: `service`, `layer`, `needs { ... }`, `provide { ... } { ... }`, `fails { ... }`, `fail`, `try`, `catch`. (`effect` / `perform` / `handle` / `resume` do NOT exist in 0.0.26.)
   - Variables: `let x = 0` is mutable; `let mut` is a compile error (`old_syntax`).
   - Conversions: `n.to_f64()`, `x.to_i64()`, `x.to_u64()` (NO `as`).
   - Strings: NO `+` on `str`. Use `s.push("...")`, interpolation `"$var"` / `"${expr}"`, and `std.text.push_f64(mut s, x, 2)` for fixed decimals. Always bind function-call results to a local before interpolating (`let p = fmt2(val)` then `"$p"`). Use `$$` for literal `$` (`"$$$p"` prints `$123.45`).
   - Enum variants: `.Some(x)`, `.None`, `.Variant` (leading dot).
   - Indexing: `u64` (`for i in 0..n`, `for k in 0..3u64`).
   - Comments: `//` and `///` only (`/* */` is rejected).
   - No `use` imports; use qualified paths (`std.f64.sqrt`, `std.rand.seeded(7)`, `std.cell.Cell.new(0)`).
   - No module-scope `let`; top-level values are `const`.
3. **Execution Architecture:**
   - **Single Node.js process** on `127.0.0.1:8819` serving static `dist/` + `/api/*` REST/SSE kernel endpoints.
   - **Cumulative Cell Synthesis:** For code cells `1..N`, hoist top-level items (`fn`, `struct`, `enum`, `const`, `type`, `trait`, `impl`, `service`, `layer`, `bundle`, `@derive(...)`) to module scope (`namespace notebook`) and stitch cell executable statements in order inside synthesized `pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError }` wrapped with:
     - `std.sys.Stdio.write_out("__DN_CELL_START_<cellId>__\n")?`
     - `std.sys.Stdio.write_out("__DN_CELL_END_<cellId>__\n")?`
   - Reject user-defined `fn main` with a friendly cell-local diagnostic.
   - Inject `dn.blood` prelude helpers (in `namespace notebook`) into every stitched package:
     - `dn_fmt(x: f64, places: u64) -> str` / `dn_fmt2(x: f64) -> str` / `dn_fmt4(x: f64) -> str`
     - `dn_emit(mime: str, payload: str) needs { std.sys.Stdio } fails { std.sys.IoError }`
     - `dn_html(html: str)`, `dn_svg(svg: str)`, `dn_md(md: str)`, `dn_json(json: str)`, `dn_table(json: str)`, `dn_chart(json: str)`
   - **Two-Phase Zero-Root Sandbox (`bwrap` + `prlimit` + `timeout`):**
     - Hash-cache compiled binaries by `sha256("blood-0.0.26\n--dev\n" + package.blood + dn.blood + main.blood)` in `$XDG_CACHE_HOME/death-notes/bins` (or `/tmp/death-notes-cache/bins`).
     - **Phase A (Compile on cache miss):** Run inside `bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin --ro-bind /home/dsnoble/.blood /opt/blood --proc /proc --dev /dev --tmpfs /tmp --bind <workdir> /work --chdir /work --setenv HOME /work --setenv PATH /opt/blood/bin:/usr/bin:/bin` with `prlimit --as=2147483648 --cpu=15 --nofile=256 --fsize=33554432 -- timeout 15 blood build notebook.main --dev --offline -o /work/app` (note: DO NOT set `RLIMIT_NPROC`; also copy warm `--db` cache or warm `/home/dsnoble/.cache/blood` read-only/seeded if needed — test actual `blood build --dev --offline` inside `bwrap`!).
     - **Phase B (Execute):** Run compiled `/work/app` inside `bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin --proc /proc --dev /dev --tmpfs /tmp --bind <execdir> /work --chdir /work` (NO `~/.blood` bind needed!) with `prlimit --as=268435456 --cpu=5 --nofile=64 --fsize=262144 -- timeout <timeoutSec> /work/app`.
     - Bounded stdout/stderr pipe (`MAX_OUTPUT = 262144` bytes; destroy stream on overflow to deliver SIGPIPE).
     - Global concurrency semaphore (`MAX_CONCURRENT = 4`) + per-IP rate limiter (`30 req/min`).
   - **Static server requirements (from `82-0/server.js`):**
     - Path-traversal guard (`startsWith(ROOT + sep)` -> 403)
     - Dotfile blocking (any segment starting with `.` -> 404)
     - `.wasm: application/wasm` MIME type
     - SPA fallback for `/`, `/n/:slug`, `/n/local/:id`, `/share` -> `dist/index.html`
     - Strict `^[a-z0-9]+(?:-[a-z0-9]+)*$` validation on `:slug` in `GET /api/notebooks/:slug`.

---

## 2. Locked Wire Protocol & HTTP/SSE API

### Rich Display Protocol (Stdout Sentinels)
- Cell boundary: `__DN_CELL_START_<cellId>__` and `__DN_CELL_END_<cellId>__`
- Rich display (single-line): `__DN_MIME__:<mime>:<payload>`
- Rich display (base64): `__DN_MIME_B64__:<mime>:<base64>`
- Supported MIMEs (priority order for `display` outputs):
  1. `application/vnd.deathnotes.chart+json` — `{ kind: "scatter" | "line" | "bar", title?: string, xLabel?: string, yLabel?: string, series: [{ name: string, style?: "points" | "line" | "dashed" | "bar", color?: "accent" | "muted" | "ink", points: [number, number][] }] }` (also accept legacy `{ x: number[], series: [{ name, y: number[] }] }` and normalize!)
  2. `application/vnd.deathnotes.table+json` — `{ columns: (string | { key: string, label: string, type?: string })[], rows: (Record<string, unknown> | unknown[])[] }` (support both object rows and array rows!)
  3. `image/svg+xml`
  4. `text/html` (sanitized via DOMPurify)
  5. `text/markdown`
  6. `application/json`
  7. `text/plain`

### REST + SSE Endpoints (Same-Origin `/api/*`)
- `GET /api/health` -> `{ ok: true, schemaVersion: 1, bloodVersion: "0.0.26", kernel: "ready", sandbox: "bwrap" }`
- `GET /api/notebooks` -> `{ ok: true, notebooks: NotebookSummary[] }`
- `GET /api/notebooks/:slug` -> `NotebookDoc` (source mode JSON) or `404`
- `POST /api/check` -> body `{ sessionId, cells, targetCellId? }` -> `{ ok: boolean, diagnostics: Diagnostic[] }`
- `POST /api/execute` -> body `{ sessionId, mode: "cell"|"all"|"above", targetCellId?, cells: {id,type,source}[], timeoutMs? }` -> `{ ok: true, jobId, sessionId }` (409 `{ ok: false, error: "busy" }` if session already running). Also supports `?wait=1` returning final `{ ok, jobId, status, cellResults }` directly.
- `GET /api/jobs/:jobId/events` -> SSE (`Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`, `: keepalive\n\n` every 15s!).
  - Events: `status`, `stdout`, `stderr`, `diagnostic`, `display`, `cellDone`, `done`, `fail`, `job_lost`.
  - Replay buffered events from start of job if client connects after job already started or finished (keep completed jobs in LRU map for 5 minutes!).
- `POST /api/cancel` -> body `{ sessionId, jobId? }` -> `{ ok: true }`
- `POST /api/restart` -> body `{ sessionId }` -> `{ ok: true, sessionId: "s_..." }`

---

## 3. Locked Visual Identity (`blood-lang.org` + Death Notes)

Exact tokens from live `https://blood-lang.org` (NO substitutions, NO green success, NO rounded SaaS cards, NO Inter/Roboto):
- Canvas: `--bs-ground: #0a0a0a` | Surface: `--bs-surface: #131211` | Surface 2: `--bs-surface-2: #161618` | Output well: `--bs-well: #050505`
- Hairlines: `--bs-rule: #222120` | Border: `--bs-rule-strong: #343230` | Hover: `--bs-rule-hover: #5a5650`
- Accent Crimson: `--bs-red: #dc1f3a` | Bright/Warn: `--bs-red-bright: #ff4258` | Hover: `--bs-red-hover: #f23652` | Active: `--bs-red-active: #c0182f`
- Ink: `--bs-ink: #f4f2ee` | White: `#ffffff` | Body: `--bs-ink-body: #c9c6c0` | Code: `--bs-code: #e3e1dd` | Muted: `--bs-ink-2: #8a8a8a` / `--bs-ink-3: #686868`
- Syntax: keyword `#dc1f3a`, type `#a8a195`, fn/attr `#ffffff`, string/number `#d1bc8c`, punct/comment `#686868` (comment italic), ident `#e3e1dd`
- Typography (self-hosted in `/fonts/`): `"OpenMono Kinky"` (body/code), `"OpenMono Cond"` (uppercase headings, tracking `0.04em`), `"Anton"` (wordmark `DEATH NOTES`), `"IBM Plex Mono"` fallback.
- Corners: `border-radius: 0` everywhere except stamp pills (`2px`) and favicon plate.
- Focused cell: `2px solid #dc1f3a` left rail.
- Focus-visible: `1px solid #ff4258; outline-offset: 3px`.
- Kernel pill: square hairline chip (never rounded capsule; never green).
- Mobile `390x844`: `document.documentElement.scrollWidth <= 390`, touch targets >= 40px, sidebar overlay drawer, zero horizontal page overflow.
- Video automation hook on `window.__dn`: `{ ready(): Promise<void>, openNotebook(slug: string): Promise<void>, runCell(index: number): Promise<void>, runAll(): Promise<void>, focusCell(index: number): void, getState(): { slug, busy, cells } }`.

---

## 4. Strict Wave 1 File Ownership (Zero Overlap!)

| Role | Model | Owned Paths (Exclusive) |
|---|---|---|
| `grok-kernel-server` | `grok-4.7` | `server/**` |
| `grok-web-ui` | `grok-4.7` | `public/favicon.svg`, `web/index.html`, `web/src/main.tsx`, `web/src/App.tsx`, `web/src/styles/**`, `web/src/editor/**`, `web/src/components/**` |
| `grok-blood-notebooks` | `grok-4.7` | `notebooks/**` |
| `deepseek-output-format` | `deepseek-v41-flash-1017` | `web/src/format/**`, `web/src/api/**`, `web/src/output/**` |
| `deepseek-oss-docs` | `deepseek-v41-flash-1017` | `LICENSE`, `README.md`, `CONTRIBUTING.md`, `schema/dnb-1.json`, `scripts/verify-notebooks.mjs` |

Shared read-only contract files (owned by Orchestrator — DO NOT EDIT without posting on `swarm-bus`):
- `CONTRACT.md`, `package.json`, `tsconfig.json`, `vite.config.ts`, `web/src/types.ts`, `public/fonts/*`

---

## 5. Build & Verification Commands

- Build frontend: `npm run build` (outputs to `dist/`)
- Typecheck frontend: `npm run typecheck`
- Server unit & sandbox tests: `npm run test:server`
- Frontend unit tests: `npm run test:web`
- Verify all curated Blood notebooks compile & run through the kernel: `npm run verify:notebooks`
- Start production server: `PORT=8819 SITE_ROOT=./dist NOTEBOOKS_DIR=./notebooks node server/index.mjs`
