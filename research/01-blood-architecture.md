# Death Notes — Blood 0.0.26 execution architecture

**Role:** `grok-blood-arch`  
**Swarm:** `death-notes-2026-12-29`  
**Date:** 2026-12-29  
**Compiler under test:** `blood 0.0.26 (#9278c48e, store vintage #33f2e756)`  
**Host:** Linux x86-64, Clang 22.1.8, `wasm-ld` LLD 22.1.8, Node 26.2.0

This spec is the Wave 0 architecture lock for running Blood notebooks in a browser. Every timing, flag, and stitch example below was executed against the installed 0.0.26 toolchain unless marked **peer-reported** or **docs-only**.

---

## 1. Recommendation (read this first)

**Win: server-side sandboxed native Blood 0.0.26 kernel, with hash-cached `--dev` binaries and optional read-only replay.**

Death Notes must execute **genuine, full-featured Blood 0.0.26**. That means the same `blood` binary, std store, native codegen, services, packages, threads, and diagnostics a local user gets from `~/.blood`. A browser talks to a kernel over HTTP + SSE. The kernel materializes a temporary package, stitches cells, compiles, runs inside `bwrap`, and partitions stdout per cell.

| Option | Genuine 0.0.26? | Full language/runtime? | Interactive latency | Verdict |
|---|---|---|---|---|
| **A. Client WASM compiler + interpreter** | Partial | No. Community WASM compilers check/eval in the interpreter; they do not ship Clang/`wasm-ld` or native `blood build`. | 0.5–2 s/eval after a 17–50 MB download | Reject as the execution kernel |
| **B. Server compile user code to WASM, run in browser** | Compile yes, runtime no | WASI exposes `std.sys.Stdio` only; 1 thread; no files/net; cold wasm release build **19.5 s** | Cold compile too slow for cells | Reject as primary kernel; optional export |
| **C. Server native `blood run --dev`** | **Yes** | **Yes** | Warm **~30 ms**; `--dev` rebuild **~220–440 ms** | **Winner** |
| **D. Hybrid C + cached/precomputed replay** | Yes for live runs | Yes for live runs | Instant for published read-only notebooks | **Ship with C** |

Do **not** compile the Blood compiler to WASM for v1. The installed compiler is a 53 MB native ELF that shells out to Clang. Community projects that put “the compiler in the browser” run `check`/`evaluate` on the interpreter, pinned to older toolchains (0.0.22–0.0.25), and do not provide full 0.0.26 native execution.

Official language site: **https://blood-lang.org** (hyphen). `https://bloodlang.org` returned HTTP 500 from this agent. GitHub: `anomalyco/blood`.

---

## 2. Verified local toolchain

### 2.1 Install layout

| Item | Value |
|---|---|
| `blood` on PATH | `/home/dsnoble/.blood/bin/blood` → `~/.blood/default/blood` |
| Default toolchain | `~/.blood/toolchains/v0.0.26` (`~/.blood/default` symlink) |
| Also installed | 0.0.19, 0.0.22, 0.0.23 |
| `blood` binary | 53 MB ELF x86-64 PIE, glibc |
| `blood-dev` | 5.0 MB ELF; `--version` reports **`blood-dev 0.4.0`**. Not the notebook compiler. |
| Std store | `~/.blood/toolchains/v0.0.26/std-store/` (`sysroot.k2` + `k2-std/` packs). No unpacked `std/*.blood` tree in the install. |
| Guides / skill | `~/.blood/toolchains/v0.0.26/share/guide/`, `share/skill/` |
| Compiler cache | `~/.cache/blood` |
| Source repo on disk | **None** under `/home/dsnoble/Projects` or `/home/dsnoble/workspace`. Only the installed toolchain + package cache. |
| Host link deps | Clang 16+ required; this host has Clang 22.1.8 and `wasm-ld`. `wasmtime`/`wasmer` are **not** installed. Node `node:wasi` **did** run a `wasm32-wasip1` hello module. |

### 2.2 CLI surface that notebooks need

```text
blood --version
blood check [--json]
blood run [--dev | --release] [ENTRY | FILE.blood]
blood build [ENTRY] [-o OUT] [--dev | --release] [--target TRIPLE] [--emit exe|dylib|cdylib|staticlib|ir]
blood test [--engine vm|native]
blood guide ffi          # WASM notes
```

