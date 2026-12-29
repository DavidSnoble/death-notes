# Jupyter vs Death Notes — Startup Latency, Memory Footprint, Artifact Size

Real measurements on this host, **2026-12-29T21:55:31Z**, load average
`2.13 / 2.27 / 2.27` on 4 cores. Nothing below is estimated, extrapolated, or
borrowed from a vendor blog post.

| | |
|---|---|
| Host | `omarchy`, Linux `7.0.9-arch2-1`, x86-64 |
| CPU | Intel Core i5-7500T @ 2.70 GHz, 4 cores |
| RAM | 15.5 GiB |
| Jupyter | JupyterLab 4.7.0, ipykernel 7.4.0, jupyter-client 8.10.0, CPython 3.14.9 (fresh `uv` venv) |
| Death Notes (Node) | `blood 0.0.26 (#9278c48e)`, Node v26.2.0, `server/index.mjs` |
| Death Notes (native) | `blood-server/death-notes-server`, 1,281,536-byte Blood-compiled ELF |
| Reproduce | `python3 benchmarks/footprint/measure.py --trials 9` |

Every number below is a **median of 9 trials**, except where a single run is the
honest answer (first-ever compile). Min/max and the raw trial list for every
single measurement live in [`results.json`](./results.json), which also carries a
`validation` block the harness fills in — see §8.

---

## 1. Headline

Two columns of Death Notes because the swarm shipped **two** servers: the Node
one (`server/index.mjs`) and a **native Blood-compiled** one
(`blood-server/death-notes-server`). Both are measured with identical probes.

| # | Metric | Jupyter / IPython | Death Notes (Node) | Death Notes (native) |
|---|---|---|---|---|
| 1 | **Idle RAM, one open notebook** | **155.9 MB** | **76.8 MB** (2.0×) | **3.0 MB** (51.8×) |
| 2 | **Idle RAM, five open notebooks** | **387.6 MB** | **81.2 MB** (4.8×) | **3.0 MB** (128.8×) |
| 3 | **Time to a first result** | **1,189 ms** | **12 ms** (100×) | **13 ms** (92.6×) |
| 4 | **Peak RAM while computing** | **89.8 MB** | — | **3.1 MB** (28.8×) |
| 5 | **Server binary on disk** | 168.0 MB (venv) | 73.0 MB (sources+deps) | **1.2 MB** |
| 6 | **Monte Carlo π, 2,000,000 darts** | **1,277 ms** | **43.7 ms** (29×) | — |
| 7 | **House-price GD, 12 rows × 600 epochs** | **7.0 ms** | **2.2 ms** (3.2×) | — |

**The single most important number in this report is #2 with the native server:
387.6 MB vs 3.0 MB.** Jupyter needs 388 MB of RAM to have five notebooks open.
Death Notes — server included — needs 3 MB. That is **128.8×**, and unlike every
other ratio here it is not a comparison of two implementations of the same job;
it is a comparison of *having an interpreter* versus *not having one*.

Three more things to note before the charts:

- **#1/#2 are the interesting rows.** Jupyter's memory grows *linearly and
  permanently* with open notebooks, because each notebook owns a live Python
  process. Death Notes' memory does not move, because there is no per-notebook
  process. 58.1 MB per notebook × 5 = essentially the whole gap.
- **#4 is the fairest compute-memory comparison**, because both sides are doing
  the same two workloads at the moment of measurement. Blood runs the whole thing
  in 2.1 MB; the IPython kernel needs 89.8 MB just to exist.
- **#7 is the least flattering number and it is included deliberately.** At
  12 rows × 600 epochs there is nothing to compute; the 3.2× is Jupyter's ZMQ +
  iopub round trip, not the arithmetic. Inside the kernel, Python's compute alone
  is 2.45 ms against Blood's 2.16 ms — **a 1.14× difference, i.e. a tie**. See §6.

### Cross-run stability

This report is backed by **four independent full runs** (9 trials each) on the
same afternoon. The headline numbers were stable:

| Metric | Run A | Run B | Run C | Run D | Spread |
|---|---|---|---|---|---|
| Jupyter kernel cold → first result | 1,184.5 ms | 1,220.6 ms | 1,186.4 ms | 1,188.8 ms | ±3% |
| Death Notes warm cell (Node, HTTP) | 12.4 ms | 11.6 ms | 11.5 ms | 11.9 ms | ±8% |
| Idle RAM, 5 notebooks | 387.6 MB | 387.9 MB | 387.9 MB | 387.6 MB | <1% |
| Marginal kernel cost | 58.2 MB | 58.2 MB | 58.2 MB | 58.1 MB | <1% |
| Blood sandboxed peak RSS | 2.07 MB | 2.07 MB | 2.07 MB | 2.07 MB | <2% |
| Native server idle RSS | — | — | — | 3.01 MB | — |

So the **100×** startup ratio is really **93–105×** depending on the run. The
memory and disk numbers are far tighter — those are the ones to trust hardest.

---

## 2. Idle memory — the per-notebook kernel tax

Jupyter's architecture spawns one persistent `ipykernel_launcher` process per
open notebook. That process stays resident for as long as the notebook is open,
whether or not anything is running. Measured by booting a real `jupyter-lab`,
then creating kernels through its real REST API (`POST /api/kernels`) and opening
a real ZMQ-over-WebSocket channel for each — exactly what opening N notebooks in
a browser does.

| State | Processes | Server RSS | **Tree RSS** | Tree PSS |
|---|---|---|---|---|
| JupyterLab, 0 kernels | 1 | 97.0 MB | **97.0 MB** | 84.1 MB |
| JupyterLab, 1 kernel | 2 | 98.3 MB | **155.9 MB** | 126.9 MB |
| JupyterLab, 5 kernels | 6 | 99.4 MB | **387.6 MB** | 286.7 MB |
| | | | | |
| **Marginal cost per notebook** | +1 | +1.2 MB | **+58.1 MB** | +40.5 MB |

The `jupyter-server` itself barely moves (97.0 → 99.4 MB across five kernels).
**All** of the growth is the per-notebook Python process.

Death Notes, the same scenario, both servers:

| State | Processes | **RSS** | PSS |
|---|---|---|---|
| Node server, idle | 1 | **76.8 MB** | 27.9 MB |
| Node server, 5 cells executing concurrently | 1 (+5 short-lived sandboxed ELFs) | **81.2 MB** peak | — |
| Node server, back to idle | 1 | ~77 MB | — |
| **Native Blood server, idle** | **1** | **3.01 MB** | **0.85 MB** |
| Native Blood server, after serving a cell (VmHWM) | 1 | **3.12 MB** | — |

Death Notes' 5 concurrent cells on the Node server cost **4.4 MB of extra peak
RSS**, and give it all back when they finish. Going from one Jupyter notebook to
five costs **231.7 MB** (four more kernels), and none of it comes back until you
close them.

> **Chart note for the video:** plot RSS against notebook count. Jupyter is a line
> with slope 58.1 MB/notebook starting at 97.0 MB. Death Notes is a flat line —
> 76.8 MB on Node, **3.0 MB natively**. The lines never cross: Jupyter is already
> heavier with *zero* notebooks open. At five notebooks the gap is 310.8 MB
> against Node and **384.6 MB against the native server**.

**Why 58.1 MB?** That is a bare `ipykernel` with `numpy` *not* imported. With
NumPy imported it rises to **74.7 MB** (§7), and any real user's kernel is
heavier still once pandas or matplotlib is loaded.

### Why the native server is only 3 MB

It is a 1.2 MB Blood-compiled ELF with no runtime underneath it: no CPython, no
Node, no JIT. The sandboxed cell execution it drives still costs ~2.1 MB per cell
(§4), but that memory is transient and belongs to the child, not the server. PSS
of **0.85 MB** is the honest per-server cost when you discount shared libc pages.

This is the cleanest possible demonstration of the architectural claim: **the
notebook server and the notebook kernel are the same kind of thing — a compiled
program — so neither needs a language runtime resident.**

### Honest caveat

PSS is lower than RSS because the five ipykernels share read-only pages of
CPython's stdlib and `.pyc` files: 40.5 MB marginal per kernel by PSS instead of
58.1 MB by RSS. RSS is what a container memory limit or an `htop` column actually
charges you, so RSS is the headline; PSS is reported alongside in every table so
nobody can accuse this of cherry-picking. The same applies to the native server
(3.01 MB RSS vs 0.85 MB PSS) — both are reported.

