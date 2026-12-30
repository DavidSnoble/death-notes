<div align="center">

# DEATH NOTES

**Jupyter-style notebooks for [Blood](https://blood-lang.org), in your browser.**

Cells. Markdown. Tables. Charts. A real compiler, a real sandbox, a real URL.

[![License: MIT](https://img.shields.io/badge/license-MIT-%23dc1f3a?style=flat-square&labelColor=%230a0a0a)](LICENSE)
[![Blood 0.0.26](https://img.shields.io/badge/blood-0.0.26-%23dc1f3a?style=flat-square&labelColor=%230a0a0a)](https://blood-lang.org)
[![schemaVersion 1](https://img.shields.io/badge/.dnb.json-v1-%23dc1f3a?style=flat-square&labelColor=%230a0a0a)](schema/dnb-1.json)

[**Live demo → deathnotes.dsnoble.com**](https://deathnotes.dsnoble.com) · [**Watch 16:9 Trailer (MP4)**](videos/death-notes-trailer-16x9.mp4) · [**Watch 9:16 Short (MP4)**](videos/death-notes-short-9x16.mp4)

</div>

---

## Launch films (rendered in Blood with Bloodshot)

Both launch films are written in Blood using [Bloodshot](https://github.com/anomalyco/bloodshot) ([`films/`](films/)), compositing uncut live notebook runs from `deathnotes.dsnoble.com` with real measured speed and memory comparisons against JupyterLab and Python on this host (**129× less idle RAM**, **181× faster boot**, **83×–304× faster compute**).

[![Death Notes Launch Trailer — 129x Less RAM than JupyterLab](videos/thumb-16x9.png)](https://deathnotes.dsnoble.com/videos/death-notes-trailer-16x9.mp4)

| Cut | Resolution | Duration | Video | Bloodshot Source |
|---|---|---|---|---|
| **16:9 Launch Trailer** | `1920×1080` | 32 s | [`videos/death-notes-trailer-16x9.mp4`](videos/death-notes-trailer-16x9.mp4) · [watch live](https://deathnotes.dsnoble.com/videos/death-notes-trailer-16x9.mp4) | [`films/death_notes_trailer.blood`](films/death_notes_trailer.blood) |
| **9:16 Vertical Short** | `1080×1920` | 19 s | [`videos/death-notes-short-9x16.mp4`](videos/death-notes-short-9x16.mp4) · [watch live](https://deathnotes.dsnoble.com/videos/death-notes-short-9x16.mp4) | [`films/death_notes_short.blood`](films/death_notes_short.blood) |

<details>
<summary>4×3 frame contact sheets (16:9 trailer &amp; 9:16 short)</summary>

![16:9 Launch Trailer Contact Sheet](videos/qa-grid-16x9.png)

![9:16 Vertical Short Contact Sheet](videos/qa-grid-9x16.png)

</details>

---

> Blood is early pre-alpha. Its cryptography and TLS are unaudited. Do not use them in production.
> That is upstream's warning, and it applies here too — Death Notes is a notebook front end for an
> unfinished language, and it runs that language's compiler on code strangers typed into a text box.

## What this is

Death Notes is a browser notebook for Blood. You get a document of ordered cells — Markdown for prose,
Blood for code — and the code cells execute against the real `blood 0.0.26` compiler. Not a subset, not
an interpreter written in JavaScript, not a WASM shadow of the language: the actual compiler, the actual
stdlib, the actual typed-effect checker.

Three things make it a notebook and not a playground:

1. **A document.** `.dnb.json`, `schemaVersion: 1`, ordered cells with stable ids, per-cell outputs.
   It is JSON you can diff, review, and commit. There is a [normative schema](schema/dnb-1.json).
2. **Multi-cell semantics.** A `struct` in cell 2 is visible in cell 7. A `fn` in cell 4 is callable from
   cell 9. Cells are stitched cumulatively and compiled as one program, the way a Jupyter kernel keeps
   state — except Blood has no REPL heap, so each run is a fresh whole-program compile of cells `1..N`.
3. **A sandbox that actually sandboxes.** Public execution means arbitrary Blood from arbitrary people.
   It runs in a two-phase `bwrap` jail with no network, no home directory, and hard resource ceilings.
   See [Security](#security).

If you have used Jupyter, the muscle memory transfers. If you have used Blood, the semantics are the ones
you already know.

## Quickstart

Requires **Node 20+**, **`blood 0.0.26`** on `PATH`, and — for the sandbox — **`bwrap`**, **`prlimit`**, and
**`timeout`**. On Arch: `pacman -S bubblewrap util-linux coreutils`.

```sh
git clone https://github.com/DavidSnoble/death-notes
cd death-notes

npm install
npm run build      # vite -> dist/
npm start          # http://127.0.0.1:8819
```

`npm start` runs one Node process that serves `dist/` and the `/api/*` kernel on loopback. Put a reverse
proxy or tunnel in front of it for a public hostname; see [Deploying](#deploying).

Verify the whole curated catalog compiles and runs before you trust it:

```sh
npm run verify:notebooks
```

That is the gate. It stitches every notebook, compiles it with the real compiler inside the sandbox,
runs it, and fails the build if any cell produces a diagnostic, traps at runtime, or emits a display
payload that does not parse.

## The notebooks

Four curated notebooks ship in [`notebooks/`](notebooks/). They are the demo, the test suite, and the
documentation, all at once — `verify:notebooks` runs them on every change.

| Slug | What it shows |
|---|---|
| [`house-prices`](notebooks/house-prices.dnb.json) | Linear regression written out by hand in pure Blood. Closed-form OLS against gradient descent, residuals, R², a 12-home results table and a scatter with the fitted line. The flagship: it is the one that proves tables and charts work. |
| [`services`](notebooks/services.dnb.json) | Blood's actual effect system. `service`, `layer`, `needs`, `provide` — swap a `Log.Trace` layer for `Log.Silent` without touching business logic, and count calls through a `std.cell.Cell`-backed layer. It opens by saying out loud that 0.0.26 has no `perform`/`resume`, so nobody arrives with the wrong mental model. |
| [`monte-carlo-pi`](notebooks/monte-carlo-pi.dnb.json) | Darts at a quarter circle. `std.rand.seeded`, `std.f64.PI`, and a convergence chart that shows error falling like `1/√N`, plus the first 300 hits as a scatter. Seeded, so a shared link reproduces the same estimate. |
| [`tour`](notebooks/tour.dnb.json) | The language in ten short cells: bindings, strings, `Vec`, structs, enums and `match`, `Option`, `fails`/`try`, services, and rich output. This is the notebook the launch video walks through. |

## The document format

A notebook is one JSON file. The full contract is [`schema/dnb-1.json`](schema/dnb-1.json) (JSON Schema
Draft 2020-12, `$id: https://deathnotes.dsnoble.com/schema/dnb-1.json`). The short version:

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
    { "id": "c_hello001", "type": "markdown", "source": "# Hello Blood\n\nRun the next cell." },
    { "id": "c_hello002", "type": "code", "source": "std.sys.Stdio.write_out(\"hello from blood 0.0.26\\n\")?\n" }
  ]
}
```

The rules that keep this git-friendly, all of them deliberate:

- `source` is **one string**, never Jupyter's array-of-lines. A one-line edit is a one-line diff.
- Keys at their default are **omitted**: no `"outputs": []`, no `"executionCount": null`.
- **No editor state** in the file — no scroll position, no collapsed cells, no cursor.
- **Curated notebooks store no outputs.** Charts are specs, figures are SVG; nothing is base64 in git.
- Cell ids are **stable across edits** and match `^c_[a-z0-9]{8,16}$`, because the kernel embeds them in
  stdout sentinels to attribute output to cells.
- **User cells must not declare `fn main`.** The kernel synthesizes `pub fn main` and stitches your
  statements into it. Declaring your own is a cell-local error, not a mysterious duplicate symbol.
- `schemaVersion` greater than `1` is **rejected**, loudly, rather than half-loaded.

Writers produce two modes: `source` (metadata + `id`/`type`/`source`, for git and curated examples) and
`session` (everything, for localStorage and "Export with outputs"). Import accepts `.dnb.json`, `.dnb`,
and `.deathnote.json`. Unknown top-level keys survive a round trip under `metadata.extra`.

### Keyboard

| Keys | Action |
|---|---|
| `Shift+Enter` | run cell, advance to the next (inserting one if you are at the end) |
| `Ctrl+Enter` / `Cmd+Enter` | run cell in place |
| `Alt+Enter` | run cell, insert a code cell below |
| `Ctrl+Shift+Enter` | run all |
| `Ctrl+K` / `Cmd+K` | command palette — every action lives here |
| `Esc` `Esc` | stop the running job |
| `Ctrl+S` / `Cmd+S` | save to localStorage now |
| `Ctrl+/` | toggle `//` comment |
| `A` / `B` (on cell chrome, not in the editor) | add cell above / below |
| `M` / `Y` (on cell chrome) | convert to markdown / code |
| `D` `D` (on cell chrome) | delete cell |

There is no modal command mode. Inside a cell, typing always edits — `Shift+Enter` is captured by the
notebook before the editor sees it.

## Architecture

One Node process, one port, no database, no queue, no container.

```text
browser
  │  POST /api/execute { sessionId, cells: [{ id, type, source }] }
  ▼
node  ── 127.0.0.1:8819 ── static dist/ + /api/* REST & SSE
  │
  ├─ rate limit (30 req/min per IP) + global semaphore (4 concurrent)
  ├─ per-session scratch dir, deleted on Restart
  │
  ▼
stitch:  dn.blood prelude  +  your cells  +  synthesized main
  │
  ▼
PHASE A  compile      bwrap --unshare-all  ──  blood build --offline --dev
         ro /usr /lib /bin /opt/blood, rw /work only, 2 GiB, 15 s
  │
  ▼
PHASE B  execute      bwrap --unshare-all  ──  /work/app
         toolchain absent, 256 MiB, 5 s, 256 KiB output cap
```

### Cumulative cell synthesis

Blood has no REPL and no module-scope `let`, so a notebook cannot be executed cell-by-cell against a
live heap. Instead, running cell `K` stitches the program:

- Top-level items — `fn`, `struct`, `enum`, `const`, `type`, `trait`, `impl`, `service`, `layer`, `bundle`,
  `@derive(...)` — are hoisted to module scope in `namespace notebook`.
- Executable statements from cells `1..K` are placed, in order, inside a synthesized
  `pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError }`.
- Every cell's statements are bracketed with `std.sys.Stdio.write_out("__DN_CELL_START_<id>__\n")?` and the
  matching `__DN_CELL_END_<id>__`, so stdout can be split per cell even though one binary produced it.
- A `dn.blood` prelude is injected into the same namespace: `dn_fmt`, `dn_fmt2`, `dn_fmt4` for fixed
  decimals, and `dn_emit`, `dn_html`, `dn_svg`, `dn_md`, `dn_json`, `dn_table`, `dn_chart` for display.

Because the whole program is rebuilt each run, `Restart` is trivially correct (drop the scratch dir, mint a
new session id) and a cell can never see state from a run that did not include it. The cost is a compile
per run — which, measured on this machine, is 1.05 s cold and single-digit milliseconds warm, so it is not a
cost worth engineering around.

Compiled binaries are content-addressed: `sha256("blood-0.0.26\n--dev\n" + package.blood + dn.blood +
main.blood)`, keyed into a binary cache that defaults to `/tmp/death-notes-cache/bins` and is overridable
with `CACHE_DIR` (the compiler's own store cache sits beside it, at `COMPILER_DB`, defaulting to
`<CACHE_DIR>/../db`). Re-running an unchanged notebook skips Phase A entirely. The `tour` notebook, cold,
is 1.05 s of compile and 12 ms of execution; warm, both phases are milliseconds.

Because the cache lives in `/tmp`, it is a cache in the honest sense: disposable. Point `CACHE_DIR` at
persistent storage if you want warm compiles to survive a reboot, and note that `/tmp` on a `tmpfs` counts
against RAM — a 125 KB binary per notebook version is cheap, but it is not free.

### The rich display protocol

Output is stdout, and stdout is untrusted. Rich results travel as single-line sentinels that the server
strips out before anything reaches the browser:

```text
__DN_MIME__:<mime>:<payload>
__DN_MIME_B64__:<mime>:<base64 payload>     # when the payload contains a newline
```

| MIME | Rendered as |
|---|---|
| `application/vnd.deathnotes.chart+json` | inline SVG chart from design tokens — scatter, line, or bar |
| `application/vnd.deathnotes.table+json` | HTML table, sticky header, numeric columns right-aligned |
| `image/svg+xml` | sanitized inline SVG |
| `text/html` | sanitized HTML (DOMPurify; no script, no iframe, no handlers) |
| `text/markdown` | the Markdown renderer, raw HTML disabled |
| `application/json` | pretty-printed |
| `text/plain` | monospace, `textContent` only, always present as the fallback |

A chart payload is `{ kind, title?, xLabel?, yLabel?, series: [{ name, style?, color?, points: [[x, y]] }] }`.
`color` is a token slot — `accent`, `muted`, `ink` — not a hex string, because the palette is the palette.
A table payload is `{ columns: (string | { key, label, type? })[], rows: (object | array)[] }`; both row
shapes are normative. Charts are SVG, never canvas, so they stay selectable and screenshot clean.

The `__DN_MIME__` line is the reason a payload must be one line: the protocol is line-oriented, and a
payload that smuggles in a newline is a payload that corrupts the stream. Hence the base64 form.

## Security

This project's whole premise is running hostile code on a public URL. Treat that as the design constraint
it is.

Every execution is a two-phase jail. **Phase A** compiles with the toolchain mounted read-only at
`/opt/blood`, network unshared, and 2 GiB / 15 s to work with, because the compiler genuinely needs
~169 MB and a cold build. **Phase B** runs the resulting static binary with the toolchain *absent from
the sandbox entirely* and ceilings of 256 MiB, 5 s CPU, 64 file descriptors, and 256 KiB of file writes.
Splitting the phases matters: compile with a generous cap, execute with a tight one, and the compiler
never OOMs while user code never gets more room than it deserves.

`bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL` carries the isolation: network, PID,
IPC, UTS, and user namespaces, no capabilities, no home directory, and exactly one writable path — the
per-execution work directory. `prlimit` carries the `RLIMIT_*` ceilings. `timeout` carries the wall clock
and escalates to `SIGKILL`. A global semaphore of 4 keeps the box from thrashing, a per-IP limiter keeps
one visitor from spending the whole budget, and stdout flows through a bounded pipe that is destroyed on
overflow — which delivers `SIGPIPE` and kills a program that prints forever instead of filling memory.

Three traps are worth naming, because each one cost real debugging time and each one is easy to
reintroduce:

- **Never set `RLIMIT_NPROC`.** It is per-UID, not per-sandbox. Setting it starves the operator's own
  desktop session, and even `timeout`'s own `fork()` starts failing. Fork ceilings belong in
  `bwrap --unshare-pid`, not in `prlimit`.
- **`systemd-run --scope` accepts cgroup controls only.** It rejects `NoNewPrivileges`, `PrivateTmp`,
  `ProtectSystem`, and every other security directive with `Unknown assignment`. Those work in a unit
  file, not a transient scope. `bwrap` must therefore carry *all* isolation.
- **`bwrap` materialises a writable tmpfs over the parent directory of every bind.** Bind the toolchain to
  `/opt/blood`, never to `~/.blood`, or you will wonder why a directory appears to exist in your home
  that does not survive the run.

`blood build --offline` is not optional: without it, a notebook is a package-fetch primitive.

### Residual risk, stated honestly

`bwrap` is namespace isolation, not a virtual machine. A kernel local-privilege-escalation bug escapes it.
Spectre-class side channels are not mitigated — there is no gVisor or Firecracker in this stack. And if
the process running the executor belongs to a user in the `docker` or `wheel` group, then a sandbox escape
is root-equivalent. If you deploy this publicly, run the executor as a dedicated user with no supplementary
groups, and read the code before you trust it with strangers.

Output sanitization is the second half: `text/plain` goes through `textContent` and never `innerHTML`,
Markdown renders with raw HTML disabled, HTML and SVG are sanitized on both sides, and the page ships a
CSP with `object-src 'none'` and `frame-ancestors 'none'`.

## Deploying

The origin is stateless: curated notebooks are read-only files in `NOTEBOOKS_DIR`, and user edits live in
the visitor's own `localStorage`. Nothing to back up but the repository.

```sh
PORT=8819 SITE_ROOT=./dist NOTEBOOKS_DIR=./notebooks node server/index.mjs
```

Useful environment overrides: `BLOOD_HOME` (toolchain location, default `~/.blood`), `CACHE_DIR` (compiled
binary cache, default `/tmp/death-notes-cache/bins`), `MAX_CONCURRENT` (global execution semaphore, default
`4`).

Put Cloudflare Tunnel, Caddy, or nginx in front for TLS. Two things a proxy must not break: SSE needs
`X-Accel-Buffering: no` (and a 15 s keepalive comment, which the server sends) or a quiet compile will be
cut by an idle timeout; and `.wasm` must be served as `application/wasm`. If you containerise, containerise
the *web tier* — `bwrap` needs `CLONE_NEWUSER`, which the default Docker seccomp profile blocks.

## Developing

```sh
npm run dev:web        # vite dev server, HMR
npm run dev:server     # kernel on 8819
npm run build          # production bundle -> dist/
npm run typecheck      # tsc --noEmit
npm run test:server    # node --test server/test/*.test.mjs
npm run test:web       # vitest run
npm run verify:notebooks   # the gate: real compile + run of every notebook
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Two rules matter more than the rest: a new notebook must pass
`npm run verify:notebooks` against the real compiler, and nothing user-visible ships in a color that is
not in the design token set.

### What the gate actually checks

Unit tests cannot tell you whether a notebook compiles, because a notebook is only a program after it has
been stitched. So `verify:notebooks` does the real thing, and refuses to pass a run in which nothing
executed:

1. Validates each `.dnb.json` against [`schema/dnb-1.json`](schema/dnb-1.json) — the shipped schema, not a
   hand-copied set of rules — with a built-in Draft 2020-12 validator, so the gate has no extra dependency.
2. Applies the rules a schema cannot express: unique `c_*` ids, a non-empty cell list, and no user-declared
   `fn main`. It reads cell source with strings and comments blanked out, so a cell that merely *mentions*
   `fn main` in prose does not trip the check.
3. Stitches, compiles, and runs every notebook through the real sandboxed kernel — the same `bwrap` +
   `prlimit` + `timeout` path a visitor's code takes. A compile error is reported at its cell-local
   coordinate, not at a line number in a generated file.
4. Parses every emitted `table+json` and `chart+json` payload and asserts it is valid JSON with at least one
   row, or at least one series with finite `[x, y]` points. A chart with an empty series is a failure, not a
   blank panel on the demo page.
5. Prints a pass/fail table with compile and run timings, and exits non-zero if anything above failed.

```
NOTEBOOK        CELLS  TABLE  CHART  COMPILE  RUN    RESULT
house-prices    5/7    1      2      1.05 s   14 ms  PASS
monte-carlo-pi  4/6    1      2      1.02 s   12 ms  PASS
services        6/8    1      0      1.01 s   21 ms  PASS
tour            9/10   1      1      1.05 s   12 ms  PASS

4 notebooks · 4 passed · 4 tables, 5 charts · compile 8.40 s, run 59 ms
```

Those are cold numbers, one compile each. Second run, warm, the same four notebooks compile in **3 ms
total** — the content-addressed binary cache does the work. `house-prices` emits two charts on purpose: the
observations-plus-fit scatter, and a gradient-descent training-loss curve beside it.

`--verbose` shows per-cell stdout, `--json` emits a machine-readable report for CI, `--filter <text>`
narrows the run, and `--http <url>` verifies a live server instead of importing the kernel. It requires
`bwrap`, `prlimit`, and `timeout` — the gate runs the real sandbox on purpose, so it will not run where the
sandbox cannot.

## Design

The chrome is derived from [blood-lang.org](https://blood-lang.org) rather than invented: `#0a0a0a` ground,
`#131211` surface, `#050505` output well, `#dc1f3a` crimson, `#ff4258` for warnings, `#f4f2ee` ink. Square
corners everywhere. `OpenMono Kinky` for prose and code, `OpenMono Cond` for uppercase headings, `Anton`
for the wordmark — all self-hosted, because `OpenMono` is not on any CDN.

And no green. Success is off-white ink, because a language this young should not be congratulating itself
in a color it has not earned.

## Prior art

Death Notes exists because these did not do this particular thing, and because they showed it was worth
doing. Blood's playground, `bloodwork`, `blood-repl`, and `bloodnote` are all single-file editors, native
desktop apps, or REPLs — none is a browser notebook with a real document format. `bloodwork`'s author warns
against running a compiler service for strangers on Linux without a sandbox, which is precisely the gap
this project tries to close. The document format owes an obvious debt to Jupyter, Marimo, Observable, and
Livebook. The language, its grammar, and its stdlib are MIT, by Anomaly.

## License

[MIT](LICENSE) © 2026 David Snoble / Death Notes contributors.

Blood itself is MIT and lives at [github.com/anomalyco/blood](https://github.com/anomalyco/blood) —
read [blood-lang.org](https://blood-lang.org) first.