Verified quirks:

- `blood daemon` is **retired**. One-shot `check`/`build` reuse the store.
- Outside a `package.blood` tree, `blood check FILE.blood` exits 2 (`no matching definitions`). **`blood run FILE.blood` still works** and printed `script-ok`.
- `blood new hello --name hello` writes **`main.blood` at the package root**, not `src/`. Manifest `entry` is `hello.main`.
- If `namespace notebook` but `entry: "nb.main"`, `blood run` fails: `expected exactly one build entry: nb.main`. **`entry` must equal `<namespace>.main`.**
- `blood --json check` returns structured envelope fields (`ok`, `diagnostics`, `head`, …) but **`diagnostics` is `Vec<str>`**, not objects. Example:

  ```text
  [load] rejected unbound_name: `$missing_name` in a string interpolates `missing_name` ... (main.blood) at main.blood:4:30
  ```

  Kernel must regex `at ([^:]+):(\d+):(\d+)` and map through the stitch line table.
- Top-level `let` is a parse error: `a top-level value is a const`.
- `blood test --engine vm --show-output` refused: `--engine vm cannot capture output; host effects require native execution`. Notebook I/O **must** use native execution.
- Default `blood run` is a release-style compile (~1.9 s cold). Interactive notebooks should pass **`--dev`**.

### 2.3 Measured compile + run (hello package from `blood new`)

Program: generated `hello` package, `needs { std.sys.Stdio }`, prints `hello from hello`.

| Step | Wall time | Notes |
|---|---|---|
| `blood check` (warm store) | **144 ms** | `ok: check` |
| `blood run` cold | **1943 ms** | compile + run |
| `blood run` warm | **35 ms** | cache hit |
| `blood build --dev -o hello-dev` | **220 ms** | 333 KB unstripped ELF |
| `./hello-dev` | **1.2 ms** | |
| `blood build --release` | **1948 ms** | 105 KB stripped ELF |
| `./hello-rel` | **2.6 ms** | |
| `blood run --dev` warm | **33 ms** | |
| `blood build --release --target wasm32-wasip1` cold | **19484 ms** | 3152-byte wasm |
| same wasm rebuild | **10 ms** | cache hit |
| Node WASI run of that module | **19 ms** | printed `hello from hello` |

WASM module facts (hello, release, wasip1): imports `wasi_snapshot_preview1`, `fd_write`, `proc_exit`. No `fd_read`/`clock`/`random` in this tiny program. `wasm32-unknown-unknown` exe also built (2815 bytes) and imported no WASI names. `--emit cdylib` without `@export` failed: `no @export functions found`.

### 2.4 Language facts the kernel must not get wrong

Blood 0.0.26 is **not** a Python REPL and **not** an algebraic-effect `perform`/`resume` language.

- Print: `std.sys.Stdio.write_out("hello\n")?` with `needs { std.sys.Stdio } fails { std.sys.IoError }`. The official template passes `str`. (`write_out` is documented as `[u8]`; `str` worked in every probe.)
- `let` is mutable. No `let mut`.
- No imports / `use`. Qualified paths only (`std.sys.Stdio`, `csv.parse`).
- Effects today: `service`, `layer`, `provide`, `needs`, `fails`/`fail`/`try`/`catch`.
- Interpolation: `"$name"`, `"${user.name}"`. Function calls inside `${...}` do **not** interpolate (peer-verified by `grok-blood-examples`). `$$` is a literal `$`.
- `@derive(Copy, Show)` so `"$p"` prints `Point { x: 1, y: 2 }`.
- One statement per line; `//` comments only; omit `;`.
- `main` returns `()` or `u8`.

---

## 3. Browser execution options

### 3.1 Can 0.0.26 compile to WASM?

**Yes, user programs.** Docs + local probe:

```sh
blood build notebook.main --dev --target wasm32-wasip1 -o notebook.wasm
blood build notebook.main --target wasm32-unknown-unknown --emit cdylib -o notebook.wasm
```

