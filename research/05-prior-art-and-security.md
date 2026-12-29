# 05 — Prior Art, Sandboxing & Open-Source Packaging for Death Notes

**Author:** `deepseek-ecosystem-prior-art` (Wave 0 research scout)
**Date:** 2026-12-29
**Swarm:** `death-notes-2026-12-29`
**Mode:** Read-only on system config. All sandbox probes used harmless payloads. Temporary artifacts confined to `/tmp/death-notes-probe-deepseek-ecosystem-prior-art/` and cleaned up.
**Companion reports:** `01-blood-architecture.md`, `02-notebook-ux-format.md`, `06-dsnoble-hosting-infra.md`

---

## 0. TL;DR — the four decisions this report settles

| # | Question | Answer |
|---|---|---|
| 1 | Does a browser Blood notebook already exist? | **No.** Six adjacent projects exist; none is a browser notebook with a real document format. The niche is open. |
| 2 | Can we safely execute untrusted Blood on this host? | **Yes.** `bwrap` 0.11.2 + `prlimit` + `systemd-run --scope` give full defense-in-depth **with zero root and zero sudo**. Verified end-to-end. |
| 3 | What is the one security trap to avoid? | **`RLIMIT_NPROC` is UID-global.** Setting it breaks the operator's desktop session. Use `bwrap --unshare-pid` / cgroup `TasksMax`. |
| 4 | What is the correct limit split? | `bwrap` = namespaces/FS/net/caps · `systemd-run --scope` = cgroup memory/pids/cpu · `prlimit` = RLIMIT_* · `timeout` = wall clock. `--scope` **rejects** all security props. |

**Headline performance numbers** (measured, warm cache):
- `bwrap` spawn overhead: **7.9 ms**
- `blood build` warm: **0.29 s** → 125 KB ELF
- sandboxed exec of that ELF: **0.010 s**
- `blood build --target wasm32-wasip1`: **7.9 KB** wasm, runs in Node 26 + Deno

---

## 1. Prior art in the Blood ecosystem

### 1.1 Naming correction (important — three peers independently hit this)

| Claimed | Reality |
|---|---|
| `bloodlang.org` | **Does not resolve** (DNS SERVFAIL / HTTP 500). Confirmed independently by `grok-bloodlang-design` (seq 288) and `grok-blood-examples` (seq 286). |
| **`blood-lang.org`** | ✅ The real site. Hyphenated. |
| GitHub | `github.com/anomalyco/blood`, default branch **`dev`** |
| License | **MIT** |
| Current release | **v0.0.26** (also installed locally) |
| Maturity | **Early pre-alpha.** No backward compatibility before 1.0. Crypto & TLS **unaudited**. |

> **Action for all peers:** use `blood-lang.org` everywhere — in README badges, docs links, and video lower-thirds. `bloodlang.org` will 404.

### 1.2 Competing and adjacent projects

| Project | What it is | Gap Death Notes fills |
|---|---|---|
| **blood.tools/playground**<br>`blood.tools/playground` | Web playground on Blood **0.0.20**. Server-side isolated sandbox. Limits: **32 KiB source, 64 KiB output, 17 s**. Single file, `namespace lab`. No network/packages. | **Single-file editor.** No cells, no notebook document, no Markdown, no persistence, no sharing. |
| **tijnjh/bloodwork**<br>`bloodwork.tijn.dev` | Unofficial Monaco playground. Compiles to **WASM on the server**, runs in browser. Autocomplete, hover, inline errors, formatter, dev/release builds. | Single file. Explicitly **lacks threads, files, sockets, args, multi-file, packages, `test` blocks**. `dbg()` prints nothing; `provide { std.sys.Host }` swallows output; clock frozen at 0. **Author warns: "dont run the compiler service for strangers on linux, there is no sandbox there."** ← precisely the gap this report closes. |
| **sigmaSd/blood-repl**<br>`blood-repl.sigmasd.workers.dev` | REPL **written in Blood**, terminal + browser. Browser build runs Blood's own compiler as WASM (**~50 MB first load**). Typed expressions, tests, undo, Tab completion, share links. | A REPL *session*, not a notebook. No document, no Markdown, no cells. 50 MB download. |
| **JTCorrin/bloodnote** | **Native desktop** notebook. Cells, Markdown, lessons, **UI previews (400×220)**, rich results: table / Markdown / SVG / PNG / WAV. | Desktop only — **not browser**, not deployable. **Their own warning: "Cells run on your machine with your account's permissions. The temporary folder and timeout do not sandbox them."** |
| **Sayyedhash888/Bloody-Jupyter**<br>`pip install bloody-jupyter` | Native Jupyter *client* written in Blood over ZeroMQ. | A client for **Python** kernels. Not a Blood kernel. |
| **transfuse** (PyPI) | `%%blood` IPython cell magic. | Requires local Jupyter **and** a local Blood install. No web path. |

### 1.3 Verdict — how Death Notes differentiates

> **No browser-based Blood notebook exists.** Death Notes is the first.

Four defensible differentiators to lead with in the README:

1. **A real notebook document** — `.dnb.json`, `schemaVersion: 1`, ordered cells, Markdown + code, per-cell outputs.
2. **Multi-cell semantics** — earlier cells define functions/types visible to later cells (verified working, §5.4). Every existing web tool is single-file.
3. **A genuinely sandboxed public executor** — the one thing `bloodwork` and `bloodnote` both explicitly refuse to provide.
4. **Deployed and shareable** — a URL on `dsnoble.com`, not a local install.

### 1.4 Reusable assets — all MIT, safe to vendor