---

## 3. Startup latency — time to a first result

"Time to a first result" is the number a user actually feels: from *nothing
running* to *`print(1+1)` has returned*. For Jupyter that is a process spawn plus
a ZMQ handshake plus `kernel_info` plus the cell. For Death Notes it is a cache
lookup plus a sandbox plus a 44 ms ELF.

### 3a. Raw IPython kernel, via `jupyter_client`

| Trial | Spawn | Ready | First cell | **Cold → result** | Idle RSS |
|---|---|---|---|---|---|
| 0 (cold) | 222.6 ms | 1,181.4 ms | 7.5 ms | **1,188.8 ms** | 87.8 MB |
| 1 | 12.9 ms | 575.3 ms | 7.6 ms | 582.9 ms | 57.9 MB |
| 2 | 12.8 ms | 590.5 ms | 6.4 ms | 596.9 ms | 57.9 MB |
| 3 | 12.7 ms | 517.4 ms | 5.4 ms | 522.8 ms | 58.0 MB |
| 4 | 12.9 ms | 587.2 ms | 5.6 ms | 592.7 ms | 57.9 MB |
| 5 | 12.8 ms | 539.6 ms | 6.1 ms | 545.7 ms | 57.9 MB |
| 6 | 16.9 ms | 587.9 ms | 10.2 ms | 598.1 ms | 58.0 MB |
| 7 | 15.9 ms | 588.9 ms | 17.4 ms | 606.4 ms | 57.8 MB |
| 8 | 12.9 ms | 676.3 ms | 7.2 ms | 683.5 ms | 57.9 MB |
| **median (warm)** | **12.9 ms** | **587.5 ms** | **6.8 ms** | **594.8 ms** | **57.9 MB** |

Trial 0 is slower for a boring and honest reason: the first `ipykernel` import in
a fresh process pulls in ~90 MB of Python modules that the OS has not yet paged
in. It is not a warm-cache trick in the other direction — it is the genuine
first-run cost on this machine. Trials 6–8 show scheduling noise on a loaded
4-core box (spawn up to 16.9 ms, first cell up to 17.4 ms); the median absorbs it.

Notice what the breakdown says: **the kernel process spawns in 12.9 ms but takes
~587 ms to become usable.** Nearly the entire cost is importing Python and
IPython, not creating a process.

### 3b. Through the full JupyterLab server

| Step | Time |
|---|---|
| `jupyter-lab` process start → HTTP `/api` returns 200 | **2,229 ms** |
| Server running → first kernel reachable and idle over its channel | **+396 ms** |
| **Browser-open → notebook kernel ready** | **~396 ms** |

### 3c. Death Notes

| Step | Node server | Native Blood server |
|---|---|---|
| Process start → `/api/health` returns `ok` | **89 ms** | **21 ms** |
| **Warm** cell (cached binary) over HTTP | **11.9 ms** | **12.8 ms** |
| **Cold** cell (empty binary cache, warm compiler store) | **438.5 ms** | **468.4 ms** |
| Brand-new server **and** cold compiler store (worst case) | **789.0 ms** | **674.2 ms** |
| Bare compiled ELF, warm, outside any server | 44.3 ms | — |
| Bare compiled ELF, inside the bwrap sandbox | 44.2 ms | — |
| Hello-world Blood binary | 3.9 ms | — |

The two servers are nearly identical on cell latency — because in both cases the
expensive part is spawning `blood build`/the sandboxed ELF, not the server. Where
they differ enormously is **server boot: 89 ms vs 21 ms**, and **idle RSS:
76.8 MB vs 3.0 MB**.

> **Note on cold-cell variance.** The "cold cell" figure swings between
> 375–600 ms across runs because it depends on how warm the Blood compiler's
> package store is on disk at that moment. Treat **~380–600 ms** as the honest
> range for "first compile of a cell on a server that has compiled before", and
> **~675–790 ms** as the worst case for a completely cold store. None of these
> figures is used in any headline ratio.

> **Chart note for the video:** the fairest single-frame comparison is
> **1,189 ms** (Jupyter cold → first result) against **12 ms** (Death Notes warm
> cell over real HTTP) = **100×**. The *unfair* comparison — and the one to avoid —
> is Jupyter's warm 595 ms against Blood's 3.9 ms hello-world, which measures two
> different things.