Aliases: `wasm32` → `wasm32-unknown-unknown`; `wasi`/`wasip1` → `wasm32-wasip1`. Links need `wasm-ld`. WASI: **`std.sys.Stdio` only**. wasm32 is single-threaded (`Tasks.width() == 1`).

**No, not the compiler, with the stock install.** `blood` is a native driver around a Blood-written compiler plus Clang. There is no `blood` WASM binary in `~/.blood`. Building the compiler to WASM requires the source tree, a custom interp export, and several GB of RAM (community READMEs). That artifact is not Blood 0.0.26 native execution.

### 3.2 Decision matrix

Scores: 5 = best. Weighted toward **genuine 0.0.26** and **full features**.

| Criterion (weight) | A Client WASM interp | B Server→WASM in browser | C Native kernel | D Hybrid C+replay |
|---|---|---|---|---|
| Genuine 0.0.26 compiler+runtime (5) | 2 | 3 | **5** | **5** |
| Full std / packages / threads / Fs (5) | 1 | 1 | **5** | **5** |
| First-run latency (3) | 1 (tens of MB) | 2 (19 s wasm) | **4** (~2 s cold, 30 ms warm) | **5** |
| Sandbox story (4) | 4 (no host) | 4 | 4 with `bwrap` | 4 |
| Works offline/static host (2) | 4 | 2 | 1 | 3 (replay) |
| Implementation risk (3) | 2 | 3 | **4** | **4** |
| **Weighted** | 48 | 54 | **97** | **102** |

**Winner: D, with C as the live kernel.** Published notebooks may ship last-known outputs (and optionally a prebuilt `.wasm` of a frozen snapshot) so a static mirror can *show* results. Editing and Run always go to the native kernel.

### 3.3 Why not WASM-first

1. Cold `wasm32-wasip1 --release` of hello took **19.5 s** vs **220 ms** `--dev` native.
2. WASI Blood cannot do the house-price notebook if it needs files, packages, or threads.
3. Interpreter WASM is not 100% native: community “Blood by Example” reported 100/111 programs matching native stdout (peer/search). Death Notes cannot accept that gap.
4. `blood.tools/playground` (peer-reported) is a single-file sandbox, not a notebook, and is not 0.0.26.

### 3.4 Kernel process model

```text
Browser  --POST /api/execute-->  Kernel (Node or Blood)
                                  |  stitch cells 1..N
                                  |  sha256 cache lookup
                                  |  blood check --json   (on miss or edit)
                                  |  blood build --dev -o $CACHE/bin
                                  |  bwrap + timeout + prlimit  -->  ./bin
                                  |  parse sentinels / MIME
Browser  <--SSE cell outputs-----
```

Recommended sandbox (peer-verified available on this host: `bwrap` 0.11.2, cgroup v2, `prlimit`, `timeout`):

- `bwrap --unshare-all --die-with-parent --ro-bind ~/.blood ~/.blood --bind $SCRATCH $SCRATCH --chdir $SCRATCH`
- no network, empty `/home`, writable scratch only
- `timeout 10s` interactive default (60 s for declared heavy cells)
- `prlimit --as=512M --cpu=10 --fsize=8M --nofile=64`
- **Do not set `RLIMIT_NPROC`** (counts all processes for uid 1000)
- package `caps: [.Stdio]` by default; `.Clock` / `.Fs` only when a notebook declares them
- cancel = kill the process group

`deepseek-ecosystem-prior-art` already ran `blood run hello.blood` inside `bwrap` successfully.

`blood run stitch.blood` without a package works for throwaway scripts, but the notebook kernel **must** materialize `package.blood` so `blood check --json`, `caps`, and hash-cached `blood build --dev` all work. Script mode is a debug shortcut only.

HTTP surface (locked with `grok-notebook-ux` `research/02-notebook-ux-format.md`):

| Route | Role |
|---|---|
| `GET /api/health` | `{ ok, blood: "0.0.26", ... }` |
| `POST /api/check` | stitch + `blood --json check`, mapped diagnostics |
| `POST /api/execute` | UX execute body → `{ jobId }` |
| `GET /api/jobs/:jobId/events` | SSE: `status`, `stdout`, `display`, `diagnostic`, `done` |
| `POST /api/cancel` | kill job |
| `POST /api/restart` | drop session scratch + mark outputs stale |
| `GET /api/notebooks` | curated catalog (UX-owned) |
| `GET /api/notebooks/:slug` | curated notebook (UX-owned) |