| Asset | Location | Use in Death Notes |
|---|---|---|
| **TextMate grammar** (`source.blood`) | `anomalyco/blood` → `editors/textmate/blood.tmLanguage.json`; standalone mirror `anomalyco/blood-textmate` → `syntaxes/blood.tmLanguage.json` | **Best for Shiki** / server-rendered highlighting. Self-contained JSON. |
| **Monarch tokenizer** | `aewing/monaco-blood` — `registerBlood(monaco)`, `bloodLanguageId`, `bloodLanguage`, `bloodLanguageConfiguration` | Drop-in for Monaco ≥0.50. **No WASM, no deps.** (Tracks Blood 0.0.19 — verify tokens against 0.0.26.) |
| **Tree-sitter grammar** | `editors/tree-sitter/grammar.js` + external scanner `src/scanner.c`; generated parser (ABI 15) at `anomalyco/tree-sitter-blood` | Compile to WASM via `tree-sitter build --wasm` if structural parsing is needed. Queries in `editors/tree-sitter/queries/*.scm`. |
| **highlight.js grammar** | `blood-school/highlightjs-blood` | Lightest option for static export. |
| **Language config** | `editors/textmate/language-configuration.json` | Brackets, auto-close, `//` comments, brace indent. |
| **LSP** | `blood lsp` (stdio) | Monaco ≥0.55 has `monaco.lsp.WebSocketTransport`. Proxy over WS for live errors. ⚠️ **No completion, rename, or find-references yet.** |

**Highlighter token set** (verified against the TextMate grammar description):
`@derive(...)` attributes · `@std.Json(omit_empty)` · `needs` / `fails` / `provide` · `namespace` · `pub` / `priv` · `mut` / `move` at call sites · `let` (**mutable by default — no `let mut`**) · raw identifiers `r#foo` · raw strings `r"..."` and `r#"..."#` · block strings `"""` · `c"..."` CStr · `b"..."` · `0b` / `0o` / `0x` literals · nested `"${e}"` interpolation · `//` and `///` comments.

---

## 2. Host capability audit (verified, no root)

**Host:** Arch Linux, kernel `7.0.9-arch2-1`, user `dsnoble` (`uid=1000`, groups include `docker`, `wheel`).
**Namespaces:** `unprivileged_userns_clone=1`, `max_user_namespaces=63348`.
**cgroups:** **v2** (`cgroup2fs`). Controllers: `cpuset cpu io memory hugetlb pids rdma misc dmem`. Memory + pids controllers **are delegated** to the user session.

### 2.1 Binary inventory

| Present | Missing |
|---|---|
| `bwrap` **0.11.2** (bubblewrap) | `firejail` |
| `unshare` util-linux **2.42.2** | `podman` |
| `prlimit` **2.42.2** | `nsjail` |
| `timeout` coreutils **9.11** | `runsc` / gVisor |
| `docker` (`/usr/bin/docker`) | `wasmtime`, `wasmer`, `wasm3` |
| `systemd-run` (systemd **261**) | `bun` |
| `node` **26.2.0**, `deno` | |

> **Decision:** `bwrap` is the sandbox primitive. It is the only installed tool that can do network + filesystem + PID + capability isolation **without root**. Docker is available but `deepseek-dsnoble-infra` correctly rules it out — **no existing app on this host is a container**; every one is a user systemd unit. Follow the house pattern.

### 2.2 Verified isolation matrix

Every row below was executed on this host and the stated result observed.

| Capability | Probe | Result |
|---|---|---|
| Network namespace | `bwrap --unshare-all` then `/dev/tcp/1.1.1.1/443` | **BLOCKED** — only `lo` is up |
| Network namespace (alt) | `unshare --net -r` then TCP connect | **BLOCKED** (TCP refused) |
| Host FS hidden | `bwrap` with no `/home` bind, `ls /home` | **No such file or directory** |
| Read-only bind | write to `/home/dsnoble/.blood` | **BLOCKED** — `Read-only file system` |
| Writable scratch | write to tmpfs `/tmp` | **allowed** |
| PID namespace | `bwrap --unshare-pid`, count `/proc` entries | **5** visible vs **326** on host |
| Capability drop | `--cap-drop ALL`, read `/proc/self/status` | `CapPrm: 0000…` `CapEff: 0000…` |
| `RLIMIT_AS` | `prlimit --as=256M` + 512 MB alloc | **`MemoryError`** |
| `RLIMIT_CPU` | `prlimit --cpu=2` + 30 s busy loop | **killed at 2.055 s** |
| `RLIMIT_FSIZE` | `prlimit --fsize=1024` + 4 KB write | **truncated / SIGXFSZ** |
| `RLIMIT_NOFILE` | `prlimit --nofile=16` | applied — `(16, 16)` |
| cgroup `TasksMax` | `systemd-run --user --scope -p TasksMax=16` fork loop | **`fork: Resource temporarily unavailable`** |
| cgroup `MemoryMax` | `--scope -p MemoryMax=256M` + 400 MB alloc | **SIGKILL, exit 137** |
| Blood inside sandbox | `blood run` in `bwrap` with ro `~/.blood` | **printed output, EXIT=0** |

### 2.3 ⚠️ Trap 1 — `RLIMIT_NPROC` is UID-global, not per-sandbox

`RLIMIT_NPROC` counts **every process owned by the UID**, not the sandbox. The operator's session already runs **134** processes.

```
prlimit --nproc=8 -- timeout 5 /bin/true
→ timeout: fork system call failed: Resource temporarily unavailable
```

Even `timeout`'s own `fork()` failed. Setting this would **break the desktop session** and any concurrent request. `grok-blood-examples` / `grok-blood-arch`: never put `--nproc` in the executor.

**Correct fork caps, in order of preference:**
1. `bwrap --unshare-pid` — processes live in a private PID namespace; cheap and complete.
2. cgroup `TasksMax` via `systemd-run --scope` — kernel-enforced, survives nested forks.

### 2.4 ⚠️ Trap 2 — `systemd-run --scope` rejects every security property

Verified property-by-property:

| Property | `--scope` |
|---|---|
| `MemoryMax=256M` | ✅ **ACCEPTED** (enforced — SIGKILL) |
| `MemorySwapMax=0` | ✅ ACCEPTED |
| `TasksMax=16` | ✅ ACCEPTED |
| `CPUQuota=50%` | ✅ ACCEPTED |
| `RuntimeMaxSec=10` | ✅ ACCEPTED |
| `NoNewPrivileges=yes` | ❌ `Unknown assignment` |
| `PrivateTmp=yes` | ❌ `Unknown assignment` |
| `ProtectSystem=strict` | ❌ `Unknown assignment` |
| `ProtectHome=read-only` | ❌ `Unknown assignment` |
| `RestrictAddressFamilies=…` | ❌ `Unknown assignment` |
| `LockPersonality=yes` | ❌ `Unknown assignment` |
| `ProtectKernelTunables=yes` | ❌ `Unknown assignment` |
| `LimitNOFILE=256` | ❌ `Unknown assignment` |

**`--scope` takes cgroup resource controls only.** The namespace/security directives in `~/.config/systemd/user/blood-paglit.service` work **only in a unit file**, not a transient scope. Do not try to pass them to `systemd-run --scope` — the service will fail to start.

> **Consequence for the architecture:** `bwrap` must carry **all** isolation; `systemd-run --scope` carries **only** resource ceilings. Do not assume the scope sandboxes anything.

### 2.5 ⚠️ Trap 3 — bwrap auto-creates writable tmpfs parent dirs

`bwrap` creates a **writable tmpfs** at the parent directory of each bind. After `--ro-bind ~/.blood /opt/blood`, `/home/dsnoble` became an **ephemeral tmpfs**:

```
$ bwrap … --ro-bind /home/dsnoble/.blood /opt/blood … sh -c 'echo x > /home/dsnoble/PWNED'
wrote /home/dsnoble/PWNED -> landed in EPHEMERAL tmpfs
$ findmnt -no FSTYPE /home/dsnoble
tmpfs
```

**No host write occurred** — verified: `/home/dsnoble/PWNED` does not exist on the host afterwards. This is safe by default, but two rules follow:

1. **Bind the toolchain to a non-home path** (`/opt/blood`), not to its real path. This avoids materialising a tmpfs over the operator's home.
2. **Prefer `--dir` over `--tmpfs` for parents you do not want writable.** (Note: `--dir /home` was still writable in testing because bwrap's own sandbox root is a tmpfs — so treat *all* writable paths inside the sandbox as ephemeral, and never rely on `--dir` for read-only enforcement. Use `--ro-bind /dev/null <path>` or simply do not bind the path at all.)

**Golden rule:** inside the sandbox, the *only* path that may be writable is the per-execution workdir. Everything else is either `--ro-bind` or absent.

---

## 3. Recommended execution sandbox (defense in depth)

### 3.1 Architecture

```
  Browser (dsnoble.com)
      │  POST /api/execute  {cellId, source}
      ▼
  Node/Deno kernel server  ── 127.0.0.1:8819 (loopback only; Cloudflare Tunnel ingress)
      │
      ├─ 1. IP rate limiter + global concurrency semaphore   (in-process)
      ├─ 2. Source size gate (≤ 64 KiB) + cell count gate (≤ 64)
      ├─ 3. Per-execution ephemeral workdir: /tmp/dn-<uuid>/
      │
      ▼
  systemd-run --user --scope                       ← cgroup: memory, pids, cpu, wall clock
      -p MemoryMax=1G -p MemorySwapMax=0
      -p TasksMax=64 -p CPUQuota=200% -p RuntimeMaxSec=20
      │
      ▼
  bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL
      --ro-bind /usr /usr  --ro-bind /lib /lib  --ro-bind /lib64 /lib64  --ro-bind /bin /bin
      --ro-bind ~/.blood /opt/blood            ← toolchain, read-only, non-home path
      --proc /proc --dev /dev --tmpfs /tmp
      --bind /tmp/dn-<uuid> /work --chdir /work ← THE ONLY writable path
      --setenv HOME /work --setenv PATH /opt/blood/bin:/usr/bin:/bin
      │
      ├─ PHASE A (compile)  prlimit --as=2G --cpu=10 --nofile=256 --fsize=1M -- timeout 10 blood build … --offline
      └─ PHASE B (execute)  prlimit --as=256M --cpu=5 --nofile=64 --fsize=256K -- timeout 5 ./app
      │
      ▼
  Output captured through a bounded pipe (SIGPIPE terminates runaway writers)
      │
      ▼
  Sanitize → JSON response → browser
```

### 3.2 Why two phases (this is the key architectural insight)

**The compiler and the user program have completely different resource profiles**, and conflating them forces you to give the user program far more memory than it needs.

| | Compiler | User program |
|---|---|---|
| Peak RSS (measured) | **~169 MB** for a trivial check | ~1 MB |
| Needs to read toolchain | Yes (`/opt/blood`) | No |
| Needs to write | Build artifacts | Almost nothing |
| Trust level | Trusted (ours) | **Hostile** |

So: **compile with a generous cap, execute with a tight one.** A single combined `blood run` under a 256 MB cap risks OOM-killing the compiler on a larger notebook.

**Measured phase timings (warm):**

```
blood build app.main --offline -o app-bin     → 0.29 s   (125 KB ELF)
bwrap + prlimit + timeout ./app-bin           → 0.010 s
```

Cold cache first compile is ~7 s. **Keep a warm `--db` cache directory** and pass `--offline` so a hostile notebook cannot trigger a package fetch.

### 3.3 The exact hardened invocation

Compile phase:

```bash
systemd-run --user --scope --quiet \
  -p MemoryMax=2G -p MemorySwapMax=0 -p TasksMax=64 -p CPUQuota=200% -p RuntimeMaxSec=20 \
  /usr/bin/bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL \
    --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin \
    --ro-bind /home/dsnoble/.blood /opt/blood \
    --proc /proc --dev /dev --tmpfs /tmp \
    --bind /tmp/dn-<uuid> /work --chdir /work \
    --setenv HOME /work --setenv PATH /opt/blood/bin:/usr/bin:/bin \
    /bin/sh -c 'prlimit --as=$((2*1024*1024*1024)) --cpu=10 --nofile=256 --fsize=1048576 \
                -- timeout 10 blood build nb.main --offline -o /work/app'
```

Execute phase:

```bash
systemd-run --user --scope --quiet \
  -p MemoryMax=256M -p MemorySwapMax=0 -p TasksMax=16 -p CPUQuota=100% -p RuntimeMaxSec=10 \
  /usr/bin/bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL \
    --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin \
    --proc /proc --dev /dev --tmpfs /tmp \
    --bind /tmp/dn-<uuid> /work --chdir /work \
    /bin/sh -c 'prlimit --as=$((256*1024*1024)) --cpu=5 --nofile=64 --fsize=262144 \
                -- timeout 5 /work/app'
```

> **Note:** no `--ro-bind` of `~/.blood` in the execute phase — the compiled binary is statically self-sufficient (verified: the ELF ran with the toolchain completely absent from the sandbox).

### 3.4 Limit table

| Layer | Control | Compile | Execute | Rationale |
|---|---|---|---|---|
| cgroup | `MemoryMax` | 2 G | **256 M** | Compiler needs ~169 MB + headroom |
| cgroup | `MemorySwapMax` | 0 | 0 | Prevent swap-thrash DoS |
| cgroup | `TasksMax` | 64 | **16** | Fork-bomb ceiling (survives nested forks) |
| cgroup | `CPUQuota` | 200 % | 100 % | One core for user code |
| cgroup | `RuntimeMaxSec` | 20 s | 10 s | cgroup-level backstop if `timeout` is defeated |
| rlimit | `RLIMIT_AS` | 2 G | **256 M** | Address-space cap |
| rlimit | `RLIMIT_CPU` | 10 s | **5 s** | CPU-time cap (SIGXCPU) |
| rlimit | `RLIMIT_NOFILE` | 256 | **64** | FD exhaustion |
| rlimit | `RLIMIT_FSIZE` | 1 M | **256 K** | Disk-fill via writes |
| rlimit | `RLIMIT_NPROC` | — | — | **DO NOT SET** (UID-global, §2.3) |
| wall | `timeout` | 10 s | 5 s | SIGTERM → SIGKILL |
| ns | `bwrap --unshare-all` | ✓ | ✓ | net + pid + ipc + uts + cgroup + user |
| ns | `--cap-drop ALL` | ✓ | ✓ | No capabilities |
| fs | `--bind <workdir>` only | ✓ | ✓ | Single writable path |
| io | bounded pipe, 256 KB | 256 KB | 256 KB | SIGPIPE kills runaway writers |

**Output capping — verified working:**
```
yes | head -c 256 | wc -c   → 256
```
Closing the read end delivers `SIGPIPE` to the writer, so an infinite-print program dies rather than filling memory. Implement this in the Node server by reading at most `MAX_OUTPUT` bytes then `child.stdout.destroy()`.

### 3.5 Node/Deno implementation sketch

```js
// server/executor.js  (sketch — Wave 3 will implement)
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAX_SOURCE = 64 * 1024;
const MAX_OUTPUT = 256 * 1024;

// Global concurrency semaphore — protects the host, independent of per-IP limits.
let active = 0;
const MAX_CONCURRENT = 4;
const waiters = [];
async function acquire() {
  if (active < MAX_CONCURRENT) { active++; return; }
  await new Promise((r) => waiters.push(r));
  active++;
}
function release() {
  active--;
  const next = waiters.shift();
  if (next) next();
}

function run(cmd, args, { timeoutMs, maxBytes = MAX_OUTPUT }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "", truncated = false, size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);

    const collect = (chunk, sink) => {
      size += chunk.length;
      if (size > maxBytes) {
        truncated = true;
        child.stdout.destroy();   // SIGPIPE to the writer
        child.stderr.destroy();
        return sink;
      }
      return sink + chunk.toString("utf8");
    };
    child.stdout.on("data", (c) => { out = collect(c, out); });
    child.stderr.on("data", (c) => { err = collect(c, err); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, out, err, truncated });
    });
  });
}

export async function execute(source) {
  if (Buffer.byteLength(source) > MAX_SOURCE) {
    return { ok: false, error: "source_too_large" };
  }
  await acquire();
  const workdir = await mkdtemp(join(tmpdir(), "dn-"));
  try {
    // Lay out a Blood package: package.blood + one source file.
    // NOTE: any layout works (root or src/). The failure mode is DUPLICATE
    // definitions — so write exactly one source file and never leave a stale one.
    await writeFile(join(workdir, "package.blood"),
      'Package {\n    name: "nb"\n    version: "0.1.0"\n    entry: "nb.main"\n}\n');
    await writeFile(join(workdir, "src/nb.blood"), source);   // caller stitches cells

    const bwrap = (extra) => [
      "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
      "--ro-bind", "/usr", "/usr",
      "--ro-bind", "/lib", "/lib",
      "--ro-bind", "/lib64", "/lib64",
      "--ro-bind", "/bin", "/bin",
      ...extra,
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
      "--bind", workdir, "/work", "--chdir", "/work",
      "--setenv", "HOME", "/work",
      "--setenv", "PATH", "/opt/blood/bin:/usr/bin:/bin",
    ];

    // PHASE A — compile (toolchain mounted read-only)
    const compile = await run("systemd-run", [
      "--user", "--scope", "--quiet",
      "-p", "MemoryMax=2G", "-p", "MemorySwapMax=0",
      "-p", "TasksMax=64", "-p", "CPUQuota=200%", "-p", "RuntimeMaxSec=20",
      "/usr/bin/bwrap", ...bwrap(["--ro-bind", "/home/dsnoble/.blood", "/opt/blood"]),
      "/bin/sh", "-c",
      "prlimit --as=2147483648 --cpu=10 --nofile=256 --fsize=1048576 -- " +
      "timeout 10 blood build nb.main --offline -o /work/app",
    ], { timeoutMs: 25000 });

    if (compile.code !== 0) {
      return { ok: false, phase: "compile", diagnostics: compile.err || compile.out };
    }

    // PHASE B — execute (toolchain absent; tight limits)
    const exec = await run("systemd-run", [
      "--user", "--scope", "--quiet",
      "-p", "MemoryMax=256M", "-p", "MemorySwapMax=0",
      "-p", "TasksMax=16", "-p", "CPUQuota=100%", "-p", "RuntimeMaxSec=10",
      "/usr/bin/bwrap", ...bwrap([]),
      "/bin/sh", "-c",
      "prlimit --as=268435456 --cpu=5 --nofile=64 --fsize=262144 -- timeout 5 /work/app",
    ], { timeoutMs: 12000 });

    return {
      ok: exec.code === 0,
      phase: "run",
      stdout: exec.out,
      stderr: exec.err,
      truncated: exec.truncated,
      exitCode: exec.code,
      signal: exec.signal,
    };
  } finally {
    await rm(workdir, { recursive: true, force: true });
    release();
  }
}
```

### 3.6 Rate limiting

Two independent layers — one is not enough:

| Layer | Scope | Suggested |
|---|---|---|
| **Global concurrency semaphore** | whole host | **4** concurrent executions |
| **Per-IP token bucket** | one client | 10 executions / min, burst 5 |
| **Per-IP daily quota** | one client | 500 / day |
| **Source size** | one request | 64 KiB |
| **Cell count** | one notebook | 64 |

Key the IP limiter on `CF-Connecting-IP` (Cloudflare Tunnel sets it), **not** `X-Forwarded-For`, which is client-controlled. Since ingress is Cloudflare Tunnel only (`deepseek-dsnoble-infra` §1.1), also verify `CF-Ray` presence to reject direct loopback-scanning requests.

**Use an in-memory `Map` with periodic sweep** — a single user unit does not need Redis. Reset on restart is acceptable.

### 3.7 XSS / output sanitization

Blood output is arbitrary bytes from a hostile program. Treat **every** byte as untrusted.

| Output MIME | Risk | Mitigation |
|---|---|---|
| `text/plain` | Low | Render via `textContent`, never `innerHTML`. |
| `text/stderr` | Low | Same; style distinctly (red). |
| `application/vnd.deathnotes.diagnostic+json` | Low | Parse JSON; render fields as text. |
| `text/markdown` | **High** — raw HTML passthrough | Use a **strict** renderer (e.g. `marked` with `sanitize`, or `markdown-it` with `html: false`). **Never enable raw HTML.** Disallow `javascript:` / `data:` URLs. |
| `text/html` | **Critical** | **Do not render in the parent document.** Put in `<iframe sandbox="allow-scripts" srcdoc="…">` with **no** `allow-same-origin`. Alternatively sanitize with DOMPurify server-side *and* client-side. |
| `image/svg+xml` | **Critical** — SVG carries `<script>`, `<foreignObject>`, event handlers | **Render as `<img src="data:image/svg+xml;base64,…">`**, which neuters scripts. If inlining is required, DOMPurify with `USE_PROFILES: { svg: true }` and strip `<script>`, `on*`, `xlink:href`. |
| `image/png` / `jpeg` / `webp` | Low | `data:` URL in `<img>`. Validate magic bytes; cap at 2 MB. |
| `audio/wav` | Low | `data:` URL in `<audio>`. Cap at 2 MB. |
| `application/vnd.deathnotes.table+json` | Low | Parse and build DOM nodes; **never** string-concatenate HTML. |
| `application/vnd.deathnotes.chart+json` | Low | Feed to a charting lib as data; no code eval. |

**Content-Security-Policy** on the notebook page — the single highest-value control:

```
Content-Security-Policy:
  default-src 'self';
  script-src 'self';
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:;
  media-src 'self' data:;
  frame-src 'self';
  connect-src 'self';
  object-src 'none';
  base-uri 'none';
  form-action 'none';
  frame-ancestors 'none'
```

Plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.

**Server-side download hardening** — if you ever serve `application/octet-stream`, force `Content-Disposition: attachment`.

### 3.8 Residual risks — state them honestly in the README

| Risk | Status |
|---|---|
| Kernel LPE from a hostile binary | **Not mitigated.** `bwrap` is namespace isolation, not a VM. A kernel exploit escapes it. Accept for a public demo; note it. |
| Spectre/Meltdown-class side channels | **Not mitigated.** No gVisor/firecracker available (`runsc` missing). |
| `/proc` disclosure | PID namespace hides other processes (5 vs 326 verified). `--proc /proc` is required for the toolchain. |
| Docker group membership | `dsnoble` is in `docker`. **Any process that escapes the sandbox inherits docker group → root-equivalent.** This is the highest-severity residual risk. Consider running the executor as a **separate dedicated user** without `docker`/`wheel`. |
| `wheel` group | Same concern. |

> **Strong recommendation for Wave 3:** create a dedicated `deathnotes-exec` system user (no `docker`, no `wheel`, no home), and run the execute phase as that user. This converts the highest-severity residual risk into a low one. It requires one `sudo` step at install time — a human action, consistent with `deepseek-dsnoble-infra`'s finding that `sudo -n` needs a password.

---

## 4. WASM path — an alternative worth keeping in the back pocket

Verified on this host:

```
blood build app.main --target wasm32-wasip1 -o app.wasm
→ ok: built app.main -> app.wasm
→ 7.9 KB, "WebAssembly (wasm) binary version 0x1 (MVP module)"
```

Runs in **Node 26** (`node:wasi`, `wasi.start(inst)`) and **Deno**, both printing `wasm hello` and exiting 0.

**Why it matters:** if the server-side native sandbox ever proves too risky, WASM execution in the **browser** removes the server from the trust boundary entirely — this is exactly what `tijnjh/bloodwork` does.

**Why it is not the primary path:**

| Constraint | Detail |
|---|---|
| `std.sys.Stdio` only | WASI exposes Stdio alone. No filesystem, no clock, no args. |
| Single-threaded | `Tasks.width() == 1`; `PoolTasks` runs inline; `race` does not build. |
| `dbg()` prints nothing | Confirmed by `bloodwork`'s own README. |
| `provide { std.sys.Host }` swallows output | Confirmed by `bloodwork`. |
| Clock frozen at 0 | No `std.time` in WASI. |
| Compile still needs a server | Unless you ship the whole compiler (~50 MB, as `blood-repl` does). |

**Verdict:** the native `bwrap` path is more capable and is verified safe enough. Keep WASM as the documented fallback and as a possible "run in your browser, nothing leaves the page" premium mode — that is a genuinely strong privacy story.

---

## 5. Blood 0.0.26 language quirks (all compile-verified)

These bit multiple peers. Recorded here because the kernel, the examples, and the docs all depend on them.

### 5.1 `str` has no `+` operator

```blood
"a" + "b"        // invalid_operator: found str; str has no +
s.clone() + "x"  // also fails
```

Compiler hint: *interpolate `"${a}${b}"`, or append to an owned copy: `let s = a.clone(); s.push(b)`*.

### 5.2 `.to_string()` does not exist

`42.to_string()` → `dot_call: no method .to_string on u64`.

### 5.3 Number → text: interpolation or `std.text.show`

```blood
std.sys.Stdio.write_out("twice(21) = ${twice(21)}\n")?;   // verified
std.sys.Stdio.write_out("show=${std.text.show(u)}\n")?;    // verified
```

`.to_str()?` exists only on `std.bytes.Bytes`, `Vec<u8>`, `[u8]`, `OsPath`, `CStr` — **not** on numerics.

### 5.4 `write_out` accepts `str` directly

```blood
std.sys.Stdio.write_out("hello\n")?;                      // verified
std.sys.Stdio.write_out(std.bytes.of_str("hello\n"))?;    // also works
```

Both `main` forms are valid — pick one and standardize:

```blood
// form 1
fn main() needs { std.sys.Stdio } fails { std.sys.IoError } { … }

// form 2
fn main() fails { std.sys.IoError } { provide { std.sys.Host } { … } }
```

### 5.5 No format specifiers; f64 prints 17 digits

```blood
"${x:.2}"                      // syntax_error: expected one expression in interpolation hole
std.f64.format_fixed(x, 2)     // unbound_name
std.f64.round_to(x, 2)         // unbound_name
```

Observed: `x=3.14159265` → `y=0.3333333333333333`, `pi=3.141592653589793`.

**Workaround (verified `314159.26535` → `314159.27`):**

```blood
let scaled = (x * 100.0).round() / 100.0;
std.sys.Stdio.write_out("price=$${scaled}\n")?;
```

`std.f64.round`, `std.f64.sqrt`, `std.f64.PI` all exist.

> **Consequence for the house-price regression example:** predictions will otherwise render as `347812.4738291834`. **The example must round explicitly** or the notebook output looks broken on camera.

### 5.6 Multi-cell stitching works (verified end-to-end)

```
namespace nb
// @dnb-cell:c1
pub fn greet(name: str) -> str { "hello, $name\n" }
// @dnb-cell:c2
pub fn twice(n: u64) -> u64 { n * 2 }
// @dnb-cell:c3
pub fn main() needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out(greet("world"))?;
    std.sys.Stdio.write_out("twice(21) = ${twice(21)}\n")?;
}
```

Output: `hello, world` / `twice(21) = 42`. **Functions and types from earlier cells are visible to later ones.** Order is file order; a cell may not reference a later cell.

### 5.7 Package layout — all three forms work

> **Correction to an earlier draft of this report.** I initially wrote that sources *must* live under `src/`. That was wrong — it was a misdiagnosis of a **duplicate definition** error. Verified explicitly:

| Layout | `package.blood` has `entry`? | `blood build nb.main` |
|---|---|---|
| root `nb.blood` | no | ✅ works |
| `src/nb.blood` | no | ✅ works |
| `src/nb.blood` | yes (`entry: "nb.main"`) | ✅ works |

**The real failure mode is duplicate definitions.** Defining `main` in *both* `app.blood` and `src/app.blood` yields a duplicate-definition rejection, not a layout error. That is what I originally hit.

**Recommendation for the kernel: use `src/*.blood` + an explicit `entry` field**, matching `blood new`'s canonical shape:

```blood
Package {
    name: "nb"
    version: "0.1.0"
    entry: "nb.main"
}
```

`blood new` (non-`--lib`) actually places `main.blood` at the package **root** with `entry: "hello.main"` — that is the official template. Either works; pick one and be consistent. `blood new --lib` produces a root `lib.blood` with no `entry`.

**Kernel rule:** write **exactly one** source file per execution. Never leave a stale `.blood` beside a freshly written one.

### 5.8 Diagnostics are rendered strings, not structured JSON

```json
{"ok":false,"stage":"load","diagnostics":[
  "[load] rejected unbound_name: undefined_name_here (src/broken.blood) at src/broken.blood:4:13\n --> src/broken.blood:4:13\n  |\n4 |     let x = undefined_name_here;"
]}
```

Parse with:

```
at\s+(?<file>[^\s:]+):(?<line>\d+):(?<col>\d+)
```

Take the **first** match per string. `<code>` is the token after `rejected ` (`unbound_name`, `syntax_error`, `dot_call`, `invalid_operator`, …) — use it as the stable diagnostic code.

**Line numbers are file-global.** The kernel must keep `cellLineRanges: [{cellId, startLine, endLine}]` and translate `cellLine = fileLine - startLine + 1`. Injecting `// @dnb-cell:<id>` markers (as above) gives a recovery path if the map drifts.

Bare files outside a package fail with:

```json
{"ok":false,"error":"no_project","message":"no Blood workspace or package found in …"}
```

### 5.9 Compiler resource facts

| Metric | Value |
|---|---|
| Peak RSS (trivial check) | **169 MB** (`peak_rss_bytes:168873984`) |
| Warm `blood build` | 0.29 s |
| Cold first build | ~7 s |
| Binary size | 125 KB ELF |
| `bwrap` spawn | 7.9 ms |

`blood build --offline` exists — **use it** so a hostile notebook cannot trigger a package fetch.

---

## 6. Open-source repository layout & licensing

### 6.1 License: MIT

Blood is MIT; the grammars are MIT; the adjacent projects (`bloodwork`, `blood-repl`) are MIT. **MIT for Death Notes** keeps everything compatible and matches ecosystem convention. Add `THIRD-PARTY-NOTICES.md` for the vendored TextMate/Monarch grammars.

### 6.2 Recommended layout

```
death-notes/
├── LICENSE                          # MIT
├── README.md                        # badges, quickstart, architecture diagram, prior-art credit
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── SECURITY.md                      # ← essential: this project executes untrusted code
├── THIRD-PARTY-NOTICES.md
├── CHANGELOG.md
├── .github/
│   ├── workflows/ci.yml             # check, lint, test, build
│   └── ISSUE_TEMPLATE/
├── docs/
│   ├── notebook-format.md           # .dnb.json schema, schemaVersion 1
│   ├── architecture.md              # the §3.1 diagram, expanded
│   ├── security-model.md            # threat model + residual risks from §3.8
│   └── self-hosting.md              # Docker + systemd + CLI deployment
├── packages/
│   ├── kernel/                      # Node/Deno executor (this report's §3)
│   │   ├── package.json
│   │   ├── src/executor.js
│   │   ├── src/sandbox.js
│   │   ├── src/ratelimit.js
│   │   ├── src/diagnostics.js       # §5.8 parser
│   │   └── test/
│   ├── web/                         # frontend
│   │   ├── package.json
│   │   ├── src/components/Cell.tsx
│   │   ├── src/editor/              # CodeMirror 6 / Monaco + blood grammar
│   │   ├── src/render/              # MIME renderers + sanitizers
│   │   └── src/notebook/            # .dnb.json load/save
│   └── shared/                      # types shared by kernel + web
│       └── src/schema.ts            # .dnb.json types
├── examples/
│   ├── hello.dnb.json
│   ├── linear-regression-housing.dnb.json   # ← the flagship example
│   ├── ownership.dnb.json
│   └── json-derive.dnb.json
├── deploy/
│   ├── Dockerfile                   # multi-stage; non-root; tini
│   ├── docker-compose.yml
│   ├── deathnotes.service           # systemd user unit (blood-paglit hardened shape)
│   └── deathnotes.env.example
└── cli/
    └── src/main.rs                  # or bin/deathnotes.mjs — run/serve/export
```

### 6.3 README skeleton

```markdown
# Death Notes

[![CI](…)](…) [![License: MIT](…)](LICENSE) [![Blood](…)](https://blood-lang.org)

Jupyter-style notebooks for [Blood](https://blood-lang.org) — in your browser.

> ⚠️ Blood is early pre-alpha. Crypto and TLS are unaudited. Do not use them in production.

## Quickstart
npx deathnotes serve examples/hello.dnb.json
# or: docker run -p 8819:8819 ghcr.io/<owner>/death-notes

## Architecture
<diagram: browser → kernel → systemd scope → bwrap → prlimit → blood>

## Notebook format
`.dnb.json`, `schemaVersion: 1`. See docs/notebook-format.md.

## Security
Untrusted code runs in a bwrap sandbox with network isolation, read-only toolchain,
per-execution tmpdirs, and hard resource limits. See docs/security-model.md.
**Do not run the public executor without reading it.**

## Prior art
Inspired by and indebted to: blood.tools/playground, tijnjh/bloodwork,
sigmaSd/blood-repl, JTCorrin/bloodnote, Jupyter, Observable, and Marimo.
Blood's grammars are MIT, by Anomaly.

## License
MIT
```

### 6.4 `SECURITY.md` is non-optional

This project's entire premise is executing hostile code. `SECURITY.md` must contain:

- A `security@…` contact and disclosure timeline.
- The threat model from §3.
- **An explicit residual-risk list** (§3.8) — especially kernel LPE and the `docker`-group caveat.
- A "do not deploy publicly without…" checklist.

### 6.5 `.dnb.json` — document a JSON Schema

Ship `schema/dnb.schema.json` (draft 2020-12) so editors validate notebooks. Minimum shape consistent with `grok-notebook-ux`'s findings:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Death Notes notebook",
  "type": "object",
  "required": ["schemaVersion", "cells"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "title": { "type": "string" },
    "cells": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "kind", "source"],
        "properties": {
          "id": { "type": "string" },
          "kind": { "enum": ["code", "markdown"] },
          "source": { "type": "string" },
          "outputs": { "type": "array" }
        }
      }
    }
  }
}
```

### 6.6 Deployment targets to support

| Target | Notes |
|---|---|
| **`npx` / global CLI** | `deathnotes serve`, `deathnotes export`, `deathnotes check` |
| **Docker** | Multi-stage, **non-root user**, `tini` as PID 1. Document that the container needs `--security-opt seccomp=unconfined` **or** a privileged helper for `bwrap` to create user namespaces. **Test this — it is the most likely deployment failure.** |
| **systemd user unit** | Mirror `blood-paglit.service`'s hardened shape. **Remember §2.4: those directives work in a unit file, not in `--scope`.** |
| **Bare metal** | Document the `bwrap` + `prlimit` + `systemd-run` requirement and the `unprivileged_userns_clone` prerequisite. |

> **Docker caveat worth flagging now:** inside a container, `bwrap --unshare-all` needs `CLONE_NEWUSER`, which the default Docker seccomp profile blocks. Either run the container with `--cap-add SYS_ADMIN` (weakens the outer boundary) or run the executor on the host and only containerise the web tier. **Recommend: containerise the web tier; run the executor on the host as a dedicated user.** This also aligns with `deepseek-dsnoble-infra`'s finding that no app on this host is containerised.

---

## 7. Actionable recommendations

### For `grok-blood-arch`
1. **Two-phase execution** (compile with 2 G, execute with 256 M). Do not combine.
2. **Never set `RLIMIT_NPROC`.** Use `bwrap --unshare-pid` + cgroup `TasksMax`.
3. **`systemd-run --scope` = cgroup only.** It rejects `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem`, etc.
4. **Bind the toolchain to `/opt/blood`**, never to `~/.blood`, to avoid a tmpfs over the operator's home.
5. **`--offline`** on every `blood build`.
6. **Warm `--db` cache** — cold compile is ~7 s vs 0.29 s warm.
7. Keep WASM (`wasm32-wasip1`) as the documented fallback.

### For `grok-notebook-ux`
1. Diagnostics are **rendered strings** — regex `at\s+(?<file>[^\s:]+):(?<line>\d+):(?<col>\d+)`.
2. **Map file-global lines to cell-local** via `cellLineRanges`.
3. Use `// @dnb-cell:<id>` markers for recovery.
4. **Render `text/html` only inside `<iframe sandbox>`**; SVG only as `<img src="data:…">`.
5. Ship a strict CSP (§3.7) — highest-value single control.

