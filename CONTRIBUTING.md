# Contributing to Death Notes

Death Notes runs a compiler on code strangers typed into a browser. That makes two things non-negotiable:
every notebook must actually compile and run before it lands, and every byte of output must be treated as
hostile. Everything below follows from those two.

## Setup

You need:

- **Node 20+**
- **`blood 0.0.26`** on `PATH` — `curl -fsSL https://blood-lang.org/install.sh | sh`, then
  `export PATH="$HOME/.blood/bin:$PATH"`. Check with `blood --version`; anything other than `0.0.26` will
  produce diagnostics that do not match the pinned behavior.
- **`bwrap`**, **`prlimit`**, **`timeout`** — the sandbox. `pacman -S bubblewrap util-linux coreutils` on
  Arch, `apt install bubblewrap util-linux coreutils` on Debian.

```sh
npm install
npm run dev:web       # vite on :5173, HMR
npm run dev:server    # kernel on :8819
```

Point the dev server at the kernel with `VITE_API_BASE=http://127.0.0.1:8819` if you are not proxying.

## The five commands that matter

```sh
npm run typecheck          # tsc --noEmit
npm run test:server        # node --test server/test/*.test.mjs
npm run test:web           # vitest run
npm run build              # vite build -> dist/
npm run verify:notebooks   # the gate
```

`verify:notebooks` is the one that catches what unit tests cannot. It loads every `notebooks/*.dnb.json`,
validates it against [`schema/dnb-1.json`](schema/dnb-1.json), then imports the kernel and stitches,
compiles, and runs each notebook through the real sandboxed `blood 0.0.26` toolchain. It fails if any
notebook has a compiler diagnostic, traps at runtime, or emits a `table+json` / `chart+json` payload that
does not parse or is structurally empty.

Useful flags:

```sh
npm run verify:notebooks -- --verbose            # per-cell stdout, timings, kernel signature
npm run verify:notebooks -- --filter house       # one notebook
npm run verify:notebooks -- --json               # machine-readable report for CI
npm run verify:notebooks -- --timeout 60000      # slow machine
npm run verify:notebooks -- --http http://127.0.0.1:8819   # verify a running server instead
```

If `--json` prints `"error": "kernel_unavailable"`, the kernel module is missing or exports nothing the
verifier recognizes. That is a failure, not a skip — the gate refuses to pass a run in which nothing ran.

## Adding a notebook

1. Create `notebooks/<slug>.dnb.json`. The filename stem must equal `metadata.slug`, and the slug must
   match `^[a-z0-9]+(?:-[a-z0-9]+)*$` because it is also the `:slug` path parameter.
2. Set `"schemaVersion": 1`, `"kind": "deathnote"`, and `"bloodVersion": "0.0.26"`.
3. Give every cell an id matching `^c_[a-z0-9]{8,16}$` — for example `c_hp_0001`. Ids must be unique and
   stable; the kernel embeds them in stdout sentinels to attribute output to cells.
4. **Never declare `fn main`.** The kernel synthesizes `pub fn main` and stitches your statements into it.
   A user-declared main is a cell-local error. Top-level `fn`, `struct`, `enum`, `const`, `type`, `trait`,
   `impl`, `service`, `layer`, and `bundle` items are hoisted to module scope for you.
5. Store **no outputs** in a curated notebook. Curated files are source mode: `id`, `type`, `source`, and
   nothing else. Outputs are runtime state and belong in localStorage, not in git.
6. `npm run verify:notebooks -- --filter <slug>` until it passes, then the full run.

### Writing Blood 0.0.26 that actually compiles

The language has sharp edges, and the curated notebooks are the worked examples. The ones that bite:

| Instead of | Write |
|---|---|
| `println_str("…")` | `std.sys.Stdio.write_out("…\n")?` |
| `let mut x = 0` | `let x = 0` — `let` is already mutable; `let mut` is `old_syntax` |
| `x as f64` | `x.to_f64()`, `x.to_i64()`, `x.to_u64()` |
| `"a" + "b"` | `let s = "a"; s.push("b")` — `str` has no `+` |
| `"${f(x)}"` | `let y = f(x)` then `"$y"` — bind the call, then interpolate |
| `"${x:.2}"` | `let p = dn_fmt2(x)` then `"$p"` — there are no format holes |
| `"$100"` | `"$$100"` — `$$` is a literal dollar sign |
| `/* comment */` | `// comment` — block comments are rejected |
| `effect` / `perform` / `handle` / `resume` | `service` / `layer` / `needs` / `provide` — those keywords do not exist in 0.0.26 |
| `use std.foo` | qualified paths: `std.f64.sqrt`, `std.rand.seeded(7)`, `std.cell.Cell.new(0)` |