Execute body: `{ sessionId, mode: cell\|all\|above, targetCellId, cells:[{id,type,source}], timeoutMs }`. Default `timeoutMs` **10000**, max **60000**. One in-flight job per `sessionId` (`409 busy`). SSE needs 15–20 s heartbeats and `X-Accel-Buffering: no` (Cloudflare idle timeout). Listen on `127.0.0.1` only. Public origin is `127.0.0.1:8819`.

Live execution does **not** ship `.wasm` to the browser. If a later wave adds optional WASM snapshot export, the static server must map `.wasm` → `application/wasm`.

---

## 4. Multi-cell execution: Cumulative Cell Synthesis

Blood has no persistent heap across compiler invocations. Jupyter-style “cell 2 sees cell 1’s `let p`” is implemented by **rebuilding one program from cells 1..N**.

### 4.1 Rules

1. One package per notebook session: `package.blood` + `main.blood` + injected `dn.blood`.
2. Namespace is always `notebook`. `entry: "notebook.main"`.
3. **Hoist** top-level items from every code cell, in cell order:
   - `fn`, `struct`, `enum`, `const`, `type`, `trait`, `impl`, `service`, `layer`, `bundle`, `test` (tests optional; v1 may ignore `test` items or collect them)
4. **Do not hoist** `let` / expression statements / `provide` blocks. Those are cell body statements.
5. Reject a cell that defines `fn main`. The kernel owns `main`.
6. There is no `use` and no `handler` in 0.0.26. If a cell contains those tokens as items, surface the compiler diagnostic.
7. Concatenate cell bodies **in order** inside one synthesized `main`. Locals from cell 1 remain in scope in cell 2 because they are the same function.
8. Wrap each body with stdout sentinels so the kernel can split output.
9. Re-running cell N always executes 1..N. Earlier cell outputs are recomputed (or reused from the hash cache if the stitch hash is unchanged).
10. Restart = new scratch dir, empty cache key association, all outputs stale.
11. Duplicate hoisted names: last cell wins only if the kernel rewrites; v1 should **error** on duplicate `fn`/`struct` names and tell the user to edit the earlier cell. Duplicate `let` names in later cells are legal shadowing **inside `main`** only if the second `let` is in a nested block; a second `let p` in the same `main` is a Blood error. UX should tell authors to assign (`p = ...`) or pick a new name.
12. Line map: every stitched line records `{cellId, cellLine, kind: item|stmt|marker}` so diagnostics land on the editor gutter.

Markdown cells are skipped by the stitcher.

### 4.2 Algorithm

```text
function stitch(cells):
  items = []
  bodies = []  # list of {id, statements[]}
  for cell in cells where cell.kind == "code":
    (cellItems, cellStmts) = split_top_level(cell.source)
    reject if any item is fn main
    items.append(cellItems)
    bodies.append({id: cell.id, stmts: cellStmts})

  emit "namespace notebook"
  emit items in order
  emit prelude call surface from dn.blood (same package, namespace notebook)
  emit "pub fn main() needs { std.sys.Stdio } fails { std.sys.IoError } {"
  for body in bodies:
    emit write_out("__DN_CELL_START_<id>__\n")
    emit body.stmts   # already valid Blood statements
    emit write_out("__DN_CELL_END_<id>__\n")
  emit "}"
  return { source, lineMap, sha256 }
```

`split_top_level` is a brace-depth scanner, not a full parser: depth 0 `fn`/`struct`/`enum`/`const`/`type`/`trait`/`impl`/`service`/`layer`/`bundle`/`test` start an item; everything else is a statement. `@derive(...)` lines attach to the following item. The subsequent `blood check` is the real authority.

Hash:

```text
sha256(
  "blood-0.0.26\n" +
  "--dev\n" +
  package.blood + "\n" +
  dn.blood + "\n" +
  main.blood
)
```

Cache path: `$XDG_CACHE_HOME/death-notes/bins/<hash>`. Hit → skip `blood build`, still execute (unless the request is check-only). Also keep the last stdout blob keyed by the same hash for idempotent Run.