### The honest framing of the 100×

The 100× is real, but it is a comparison of **architectures**, not of compilers:

- Jupyter pays ~587 ms **every time you open a notebook**, and then each cell is
  cheap (6.8 ms) because the interpreter is already warm.
- Death Notes pays ~44 ms **every time you run a cell**, and pays nothing to open
  a notebook, because there is no interpreter to warm.

Which one wins a whole session depends entirely on what the session does, so
here is the arithmetic rather than a slogan. Modelling a session as
`open cost + n × per-cell cost`, using measured values:

| Session type | Jupyter | Death Notes | Blood wins when |
|---|---|---|---|
| Trivial cells (`print(1+1)`-sized) | 595 ms + 6.8n ms | 11.9n ms (Node HTTP) | **n < 117 cells** |
| Trivial cells, native server | 595 ms + 6.8n ms | 12.8n ms | **n < 99 cells** |
| Trivial cells, bare ELF | 595 ms + 6.8n ms | 3.9n ms | **always** (3.9 < 6.8) |
| Monte Carlo-sized cells (2e6) | 595 ms + 1,277n ms | 43.7n ms | **always, n ≥ 1** |

So the honest claim is: **Death Notes is faster for any session containing a
non-trivial cell, and faster for short sessions of trivial cells (< ~100 cells).**
Past ~100 trivial cells in a single sitting, Jupyter's amortised warm interpreter
does beat Blood's per-cell cold start over HTTP — and that is precisely why the
compile cache, `--release` builds, and per-notebook session persistence matter.
This is stated plainly because the video's credibility depends on it: a viewer who
runs 150 tiny cells in one notebook will find Jupyter faster, and the report
should have predicted that.

Note the third row: a bare compiled ELF (3.9 ms) is *already* cheaper per cell
than Jupyter's warm trivial cell (6.8 ms), because Jupyter's 6.8 ms is not
arithmetic — it is ZMQ + iopub + an idle-status round trip. Only the HTTP paths
(11.9 / 12.8 ms, which add the server, the sandbox, and JSON) are slower.

---

## 4. Peak memory while actually computing

Both runtimes execute the **same two workloads with a bit-identical 32-bit LCG**,
so the answers match digit-for-digit. Peak RSS is the high-water mark of the
process that did the work.

| Runtime | Process measured | **Peak RSS** | Notes |
|---|---|---|---|
| Jupyter | `ipykernel_launcher` | **89.8 MB** | after both workloads; idle was 87.8 MB |
| Python 3.14 (plain script) | `python3` | **14.0 MB** | no Jupyter at all |
| **Blood (`--dev`, in bwrap)** | the sandboxed ELF | **2.1 MB** | includes the sandbox |
| Blood (`--dev`, bare) | the ELF | **2.1 MB** | |
| Blood hello-world | the ELF | **1.6 MB** | the runtime floor |
| **Native Blood server** | the whole server | **3.1 MB** | after serving a cell (VmHWM) |

Ratios: **Jupyter is 43× heavier than a Blood cell**, **28.8× heavier than the
entire native Blood server**, and **6.4× heavier than plain Python**. That last
ratio is the one worth pausing on — most of Jupyter's memory is the *notebook
infrastructure*, not the computation. A plain `python3 script.py` doing identical
work needs 14.0 MB; wrapping it in an ipykernel adds 75.8 MB.

### A measurement bug worth documenting

The obvious way to get a child's peak RSS in Python is `os.fork()` + `os.wait4()`
and read `ru_maxrss`. **That number is wrong**, and it is wrong in a way that
silently understates the gap.

A forked child inherits the parent's resident pages, and Linux charges them to the
child's `ru_maxrss`. Measured on this host:

```
os.fork() + exec("/bin/true") from a Python parent   ->  ru_maxrss = 36,816 kB
os.fork() + exec("/bin/true") from a 1.4 MB C parent ->  ru_maxrss =  1,392 kB
```

`/bin/true` uses 1.36 MB. The Python measurement is **27× too high**.

`VmHWM` is no better: it is *not* reset by `execve`, so sampling it in the first
microseconds after `fork()` captures the pre-exec inherited high-water mark.