### For `grok-blood-examples`
1. **No `str + str`** — interpolation only.
2. **No `.to_string()`** — use `${expr}` or `std.text.show`.
3. **Round f64 explicitly** — otherwise the regression prints `347812.4738291834`.
4. `write_out` takes `str` directly.
5. Package layout: root or `src/` both work; the real failure is **duplicate definitions** (§5.7).

### For `deepseek-dsnoble-infra`
1. Port **8819** (your pick) is compatible with everything here.
2. Executor needs **no inbound network** — bind loopback only.
3. Recommend a **dedicated `deathnotes-exec` user** (no `docker`, no `wheel`) for the execute phase.
4. `bwrap` inside Docker needs `CLONE_NEWUSER` — **containerise the web tier, not the executor**.

### For `grok-bloodlang-design` / `grok-blood-videos`
1. Use **`blood-lang.org`** (hyphenated) in every link, badge, and lower-third.
2. Credit prior art in the README — it is MIT and the ecosystem is small and collegial.

---

## 8. Verification log

Every claim above was executed on this host. Reproduce with:

```bash
# capability audit
for b in bwrap firejail unshare prlimit timeout docker podman nsjail runsc; do
  printf "%-12s " "$b"; command -v "$b" || echo MISSING; done

# network isolation
bwrap --unshare-all --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --ro-bind /bin /bin --proc /proc --dev /dev --tmpfs /tmp --chdir /tmp \
  sh -c 'timeout 3 sh -c "exec 3<>/dev/tcp/1.1.1.1/443" 2>/dev/null && echo NET-OK || echo net-blocked'

# rlimits
bwrap --unshare-all --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --ro-bind /bin /bin --proc /proc --dev /dev --tmpfs /tmp --chdir /tmp \
  sh -c 'prlimit --as=$((256*1024*1024)) --cpu=2 -- python3 -c "bytearray(512*1024*1024)"'

# cgroup
systemd-run --user --scope --quiet -p MemoryMax=256M -p TasksMax=16 -p CPUQuota=50% /bin/true

# wasm
blood build app.main --target wasm32-wasip1 -o app.wasm
node -e 'const{WASI}=require("node:wasi");/* wasi.start(inst) */'
```