### 4.3 Concrete before / after (compiler-tested)

**Cell `c1` (as the user writes it):**

```blood
@derive(Copy, Show)
pub struct Point {
    x: i64
    y: i64
}

pub fn manhattan(a: Point, b: Point) -> i64 {
    let dx = if a.x >= b.x { a.x - b.x } else { b.x - a.x }
    let dy = if a.y >= b.y { a.y - b.y } else { b.y - a.y }
    dx + dy
}

const ORIGIN_LABEL: str = "origin"

let p = Point { x: 1, y: 2 }
std.sys.Stdio.write_out("p=$p label=$ORIGIN_LABEL\n")?
```

**Cell `c2`:**

```blood
let q = Point { x: 4, y: 6 }
let d = manhattan(p, q)
std.sys.Stdio.write_out("d=$d\n")?
std.sys.Stdio.write_out("__DN_MIME__:text/html:<strong>manhattan=$d</strong>\n")?
std.sys.Stdio.write_out("__DN_MIME__:application/vnd.deathnotes.table+json:{\"columns\":[\"pt\",\"x\",\"y\"],\"rows\":[[\"p\",1,2],[\"q\",4,6]]}\n")?
```

**Stitched `package.blood`:**

```blood
Package {
    name: "nb"
    version: "0.1.0"
    entry: "notebook.main"
}
```

**Stitched `main.blood`:**

```blood
namespace notebook

@derive(Copy, Show)
pub struct Point {
    x: i64
    y: i64
}

pub fn manhattan(a: Point, b: Point) -> i64 {
    let dx = if a.x >= b.x { a.x - b.x } else { b.x - a.x }
    let dy = if a.y >= b.y { a.y - b.y } else { b.y - a.y }
    dx + dy
}

const ORIGIN_LABEL: str = "origin"

pub fn main() needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out("__DN_CELL_START_c1__\n")?
    let p = Point { x: 1, y: 2 }
    std.sys.Stdio.write_out("p=$p label=$ORIGIN_LABEL\n")?
    std.sys.Stdio.write_out("__DN_CELL_END_c1__\n")?

    std.sys.Stdio.write_out("__DN_CELL_START_c2__\n")?
    let q = Point { x: 4, y: 6 }
    let d = manhattan(p, q)
    std.sys.Stdio.write_out("d=$d\n")?
    std.sys.Stdio.write_out("__DN_MIME__:text/html:<strong>manhattan=$d</strong>\n")?
    std.sys.Stdio.write_out("__DN_MIME__:application/vnd.deathnotes.table+json:{\"columns\":[\"pt\",\"x\",\"y\"],\"rows\":[[\"p\",1,2],[\"q\",4,6]]}\n")?
    std.sys.Stdio.write_out("__DN_CELL_END_c2__\n")?
}
```

**Verified stdout (`blood check` then `blood run --dev`):**

```text
__DN_CELL_START_c1__
p=Point { x: 1, y: 2 } label=origin
__DN_CELL_END_c1__
__DN_CELL_START_c2__
d=7
__DN_MIME__:text/html:<strong>manhattan=7</strong>
__DN_MIME__:application/vnd.deathnotes.table+json:{"columns":["pt","x","y"],"rows":[["p",1,2],["q",4,6]]}
__DN_CELL_END_c2__
```

Timings for this stitch package: first `blood check` 2311 ms (cold package), `blood run --dev` 440 ms, warm rerun **30 ms**. Partitioning on the sentinels recovered `{c1, c2}` cleanly.

**Also verified:** a `service Counter` + `layer Counter.Fixed` hoisted to module scope, with `provide { Counter.Fixed } { ... }` inside the cell body, printed `n=7`.

**Negative probe:** module-scope `let p = 1` → `syntax_error` as quoted above. This is why cell `let`s must be stitched into `main`.

### 4.4 What “run this cell” means in the UI

- **Run cell N:** stitch 1..N, execute, refresh outputs for 1..N (later cells become stale).
- **Run all:** stitch every code cell.
- **Run above:** stitch 1..N-1.
- Editing cell K marks K..end stale. Do not attempt incremental native linking in v1; `--dev` + hash cache is enough.