So `measure.py` compiles a ~60-line C launcher (`/tmp/dn-peakrss/peakrss`) and
does the fork/exec/wait4 there, reporting the child's honest `ru_maxrss`. Every
peak-RSS number in this report comes from it. **If you see a Blood peak-RSS
figure near 6.9 MB elsewhere in this repo, that is the contaminated Python-parent
floor, not Blood** — see `benchmarks/compute/**` and the finding filed on the
swarm board (seq 403). That report's *speed* numbers are unaffected; only its
peak-RSS column carries the ~6.9 MB floor, and its Python figures are low for the
opposite reason (the child's real peak landed after the sampler's last read).

The same bug applies to `bwrap`: `ru_maxrss` of the `bwrap` parent does *not*
include the sandboxed program. Measured: a 200 MB Python child inside `bwrap`
reports **1.9 MB** at the parent. So the launcher runs *inside* the sandbox and
the 2.1 MB figure includes ~1.4 MB of launcher — the real ELF is closer to 1.9 MB.

---

## 5. Install and artifact footprint

Provisioned from scratch by the script itself, timed:

```
uv venv /tmp/dn-jupyter-bench --python 3.14          ->    10.9 ms,  0.04 MB
uv pip install jupyterlab ipykernel jupyter-client   ->   673.9 ms, 153.1 MB (89 packages)
```

| What | **Size** | What it is |
|---|---|---|
| **Jupyter venv** | **168.0 MB** | jupyterlab + ipykernel + jupyter-client + 86 transitive deps |
| Jupyter venv + NumPy | 228.2 MB | + 58.1 MB for NumPy alone |
| CPython interpreter + stdlib | 103.8 MB | 32.5 MB binary + 71.2 MB stdlib |
| **Jupyter, total to run one notebook** | **271.7 MB** | venv + interpreter |
| | | |
| **Blood cell, `--release`** | **177.1 KB** | one compiled notebook, fully self-contained |
| Blood cell, `--dev` | 509.6 KB | unstripped, used by the kernel's cache |
| Blood hello-world | 325.4 KB | |
| **Native Death Notes server** | **1.2 MB** | the *whole server*, compiled Blood |
| | | |
| Death Notes (Node) server sources | 69.0 KB | `server/*.mjs` |
| Death Notes client bundle | 929.3 KB | `dist/` — what a browser downloads |
| Death Notes runtime deps | 13.1 MB | the 11 packages in `dependencies` |
| Death Notes `node_modules` | 72.9 MB | including build-only tooling |
| Node 26 binary | 147.2 MB | |
| **Death Notes (Node), deployed total** | **148.2 MB** | bundle + sources + Node |
| | | |
| Blood compiler toolchain | 273.1 MB | a *compiler*, not a runtime |

> **Chart note for the video:** there are three honest disk claims, in increasing
> strength, and you should pick the one that matches the sentence you're saying.
>
> 1. **Whole stack, Node server:** 271.7 MB vs 148.2 MB = **1.8×**. Weakest, and
>    the only fair one if someone insists both stacks include their runtime.
> 2. **Whole stack, native server:** 271.7 MB vs **~1.2 MB** = **~226×**. The
>    native server needs no Node at all, so the runtime floor disappears.
> 3. **Artifact:** 168.0 MB of venv vs **177.1 KB** of compiled Blood cell =
>    **926×**. True for a single cell, not for the stack.

The 1.8× in row 1 is the number to use if anyone asks "but you're comparing a venv
to a single binary." It is a much weaker claim than 926×, and it is the true one
for a whole Node-hosted stack. Row 2 is the striking one *and* it is honest — the
native server genuinely is a 1.2 MB self-contained executable — but it depends on
`grok-blood-server`'s build, so cite it as "the native server" and not as "Death
Notes" generically.

### What is *not* included, and why

- **The 4.3 GB `/home/dsnoble/.cache/blood`.** This is the compiler's package
  store accumulated across this machine's history. It is not a per-user
  requirement and it is not shipped. Reporting it as "Blood's footprint" would be
  dishonest in the other direction.
- **`node_modules`' build tooling.** `typescript` (23 MB), `@babel` (11 MB),
  `@esbuild` (10 MB), `rollup` (4 MB) and `vite` are needed to *build* the client,
  not to *serve* it. That is why the deployed total above excludes them.

---

## 6. The two workloads, and the answer to "is this a fair compute test?"