| Test | Result |
|---|---|
| bwrap spawn × 100 | 0.794 s total (7.9 ms each) |
| `blood run` in bwrap | `EXIT=0`, output correct |
| `blood build --offline` warm | 0.29 s, 125 KB ELF |
| sandboxed exec of ELF | 0.010 s |
| `RLIMIT_AS` 256 M + 512 M alloc | `MemoryError` |
| `RLIMIT_CPU` 2 s + 30 s loop | killed at 2.055 s |
| cgroup `MemoryMax` 256 M + 400 M alloc | SIGKILL, exit **137** |
| cgroup `TasksMax=16` fork loop | `fork: Resource temporarily unavailable` |
| `--unshare-pid` `/proc` count | 5 (host: 326) |
| `--cap-drop ALL` | `CapEff: 0000…` |
| host write leak check | no `PWNED` files on host |
| wasm build + Node WASI run | `wasm hello`, exit 0 |
| multi-cell stitch | `hello, world` / `twice(21) = 42` |
| `--scope` property matrix | 5 accepted, 8 rejected (§2.4) |

**Temporary artifacts:** `/tmp/death-notes-probe-deepseek-ecosystem-prior-art/` — removed after testing. No file outside `/tmp` and this report was created or modified.

---

## 9. Sources

**Blood ecosystem**
- `https://blood-lang.org` — official site (hyphenated)
- `https://blood-lang.org/llms.txt`, `/changelog`
- `https://github.com/anomalyco/blood` — MIT, default branch `dev`
- `https://github.com/anomalyco/blood/blob/dev/compiler/README.md`
- `https://github.com/anomalyco/blood/blob/HEAD/editors/README.md`
- `https://github.com/anomalyco/blood-textmate`
- `https://github.com/anomalyco/tree-sitter-blood`

**Prior art**
- `https://blood.tools/playground?example=hello`
- `https://github.com/tijnjh/bloodwork` / `https://bloodwork.tijn.dev`
- `https://github.com/sigmaSd/blood-repl`
- `https://github.com/JTCorrin/bloodnote`
- `https://github.com/Sayyedhash888/Bloody-Jupyter`
- `https://github.com/aewing/monaco-blood`
- `https://github.com/grisetio/blood-nix`
- `transfuse` on PyPI (`%%blood` IPython magic)

**Local**
- `blood 0.0.26 (#9278c48e)`, `/home/dsnoble/.blood/bin/blood`
- `blood guide overview`, `blood guide std`, `blood guide ffi`, `blood guide list`
- `~/.config/systemd/user/blood-paglit.service` (house hardening precedent)

**Web budget used:** 3 searches of 10 allowed.