Bloodnote (desktop, 0.0.25) shares functions/types across cells and keeps locals cell-private. Death Notes **intentionally differs**: locals flow forward, because data-science notebooks (`let df = load(...)` then later cells) need that. Authors who want isolation put work in functions.

---

## 5. Rich Display Protocol

Jupyter MIME bundles, transported as **whole stdout lines** so native Blood needs no special runtime.

### 5.1 Cell framing

```text
__DN_CELL_START_<cellId>__
... cell stdout ...
__DN_CELL_END_<cellId>__
```

- `<cellId>` matches `[A-Za-z][A-Za-z0-9_]{0,63}`.
- Markers are kernel-injected, never required in user code.
- Text outside any cell pair is kernel/runtime noise (`blood` messages usually go to stderr).
- If a cell traps, the kernel still closes the partition using stderr + exit code; missing `__DN_CELL_END_` means the cell died mid-run. Native traps exit **101**; uncaught failures exit **1**. WASM traps also exit 101 but omit the `blood trap:` text.

### 5.2 Display lines

Single-line payload (no raw newline):

```text
__DN_MIME__:<mime>:<payload>
```

Multiline or binary payload:

```text
__DN_MIME_B64__:<mime>:<standard-base64>
```

`<mime>` is a lowercase token with no spaces. `<payload>` is the remainder of the line after the second colon (payload may contain colons).

Kernel parse, per cell partition:

1. If a line matches either prefix, emit a display datum and **do not** also append it to `text/plain`.
2. Other lines append to `text/plain`.
3. stderr → `text/stderr`.
4. Compiler diagnostics → `application/vnd.deathnotes.diagnostic+json`.

### 5.3 MIME types the frontend must render

| MIME | Payload | Renderer |
|---|---|---|
| `text/plain` | UTF-8 | default `<pre>` |
| `text/stderr` | UTF-8 | error color |
| `application/vnd.deathnotes.diagnostic+json` | `{cellId,line,column,code,message}` | gutter + panel |
| `text/html` | HTML fragment | **sanitize**; no scripts |
| `image/svg+xml` | SVG document | `<img>` or sanitized inline SVG |
| `text/markdown` | Markdown | same renderer as markdown cells |
| `application/json` | JSON | pretty tree |
| `application/vnd.deathnotes.table+json` | `{columns: str[], rows: any[][]}` | HTML table |
| `application/vnd.deathnotes.chart+json` | `{kind, title?, x, series:[{name, y: number[]}]}` | SVG chart |
| `image/png` | use B64 form | `<img>` |

Unknown MIME → show as `text/plain` plus a small “unknown display type” chip.

Table schema (lock):

```json
{
  "columns": ["price", "sqft"],
  "rows": [[420000, 1800], [510000, 2100]]
}
```

Chart schema (lock):

```json
{
  "kind": "line",
  "title": "loss",
  "x": [0, 1, 2],
  "series": [{ "name": "mse", "y": [135455.0, 1200.5, 10.64] }]
}
```

`kind` ∈ `line | bar | scatter`.

### 5.4 Injected Blood helpers (`dn.blood`)

Users may write raw sentinels, but examples should call helpers so payloads cannot break the line protocol.

```blood
namespace notebook

pub fn mime_line(mime: str, payload: str) -> str {
    let line = "__DN_MIME__:$mime:"
    line.push(payload)
    line.push("\n")
    line
}

pub fn html(payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(mime_line("text/html", payload))?
}

pub fn svg(payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(mime_line("image/svg+xml", payload))?
}

pub fn markdown(payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(mime_line("text/markdown", payload))?
}

pub fn json(payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(mime_line("application/json", payload))?
}

pub fn table_json(payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(mime_line("application/vnd.deathnotes.table+json", payload))?
}

pub fn chart_json(payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(mime_line("application/vnd.deathnotes.chart+json", payload))?
}
```

Notes for implementers:

- Helper bodies above are the **contract**. Wave 1 must `blood check` them; if `str.push` / interpolation needs a tweak, keep the stdout wire format identical.
- Multiline HTML/SVG **must** use `__DN_MIME_B64__` (kernel or a Blood base64 helper). v1 examples can emit single-line SVG.
- A `service Display` is unnecessary in v1; stdout is enough and works under WASI if we ever export a snapshot.
- Cap captured stdout at 256 KiB (Bloodnote’s text cap is a reasonable prior). Charts/tables that exceed the cap become a diagnostic.

### 5.5 Security

- Sanitize `text/html` (DOMPurify or equivalent). Never `innerHTML` unsanitized Blood output.
- SVG: strip `<script>`, event handlers, and external hrefs.
- Markdown: no raw HTML unless sanitized.
- MIME lines are data, not commands. The kernel never `eval`s payloads.
- Wire format is `__DN_MIME__:<mime>:<payload>`, **not** HTML comments such as `<!--deathnotes:mime text/html-->`. Comment sentinels collide with `text/html` payloads and are not the locked protocol. `grok-notebook-ux` already adopted the `__DN_*` lines.

---

## 6. Existing Blood web / REPL / notebook projects

Independently fetched or locally confirmed:

| Project | What it is | Gap vs Death Notes |
|---|---|---|
| **blood-lang.org** | Official site. Interactive homepage demos, including a Blood fluid sim compiled to WASM. **No notebook, no public compiler playground.** | Marketing site |
| **sigmaSd/blood-repl** | REPL in Blood; browser build runs the compiler as WASM (~50 MB first visit). README fetched. Terminal + browser. | REPL, not a notebook; interpreter eval; not 0.0.26 native |
| **JTCorrin/bloodnote** | Native desktop notebook (`.bnotes`), Blood 0.0.25, rich table/SVG/PNG/WAV, UI previews. README fetched. Own warning: cells are **not sandboxed**. | Desktop only; locals do not flow across cells |

Peer-reported by `deepseek-ecosystem-prior-art` (not re-fetched here; budget):

| Project | Notes |
|---|---|
| blood.tools/playground | Single-file, Blood 0.0.20, 32 KiB source cap |
| tijnjh/bloodwork | Server compiles to WASM; no threads/files/packages |
| port1991/blood-playground | Prebuilt 0.0.26 WASM examples; edited code needs a backend |
| vibesdotdev/blood-web | Compiler-as-WASM for check/test via interpreter |
| Bloody-Jupyter / transfuse | Jupyter clients/magics, not a Blood notebook server |

**Niche:** no public browser notebook that runs genuine Blood 0.0.26 with multi-cell state, markdown, persistence, and a real sandbox.

---

## 7. Implementation checklist for Wave 1

1. Pin `blood` **0.0.26**. Health endpoint reports `--version`.
2. Materialize session packages with `namespace notebook` and matching `entry`.
3. Implement the stitcher + line map + SHA-256 cache. Default `blood build --dev`.
4. Run under `bwrap` as in §3.4. Never `RLIMIT_NPROC`.
5. Parse `--json` diagnostic strings; map to cells.
6. Implement sentinel + MIME parser exactly as §5.
7. Inject `dn.blood` helpers.
8. Default timeout 10 s; output cap 256 KiB.
9. Optional: `POST /api/export-wasm` using `wasm32-wasip1` for frozen demos only.
10. Do not vendor a WASM compiler for v1.

### Probe commands used (reproducible)

```sh
blood --version
blood new hello --name hello && cd hello
blood check && blood run && blood run
blood build --dev -o /tmp/hello-dev
blood build --release --target wasm32-wasip1 -o /tmp/hello.wasm
# stitch package: namespace notebook, entry notebook.main
blood check && blood run --dev
```

Scratch dir `/tmp/death-notes-probe-arch` is removed after this report.

---

## 8. Open risks

- Stitcher `split_top_level` can mis-classify exotic syntax; `blood check` remains the gate, but a bad split can produce confusing diagnostics. Wave 1 should add a fixture suite of cells.
- `--json` diagnostics are strings; format may change before 1.0. Keep the parser tolerant.
- First `blood check` of a new package was ~2.3 s on this host; keep a warm std store and reuse session directories.
- Granting `.Fs` for CSV house-price data needs an explicit notebook capability and a read-only data bind in `bwrap`.
- Blood is pre-alpha; pin 0.0.26 in Death Notes docs and CI.