### Rich output

The prelude in `server/prelude/dn.blood` is stitched into every notebook. Bind and interpolate formatted
numbers; call display helpers with `?`:

```blood
let table = "{\"columns\":[{\"key\":\"sqft\",\"label\":\"sqft\"}],\"rows\":[{\"sqft\":1200}]}"
dn_table(table)?

let chart = "{\"kind\":\"scatter\",\"series\":[{\"name\":\"homes\",\"points\":[[1200,240]]}]}"
dn_chart(chart)?
```

Payloads are single-line JSON. `dn_emit` transparently base64-encodes a payload that contains a newline,
but a notebook should not need that — build the JSON as one line with `str.push`. Always leave a
`text/plain` trail of what the cell did; a reader on a screen reader or a copy-paste user needs it.

A `house-prices`-class notebook is expected to emit at least one table and one chart. The verifier warns
if the flagship notebook emits neither.

## Code style

- **TypeScript, strict.** `npm run typecheck` must be clean; there is no `any` escape hatch in the config
  and no plan to add one.
- **ESM only.** `"type": "module"` everywhere, `.mjs` for server and scripts, `.ts`/`.tsx` for the web.
- **Two-space indent**, single quotes, semicolons in TS, no semicolons in `.mjs` where the file already
  omits them — match the file you are editing rather than reformatting it.
- **No new runtime dependencies** without a reason that survives review. The whole point of the two-phase
  sandbox is that the dependency surface stays small enough to audit. The web bundle is CodeMirror,
  React, `marked`, `fflate`, and `dompurify`; keep it that way.
- **Server code never trusts a client.** Validate the slug before joining a path, cap request bodies,
  cap output, cap cell counts, and never interpolate request data into a shell string.

### Design rules

The visual identity is locked to [blood-lang.org](https://blood-lang.org) tokens and is not up for
redesign in a feature PR:

- `#0a0a0a` ground, `#131211` surface, `#050505` output well, `#dc1f3a` crimson, `#ff4258` bright,
  `#f4f2ee` ink. Nothing else.
- `border-radius: 0` everywhere except the 2 px stamp pills.
- `OpenMono Kinky` for body and code, `OpenMono Cond` for uppercase headings, `Anton` for the wordmark.
  All self-hosted from `public/fonts/`.
- **No green.** Success is off-white ink. Diagnostics are crimson.
- The kernel status pill is a square hairline chip, never a rounded capsule, never a status color.

## Security-sensitive changes

If you touch `server/`, the sandbox flags, `prlimit` arguments, output capping, the sanitizer, or the CSP,
say so in the PR and explain what you verified. Specifically:

- Do **not** add `RLIMIT_NPROC`. It is per-UID and will starve the operator's session.
- Do **not** move the toolchain bind off `/opt/blood` onto a path under `$HOME`.
- Do **not** remove `--offline` from `blood build`.
- Do **not** widen the single writable bind beyond the per-execution workdir.
- Do **not** render `text/html` or SVG without sanitizing on both sides.

A PR that weakens the sandbox needs to be worth it, and the burden of proof is on the PR.

## Pull requests

1. One concern per PR.
2. `npm run typecheck && npm run test:server && npm run test:web && npm run verify:notebooks` green.
3. A new or changed notebook needs its verified output described in the PR body — what it prints, what it
   charts, and the timings from `--verbose`.
4. A UI change needs a screenshot at `1280×800` **and** `390×844`, with `document.documentElement.scrollWidth
   <= 390` confirmed on the phone width.
5. No generated files in the diff: no `dist/`, no `node_modules/`, no cached binaries.

## License

Contributions are MIT, © 2026 David Snoble / Death Notes contributors. See [LICENSE](LICENSE).
