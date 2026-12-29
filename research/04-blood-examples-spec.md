# Death Notes — Blood 0.0.26 Examples Spec

**Role:** `grok-blood-examples`  
**Compiler:** `/home/dsnoble/.blood/bin/blood` → `blood 0.0.26 (#9278c48e, store vintage #33f2e756)`  
**Official site:** [https://blood-lang.org](https://blood-lang.org) (hyphen). `https://bloodlang.org` returned HTTP 500 during this scout.  
**Installed docs used:** `~/.blood/default/share/guide/*.md`, `~/.blood/default/share/skill/{SKILL.md,std.sig,examples/}`  
**Probe dir:** `/tmp/death-notes-probe-examples` (12 `blood run` invocations; cleaned up after this report)

This spec is the grammar and notebook blueprint for Death Notes. Every syntax claim below was either read from the installed 0.0.26 guides **or** confirmed by a real `blood run`.

---

## 0. Language identity (read this first)

The locally installed Blood is **anomalyco/blood 0.0.26**, a compiled, store-backed, ownership-checked language with **typed services** (`needs` / `provide` / `service` / `layer`).

It is **not** a `println_str` / `effect` / `perform` / `resume` language.

| Assumed in some briefs | Actual 0.0.26 result |
|---|---|
| `println_str`, `print_str`, `println_i64`, `println_f64` | Do not exist. Print with `std.sys.Stdio.write_out(...)?` |
| `effect` / `perform` / `with ... handle` / `resume` | `blood run` → `[load] rejected syntax_error: unsupported item` at `effect State` |
| `let mut` | `[load] rejected old_syntax: \`let mut\` was removed; write \`let\`` |
| `x as f64` | No `as`. Use `x.to_f64()` / `x.to_i64()` |
| `main() -> i32` | `pub fn main() -> u8` (exit status) or `pub fn main()` |
| `usize` indexing | Lengths and indexes are `u64` |

Peers (`grok-blood-arch`, `grok-notebook-ux`, `grok-blood-videos`) must stitch cells and highlight keywords against **this** surface.

---

## 1. Verified Blood 0.0.26 syntax & gotchas cheat sheet

### 1.1 How to run a notebook-sized program

Verified:

```sh
/home/dsnoble/.blood/bin/blood run /tmp/death-notes-probe-examples/01-hello.blood
# prints: hello from blood 0.0.26
# exit 0
```

`blood run FILE.blood` works **without** `package.blood` (verified). That is a debug shortcut. The production kernel materializes a package (`namespace notebook`, `entry: "notebook.main"`) per `grok-blood-arch`.

`blood check` / `blood test` / `blood build` need a package (`package.blood`). WASM (from installed `blood guide ffi`, not re-probed here because of the 12-run budget):

```sh
blood build app.main --target wasm32-wasip1 -o app.wasm
# or: --target wasm32-unknown-unknown --emit cdylib
```

WASI exposes `std.sys.Stdio` only; one thread.

### 1.2 Minimal entry (verified)

```blood
namespace probe.hello

pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError } {
    std.sys.Stdio.write_out("hello from blood 0.0.26\n")?
    0
}
```

Notes:

- `needs { std.sys.Stdio }` on a top-level `main` auto-wires the default host layer. Explicit `provide { std.sys.Host }` is optional.
- `write_out` is declared as taking `[u8]`. A `str` literal worked in the probe (`str` auto-borrows as bytes). `std.bytes.of_str(s)` is the explicit form.
- `?` propagates `std.sys.IoError`. Uncaught failures print `blood failure:` and exit 1.
- Omit trailing `;`. One statement per line is the style; `;` is not required.
- Comments: `//` and `///` only. `/* */` is refused.
- No imports. Use `std.f64.sqrt`, `std.text.show`, or a `@prelude` bare name (`Vec`, `Option`, `Map`).

### 1.3 Bindings, mutation, types

```blood
let n: u64 = 0
n += 1                  // `let` is mutable until borrowed
let x: f64 = 3.0
let y = n.to_f64()      // NOT `n as f64`
let z = x.to_i64()      // float→int saturates; NaN → 0
```

Gotchas confirmed or documented:

- `let mut` is `old_syntax`.
- Bare `1.0` / `0.0` can be `untyped_literal` when the slot is still open. Annotate accumulators: `let s: f64 = 0.0`.
- Integer `+ - *` trap on overflow. `/ 0` traps. Float `/` does not trap.
- Indexing `v[i]` / `houses[i]` traps on OOB. Prefer `get_view` / `get_cloned` when absence is normal.
- `for i in 0..n`, `1..=n`. Range binders are untyped in source (`for i in 0..n`, not `for i: u64 in ...`).

### 1.4 Strings

Verified in `04-lang.blood` and `07-notebook-core.blood`:

```blood
let m: f64 = 281.6666666666667
std.sys.Stdio.write_out("mean=$m\n")?          // Show types interpolate
let label = "first=${houses[0].sqft}"          // ${...} for paths
let built = "acc="
built.push(std.text.show(acc))                // no `+` on str
built.push("\n")

let pretty = ""
std.text.push_f64(mut pretty, m, 2)            // "281.67"
```

**Interpolation gotchas (compiler-verified):**

1. `"$name"` interpolates a local. `"$user.name"` is `user` then the text `.name`. Use `"${user.name}"`.
2. `"${mc.1.len()}"` worked (tuple field + method).
3. `"${fmt2(predict(ols_m, custom))}"` did **not** interpolate — stdout contained the literal `${fmt2(...)}`. **Bind the call to a local, then interpolate `$pred`.**
4. `$$` is a literal `$`. After binding `pred`, a dollar amount is `"$$$pred"` (`$$` + `$pred`) or `"$${pred}"`. Probe `"$$pred"` printed `$pred` because `pred` was not interpolated.
5. Peer `deepseek-ecosystem-prior-art` reports `"${twice(21)}"` interpolates a simple call. This scout’s probe of the nested call `"${fmt2(predict(ols_m, custom))}"` printed the hole literally. **Notebook rule: bind every formatted number to a local, then interpolate `$name`.** Do not rely on call holes in shipped cells.

`f64` implements `std.Show`, so `"$m"` works, but `std.text.push_f64` is the right tool for tables (fixed decimals).

Other string APIs: `.len()`, `.trim()`, `.split()`, `.lines()`, `.replace()`, `.contains()`, `std.text.join`.

### 1.5 Vec, arrays, slices

```blood
let prices: Vec<f64> = []
prices.push(210.0)
let houses: Vec<House> = [
    House { sqft: 850.0, beds: 2.0, price_k: 210.0 }
    House { sqft: 1200.0, beds: 3.0, price_k: 295.0 }
]
for h in houses { prices.push(h.price_k) }   // borrow
houses[0].sqft                               // u64 index
let a: Vec<Vec<f64>> = [                     // nested matrix MUST be annotated
    [1.0, 2.0]
    [3.0, 4.0]
]
```

- Empty `[]` needs a type from the slot: `let prices: Vec<f64> = []`.
- `Vec` methods: `.len()`, `.push(move x)`, `.pop()?`, `.get_cloned(i)`, `.view_of()`, `.sort()`.
- Arena slices (`provide { std.mem.Arena } { let xs = std.slice.new<u64>(n, 2) }`) cannot escape the block. Notebooks should prefer `Vec`.

### 1.6 Structs, enums, match, loops (verified)

```blood
@derive(Copy)
pub struct House { sqft: f64, beds: f64, price_k: f64 }

@derive(Copy, Show)
pub enum Fit {
    Ols
    Gd { lr: f64, epochs: u64 }
}

let fit: Fit = .Gd { lr: 0.01, epochs: 200 }
match fit {
    .Ols => ...
    .Gd { lr, epochs } => ...
}

let i: u64 = 0
while i < houses.len() {
    acc += houses[i].price_k
    i += 1
}

loop (i: u64 = 0, acc: u64 = 0) {
    if i > n { break acc }
    continue(i + 1, acc + i)
}
```

- `@derive(Copy)` on numeric structs so `for h in houses` and `predict(m, h)` copy freely.
- Enum values: `.Some(x)`, `.None`, `.Gd { lr: 0.01, epochs: 200 }`. Bare `Some(x)` is `unbound_name`.
- `if x is .Some(v)`, `let .Some(v) = x else { return }`.
- Closures: `xs.filter { x => x.ok }`, not `|x|`.

### 1.7 Floating-point math (stdlib present; sqrt verified)

`std.f64` includes `PI`, `TAU`, `sqrt`, `abs`, `sin`/`cos`, `exp`/`ln`/`pow`, `floor`/`ceil`/`round`, `min`/`max`/`clamp`, `is_nan`.

Verified:

```blood
let root = std.f64.sqrt(m)     // 16.7829...
let pi = std.f64.PI
```

Casting: `n.to_f64()`, `x.to_i64()`, `x.to_u64()`. Comparisons `< <= > >=` go through `std.Ord`.

RNG for simulations (verified):

```blood
let rng = std.rand.seeded(7)
let x = rng.unit()             // f64 in [0, 1)
```

`std.rand.Rng` methods take `mut r`. `rng.unit()` auto-mutates the receiver.

### 1.8 “Effects” in 0.0.26 = services + layers (verified)

Algebraic `perform`/`resume` is not in this compiler. The real superpower is **swappable services**.

Verified program `05-services.blood` output:

```
[trace] epoch 1
[trace] epoch 2
count=1 then 2
silent count=1
```

Working syntax:

```blood
pub service Log default Log.Silent {
    fn note(msg: str) fails { std.sys.IoError }
}
pub layer Log.Silent: Log {
    fn note(msg: str) {}
}
pub layer Log.Trace: Log needs { std.sys.Stdio } {
    fn note(msg: str) fails { std.sys.IoError } {
        std.sys.Stdio.write_out("[trace] $msg\n")?
    }
}

pub service Counter default Counter.Zero {
    fn add(n: u64) -> u64
}
pub layer Counter.Zero: Counter {
    let total: std.cell.Cell<u64> = std.cell.Cell.new(0)
    fn add(n: u64) -> u64 {
        let next = total.get() + n
        total.set(next)
        next
    }
}

priv fn train_step(epoch: u64) -> u64 needs { Log, Counter } fails { std.sys.IoError } {
    Log.note("epoch $epoch")?
    Counter.add(1)
}

provide { Log.Trace, Counter.Zero } { train_step(1)? }
provide { Log.Silent, Counter.Zero } { train_step(1)? }
```

Layer gotchas (each one failed a probe before the fix):

| Mistake | Diagnostic |
|---|---|
| `needs` / `fails` on a layer **op** only | `old_syntax: layer op writes its own needs; ... write needs on the header` |
| Layer op uses `?` but service op has no `fails` | `unhandled_failure` — ops cannot widen the service `fails` row |
| `let total = 0` inside a layer | `syntax_error: a layer's let needs a type` then, if typed as `u64`, `cannot_mutate_immutable_borrow` |
| Mutable layer state | Use `std.cell.Cell<T>` (`T: Copy + Storable`) |

Host services useful in notebooks: `std.sys.Stdio`, `std.sys.Clock` (`Clock.Fixed` in tests), `std.sys.Random`. Prefer `std.rand.seeded` for reproducible ML demos so the notebook does not need host entropy.

Failures: `fails { E }`, `fail .BadInput`, `?`, `??`, `try { ... } catch { E { .. } => v }`.

### 1.9 Cell-stitching assumptions for `grok-blood-arch`

Aligned with `grok-blood-arch` / `grok-notebook-ux` Wave 0 locks:

1. Concatenate a **prelude** + every code cell `1..N` into one generated `.blood` file. Inject `// @dnb-cell:<id>` markers.
2. **User cells must not declare `fn main`.** The kernel synthesizes:

```blood
namespace notebook

// prelude helpers here
// earlier cells: pub fn / struct / enum / service / layer / const only
pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError } {
    // cell statements that print / display, in order
    0
}
```

3. **No module-scope `let`.** Cross-cell values live in `fn` / `struct` / `const`, or the kernel lifts cell statements into the synthesized `main`. (`grok-blood-arch` verified this; this scout’s probes kept `let` inside `main`/fns.)
4. One namespace: `notebook`.
5. Later cells may call `fn` / `struct` / `service` defined in earlier cells. Earlier cells must not reference later ones.
6. Re-run from the top on every execute (Restart clears the stitch). Blood is not a Python REPL. **Locals do flow across cells** because the kernel stitches every cell statement into one `main` (`grok-blood-arch` verified cell2 used `p` from cell1).
7. Map compiler `file:line:col` back to `{cellId, line}` using `cellLineRanges`. Also emit `__DN_CELL_START_<id>__` / `__DN_CELL_END_<id>__`.
8. **Production kernel path (arch lock):** materialize a real package with `namespace notebook` and `entry: "notebook.main"` so `blood check --json`, caps, and the `--dev` hash cache work. `blood run FILE.blood` without a package is a **debug shortcut only** (this scout verified the shortcut works for hello/OLS/GD/Monte Carlo).

Display cells call prelude helpers (`dn_table`, `dn_chart`, `dn_html`, `dn_svg`). Those helpers emit the locked stdout wire format from `research/02-notebook-ux-format.md`:

```text
__DN_MIME__:<mime>:<single-line-payload>
```

---

## 2. Recommended rich-display prelude (Blood 0.0.26)

Locked MIMEs (`research/02-notebook-ux-format.md`): `text/plain`, `text/html`, `image/svg+xml`, `application/vnd.deathnotes.table+json`, `application/vnd.deathnotes.chart+json`. House-prices **must** emit table JSON and a scatter chart with observations plus a fitted line.

HTML/SVG **string emission** was verified on 0.0.26. JSON encode via `@derive(std.Json)` / `std.json.encode` is in the installed std signatures; this scout did not spend a 13th compile on it. Shipping notebooks may either `std.json.encode` a `@derive(std.Json)` struct or build compact one-line JSON with `str.push` (same path as the verified HTML builder). Payloads must be **single-line** because the wire format is one stdout line.

```blood
priv fn dn_fmt2(x: f64) -> str {
    let s = ""
    std.text.push_f64(mut s, x, 2)
    s
}

priv fn dn_emit(mime: str, payload: str) needs { std.sys.Stdio } fails { std.sys.IoError } {
    let line = "__DN_MIME__:$mime:$payload\n"
    std.sys.Stdio.write_out(line)?
}

priv fn dn_table_houses(data: Vec<House>) -> str {
    let json = "{\"columns\":[{\"key\":\"sqft\",\"label\":\"sqft\",\"type\":\"f64\"},{\"key\":\"beds\",\"label\":\"beds\",\"type\":\"f64\"},{\"key\":\"price_k\",\"label\":\"price ($k)\",\"type\":\"f64\"}],\"rows\":["
    let first = true
    for h in data {
        if !first { json.push(",") }
        first = false
        let sq = dn_fmt2(h.sqft)
        let bd = dn_fmt2(h.beds)
        let pk = dn_fmt2(h.price_k)
        json.push("{\"sqft\":$sq,\"beds\":$bd,\"price_k\":$pk}")
    }
    json.push("]}")
    json
}

priv fn dn_chart_fit(data: Vec<House>, m: Model) -> str {
    // application/vnd.deathnotes.chart+json
    // kind=scatter, series observed + fit (UX §6.4)
    let json = "{\"kind\":\"scatter\",\"title\":\"price vs sqft\",\"xLabel\":\"sqft\",\"yLabel\":\"price ($k)\",\"series\":[{\"name\":\"observed\",\"points\":["
    let first = true
    for h in data {
        if !first { json.push(",") }
        first = false
        let sq = dn_fmt2(h.sqft)
        let pk = dn_fmt2(h.price_k)
        json.push("[$sq,$pk]")
    }
    json.push("]},{\"name\":\"fit\",\"points\":[")
    // two endpoints of the OLS line at beds = mean(beds); compute in the cell
    json.push("]}]}" )
    json
}
```

Usage in a display cell (statements land in synthesized `main`):

```blood
let table = dn_table_houses(dataset())
dn_emit("application/vnd.deathnotes.table+json", table)?
```

Kernel notes:

- Adapter turns `__DN_MIME__` lines into `Output` bundles; always also keep a `text/plain` fallback.
- Sanitize `text/html` / SVG if those MIMEs are used as fallbacks.
- Keep helpers `priv` in the stitch so user cells stay short.
- `pkg/svg` is an SVG **parser/raster** library, not a chart builder. Prefer chart JSON for the interactive renderer. Raw SVG remains a valid fallback (`image/svg+xml`); probes emitted single-line `<svg>` successfully.
- `std.f64.round` works, but `std.text.push_f64(mut s, x, 2)` is the verified fixed-decimal path. There is no `:.2` format hole.

---

## 3. Notebook 1 (featured): House Price Linear Regression in Pure Blood

**Slug:** `house-prices`  
**Verified core:** OLS + metrics in `06-houses.blood`; GD + HTML table + SVG loss curve in `07-notebook-core.blood`.

### 3.1 Dataset (embedded, 12 rows, verified)

| sqft | beds | price ($k) |
|---:|---:|---:|
| 720 | 1 | 168 |
| 850 | 2 | 205 |
| 980 | 2 | 232 |
| 1100 | 3 | 268 |
| 1240 | 3 | 301 |
| 1380 | 3 | 329 |
| 1500 | 3 | 355 |
| 1650 | 4 | 392 |
| 1820 | 4 | 428 |
| 1980 | 4 | 461 |
| 2150 | 5 | 505 |
| 2400 | 5 | 548 |

This is a clean linear cloud on purpose: OLS should look “too good” (R² ≈ 1) so the evaluation cell can talk about residuals without a messy public CSV dependency.

### 3.2 Verified OLS result (`blood run 06-houses.blood`)

```
n=12
OLS b0=13.42 b_sqft=0.20 b_beds=12.04
OLS mse=9.41 rmse=3.07 r2=1.00
```

R² prints `1.00` because `push_f64(..., 2)` rounds. The evaluation cell should show 4 decimals (`0.999x`) via `push_f64(..., 4)`.

Predict 1450 sqft / 3 beds with the OLS model (compute in Blood, format with a local — do not interpolate the call).

### 3.3 Verified GD result (`blood run 07-notebook-core.blood`)

Feature scale is mandatory. Unscaled GD with `lr=0.15` exploded to `inf` (`06-houses` first attempt). Scaled GD:

```
GD b0=13.57 b_sqft=0.19 b_beds=15.42 first=135455.17 last=10.64
```

Defaults for the interactive cell: `sqft/1000`, `beds/5`, `lr=0.08`, `epochs=600`. Users can tweak `lr` and `epochs` in the browser and re-run. If `lr` is too high, last MSE becomes `inf` — show that as a teaching moment.

GD after 600 epochs is close to OLS on intercept and sqft; beds is still a bit high (`15.42` vs `12.04`). The notebook should either run ~2000 epochs or tell the reader GD is an approximation of the closed form.

### 3.4 Cell-by-cell blueprint

**Cell 1 — markdown.** “Fit house prices with ordinary least squares and gradient descent, in pure Blood 0.0.26. No Python kernel.”

**Cell 2 — types + dataset.** Define `House`, `Model`, `dataset()`. Print `n=${data.len()}`.

```blood
@derive(Copy)
pub struct House { sqft: f64, beds: f64, price_k: f64 }

@derive(Copy)
pub struct Model { b0: f64, b_sqft: f64, b_beds: f64 }

priv fn dataset() -> Vec<House> {
    [
        House { sqft: 720.0, beds: 1.0, price_k: 168.0 }
        House { sqft: 850.0, beds: 2.0, price_k: 205.0 }
        House { sqft: 980.0, beds: 2.0, price_k: 232.0 }
        House { sqft: 1100.0, beds: 3.0, price_k: 268.0 }
        House { sqft: 1240.0, beds: 3.0, price_k: 301.0 }
        House { sqft: 1380.0, beds: 3.0, price_k: 329.0 }
        House { sqft: 1500.0, beds: 3.0, price_k: 355.0 }
        House { sqft: 1650.0, beds: 4.0, price_k: 392.0 }
        House { sqft: 1820.0, beds: 4.0, price_k: 428.0 }
        House { sqft: 1980.0, beds: 4.0, price_k: 461.0 }
        House { sqft: 2150.0, beds: 5.0, price_k: 505.0 }
        House { sqft: 2400.0, beds: 5.0, price_k: 548.0 }
    ]
}
```

**Cell 3 — summary statistics + table.** Mean / min / max of price; emit `application/vnd.deathnotes.table+json` via `dn_table_houses`. Probe verified the same rows as an HTML `<table>`; shipping cells should use the locked table MIME.

**Cell 4 — closed-form OLS.** Normal equations for `[1, sqft, beds]`, 3×3 Gaussian elimination. Verified snippet:

```blood
priv fn ols(data: Vec<House>) -> Model {
    let xtx00: f64 = 0.0
    let xtx01: f64 = 0.0
    let xtx02: f64 = 0.0
    let xtx11: f64 = 0.0
    let xtx12: f64 = 0.0
    let xtx22: f64 = 0.0
    let xty0: f64 = 0.0
    let xty1: f64 = 0.0
    let xty2: f64 = 0.0
    for h in data {
        xtx00 += 1.0
        xtx01 += h.sqft
        xtx02 += h.beds
        xtx11 += h.sqft * h.sqft
        xtx12 += h.sqft * h.beds
        xtx22 += h.beds * h.beds
        xty0 += h.price_k
        xty1 += h.sqft * h.price_k
        xty2 += h.beds * h.price_k
    }
    let a: Vec<Vec<f64>> = [
        [xtx00, xtx01, xtx02, xty0]
        [xtx01, xtx11, xtx12, xty1]
        [xtx02, xtx12, xtx22, xty2]
    ]
    for k in 0..3u64 {
        let piv = a[k][k]
        for j in k..4u64 { a[k][j] /= piv }
        for i in 0..3u64 {
            if i != k {
                let f = a[i][k]
                for j in k..4u64 { a[i][j] -= f * a[k][j] }
            }
        }
    }
    Model { b0: a[0][3], b_sqft: a[1][3], b_beds: a[2][3] }
}
```

**Cell 5 — gradient descent (interactive).** Bind hyperparameters at the top of the cell so the UI can rewrite two literals:

```blood
let lr: f64 = 0.08      // UI slider
let epochs: u64 = 600   // UI slider
```

Verified GD body (scale features, record MSE each epoch):

```blood
priv fn gd(data: Vec<House>, lr: f64, epochs: u64) -> (Model, Vec<f64>) {
    let b0: f64 = 0.0
    let b1: f64 = 0.0
    let b2: f64 = 0.0
    let hist: Vec<f64> = []
    let n = data.len().to_f64()
    let sqft_scale: f64 = 1000.0
    let beds_scale: f64 = 5.0
    hist.push(mse(Model { b0, b_sqft: b1, b_beds: b2 }, data))
    for _ in 0..epochs {
        let g0: f64 = 0.0
        let g1: f64 = 0.0
        let g2: f64 = 0.0
        for h in data {
            let xs = h.sqft / sqft_scale
            let xb = h.beds / beds_scale
            let yhat = b0 + b1 * xs + b2 * xb
            let e = yhat - h.price_k
            g0 += e
            g1 += e * xs
            g2 += e * xb
        }
        b0 -= lr * (2.0 * g0 / n)
        b1 -= lr * (2.0 * g1 / n)
        b2 -= lr * (2.0 * g2 / n)
        let unscaled = Model { b0, b_sqft: b1 / sqft_scale, b_beds: b2 / beds_scale }
        hist.push(mse(unscaled, data))
    }
    (Model { b0, b_sqft: b1 / sqft_scale, b_beds: b2 / beds_scale }, hist)
}
```

**Cell 6 — evaluation.** MSE, RMSE (`std.f64.sqrt`), R², residuals table (`y`, `ŷ`, `y-ŷ`).

```blood
priv fn predict(m: Model, h: House) -> f64 {
    m.b0 + m.b_sqft * h.sqft + m.b_beds * h.beds
}

priv fn mse(m: Model, data: Vec<House>) -> f64 {
    let s: f64 = 0.0
    for h in data {
        let e = predict(m, h) - h.price_k
        s += e * e
    }
    s / data.len().to_f64()
}

priv fn r2(m: Model, data: Vec<House>) -> f64 {
    let mean: f64 = 0.0
    for h in data { mean += h.price_k }
    mean /= data.len().to_f64()
    let ss_tot: f64 = 0.0
    let ss_res: f64 = 0.0
    for h in data {
        let d = h.price_k - mean
        ss_tot += d * d
        let e = predict(m, h) - h.price_k
        ss_res += e * e
    }
    1.0 - ss_res / ss_tot
}
```

**Cell 7 — charts.** Emit `application/vnd.deathnotes.chart+json` (`kind: "scatter"` or `"line"`):

1. Loss curve: epoch vs MSE (`kind: "line"`). Probe verified the numeric history and a fallback SVG of the same series.
2. Scatter price vs sqft with the OLS fitted line (holding beds at the sample mean). UX §6.4 requires observations **plus** the fitted line. Probe `06-houses` emitted the 12 observed points as SVG.

Renderer uses design tokens (`#0a0a0a` / `#dc1f3a`). Raw SVG remains a fallback MIME.

**Cell 8 — interactive prediction.** UI fields `sqft`, `beds` rewrite two literals; cell prints OLS and GD prices. Always bind `fmt2(...)` to a local before interpolating. Print a dollar sign with `"$$$pred"` or `html.push("$")`.

**Cell 9 — markdown.** What OLS assumes; why GD needs feature scaling; invite the reader to break GD with `lr = 0.5`.

---

## 4. Notebook 2: Services, layers, and swappable handlers

**Slug:** `services`  
**Do not title this “algebraic effects / resume”.** 0.0.26 has no `perform`/`resume`. The notebook should say that out loud in cell 1 so visitors coming from other effect systems are not lied to.

**Verified prototype:** `05-services.blood` (output above).

### Cell-by-cell

**Cell 1 — markdown.** Blood functions list the services they `need`. A `layer` implements a `service`. `provide` swaps the implementation without editing business logic. Tests already do this with `std.sys.Clock.Fixed` and `std.sys.MemFs`.

**Cell 2 — declare `Log` + two layers.** `Log.Silent` (default) and `Log.Trace` (writes stdout). Show the header rule: `layer Log.Trace: Log needs { std.sys.Stdio }`.

**Cell 3 — business logic that never mentions stdout.**

```blood
priv fn train_step(epoch: u64) -> u64 needs { Log, Counter } fails { std.sys.IoError } {
    Log.note("epoch $epoch")?
    Counter.add(1)
}
```

**Cell 4 — run with `Log.Trace`.** Execution trace appears in the cell output.

**Cell 5 — re-run with `Log.Silent`.** Same `train_step`, no trace. This is the “swap handlers” beat.

**Cell 6 — stateful `Counter` via `std.cell.Cell<u64>`.** Show that layer `let` bindings need types, and that a bare `u64` cannot be mutated through the layer borrow.

**Cell 7 — optional host swap.** `provide { std.sys.Clock.Fixed }` around a function that `needs { std.sys.Clock }` (documented in installed examples; not re-run in this budget). Good second demo if the kernel grants Clock.

**Cell 8 — markdown.** Map the vocabulary: `needs` ≈ effect row, `layer` ≈ handler, `provide` ≈ `with ... handle`. There is no `resume` because Blood services are not delimited continuations; they are compile-time wired interfaces. Failures (`fails` / `try` / `catch`) are the recoverable error path.

Visual: kernel can render the stdout trace as a vertical timeline (`text/html`).

---

## 5. Notebook 3: Monte Carlo π (numerical computing)

**Slug:** `monte-carlo-pi`  
**Why this demo:** visually obvious convergence, uses `std.rand` + `std.f64.PI` + SVG, no extra packages. K-Means exists as `pkg/kmeans` but needs `blood pkg add` and `std.tasks.Tasks`; keep v1 notebooks std-only.

**Verified:** `07-notebook-core.blood`

```
monte carlo pi=3.17 vs 3.14 samples=4000 curve_pts=20
```

4000 samples is a notebook-friendly default (instant). Offer a slider up to ~200_000.

### Verified core

```blood
priv fn monte_carlo_pi(samples: u64, seed: u64) -> (f64, Vec<f64>) {
    let rng = std.rand.seeded(seed)
    let inside: u64 = 0
    let curve: Vec<f64> = []
    for i in 1..=samples {
        let x = rng.unit()
        let y = rng.unit()
        if x * x + y * y <= 1.0 { inside += 1 }
        if i % 200 == 0 {
            curve.push(4.0 * inside.to_f64() / i.to_f64())
        }
    }
    (4.0 * inside.to_f64() / samples.to_f64(), curve)
}
```

### Cell-by-cell

**Cell 1 — markdown.** Estimate π by throwing darts at a quarter circle.

**Cell 2 — one run, print estimate vs `std.f64.PI`.** Seed `7`, samples `4000` (verified ≈ 3.17).

**Cell 3 — interactive.** UI: `samples`, `seed`. Re-run.

**Cell 4 — convergence SVG.** x = sample count, y = estimate, horizontal line at `std.f64.PI`. Reuse the loss-curve SVG builder from notebook 1.

**Cell 5 — optional unit-square scatter.** Plot the first 400 `(x,y)` points, color inside/outside. Same `<circle>` emission path as the house scatter.

**Cell 6 — markdown.** Error falls like `1/sqrt(N)`. Seed makes the notebook reproducible — important for Death Notes share links.

---

## 6. Notebook 4: Blood language tour & playground

**Slug:** `tour`  
**Goal:** joyful, short, 100% 0.0.26. Steal structure from installed `share/skill/examples/tour.blood`, but make every cell print.

### Cell-by-cell

**Cell 1 — hello.** The verified `main` + `write_out` snippet. Markdown: “No `print`. Stdio is a service.”

**Cell 2 — values.** `let` mutation, `u64`/`i64`/`f64`/`bool`/`str`. Show `let mut` failing if the user tries it (optional “break it” cell).

**Cell 3 — strings.** `"hello $name"`, `.push`, `std.text.push_f64`. Include the interpolation pitfall as a one-liner comment.

**Cell 4 — Vec.** Build a `Vec<f64>`, `for x in xs`, index with `u64`.

**Cell 5 — structs.** `House` or a `Point`. `@derive(Copy)`. Field update `Point { x: p.x + 1.0, ..p }`.

**Cell 6 — enums + match.** `Fit.Ols` / `.Gd { lr, epochs }` from the verified lang probe.

**Cell 7 — Option.** `.Some` / `.None`, `??`, `if x is .Some(v)`.

**Cell 8 — failures.** Tiny `fails { TooBig }` function from `tour.blood`; `try` / `catch`.

**Cell 9 — services.** Two-line `Greeter` from the language guide:

```blood
pub service Greeter default Greeter.Plain { fn greet(name: str) -> str }
pub layer Greeter.Plain: Greeter { fn greet(name: str) -> str { "hi $name" } }
```

**Cell 10 — rich output.** Call `dn_html` / `dn_svg` so the playground shows Death Notes display, not only plain text.

**Cell 11 — playground.** Empty code cell with the prelude already stitched, inviting free edits.

Keep each cell under ~20 lines. This notebook is the launch-video walkthrough.

---

## 7. Implementation checklist for later waves

1. Ship the four notebooks as schemaVersion 1 `.dnb.json` (`kind: "deathnote"`) using only syntax in this spec. User cells never declare `fn main`.
2. Kernel stitch = prelude + cells + generated `main` inside a real package (`namespace notebook`, `entry: "notebook.main"`). `blood run stitch.blood` is debug-only.
3. Hyperparameter UI rewrites literals (`lr`, `epochs`, `samples`, `sqft`, `beds`) and re-executes.
4. House-prices display cells emit `application/vnd.deathnotes.table+json` and `application/vnd.deathnotes.chart+json` (scatter + fitted line).
5. Do not vendor `pkg/kmeans` / `pkg/svg` for v1.
6. Highlighter keywords: `fn struct enum let match pub priv namespace needs fails provide service layer try catch fail` — not `effect perform resume`.
7. Diagnostic mapper must understand `old_syntax`, `untyped_literal`, `unhandled_failure`, `cannot_mutate_immutable_borrow`, `syntax_error`.
8. Sandbox: prior-art peer already ran `blood run hello.blood` under `bwrap` successfully.
9. Later waves write the actual `.dnb.json` files; this Wave 0 artifact is the cell source blueprint only.

---

## 8. Probe log (12 / 12 `blood run` budget)

| # | File | Result |
|---|---|---|
| 1 | `01-hello.blood` | **PASS** printed `hello from blood 0.0.26` |
| 2 | `02-legacy-assumed.blood` | **FAIL expected** `unsupported item` at `effect State` |
| 3 | `03-gotchas.blood` | **FAIL expected** `let mut` removed |
| 4 | `04-lang.blood` | **PASS** structs, enum match, `Vec`, `while`, `sqrt`, `to_f64`/`to_i64`, `push_f64`, interpolation |
| 5 | `05-services.blood` | **FAIL** layer op `needs` is old syntax |
| 6 | `05-services.blood` retry | **FAIL** layer `fails` not inherited; `let total` immutable |
| 7 | `05-services.blood` retry2 | **FAIL** layer `let` needs a type |
| 8 | `06-houses.blood` | **FAIL** `untyped_literal` / untyped nested array |
| 9 | `05-services.blood` retry3 | **FAIL** layer op must declare `fails { IoError }` |
| 10 | `06-houses.blood` retry | **PASS** OLS RMSE 3.07; GD diverged; SVG emitted; `${fmt2(...)}` did not interpolate |
| 11 | `05-services.blood` retry4 | **PASS** Trace vs Silent + Cell counter |
| 12 | `07-notebook-core.blood` | **PASS** scaled GD MSE 135455→10.64; HTML table; Monte Carlo π=3.17; SVG loss curve |

No further compiler runs after this table. WASM build was **not** re-probed here (budget); installed `blood guide ffi` documents the targets.

---

## 9. Sources

- Local compiler and guides under `/home/dsnoble/.blood/default/`
- [https://blood-lang.org](https://blood-lang.org) (fetched)
- Installed examples: `hello.blood`, `tour.blood`, `io.blood`, `smoke.blood`, `memfs.blood`, `ints.blood`