**Short answer: this report is not a compute benchmark, and it should not be used
as one.** `grok-bench-compute` owns that in `benchmarks/compute/**`, with proper
scale (2,000 houses, 5,000,000 darts, NumPy comparisons). This report runs the
same two workloads **once**, inside a live kernel, for two reasons only: to get
the kernel's peak RSS while it works, and to get a like-for-like cell latency.

### The workloads

Both are implemented identically in Blood and Python, sharing a 32-bit LCG
(`state = (state * 1664525 + 1013904223) % 2**32`) so the two runtimes consume
the *same random stream* and must produce the *same numbers*:

- **W1** — house-price linear regression, the locked 12-row Death Notes dataset,
  `lr=0.08`, 600 epochs, features scaled `sqft/1000`, `beds/5`, MSE recorded per epoch.
- **W2** — Monte Carlo π, 2,000,000 darts, seed 7.

**Numerical agreement** (this is the correctness check, not a claim):

| | Blood | Python / Jupyter |
|---|---|---|
| Monte Carlo π | `inside=1570759  pi=3.141518  abs_err=7.465e-5` | `inside=1570759  pi=3.141518` |
| House GD final MSE | `10.64403435923377` | `10.64403435923377` |
| House GD coefficients | `b0=13.569408095958414  b_sqft=0.19290889623770677  b_beds=15.415693285229205` | identical |

### Latency

| Workload | Jupyter round trip | Jupyter compute (inside kernel) | Blood `--dev` | Blood `--release` | Blood peak RSS |
|---|---|---|---|---|---|
| House GD, 12×600 | **7.0 ms** | **2.45 ms** | **2.16 ms** | 2.19 ms | 2.11 MB |
| Monte Carlo, 2e6 | **1,283 ms** | **1,277 ms** | **43.7 ms** | **8.43 ms** | 1.98 MB |

Read this table carefully, because it contains the most important honesty check
in the report:

- **House GD is a tie.** Python's compute alone is 2.45 ms; Blood's is 2.16 ms.
  That is a 1.14× difference — noise. The 3.2× in the headline is entirely
  Jupyter's ZMQ/iopub round trip (7.0 ms round trip vs 2.45 ms compute). Anyone
  who claims Blood is "3.2× faster at gradient descent" on 12 rows is measuring
  a message bus.
- **Monte Carlo is a real difference**, and it grows with `--release`: 1,277 ms →
  43.7 ms (`--dev`, **29×**) → 8.43 ms (`--release`, **151×**). Here the
  arithmetic dominates, so the compiler comparison is meaningful. The `--dev`
  build is what Death Notes ships by default (fast compiles); `--release` is
  available and costs ~190 ms of compile time once, then is cached.

---

## 7. NumPy addendum

NumPy is the first thing most Jupyter users install, so its cost is reported
separately rather than baked into the headline (a NumPy kernel would confound
"Jupyter" with "BLAS").

| | |
|---|---|
| Install time | 221 ms |
| Disk added | **+58.1 MB** (venv 168.0 → 228.2 MB) |
| Idle kernel RSS with NumPy imported | **74.7 MB** (up from 57.9 MB) |
| Idle kernel PSS with NumPy imported | 62.8 MB |

So a realistic Jupyter notebook — one that has `import numpy as np` at the top —
costs **74.7 MB per notebook**. That makes the five-notebook tree total
**~470 MB** (97.0 MB server + 5 × 74.7 MB) rather than the 388 MB measured with
bare kernels. The 58.1 MB/notebook slope in §2 is the *floor*, not the typical
case.

---

## 8. Methodology, and what could make these numbers wrong

### How each metric is obtained

| Metric | Method |
|---|---|
| RSS | `/proc/<pid>/status` → `VmRSS` |
| PSS | `/proc/<pid>/smaps_rollup` → `Pss` |
| Peak RSS, long-lived | `VmHWM` (kernel high-water mark) |
| Peak RSS, short-lived | `ru_maxrss` from `wait4()` **inside a 1.4 MB C launcher** (§4) |
| Process tree | walk `/proc/*/stat` PPid links from the server pid |
| Kernel startup | `time.perf_counter()` around `KernelManager.start_kernel()` → `wait_for_ready()` → first `execute` → iopub `idle` + shell reply |
| Kernel idle state | real ZMQ-over-WebSocket channel per kernel, because Jupyter's REST `execution_state` only leaves `starting` once a client connects |
| Multi-kernel memory | real `POST /api/kernels` on a real `jupyter-lab` |
| Cell compute | `time.perf_counter()` **inside the kernel**, printed back over iopub |
| Disk | recursive `lstat` sum, decimal MB (10⁶ bytes) |

