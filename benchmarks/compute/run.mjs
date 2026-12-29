#!/usr/bin/env node
/**
 * Reproducible Blood 0.0.26 vs Python 3.14 compute benchmarks.
 *
 * Measures wall time (ms) and peak RSS (KB) with multiple trials.
 * Writes results.json and REPORT.md next to this script.
 *
 * Usage: node benchmarks/compute/run.mjs
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = "/tmp/dn-bench-compute-work";
const VENV_PY = "/tmp/dn-bench-venv/bin/python";
const VENV_IPY = "/tmp/dn-bench-venv/bin/ipython";
const BLOOD = process.env.BLOOD_BIN || "blood";
const PYTHON = process.env.PYTHON_BIN || "/usr/bin/python3.14";
const MEASURE = path.join(HERE, "measure.py");

const HOUSE_INTERACTIVE = { n: 12, epochs: 600 };
const HOUSE_SCALED = { n: 2000, epochs: 500 };
const MC = { samples: 5_000_000, seed: 7 };

const TRIALS_FAST = 11;
const TRIALS_MED = 9;
const TRIALS_SLOW = 7;

function sh(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    ...opts,
  });
  return res;
}

function must(cmd, args, opts = {}) {
  const res = sh(cmd, args, opts);
  if (res.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed (${res.status}): ${res.stderr || res.stdout}`,
    );
  }
  return res;
}

function measure(cmd, args, extraEnv = {}) {
  const res = spawnSync(PYTHON, [MEASURE, cmd, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (!res.stdout) {
    throw new Error(`measure produced no stdout for ${cmd}: ${res.stderr}`);
  }
  const line = res.stdout.trim().split("\n").at(-1);
  const payload = JSON.parse(line);
  if (payload.exit_code !== 0) {
    throw new Error(
      `command failed (${payload.exit_code}): ${cmd} ${args.join(" ")}\n${payload.stderr}\n${payload.stdout}`,
    );
  }
  return payload;
}

function percentile(values, p) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return null;
  const k = (s.length - 1) * p;
  const f = Math.floor(k);
  const c = Math.ceil(k);
  if (f === c) return s[f];
  return s[f] + (s[c] - s[f]) * (k - f);
}

function summarize(samples) {
  const walls = samples.map((s) => s.wall_ms);
  const rss = samples.map((s) => s.peak_rss_kb);
  return {
    trials: samples.length,
    wall_ms: {
      median: percentile(walls, 0.5),
      p95: percentile(walls, 0.95),
      min: Math.min(...walls),
      max: Math.max(...walls),
      samples: walls,
    },
    peak_rss_kb: {
      median: percentile(rss, 0.5),
      p95: percentile(rss, 0.95),
      min: Math.min(...rss),
      max: Math.max(...rss),
      samples: rss,
    },
    peak_rss_mb: {
      median: percentile(rss, 0.5) / 1024,
      p95: percentile(rss, 0.95) / 1024,
    },
    stdout: samples[0].stdout.trim(),
  };
}

function parseKv(stdout) {
  const out = {};
  for (const part of stdout.trim().split(/\s+/)) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    const n = Number(v);
    out[k] = Number.isFinite(n) && v !== "" ? n : v;
  }
  return out;
}

function nearlyEqual(a, b, rel = 1e-12, abs = 1e-9) {
  if (a === b) return true;
  const diff = Math.abs(a - b);
  return diff <= abs || diff <= rel * Math.max(Math.abs(a), Math.abs(b));
}

function writePackage(dir, name, bloodFile) {
  mkdirSync(dir, { recursive: true });
  copyFileSync(bloodFile, path.join(dir, "main.blood"));
  writeFileSync(
    path.join(dir, "package.blood"),
    `Package {\n    name: "${name}"\n    version: "0.1.0"\n    entry: "${name}.main"\n}\n`,
  );
}

function compileBlood(pkgDir, outBin, mode, dbDir, cold) {
  if (cold) rmSync(dbDir, { recursive: true, force: true });
  mkdirSync(dbDir, { recursive: true });
  const flag = mode === "dev" ? "--dev" : "--release";
  return measure(BLOOD, ["--db", dbDir, "build", flag, "-o", outBin], {
    cwd: pkgDir,
  });
}

function compileBloodInDir(pkgDir, outBin, mode, dbDir, cold) {
  if (cold) rmSync(dbDir, { recursive: true, force: true });
  mkdirSync(dbDir, { recursive: true });
  const flag = mode === "dev" ? "--dev" : "--release";
  const res = spawnSync(
    PYTHON,
    [MEASURE, BLOOD, "--db", dbDir, "build", flag, "-o", outBin],
    {
      encoding: "utf8",
      cwd: pkgDir,
      env: process.env,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (!res.stdout) {
    throw new Error(`compile measure failed: ${res.stderr}`);
  }
  const payload = JSON.parse(res.stdout.trim().split("\n").at(-1));
  if (payload.exit_code !== 0) {
    throw new Error(`blood build failed: ${payload.stderr}\n${payload.stdout}`);
  }
  return payload;
}

function runTrials(label, cmd, args, trials, extraEnv = {}) {
  process.stderr.write(`  warmup ${label}\n`);
  measure(cmd, args, extraEnv);
  const samples = [];
  for (let i = 0; i < trials; i++) {
    process.stderr.write(`  trial ${i + 1}/${trials} ${label}\n`);
    samples.push(measure(cmd, args, extraEnv));
  }
  return summarize(samples);
}

function ratio(a, b) {
  if (!b) return null;
  return a / b;
}

function fmt(n, digits = 3) {
  if (n == null || !Number.isFinite(n)) return "n/a";
  return n.toFixed(digits);
}

function hardware() {
  const cpuinfo = readFileSync("/proc/cpuinfo", "utf8");
  const model = (cpuinfo.match(/model name\s+:\s+(.*)/) || [])[1] || "unknown";
  const mem = readFileSync("/proc/meminfo", "utf8");
  const memKb = Number((mem.match(/MemTotal:\s+(\d+)/) || [])[1] || 0);
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpu_model: model,
    cpu_count: os.cpus().length,
    mem_total_kb: memKb,
    mem_total_gb: memKb / 1024 / 1024,
    loadavg: os.loadavg(),
  };
}

function versions() {
  const blood = must(BLOOD, ["--version"]).stdout.trim();
  const python = must(PYTHON, ["--version"]).stdout.trim();
  let numpy = null;
  let ipython = null;
  if (existsSync(VENV_PY)) {
    const n = sh(VENV_PY, ["-c", "import numpy; print(numpy.__version__)"]);
    if (n.status === 0) numpy = n.stdout.trim();
    const i = sh(VENV_PY, ["-c", "import IPython; print(IPython.__version__)"]);
    if (i.status === 0) ipython = i.stdout.trim();
  }
  return { blood, python, numpy, ipython, node: process.version };
}

function ensureVenv() {
  if (existsSync(VENV_PY) && existsSync(VENV_IPY)) return true;
  const uv = sh("uv", ["--version"]);
  if (uv.status !== 0) return false;
  process.stderr.write("creating /tmp/dn-bench-venv with numpy + ipython\n");
  const v = sh("uv", ["venv", "--python", PYTHON, "/tmp/dn-bench-venv"]);
  if (v.status !== 0) return false;
  const p = sh("uv", [
    "pip",
    "install",
    "--python",
    VENV_PY,
    "numpy",
    "ipython",
    "ipykernel",
  ]);
  return p.status === 0;
}

function mdTable(headers, rows) {
  const head = `| ${headers.join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  return `${head}\n${sep}\n${body}`;
}

function writeReport(results) {
  const h = results.hardware;
  const v = results.versions;
  const call = results.video_callouts;
  const lines = [];
  lines.push("# Death Notes compute benchmarks");
  lines.push("");
  lines.push(
    "Honest wall-time and peak-RSS measurements of Blood 0.0.26 vs Python 3.14 on this host. Every number below was measured by `benchmarks/compute/run.mjs`.",
  );
  lines.push("");
  lines.push("## Headline video callouts");
  lines.push("");
  for (const c of call) {
    lines.push(`- **${c.title}:** ${c.text}`);
  }
  lines.push("");
  lines.push("## Host");
  lines.push("");
  lines.push(`- Hostname: \`${h.hostname}\``);
  lines.push(`- CPU: ${h.cpu_model} (${h.cpu_count} cores)`);
  lines.push(`- RAM: ${fmt(h.mem_total_gb, 2)} GiB`);
  lines.push(`- OS: ${h.platform} ${h.arch}`);
  lines.push(`- Blood: ${v.blood}`);
  lines.push(`- Python: ${v.python}`);
  lines.push(`- NumPy: ${v.numpy ?? "not installed"}`);
  lines.push(`- IPython: ${v.ipython ?? "not installed"}`);
  lines.push(`- Node: ${v.node}`);
  lines.push(
    "- Peak RSS: Linux `wait4` `ru_maxrss` (KB), cross-checked with `/proc/<pid>/status` `VmHWM`. `/usr/bin/time` is not installed on this host.",
  );
  lines.push(
    "- Timers: `time.perf_counter()` around fork/exec/wait. Median and p95 over the trial samples after one discarded warmup.",
  );
  lines.push("");

  for (const bench of results.benchmarks) {
    lines.push(`## ${bench.title}`);
    lines.push("");
    lines.push(bench.description);
    lines.push("");
    const rows = bench.runtimes.map((r) => [
      r.label,
      fmt(r.wall_ms.median, 3),
      fmt(r.wall_ms.p95, 3),
      fmt(r.peak_rss_mb.median, 2),
      r.speedup_vs_python == null ? "—" : `${fmt(r.speedup_vs_python, 2)}×`,
      r.memory_ratio_vs_python == null
        ? "—"
        : `${fmt(r.memory_ratio_vs_python, 2)}×`,
      r.verified ? "yes" : "NO",
    ]);
    lines.push(
      mdTable(
        [
          "Runtime",
          "Median ms",
          "p95 ms",
          "Peak RSS MB",
          "Speedup vs pure Python",
          "RSS ratio (Python/this)",
          "Numerics match",
        ],
        rows,
      ),
    );
    lines.push("");
    lines.push("Verified stdout:");
    lines.push("");
    for (const r of bench.runtimes) {
      lines.push(`- ${r.label}: \`${r.stdout}\``);
    }
    lines.push("");
    if (bench.compile) {
      lines.push("Compile times (Blood only):");
      lines.push("");
      lines.push(
        mdTable(
          ["Build", "Cold ms", "Warm ms", "Binary bytes"],
          bench.compile.map((c) => [
            c.label,
            fmt(c.cold_ms, 1),
            fmt(c.warm_ms, 1),
            String(c.binary_bytes),
          ]),
        ),
      );
      lines.push("");
    }
  }

  lines.push("## Method notes");
  lines.push("");
  lines.push(
    "- House GD uses the locked 12-row Death Notes dataset for the interactive workload (`n=12`, `epochs=600`, `lr=0.08`, features scaled `sqft/1000` and `beds/5`). Expected final MSE ≈ 10.64.",
  );
  lines.push(
    "- Scaled GD uses 2,000 synthetic houses × 500 epochs. The synthetic dataset is generated by the same 32-bit LCG in Blood and Python (`seed=7`).",
  );
  lines.push(
    "- Monte Carlo π uses 5,000,000 samples and the same LCG in Blood and pure Python, so `inside` counts match exactly. The NumPy row uses `numpy.random.Generator` (PCG64) and is labeled separately.",
  );
  lines.push(
    "- Blood execution times the compiled native binary, not `blood run`. Compile time is reported separately (cold `--db` vs warm `--db`).",
  );
  lines.push(
    "- Pure Python is `/usr/bin/python3.14`. NumPy and IPython run from the isolated venv `/tmp/dn-bench-venv` on the same CPython 3.14.6.",
  );
  lines.push(
    "- IPython rows time a full IPython process that executes the same script, so they include IPython startup. Jupyter kernel idle/startup footprint is measured separately under `benchmarks/footprint/`.",
  );
  lines.push(
    "- NumPy on the 12-row interactive fit is slower than pure Python because importing NumPy dominates a tiny workload. Use the scaled 2,000×500 row for the NumPy compute comparison.",
  );
  lines.push(
    "- Speedup is `pure_Python_median_ms / this_median_ms`. RSS ratio is `pure_Python_median_RSS / this_median_RSS` (values > 1 mean this runtime used less peak memory).",
  );
  lines.push("");
  lines.push("Reproduce:");
  lines.push("");
  lines.push("```sh");
  lines.push("node benchmarks/compute/run.mjs");
  lines.push("```");
  lines.push("");
  writeFileSync(path.join(HERE, "REPORT.md"), lines.join("\n"));
}

function main() {
  mkdirSync(WORK, { recursive: true });
  const haveVenv = ensureVenv();
  const hw = hardware();
  const vers = versions();
  process.stderr.write(`host ${hw.cpu_model}; ${vers.blood}; ${vers.python}\n`);

  const housePkg = path.join(WORK, "house_gd");
  const mcPkg = path.join(WORK, "monte_carlo");
  writePackage(housePkg, "house_gd", path.join(HERE, "house_gd.blood"));
  writePackage(mcPkg, "monte_carlo", path.join(HERE, "monte_carlo.blood"));

  const houseDev = path.join(WORK, "house_gd_dev");
  const houseRel = path.join(WORK, "house_gd_rel");
  const mcDev = path.join(WORK, "monte_carlo_dev");
  const mcRel = path.join(WORK, "monte_carlo_rel");

  process.stderr.write("compiling Blood binaries\n");
  const houseDevCold = compileBloodInDir(
    housePkg,
    houseDev,
    "dev",
    path.join(WORK, "db-house-dev"),
    true,
  );
  const houseDevWarm = compileBloodInDir(
    housePkg,
    houseDev,
    "dev",
    path.join(WORK, "db-house-dev"),
    false,
  );
  const houseRelCold = compileBloodInDir(
    housePkg,
    houseRel,
    "release",
    path.join(WORK, "db-house-rel"),
    true,
  );
  const houseRelWarm = compileBloodInDir(
    housePkg,
    houseRel,
    "release",
    path.join(WORK, "db-house-rel"),
    false,
  );
  const mcDevCold = compileBloodInDir(
    mcPkg,
    mcDev,
    "dev",
    path.join(WORK, "db-mc-dev"),
    true,
  );
  const mcDevWarm = compileBloodInDir(
    mcPkg,
    mcDev,
    "dev",
    path.join(WORK, "db-mc-dev"),
    false,
  );
  const mcRelCold = compileBloodInDir(
    mcPkg,
    mcRel,
    "release",
    path.join(WORK, "db-mc-rel"),
    true,
  );
  const mcRelWarm = compileBloodInDir(
    mcPkg,
    mcRel,
    "release",
    path.join(WORK, "db-mc-rel"),
    false,
  );

  const housePy = path.join(HERE, "house_gd.py");
  const houseNp = path.join(HERE, "house_gd_numpy.py");
  const mcPy = path.join(HERE, "monte_carlo.py");
  const mcNp = path.join(HERE, "monte_carlo_numpy.py");
  const ipyBoot = path.join(HERE, "ipython_boot.py");

  function ipyEnv(script, args) {
    return {
      DN_BENCH_SCRIPT: script,
      DN_BENCH_ARGS: args.join(" "),
    };
  }

  const benches = [];

  // --- interactive house GD ---
  process.stderr.write("benchmark: house GD interactive\n");
  const hiArgsB = [String(HOUSE_INTERACTIVE.n), String(HOUSE_INTERACTIVE.epochs)];
  const hi = {
    id: "house_gd_interactive",
    title: "House Price Linear Regression — Gradient Descent (12 rows × 600 epochs)",
    description:
      "Interactive Death Notes workload. Same scaled GD math in Blood and Python. Target final MSE ≈ 10.64.",
    params: HOUSE_INTERACTIVE,
    compile: [
      {
        label: "Blood --dev",
        cold_ms: houseDevCold.wall_ms,
        warm_ms: houseDevWarm.wall_ms,
        binary_bytes: statSync(houseDev).size,
      },
      {
        label: "Blood --release",
        cold_ms: houseRelCold.wall_ms,
        warm_ms: houseRelWarm.wall_ms,
        binary_bytes: statSync(houseRel).size,
      },
    ],
    runtimes: [],
  };
  const hiRuns = [
    ["Blood --dev", houseDev, hiArgsB, TRIALS_FAST, {}],
    ["Blood --release", houseRel, hiArgsB, TRIALS_FAST, {}],
    ["Pure Python 3.14", PYTHON, [housePy, ...hiArgsB], TRIALS_FAST, {}],
  ];
  if (haveVenv) {
    hiRuns.push([
      "Python + NumPy",
      VENV_PY,
      [houseNp, ...hiArgsB],
      TRIALS_FAST,
      {},
    ]);
    hiRuns.push([
      "IPython (startup + compute)",
      VENV_IPY,
      ["--quick", "--no-banner", "--colors=NoColor", "-c", `exec(open(${JSON.stringify(ipyBoot)}).read())`],
      TRIALS_FAST,
      ipyEnv(housePy, hiArgsB),
    ]);
  }
  for (const [label, cmd, args, trials, env] of hiRuns) {
    const summary = runTrials(label, cmd, args, trials, env);
    hi.runtimes.push({ id: label, label, ...summary, parsed: parseKv(summary.stdout) });
  }
  benches.push(hi);

  // --- scaled house GD ---
  process.stderr.write("benchmark: house GD scaled\n");
  const hsArgs = [String(HOUSE_SCALED.n), String(HOUSE_SCALED.epochs)];
  const hs = {
    id: "house_gd_scaled",
    title: "House Price Linear Regression — Scaled ML Workload (2,000 houses × 500 epochs)",
    description:
      "Deterministic synthetic dataset generated by the same LCG in Blood and Python. Shows compiled throughput vs interpreted Python.",
    params: HOUSE_SCALED,
    runtimes: [],
  };
  const hsRuns = [
    ["Blood --dev", houseDev, hsArgs, TRIALS_MED, {}],
    ["Blood --release", houseRel, hsArgs, TRIALS_MED, {}],
    ["Pure Python 3.14", PYTHON, [housePy, ...hsArgs], TRIALS_MED, {}],
  ];
  if (haveVenv) {
    hsRuns.push(["Python + NumPy", VENV_PY, [houseNp, ...hsArgs], TRIALS_MED, {}]);
    hsRuns.push([
      "IPython (startup + compute)",
      VENV_IPY,
      ["--quick", "--no-banner", "--colors=NoColor", "-c", `exec(open(${JSON.stringify(ipyBoot)}).read())`],
      TRIALS_MED,
      ipyEnv(housePy, hsArgs),
    ]);
  }
  for (const [label, cmd, args, trials, env] of hsRuns) {
    const summary = runTrials(label, cmd, args, trials, env);
    hs.runtimes.push({ id: label, label, ...summary, parsed: parseKv(summary.stdout) });
  }
  benches.push(hs);

  // --- monte carlo ---
  process.stderr.write("benchmark: Monte Carlo π\n");
  const mcArgs = [String(MC.samples), String(MC.seed)];
  const mc = {
    id: "monte_carlo_pi",
    title: "Monte Carlo π Estimation (5,000,000 samples)",
    description:
      "Shared 32-bit LCG in Blood and pure Python (seed 7). NumPy uses PCG64 and is labeled separately.",
    params: MC,
    compile: [
      {
        label: "Blood --dev",
        cold_ms: mcDevCold.wall_ms,
        warm_ms: mcDevWarm.wall_ms,
        binary_bytes: statSync(mcDev).size,
      },
      {
        label: "Blood --release",
        cold_ms: mcRelCold.wall_ms,
        warm_ms: mcRelWarm.wall_ms,
        binary_bytes: statSync(mcRel).size,
      },
    ],
    runtimes: [],
  };
  const mcRuns = [
    ["Blood --dev", mcDev, mcArgs, TRIALS_MED, {}],
    ["Blood --release", mcRel, mcArgs, TRIALS_MED, {}],
    ["Pure Python 3.14", PYTHON, [mcPy, ...mcArgs], TRIALS_SLOW, {}],
  ];
  if (haveVenv) {
    mcRuns.push(["Python + NumPy", VENV_PY, [mcNp, ...mcArgs], TRIALS_MED, {}]);
    mcRuns.push([
      "IPython (startup + compute)",
      VENV_IPY,
      ["--quick", "--no-banner", "--colors=NoColor", "-c", `exec(open(${JSON.stringify(ipyBoot)}).read())`],
      TRIALS_SLOW,
      ipyEnv(mcPy, mcArgs),
    ]);
  }
  for (const [label, cmd, args, trials, env] of mcRuns) {
    const summary = runTrials(label, cmd, args, trials, env);
    mc.runtimes.push({ id: label, label, ...summary, parsed: parseKv(summary.stdout) });
  }
  benches.push(mc);

  // Verify numerics and attach ratios vs pure Python.
  for (const bench of benches) {
    const py = bench.runtimes.find((r) => r.label === "Pure Python 3.14");
    if (!py) throw new Error("missing pure Python row");
    for (const r of bench.runtimes) {
      r.speedup_vs_python = ratio(py.wall_ms.median, r.wall_ms.median);
      r.memory_ratio_vs_python = ratio(py.peak_rss_kb.median, r.peak_rss_kb.median);
      if (bench.id.startsWith("house_gd")) {
        const sameCore =
          nearlyEqual(r.parsed.mse, py.parsed.mse, 1e-10, 1e-8) &&
          nearlyEqual(r.parsed.b0, py.parsed.b0, 1e-10, 1e-8) &&
          nearlyEqual(r.parsed.b_sqft, py.parsed.b_sqft, 1e-10, 1e-8) &&
          nearlyEqual(r.parsed.b_beds, py.parsed.b_beds, 1e-10, 1e-8);
        const numpyLoose =
          r.label === "Python + NumPy" &&
          nearlyEqual(r.parsed.mse, py.parsed.mse, 1e-8, 1e-6);
        r.verified = Boolean(sameCore || numpyLoose);
        if (bench.id === "house_gd_interactive") {
          r.verified = r.verified && Math.abs(r.parsed.mse - 10.64) < 0.01;
        }
      } else {
        if (r.label === "Python + NumPy") {
          r.verified = r.parsed.abs_err < 0.01 && Math.abs(r.parsed.pi - Math.PI) < 0.01;
        } else {
          r.verified =
            r.parsed.inside === py.parsed.inside &&
            nearlyEqual(r.parsed.pi, py.parsed.pi, 0, 0) &&
            r.parsed.abs_err < 0.01;
        }
      }
      if (!r.verified) {
        throw new Error(
          `numerical mismatch in ${bench.id} / ${r.label}: ${r.stdout} vs python ${py.stdout}`,
        );
      }
    }
  }

  const hiPy = hi.runtimes.find((r) => r.label === "Pure Python 3.14");
  const hiRel = hi.runtimes.find((r) => r.label === "Blood --release");
  const hiDev = hi.runtimes.find((r) => r.label === "Blood --dev");
  const hsPy = hs.runtimes.find((r) => r.label === "Pure Python 3.14");
  const hsRel = hs.runtimes.find((r) => r.label === "Blood --release");
  const hsDev = hs.runtimes.find((r) => r.label === "Blood --dev");
  const hsNp = hs.runtimes.find((r) => r.label === "Python + NumPy");
  const mcPyR = mc.runtimes.find((r) => r.label === "Pure Python 3.14");
  const mcRelR = mc.runtimes.find((r) => r.label === "Blood --release");
  const mcDevR = mc.runtimes.find((r) => r.label === "Blood --dev");
  const mcNpR = mc.runtimes.find((r) => r.label === "Python + NumPy");
  const hiIpy = hi.runtimes.find((r) => r.label === "IPython (startup + compute)");

  const video_callouts = [
    {
      title: "Interactive GD MSE",
      text: `Blood and Python both finish the 12-row / 600-epoch fit at MSE ${fmt(hiPy.parsed.mse, 2)} (target ≈ 10.64).`,
    },
    {
      title: "Scaled GD speedup",
      text: `Blood --release trains 2,000 houses × 500 epochs in ${fmt(hsRel.wall_ms.median, 2)} ms vs pure Python ${fmt(hsPy.wall_ms.median, 2)} ms (${fmt(hsRel.speedup_vs_python, 1)}× faster). Blood --dev: ${fmt(hsDev.wall_ms.median, 2)} ms (${fmt(hsDev.speedup_vs_python, 1)}×).`,
    },
    {
      title: "Monte Carlo speedup",
      text: `Blood --release estimates π from 5,000,000 darts in ${fmt(mcRelR.wall_ms.median, 2)} ms vs pure Python ${fmt(mcPyR.wall_ms.median, 2)} ms (${fmt(mcRelR.speedup_vs_python, 1)}× faster). Both land on π=${mcPyR.parsed.pi} (inside=${mcPyR.parsed.inside}).`,
    },
    {
      title: "Peak memory",
      text: `Scaled GD peak RSS: Blood --release ${fmt(hsRel.peak_rss_mb.median, 2)} MB vs pure Python ${fmt(hsPy.peak_rss_mb.median, 2)} MB (${fmt(hsRel.memory_ratio_vs_python, 2)}×). Monte Carlo: Blood --release ${fmt(mcRelR.peak_rss_mb.median, 2)} MB vs Python ${fmt(mcPyR.peak_rss_mb.median, 2)} MB (${fmt(mcRelR.memory_ratio_vs_python, 2)}×).`,
    },
  ];
  if (hsNp) {
    video_callouts.push({
      title: "NumPy scaled GD",
      text: `NumPy finishes the same 2,000×500 fit in ${fmt(hsNp.wall_ms.median, 2)} ms; Blood --release is ${fmt(ratio(hsNp.wall_ms.median, hsRel.wall_ms.median), 2)}× vs NumPy on this host.`,
    });
  }
  if (mcNpR) {
    video_callouts.push({
      title: "NumPy Monte Carlo",
      text: `NumPy PCG64 5,000,000 darts: ${fmt(mcNpR.wall_ms.median, 2)} ms, π=${mcNpR.parsed.pi}.`,
    });
  }
  if (hiIpy) {
    video_callouts.push({
      title: "IPython process RSS",
      text: `IPython executing the interactive GD script peaks at ${fmt(hiIpy.peak_rss_mb.median, 2)} MB vs Blood --dev ${fmt(hiDev.peak_rss_mb.median, 2)} MB.`,
    });
  }
  video_callouts.push({
    title: "Blood compile",
    text: `House GD compile: --dev cold ${fmt(houseDevCold.wall_ms, 0)} ms / warm ${fmt(houseDevWarm.wall_ms, 0)} ms; --release cold ${fmt(houseRelCold.wall_ms, 0)} ms / warm ${fmt(houseRelWarm.wall_ms, 0)} ms.`,
  });

  const results = {
    schema: "death-notes-compute-bench-v1",
    measured_at: new Date().toISOString(),
    hardware: hw,
    versions: vers,
    method: {
      wall_clock: "time.perf_counter around fork/exec/wait4",
      peak_rss: "wait4 ru_maxrss KB, cross-checked with /proc/<pid>/status VmHWM",
      usr_bin_time: existsSync("/usr/bin/time"),
      trials: { fast: TRIALS_FAST, medium: TRIALS_MED, slow: TRIALS_SLOW },
      warmup_discarded: 1,
      python_bin: PYTHON,
      blood_bin: BLOOD,
      venv: haveVenv ? "/tmp/dn-bench-venv" : null,
    },
    video_callouts,
    benchmarks: benches,
  };

  writeFileSync(path.join(HERE, "results.json"), JSON.stringify(results, null, 2) + "\n");
  writeReport(results);
  process.stderr.write(`wrote ${path.join(HERE, "results.json")}\n`);
  process.stderr.write(`wrote ${path.join(HERE, "REPORT.md")}\n`);
  for (const c of video_callouts) {
    process.stderr.write(`CALLOUT ${c.title}: ${c.text}\n`);
  }
}

main();