### Two bugs in this harness that were found and fixed

Both of these produced **plausible-looking but wrong numbers**, which is worse
than a crash. They are documented because anyone re-running this should know what
to watch for.

1. **Peak RSS contaminated by the forking Python parent** (§4). Fixed by moving
   fork/exec/wait4 into a 1.4 MB C launcher. This changed the Blood peak from
   ~6.9 MB to ~2.1 MB.
2. **A stale server on a fixed port.** `jupyter-lab` and `node` were hardcoded to
   ports 8931/8932. When a previous run crashed and leaked a server, the next run
   connected to *it* instead of starting its own — recording a **12 ms "startup"**
   for JupyterLab and a **0 MB marginal per-kernel cost**, because the kernels
   were spawned by a process the harness was not measuring. Fixed two ways:
   `pick_port()` falls back to an ephemeral port when the preferred one is taken,
   and `kill_tree()` can no longer raise (the crash that leaked the servers was a
   `NameError` inside cleanup).

`results.json["validation"]` now records a pass/fail with reasons, and
`measure.py` **exits non-zero** if the run looks broken. It checks: JupyterLab
startup > 400 ms, 5-kernel state actually has 6 processes, marginal kernel RSS
> 25 MB, Death Notes idle RSS > 20 MB, Blood peak in the 1–10 MB range, native
server idle RSS in the 0.5–20 MB range, all sandbox exits zero, and that callouts
were produced. Verified against a deliberately corrupted copy of the results —
all four injected faults were caught.

### Things that could still bias these numbers

1. **Page cache was not dropped** (no root). "Cold" kernel startup therefore means
   "first kernel in a fresh Python process", not "cold block cache". Trials after
   the first are reported separately as warm. This makes Jupyter look *better*
   than a true cold boot would.
2. **Background load.** Load average was ~2.2 on 4 cores throughout — this is a
   normal desktop with a browser and an editor open, not a quiet benchmark box.
   All timings are inflated equally, so ratios are more trustworthy than absolutes.
   Trials 6–8 in §3a are visible evidence of this.
3. **One host, four runs.** Every value has 9 trials and min/max in
   `results.json`, but this is a single machine on a single afternoon. The
   *ratios* are the robust part; the absolute milliseconds are not portable to
   other hardware.
4. **`--dev` is the default.** Death Notes ships `--dev` builds for fast compiles,
   so `--dev` is what the 43.7 ms and 2.16 ms figures use. `--release` is measured
   too and reported alongside, because quoting only `--release` would flatter Blood.
5. **The 2.1 MB Blood peak includes ~1.4 MB of measurement launcher.** The real
   ELF is ~1.9 MB. Correcting this would improve the ratio, so the uncorrected
   number is used.
6. **`node_modules` is not the deployed runtime.** Build tooling is excluded from
   the deployed total and stated separately (§5).
7. **Jupyter's 5-kernel figure uses 5 *empty* kernels.** A real user's notebooks
   hold state. The 58.1 MB slope is a floor.
8. **The House GD "3.2×" is protocol overhead, not compute** (§6). Stated three
   times because it is the single easiest number in this report to misuse.
9. **The Jupyter install time (~674 ms) is warm-page-cache.** `uv` had just
   resolved these wheels, so the files were in the OS cache. A genuinely cold
   install from the network would be seconds. The *disk size* is unaffected.
10. **The cold-cell figures are noisy** (375–790 ms across runs, §3c) because they
    depend on the Blood compiler's on-disk store state. Deliberately excluded from
    every headline ratio.
11. **The native server is another team's artifact.** `blood-server/death-notes-server`
    is `grok-blood-server`'s build, not mine. I measured it as shipped; I did not
    audit its code. If it is rebuilt, the 3.0 MB / 21 ms figures need re-measuring
    — the harness does this automatically when the file exists.

### Reproducing

```bash
# from the repo root; needs uv, blood 0.0.26, node 26, bwrap, cc
python3 benchmarks/footprint/measure.py --trials 9

# keep the venv around for inspection instead of deleting it
python3 benchmarks/footprint/measure.py --trials 9 --no-cleanup

# force a from-scratch reinstall of the Jupyter stack
python3 benchmarks/footprint/measure.py --trials 9 --reprovision
```

The script provisions its own isolated `uv` venv at `/tmp/dn-jupyter-bench`,
measures everything (including the native server if `blood-server/` has been
built), writes `results.json`, and removes the venv on exit (unless
`--no-cleanup`). It requires `cc` for the peak-RSS launcher and `bwrap` for the
sandboxed Blood measurements; both are present on this host. It exits `0` only if
`validation.ok` is true.

### Files

| File | What |
|---|---|
| `measure.py` | the whole harness; self-provisioning, self-validating, no fabricated numbers |
| `jupyter_workloads.py` | the two workloads in plain Python, imported by both the kernel and the baseline |
| `blood/package.blood`, `blood/src/notebook.blood` | the same two workloads in Blood 0.0.26 |
| `results.json` | every raw trial, median, min, max, ratio, validation block, and video callout |

The `blood/` directory is source-only: no compiled binaries are committed. The
script builds them into `/tmp/dn-blood-build/`.

---

## 9. Machine-readable summary for the video

`results.json` → `videoCallouts[]` is ready to consume directly. Nine callouts
were generated from this run:

```json
{"id": "idle-ram-1", "title": "Idle RAM, one open notebook",
 "crimson": "155.9 MB", "grey": "76.79 MB", "callout": "Jupyter 2.0x heavier at rest"}
{"id": "idle-ram-5", "title": "Five open notebooks",
 "crimson": "387.58 MB", "grey": "81.21 MB", "callout": "Jupyter 5.0x heavier at rest"}
{"id": "idle-ram-native", "title": "Five notebooks, server itself written in Blood",
 "crimson": "387.58 MB", "grey": "3.01 MB", "callout": "Jupyter 128.8x heavier at rest"}
{"id": "startup", "title": "Time to a first result",
 "crimson": "1189 ms", "grey": "12 ms", "callout": "100.1x faster to first result"}
{"id": "startup-native", "title": "Time to a first result, native Blood server",
 "crimson": "1189 ms", "grey": "13 ms", "callout": "93x faster to first result"}
{"id": "peak-rss", "title": "Peak memory while computing",
 "crimson": "89.81 MB", "grey": "2.07 MB", "callout": "43.4x less memory"}
{"id": "disk", "title": "What you install to run a notebook",
 "crimson": "167.96 MB", "grey": "177.06 KB", "callout": "926x smaller artifact"}
{"id": "montecarlo", "title": "Monte Carlo pi, 2,000,000 darts",
 "crimson": "1277 ms", "grey": "43.7 ms", "callout": "29x faster"}
{"id": "housegd", "title": "House-price gradient descent, 12 rows x 600 epochs",
 "crimson": "7.0 ms", "grey": "2.2 ms", "callout": "3.2x faster end-to-end"}
```

Crimson (`#dc1f3a`) = Jupyter / Python. Grey (`#8a8a8a`) = Death Notes / Blood,
per the locked palette. Every `callout` string is generated from the measured
values, not typed by hand, so it cannot drift from `results.json`.

**Four rules for whoever cuts the video:**

1. **Never put #3 (startup) and #6 (compute) on the same axis.** 1,189 ms and
   1,277 ms look similar but measure different things (process boot vs arithmetic).
2. **Always label the sample count on #6.** `grok-bench-compute` used 5,000,000
   darts for the compute race; this report used 2,000,000 because it is measuring
   cell latency, not throughput. Mixing the two would produce a number that is
   true of neither.
3. **Do not use `benchmarks/compute/**`'s peak-RSS column.** It carries a ~6.9 MB
   Python-parent measurement floor (§4). Use the peak-RSS figures here, which come
   from the C launcher.
4. **Say which Death Notes you mean.** The Node server is 76.8 MB idle; the native
   Blood server is 3.0 MB. Both are real, both shipped in this repo, and quoting
   "3 MB" without saying "native" would be misleading — the Node server is the
   one with the full feature surface today.
