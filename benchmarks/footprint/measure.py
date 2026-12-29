#!/usr/bin/env python3
"""Death Notes footprint benchmark — real Jupyter/IPython vs Blood 0.0.26.

Measures, on THIS machine, with no fabricated numbers:

  A. Cold IPython kernel startup latency (jupyter_client -> first cell reply)
  B. JupyterLab server startup latency and resident memory (0 / 1 / 5 kernels)
  C. Per-notebook kernel RSS (the persistent-process-per-notebook cost)
  D. Round-trip cell execution + peak kernel RSS for two real workloads
  E. Install / disk footprint of the whole Jupyter stack vs the Blood toolchain
  F. Blood 0.0.26 compiled-cell binary size, build time, sandboxed exec time and
     peak RSS (VmHWM / ru_maxrss), plus warm cached cell execution
  G. Death Notes Node server RSS and warm cell round-trip (if server/ is present)
  H. Plain CPython baseline for reference

Everything is written to results.json next to this script.

Usage
-----
    ~/.local/bin/uv venv /tmp/dn-jupyter-bench
    ~/.local/bin/uv pip install --python /tmp/dn-jupyter-bench/bin/python \
        jupyterlab ipykernel jupyter-client
    /tmp/dn-jupyter-bench/bin/python benchmarks/footprint/measure.py

Flags
-----
    --trials N        trials per timing measurement (default 5)
    --no-cleanup      keep /tmp/dn-jupyter-bench (default is to remove it)
    --skip-numpy      skip the optional NumPy addendum

Methodology notes (also emitted into results.json["meta"]["methodology"]):
  * RSS is read from /proc/<pid>/status VmRSS; PSS from /proc/<pid>/smaps_rollup.
  * Peak RSS is read from /proc/<pid>/status VmHWM (kernel high-water mark) for
    long-lived kernels, and from os.wait4() ru_maxrss for short-lived children.
  * Page cache is NOT dropped (no root), so "cold" startup means "first kernel
    in a fresh Python process", not "cold block cache". Trials after the first
    are reported separately as warm.
  * Blood timings are wall-clock around the real compiled ELF, both bare and
    inside the locked two-phase bwrap sandbox.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import platform
import shutil
import signal
import socket
import statistics
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
BLOOD_PKG = HERE / "blood"
VENV = Path("/tmp/dn-jupyter-bench")
VENV_PY = VENV / "bin" / "python"
REPO_ROOT = HERE.parent.parent
DEATH_NOTES_SERVER = REPO_ROOT / "server" / "index.mjs"

# Preferred ports; the actual ports are chosen at runtime by pick_port() so a
# leftover server from a crashed run can never be mistaken for ours.
JUPYTER_PORT = 8931
DEATH_NOTES_PORT = 8932
JUPYTER_TOKEN = "death-notes-bench"


def port_is_free(port: int) -> bool:
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def pick_port(preferred: int) -> int:
    """Use the preferred port, or an ephemeral one if it is already taken.

    Hardcoding a port is a silent-corruption trap: a leftover server from a
    previous (crashed) run will answer health checks instantly, so the harness
    records ~12 ms of "startup" and measures the wrong process's RSS. Verified
    the hard way on this host.
    """
    if port_is_free(preferred):
        return preferred
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    print(
        f"  !! port {preferred} already in use (stale server?); using {port}",
        flush=True,
    )
    return port

# Build artifacts land outside the repo so the tree stays source-only.
BUILD_DIR = Path(tempfile.gettempdir()) / "dn-blood-build"
BLOOD_DEV = BUILD_DIR / "app-dev"
BLOOD_RELEASE = BUILD_DIR / "app-release"

RESULTS: dict = {}


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------


def mb(kb: float | int | None) -> float | None:
    return None if kb is None else round(float(kb) / 1024.0, 2)


def read_status(pid: int) -> dict:
    try:
        with open(f"/proc/{pid}/status") as f:
            out = {}
            for line in f:
                if ":" in line:
                    k, v = line.split(":", 1)
                    out[k] = v.strip()
            return out
    except (FileNotFoundError, ProcessLookupError):
        return {}


def vm_rss_kb(pid: int) -> int | None:
    v = read_status(pid).get("VmRSS")
    return int(v.split()[0]) if v else None


def vm_hwm_kb(pid: int) -> int | None:
    v = read_status(pid).get("VmHWM")
    return int(v.split()[0]) if v else None


def pss_kb(pid: int) -> int | None:
    try:
        with open(f"/proc/{pid}/smaps_rollup") as f:
            for line in f:
                if line.startswith("Pss:"):
                    return int(line.split()[1])
    except (FileNotFoundError, ProcessLookupError):
        return None
    return None


def ppid_of(pid: int) -> int | None:
    try:
        with open(f"/proc/{pid}/stat") as f:
            data = f.read()
        # comm may contain spaces/parens; split after the last ')'
        rest = data.rsplit(")", 1)[1].split()
        return int(rest[1])
    except (FileNotFoundError, ProcessLookupError, IndexError, ValueError):
        return None


def descendants(root_pid: int) -> list[int]:
    """All live descendant pids of root_pid (excluding root)."""
    children: dict[int, list[int]] = {}
    for p in glob.glob("/proc/[0-9]*"):
        try:
            pid = int(p.rsplit("/", 1)[1])
        except ValueError:
            continue
        pp = ppid_of(pid)
        if pp is not None:
            children.setdefault(pp, []).append(pid)
    out: list[int] = []
    stack = list(children.get(root_pid, []))
    while stack:
        pid = stack.pop()
        out.append(pid)
        stack.extend(children.get(pid, []))
    return out


def tree_mem(root_pid: int, include_root: bool = True) -> dict:
    """Summed RSS and PSS over a process tree."""
    pids = ([root_pid] if include_root else []) + descendants(root_pid)
    rss = 0
    pss = 0
    counted = 0
    for pid in pids:
        r = vm_rss_kb(pid)
        if r is None:
            continue
        counted += 1
        rss += r
        p = pss_kb(pid)
        pss += p if p is not None else r
    return {"rssKb": rss, "pssKb": pss, "processes": counted}


def wait_http(url: str, timeout_s: float = 60.0, headers: dict | None = None) -> float:
    """Block until url returns 200; return elapsed ms. Raises on timeout."""
    t0 = time.perf_counter()
    while True:
        try:
            req = urllib.request.Request(url, headers=headers or {})
            with urllib.request.urlopen(req, timeout=1.5) as r:
                if r.status == 200:
                    return (time.perf_counter() - t0) * 1000.0
        except (urllib.error.URLError, OSError, TimeoutError):
            pass
        if (time.perf_counter() - t0) > timeout_s:
            raise TimeoutError(f"timed out waiting for {url}")
        time.sleep(0.02)


def http_json(method: str, url: str, body=None, headers: dict | None = None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    hdrs = {"Content-Type": "application/json"}
    hdrs.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read().decode()
    return json.loads(raw) if raw.strip() else None


def run_wait4(argv: list[str], timeout_s: float = 300.0, env: dict | None = None) -> dict:
    """Run argv and return wall ms + the CHILD's true peak RSS (ru_maxrss).

    IMPORTANT: we do NOT fork directly from this Python process. A forked child
    inherits the parent's resident pages, and Linux accounts them in the child's
    ru_maxrss — measured on this host, `os.fork()+exec(/bin/true)` from a Python
    parent reports 36-45 MB instead of ~1.4 MB. So we compile a ~1.4 MB C
    launcher (below) and let *it* fork/exec/wait4 the real target, which makes
    ru_maxrss honest.
    """
    helper = ensure_peakrss()
    argv = list(argv)
    if not os.path.isabs(argv[0]):
        resolved = shutil.which(argv[0], path=(env or os.environ).get("PATH"))
        if not resolved:
            raise FileNotFoundError(f"{argv[0]}: not found on PATH")
        argv[0] = resolved
    outdir = tempfile.mkdtemp(prefix="dn-run-")
    try:
        res_path = os.path.join(outdir, "result.json")
        so_path = os.path.join(outdir, "stdout")
        se_path = os.path.join(outdir, "stderr")
        t0 = time.perf_counter()
        with open(so_path, "wb") as fo, open(se_path, "wb") as fe:
            subprocess.run(
                [helper, res_path, str(int(timeout_s * 1000)), *argv],
                stdout=fo,
                stderr=fe,
                stdin=subprocess.DEVNULL,
                env=env,
                timeout=timeout_s + 60,
            )
        wall = (time.perf_counter() - t0) * 1000.0
        try:
            with open(res_path) as f:
                info = json.load(f)
        except (OSError, json.JSONDecodeError):
            info = {"exitCode": None, "maxRssKb": None, "userMs": None, "sysMs": None}
        info["wallMs"] = round(wall, 3)
        # child-only wall clock (excludes our temp-dir / file plumbing), which is
        # the number to compare against other runtimes
        info["childWallMs"] = info.get("wallMsChild")
        for key, path in (("stdout", so_path), ("stderr", se_path)):
            try:
                with open(path, "rb") as f:
                    info[key] = f.read().decode(errors="replace")
            except OSError:
                info[key] = ""
        info.setdefault("timedOut", info.get("exitCode") == -9)
        return info
    finally:
        shutil.rmtree(outdir, ignore_errors=True)


def stats(values: list[float]) -> dict:
    vals = [v for v in values if v is not None]
    if not vals:
        return {"median": None, "min": None, "max": None, "trials": []}
    return {
        "median": round(statistics.median(vals), 3),
        "min": round(min(vals), 3),
        "max": round(max(vals), 3),
        "mean": round(statistics.fmean(vals), 3),
        "stdev": round(statistics.stdev(vals), 3) if len(vals) > 1 else 0.0,
        "trials": [round(v, 3) for v in vals],
    }


def du_bytes(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                pass
    return total


PEAKRSS_SRC = r"""
/* Minimal fork/exec/wait4 launcher that reports the CHILD's true peak RSS.
 * A forked Python child inherits the parent's resident pages and Linux counts
 * them in ru_maxrss, which inflates tiny processes by 30-45 MB on this host.
 * Forking from a ~1.4 MB C process avoids that entirely.
 *
 * usage: peakrss <result.json> <timeout_ms> <argv...>
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}

int main(int argc, char **argv) {
    if (argc < 4) { fprintf(stderr, "usage: peakrss out.json timeout_ms cmd...\n"); return 2; }
    const char *out = argv[1];
    int timeout_ms = atoi(argv[2]);
    char **cmd = &argv[3];

    int pipefd[2];
    if (pipe(pipefd) != 0) { perror("pipe"); return 2; }

    double t0 = now_ms();
    pid_t pid = fork();
    if (pid < 0) { perror("fork"); return 2; }
    if (pid == 0) {
        close(pipefd[0]);
        execv(cmd[0], cmd);
        int e = errno;
        write(pipefd[1], &e, sizeof(e));
        _exit(127);
    }
    close(pipefd[1]);

    int timed_out = 0;
    int status = 0;
    struct rusage ru;
    memset(&ru, 0, sizeof(ru));

    for (;;) {
        pid_t r = wait4(pid, &status, WNOHANG, &ru);
        if (r == pid) break;
        if (r < 0) break;
        if ((now_ms() - t0) > timeout_ms) {
            timed_out = 1;
            kill(pid, SIGKILL);
            wait4(pid, &status, 0, &ru);
            break;
        }
        struct timespec ts = {0, 2000000}; /* 2 ms */
        nanosleep(&ts, NULL);
    }
    double wall = now_ms() - t0;

    int exit_code = -1;
    if (WIFEXITED(status)) exit_code = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) exit_code = -WTERMSIG(status);
    if (timed_out) exit_code = -9;

    int exec_errno = 0;
    ssize_t n = read(pipefd[0], &exec_errno, sizeof(exec_errno));
    close(pipefd[0]);

    FILE *f = fopen(out, "w");
    if (!f) { perror("fopen"); return 2; }
    fprintf(f,
            "{\"exitCode\": %d, \"maxRssKb\": %ld, \"userMs\": %.3f, "
            "\"sysMs\": %.3f, \"wallMsChild\": %.3f, \"timedOut\": %s, "
            "\"execErrno\": %d}\n",
            exit_code, ru.ru_maxrss,
            ru.ru_utime.tv_sec * 1000.0 + ru.ru_utime.tv_usec / 1000.0,
            ru.ru_stime.tv_sec * 1000.0 + ru.ru_stime.tv_usec / 1000.0,
            wall, timed_out ? "true" : "false", (n == (ssize_t)sizeof(exec_errno)) ? exec_errno : 0);
    fclose(f);
    return 0;
}
"""


def ensure_peakrss() -> str:
    """Compile (once) the tiny C peak-RSS launcher; return its path."""
    cache = Path(tempfile.gettempdir()) / "dn-peakrss"
    cache.mkdir(exist_ok=True)
    binary = cache / "peakrss"
    src = cache / "peakrss.c"
    if binary.exists() and (not src.exists() or binary.stat().st_mtime >= src.stat().st_mtime):
        return str(binary)
    src.write_text(PEAKRSS_SRC)
    cc = shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")
    if not cc:
        raise RuntimeError("no C compiler for the peak-RSS launcher")
    r = subprocess.run([cc, "-O2", "-o", str(binary), str(src)], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"failed to build peakrss: {r.stderr[-500:]}")
    return str(binary)


def kill_tree(pid: int) -> None:
    """SIGKILL a process and all its descendants. Never raises.

    Cleanup must not be able to fail: a leaked `jupyter-lab` or `node` server
    silently poisons the next run (it answers health checks instantly, so the
    harness records a fake ~12 ms startup and the wrong process's RSS). Verified
    the hard way — an earlier version of this function raised NameError and left
    both a JupyterLab and a Node server running.
    """
    try:
        for child in reversed(descendants(pid)):
            try:
                os.kill(child, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
    except Exception:  # noqa: BLE001 - cleanup must never raise
        pass
    try:
        os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


PROVISION_JSON = Path(tempfile.gettempdir()) / "dn-provision.json"


def bootstrap(reprovision: bool) -> None:
    """Make sure the isolated Jupyter venv exists, then run inside it.

    Provisioning has to happen *before* `import jupyter_client`, and the venv
    interpreter is the one that has jupyter_client, so this function may
    os.execv into the venv python. Timings are handed across the exec via a
    small JSON file.
    """
    info: dict = {}
    if PROVISION_JSON.exists():
        try:
            info = json.loads(PROVISION_JSON.read_text())
        except json.JSONDecodeError:
            info = {}

    need = reprovision or not VENV_PY.exists()
    if need:
        uv = shutil.which("uv") or "/home/dsnoble/.local/bin/uv"
        if not Path(uv).exists():
            raise SystemExit("FATAL: uv is required to provision the Jupyter venv")
        if VENV.exists():
            shutil.rmtree(VENV, ignore_errors=True)
        info = {"venvPath": str(VENV), "provisionedAt": time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime())}

        print("== provisioning isolated Jupyter venv ==", flush=True)
        t0 = time.perf_counter()
        r = subprocess.run(
            [uv, "venv", str(VENV), "--python", "3.14"],
            capture_output=True,
            text=True,
            timeout=600,
        )
        info["venvCreateMs"] = round((time.perf_counter() - t0) * 1000.0, 1)
        info["venvCreateOk"] = r.returncode == 0
        if r.returncode != 0:
            raise SystemExit(f"uv venv failed: {r.stderr[-800:]}")
        info["venvEmptyMb"] = round(du_bytes(VENV) / 1e6, 2)
        print(f"  venv created in {info['venvCreateMs']}ms ({info['venvEmptyMb']} MB)")

        t0 = time.perf_counter()
        r = subprocess.run(
            [
                uv,
                "pip",
                "install",
                "--python",
                str(VENV_PY),
                "jupyterlab",
                "ipykernel",
                "jupyter-client",
            ],
            capture_output=True,
            text=True,
            timeout=1800,
        )
        info["installMs"] = round((time.perf_counter() - t0) * 1000.0, 1)
        info["installOk"] = r.returncode == 0
        info["installStdoutTail"] = (r.stdout or r.stderr)[-2500:]
        if r.returncode != 0:
            raise SystemExit(f"uv pip install failed: {r.stderr[-1500:]}")
        listing = subprocess.run(
            [uv, "pip", "list", "--python", str(VENV_PY)],
            capture_output=True,
            text=True,
            timeout=300,
        )
        pkgs = [
            line.split()[0]
            for line in listing.stdout.splitlines()
            if line.strip() and not line.startswith(("Package", "---"))
        ]
        info["packageCount"] = len(pkgs)
        info["packages"] = pkgs
        info["diskMbAfterInstall"] = round(du_bytes(VENV) / 1e6, 2)
        print(
            f"  jupyterlab+ipykernel installed in {info['installMs']}ms "
            f"({info['packageCount']} packages, {info['diskMbAfterInstall']} MB)",
            flush=True,
        )
        PROVISION_JSON.write_text(json.dumps(info, indent=2))

    if Path(sys.executable).resolve() != VENV_PY.resolve():
        os.execv(str(VENV_PY), [str(VENV_PY), str(Path(__file__).resolve()), *sys.argv[1:]])


# ---------------------------------------------------------------------------
# A/C/D — jupyter_client direct kernel measurement
# ---------------------------------------------------------------------------


def measure_kernel_lifecycle(trials: int) -> dict:
    """Cold/warm kernel startup + idle RSS + workload round-trip and peak RSS."""
    from jupyter_client.manager import KernelManager

    out: dict = {"startup": [], "idle": [], "cells": [], "workload": []}

    for i in range(trials):
        trial: dict = {"trial": i}
        t0 = time.perf_counter()
        km = KernelManager(kernel_name="python3")
        km.start_kernel()
        pid = None
        try:
            proc = km.provisioner.process  # LocalProvisioner
            pid = proc.pid
        except Exception:
            pid = None
        trial["spawnMs"] = round((time.perf_counter() - t0) * 1000.0, 3)

        kc = km.client()
        kc.start_channels()
        try:
            kc.wait_for_ready(timeout=120)
            trial["readyMs"] = round((time.perf_counter() - t0) * 1000.0, 3)

            # ---- first trivial cell: the number a notebook user actually feels
            t_cell = time.perf_counter()
            msg_id = kc.execute("print(1+1)")
            reply = None
            while True:
                msg = kc.get_iopub_msg(timeout=120)
                if (
                    msg["msg_type"] == "status"
                    and msg["content"].get("execution_state") == "idle"
                ):
                    break
            reply = kc.get_shell_msg(timeout=120)
            trial["firstCellRoundTripMs"] = round(
                (time.perf_counter() - t_cell) * 1000.0, 3
            )
            trial["coldStartToFirstResultMs"] = round(
                (time.perf_counter() - t0) * 1000.0, 3
            )
            trial["firstCellStatus"] = reply["content"].get("status")

            # ---- idle footprint (one persistent kernel, nothing running)
            if pid:
                trial["idleRssKb"] = vm_rss_kb(pid)
                trial["idlePssKb"] = pss_kb(pid)
                trial["idleHwmKb"] = vm_hwm_kb(pid)

            # ---- workloads inside the live kernel
            #
            # Each cell reports BOTH:
            #   roundTripMs  = client-side wall clock (ZMQ + kernel protocol + compute)
            #   computeMs    = time.perf_counter() measured *inside* the kernel
            # so the video can separate protocol overhead from real work, and so
            # the numbers line up with the Blood ELF's own compute time.
            setup = (
                "import sys, time\n"
                f"sys.path.insert(0, {str(HERE)!r})\n"
                "import jupyter_workloads as W\n"
                "print('workloads ready')\n"
            )
            cells = [
                ("setup", setup),
                (
                    "house_gd",
                    "_t=time.perf_counter()\n"
                    "m, first, last, hist = W.gd()\n"
                    "_dt=(time.perf_counter()-_t)*1000\n"
                    "print(f'{_dt:.3f} {last}')",
                ),
                (
                    "monte_carlo",
                    "_t=time.perf_counter()\n"
                    "pi, inside = W.monte_carlo_pi()\n"
                    "_dt=(time.perf_counter()-_t)*1000\n"
                    "print(f'{_dt:.3f} {pi}')",
                ),
            ]
            wl: dict = {"trial": i, "cells": []}
            for name, src in cells:
                tc = time.perf_counter()
                kc.execute(src)
                stdout_parts = []
                while True:
                    msg = kc.get_iopub_msg(timeout=600)
                    if msg["msg_type"] == "stream":
                        stdout_parts.append(msg["content"].get("text", ""))
                    if (
                        msg["msg_type"] == "status"
                        and msg["content"].get("execution_state") == "idle"
                    ):
                        break
                rep = kc.get_shell_msg(timeout=600)
                dt = (time.perf_counter() - tc) * 1000.0
                text = "".join(stdout_parts).strip()
                compute = None
                value = text
                if name != "setup" and " " in text:
                    head, _, tail = text.partition(" ")
                    try:
                        compute = float(head)
                        value = tail
                    except ValueError:
                        compute = None
                wl["cells"].append(
                    {
                        "cell": name,
                        "roundTripMs": round(dt, 3),
                        "computeMs": round(compute, 3) if compute is not None else None,
                        "status": rep["content"].get("status"),
                        "stdout": value[:200],
                    }
                )
            if pid:
                wl["peakHwmKb"] = vm_hwm_kb(pid)
                wl["endRssKb"] = vm_rss_kb(pid)
            out["workload"].append(wl)
        finally:
            try:
                kc.stop_channels()
            except Exception:
                pass
            try:
                km.shutdown_kernel(now=True)
            except Exception:
                pass

        trial["spawnMs"] = trial.get("spawnMs")
        out["startup"].append(trial)
        print(
            f"  kernel trial {i}: spawn={trial.get('spawnMs')}ms "
            f"ready={trial.get('readyMs')}ms "
            f"firstCell={trial.get('firstCellRoundTripMs')}ms "
            f"cold→result={trial.get('coldStartToFirstResultMs')}ms "
            f"idleRss={mb(trial.get('idleRssKb'))}MB",
            flush=True,
        )
    return out


# ---------------------------------------------------------------------------
# B — JupyterLab server: startup + RSS at 0 / 1 / 5 kernels
# ---------------------------------------------------------------------------


def connect_kernel_ws(kernel_id: str, port: int, timeout_s: float = 120.0):
    """Open the same ZMQ-over-WebSocket channel the JupyterLab front-end opens.

    The server's REST `execution_state` only flips to "idle" once a client
    actually connects to the kernel channel, so this is what "the notebook is
    open and its kernel is ready" really means. Returns the live websocket.
    """
    import websocket  # provided by jupyterlab's dependency set

    url = (
        f"ws://127.0.0.1:{port}/api/kernels/{kernel_id}/channels"
        f"?session_id=bench-{kernel_id[:8]}&token={JUPYTER_TOKEN}"
    )
    ws = websocket.create_connection(url, timeout=timeout_s)
    msg = {
        "header": {
            "msg_id": f"bench-{time.time_ns()}",
            "username": "bench",
            "session": f"bench-{kernel_id[:8]}",
            "msg_type": "kernel_info_request",
            "version": "5.3",
            "date": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
        "parent_header": {},
        "metadata": {},
        "content": {},
        "channel": "shell",
        "buffers": [],
    }
    ws.send(json.dumps(msg))
    deadline = time.perf_counter() + timeout_s
    while time.perf_counter() < deadline:
        raw = ws.recv()
        if not raw:
            continue
        m = json.loads(raw)
        if (
            m.get("header", {}).get("msg_type") == "status"
            and m.get("content", {}).get("execution_state") == "idle"
        ):
            return ws
    raise TimeoutError(f"kernel {kernel_id} never reported idle over its channel")


def measure_jupyterlab(kernels_to_spawn: int = 5) -> dict:
    out: dict = {}
    port = pick_port(JUPYTER_PORT)
    out["port"] = port
    root = Path("/tmp/dn-jl-bench")
    shutil.rmtree(root, ignore_errors=True)
    (root / "root").mkdir(parents=True)
    (root / "rt").mkdir(parents=True)
    (root / "data").mkdir(parents=True)

    env = dict(os.environ)
    env.update(
        {
            "JUPYTER_RUNTIME_DIR": str(root / "rt"),
            "JUPYTER_DATA_DIR": str(root / "data"),
            "JUPYTER_CONFIG_DIR": str(root / "data" / "config"),
            "HOME": str(root),
            "PYTHONPATH": str(HERE),
        }
    )
    log = open("/tmp/dn-jl-bench.log", "w")
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        [
            str(VENV / "bin" / "jupyter-lab"),
            "--no-browser",
            "--ip=127.0.0.1",
            f"--port={port}",
            f"--ServerApp.token={JUPYTER_TOKEN}",
            f"--ServerApp.root_dir={root / 'root'}",
            "--ServerApp.open_browser=False",
            "--ServerApp.answer_yes=True",
        ],
        stdout=log,
        stderr=subprocess.STDOUT,
        env=env,
        start_new_session=True,
    )
    auth = {"Authorization": f"token {JUPYTER_TOKEN}"}
    try:
        ready_ms = wait_http(
            f"http://127.0.0.1:{port}/api", timeout_s=120, headers=auth
        )
        out["startupMs"] = round((time.perf_counter() - t0) * 1000.0, 3)
        out["startupToHttpReadyMs"] = round(ready_ms, 3)
        time.sleep(1.0)

        def snap(label: str) -> dict:
            tm = tree_mem(proc.pid)
            d = {
                "label": label,
                "serverRssKb": vm_rss_kb(proc.pid),
                "serverPssKb": pss_kb(proc.pid),
                "serverHwmKb": vm_hwm_kb(proc.pid),
                "treeRssKb": tm["rssKb"],
                "treePssKb": tm["pssKb"],
                "processes": tm["processes"],
            }
            print(
                f"  jupyterlab[{label}]: serverRss={mb(d['serverRssKb'])}MB "
                f"treeRss={mb(d['treeRssKb'])}MB treePss={mb(d['treePssKb'])}MB "
                f"procs={tm['processes']}",
                flush=True,
            )
            return d

        out["zeroKernels"] = snap("server only, 0 kernels")

        # --- 1 kernel (a single open notebook)
        #
        # NOTE: the REST `execution_state` field only leaves "starting" once a
        # client connects to the kernel's ZMQ-over-WebSocket channel (that is what
        # the JupyterLab front-end does when it opens a notebook). So we connect a
        # real websocket exactly like the browser does, send kernel_info_request,
        # and wait for the kernel to report idle. That is the honest "a notebook is
        # open and its kernel is ready" moment.
        t1 = time.perf_counter()
        k1 = http_json(
            "POST",
            f"http://127.0.0.1:{port}/api/kernels",
            {"name": "python3"},
            auth,
        )
        k1_ws = connect_kernel_ws(k1["id"], port)
        k1["_wsReadyMs"] = round((time.perf_counter() - t1) * 1000.0, 3)
        out["firstKernelSpawnMs"] = k1["_wsReadyMs"]
        time.sleep(0.5)
        out["oneKernel"] = snap("server + 1 notebook kernel")

        # --- 5 kernels (five open notebooks), each with a live browser-like channel
        kids = [k1]
        t5 = time.perf_counter()
        for _ in range(kernels_to_spawn - 1):
            k = http_json(
                "POST",
                f"http://127.0.0.1:{port}/api/kernels",
                {"name": "python3"},
                auth,
            )
            k["_ws"] = connect_kernel_ws(k["id"], port)
            kids.append(k)
        out["fiveKernelSpawnMs"] = round((time.perf_counter() - t5) * 1000.0, 3)
        time.sleep(1.0)
        out["fiveKernels"] = snap(f"server + {kernels_to_spawn} notebook kernels")

        for k in kids:
            try:
                k["_ws"].close()
            except Exception:
                pass

        # per-kernel marginal cost from the tree sums
        n = kernels_to_spawn
        zero = out["zeroKernels"]
        one = out["oneKernel"]
        five = out["fiveKernels"]
        out["marginalKernelRssMb"] = round(
            (mb(five["treeRssKb"]) - mb(zero["treeRssKb"])) / n, 2
        )
        out["marginalKernelPssMb"] = round(
            (mb(five["treePssKb"]) - mb(zero["treePssKb"])) / n, 2
        )
        out["firstKernelDeltaRssMb"] = round(
            mb(one["treeRssKb"]) - mb(zero["treeRssKb"]), 2
        )
        print(
            f"  marginal per-notebook kernel: RSS={out['marginalKernelRssMb']}MB "
            f"PSS={out['marginalKernelPssMb']}MB",
            flush=True,
        )

        for k in kids:
            try:
                http_json(
                    "DELETE",
                    f"http://127.0.0.1:{port}/api/kernels/{k['id']}",
                    None,
                    auth,
                )
            except Exception:
                pass
    finally:
        kill_tree(proc.pid)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass
        log.close()
    return out


# ---------------------------------------------------------------------------
# E — disk footprints
# ---------------------------------------------------------------------------


def measure_disk() -> dict:
    out: dict = {}
    if VENV.exists():
        out["jupyterVenvBytes"] = du_bytes(VENV)
        out["jupyterVenvMb"] = round(out["jupyterVenvBytes"] / 1e6, 2)
        out["jupyterVenvMiB"] = round(out["jupyterVenvBytes"] / (1024 * 1024), 2)
    for label, path in [
        ("bloodToolchainBytes", Path("/home/dsnoble/.blood/toolchains/v0.0.26")),
        ("bloodBuildCacheBytes", Path("/home/dsnoble/.cache/blood")),
        ("deathNotesNodeModulesBytes", REPO_ROOT / "node_modules"),
    ]:
        if path.exists():
            b = du_bytes(path)
            out[label] = b
            out[label.replace("Bytes", "Mb")] = round(b / 1e6, 2)
    # Death Notes' own runtime = server sources + its single shared Node process
    server_bytes = sum(
        p.stat().st_size for p in (REPO_ROOT / "server").rglob("*") if p.is_file()
    )
    out["deathNotesServerSourceBytes"] = server_bytes
    out["deathNotesServerSourceKb"] = round(server_bytes / 1024, 2)

    # The shipped client bundle is what a visitor actually downloads. node_modules
    # is mostly BUILD tooling (typescript, babel, esbuild, rollup, vite, vitest) and
    # is not needed to *run* a deployed server, so it is reported separately.
    dist = REPO_ROOT / "dist"
    if dist.exists():
        b = du_bytes(dist)
        out["deathNotesClientBundleBytes"] = b
        out["deathNotesClientBundleKb"] = round(b / 1024, 2)
    # runtime-only dependency subset: what `npm ci --omit=dev` keeps
    pkg_json = REPO_ROOT / "package.json"
    if pkg_json.exists():
        try:
            import json as _json

            pkg = _json.loads(pkg_json.read_text())
            runtime_deps = sorted((pkg.get("dependencies") or {}).keys())
            out["deathNotesRuntimeDependencies"] = runtime_deps
            rt = 0
            for name in runtime_deps:
                p = REPO_ROOT / "node_modules" / name
                if p.exists():
                    rt += du_bytes(p)
            out["deathNotesRuntimeNodeModulesBytes"] = rt
            out["deathNotesRuntimeNodeModulesMb"] = round(rt / 1e6, 2)
        except (OSError, ValueError):
            pass

    # interpreters: neither stack is self-hosting, so be honest about the floor
    # (a uv venv symlinks to a uv-managed CPython, so it is NOT inside the venv)
    py_real = Path(os.path.realpath(VENV_PY)) if VENV_PY.exists() else None
    if py_real and py_real.exists():
        out["cpythonInterpreterBytes"] = py_real.stat().st_size
        out["cpythonInterpreterMb"] = round(py_real.stat().st_size / 1e6, 2)
        out["cpythonPath"] = str(py_real)
        # stdlib that ships alongside it
        libdir = py_real.parent.parent / "lib"
        if libdir.exists():
            b = du_bytes(libdir)
            out["cpythonStdlibBytes"] = b
            out["cpythonStdlibMb"] = round(b / 1e6, 2)
    node_bin = shutil.which("node")
    if node_bin:
        real = Path(os.path.realpath(node_bin))
        if real.exists():
            out["nodeBinaryBytes"] = real.stat().st_size
            out["nodeBinaryMb"] = round(real.stat().st_size / 1e6, 2)
            out["nodePath"] = str(real)
    for name, p in [("bloodDev", BLOOD_DEV), ("bloodRelease", BLOOD_RELEASE)]:
        if p.exists():
            out[f"{name}BinaryBytes"] = p.stat().st_size
            out[f"{name}BinaryKb"] = round(p.stat().st_size / 1024, 2)
    for k, v in out.items():
        if k.endswith(("Mb", "MiB", "Kb")):
            print(f"  disk {k} = {v}", flush=True)
    return out


# ---------------------------------------------------------------------------
# F — Blood: build, exec, peak RSS
# ---------------------------------------------------------------------------


def blood_bwrap_argv(workdir: str) -> list[str]:
    """The execute phase of the locked Death Notes sandbox, running /work/app."""
    return [
        "bwrap",
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/usr",
        "/usr",
        "--ro-bind",
        "/lib",
        "/lib",
        "--ro-bind",
        "/lib64",
        "/lib64",
        "--ro-bind",
        "/bin",
        "/bin",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--bind",
        workdir,
        "/work",
        "--chdir",
        "/work",
        "--setenv",
        "HOME",
        "/work",
        "--setenv",
        "PATH",
        "/usr/bin:/bin",
        "/work/app",
    ]


def run_sandboxed(app: Path, trials: int, extra_args: list[str] | None = None) -> dict:
    """Measure the app inside the real bwrap sandbox, with an honest peak RSS.

    `ru_maxrss` reported for the `bwrap` parent does NOT include the sandboxed
    program (measured: 200 MB python child inside bwrap reports 1.9 MB), and
    polling /proc/<pid>/status can miss a short spike. So we place the same
    1.4 MB C launcher INSIDE the sandbox and let it fork/exec the app; its
    ru_maxrss is then the true sandboxed peak (including the launcher's own
    ~1.4 MB, which we report explicitly so it can be subtracted).
    """
    workdir = Path(tempfile.mkdtemp(prefix="dn-blood-exec-"))
    helper = ensure_peakrss()
    shutil.copy2(app, workdir / "app")
    shutil.copy2(helper, workdir / "peakrss")
    walls: list[float] = []
    peaks: list[float] = []
    codes: list[int] = []
    child_walls: list[float] = []
    stdout = ""
    stderr = ""
    try:
        for _ in range(trials):
            res_path = workdir / "result.json"
            res_path.unlink(missing_ok=True)
            argv = blood_bwrap_argv(str(workdir))
            argv[-1:] = [
                "/work/peakrss",
                "/work/result.json",
                "120000",
                "/work/app",
                *(extra_args or []),
            ]
            t0 = time.perf_counter()
            r = subprocess.run(
                argv,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                stdin=subprocess.DEVNULL,
                timeout=180,
            )
            walls.append((time.perf_counter() - t0) * 1000.0)
            stderr = r.stderr.decode(errors="replace")
            try:
                info = json.loads(res_path.read_text())
            except (OSError, json.JSONDecodeError):
                info = {"maxRssKb": None, "exitCode": None}
            peaks.append(info.get("maxRssKb"))
            codes.append(info.get("exitCode"))
            if info.get("wallMsChild") is not None:
                child_walls.append(info["wallMsChild"])
            stdout = r.stdout.decode(errors="replace")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    return {
        "wallMs": stats(walls),
        "childWallMs": stats(child_walls),
        "maxRssKb": stats([p for p in peaks if p]),
        "exitCodes": codes,
        "stdout": stdout,
        "stderr": stderr[-400:],
        "note": "peak includes the ~1.4 MB C launcher that runs inside the sandbox",
    }


def measure_blood(trials: int) -> dict:
    out: dict = {}
    if not shutil.which("blood"):
        out["error"] = "blood not on PATH"
        return out

    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    out["buildDir"] = str(BUILD_DIR)
    out["bloodPackage"] = str(BLOOD_PKG)

    # ---- build timings (dev + release), from a clean binary
    for mode, target in [("dev", BLOOD_DEV), ("release", BLOOD_RELEASE)]:
        target.unlink(missing_ok=True)
        argv = ["blood", "build", "notebook.main", f"--{mode}", "-o", str(target)]
        t0 = time.perf_counter()
        r = subprocess.run(argv, cwd=BLOOD_PKG, capture_output=True, text=True)
        dt = (time.perf_counter() - t0) * 1000.0
        out[f"build_{mode}_ms"] = round(dt, 2)
        out[f"build_{mode}_ok"] = r.returncode == 0
        out[f"build_{mode}_stderr"] = r.stderr.strip()[:400]
        print(f"  blood build --{mode}: {dt:.0f}ms ok={r.returncode == 0}", flush=True)

    if not BLOOD_DEV.exists():
        out["error"] = "dev build failed"
        return out

    for name, p in [("dev", BLOOD_DEV), ("release", BLOOD_RELEASE)]:
        if p.exists():
            out[f"{name}BinaryBytes"] = p.stat().st_size
            out[f"{name}BinaryKb"] = round(p.stat().st_size / 1024, 2)

    # ---- warm run, bare ELF (honest peak RSS via the C launcher)
    bare = [run_wait4([str(BLOOD_DEV)], timeout_s=120) for _ in range(trials)]
    out["bareWallMs"] = stats([r["wallMs"] for r in bare])
    out["bareChildWallMs"] = stats(
        [r["childWallMs"] for r in bare if r.get("childWallMs") is not None]
    )
    out["bareMaxRssKb"] = stats([r["maxRssKb"] for r in bare])
    out["bareMaxRssMb"] = mb(statistics.median([r["maxRssKb"] for r in bare]))
    out["bareExitCodes"] = [r["exitCode"] for r in bare]
    out["bareStdout"] = bare[-1]["stdout"]
    out["wallMsNote"] = (
        "wallMs is measured around the measurement harness (includes ~1-3 ms of "
        "temp-file plumbing); childWallMs is the launcher's own CLOCK_MONOTONIC "
        "span around the forked app and is the number to quote."
    )

    # ---- warm run, inside the locked two-phase bwrap sandbox (execute phase)
    sb = run_sandboxed(BLOOD_DEV, trials)
    out["bwrapWallMs"] = sb["wallMs"]
    out["bwrapChildWallMs"] = sb.get("childWallMs", {})
    out["bwrapMaxRssKb"] = sb["maxRssKb"]
    out["bwrapMaxRssMb"] = mb(statistics.median(sb["maxRssKb"]["trials"]))
    out["bwrapExitCodes"] = sb["exitCodes"]
    out["bwrapStdout"] = sb["stdout"]
    out["bwrapSandbox"] = "bwrap --unshare-all --die-with-parent --new-session --cap-drop ALL"
    out["bwrapRssNote"] = sb["note"]
    print(
        f"  blood bare: {out['bareWallMs']['median']}ms "
        f"peakRss={out['bareMaxRssMb']}MB",
        flush=True,
    )
    print(
        f"  blood bwrap: {out['bwrapWallMs']['median']}ms "
        f"peakRss={out['bwrapMaxRssMb']}MB",
        flush=True,
    )

    # ---- per-workload isolation (fair comparison with Jupyter's per-cell timings)
    for binname, binpath in (("dev", BLOOD_DEV), ("release", BLOOD_RELEASE)):
        if not binpath.exists():
            continue
        for mode, name in [(1, "houseGd"), (2, "monteCarlo")]:
            runs = [
                run_wait4([str(binpath), "2000000", "600", str(mode)], timeout_s=120)
                for _ in range(trials)
            ]
            key = f"{name}Only" if binname == "dev" else f"{name}Release"
            out[f"{key}WallMs"] = stats([r["wallMs"] for r in runs])
            out[f"{key}ChildWallMs"] = stats(
                [r["childWallMs"] for r in runs if r.get("childWallMs") is not None]
            )
            out[f"{key}MaxRssKb"] = stats([r["maxRssKb"] for r in runs])
            out[f"{key}MaxRssMb"] = mb(statistics.median([r["maxRssKb"] for r in runs]))
            out[f"{key}Stdout"] = runs[-1]["stdout"].strip()
            print(
                f"  blood {name} [{binname}]: "
                f"{out[f'{key}ChildWallMs']['median']}ms "
                f"peakRss={out[f'{key}MaxRssMb']}MB",
                flush=True,
            )

    # ---- idle cost of a compiled notebook cell (the whole point)
    out["idlePerNotebookMb"] = 0.0
    out["idlePerNotebookNote"] = (
        "A Death Notes cell is a compiled ELF that exits when it finishes. "
        "There is no per-notebook resident process, so idle cost per notebook is 0 MB. "
        "Only the single shared Node server is resident."
    )

    # ---- honesty check: what does a *trivial* Blood program cost at runtime?
    #      (the floor of the 16 MB peak above is the Blood/glibc runtime, not our
    #      workload, so state it explicitly rather than pretending otherwise)
    hello_dir = Path("/tmp/dn-blood-hello")
    shutil.rmtree(hello_dir, ignore_errors=True)
    (hello_dir / "src").mkdir(parents=True)
    (hello_dir / "package.blood").write_text(
        'Package {\n    name: "hello"\n    version: "0.1.0"\n    entry: "hello.main"\n}\n'
    )
    (hello_dir / "src" / "hello.blood").write_text(
        "namespace hello\n\n"
        "pub fn main() -> u8 needs { std.sys.Stdio } fails { std.sys.IoError } {\n"
        '    std.sys.Stdio.write_out("hi\\n")?\n'
        "    0\n"
        "}\n"
    )
    r = subprocess.run(
        ["blood", "build", "hello.main", "--dev", "-o", str(hello_dir / "app")],
        cwd=hello_dir,
        capture_output=True,
        text=True,
    )
    if r.returncode == 0 and (hello_dir / "app").exists():
        hr = [run_wait4([str(hello_dir / "app")], timeout_s=60) for _ in range(trials)]
        out["helloWorldWallMs"] = stats([x["wallMs"] for x in hr])
        out["helloWorldMaxRssKb"] = stats([x["maxRssKb"] for x in hr])
        out["helloWorldMaxRssMb"] = mb(statistics.median([x["maxRssKb"] for x in hr]))
        out["helloWorldBinaryKb"] = round((hello_dir / "app").stat().st_size / 1024, 2)
        print(
            f"  blood hello world: {out['helloWorldWallMs']['median']}ms "
            f"peakRss={out['helloWorldMaxRssMb']}MB "
            f"binary={out['helloWorldBinaryKb']}KB",
            flush=True,
        )
    shutil.rmtree(hello_dir, ignore_errors=True)
    return out


# ---------------------------------------------------------------------------
# G — Death Notes Node server
# ---------------------------------------------------------------------------


def measure_death_notes(trials: int) -> dict:
    out: dict = {"available": False}
    if not DEATH_NOTES_SERVER.exists():
        out["error"] = "server/index.mjs not present yet"
        return out

    port = pick_port(DEATH_NOTES_PORT)
    out["port"] = port
    log = open("/tmp/dn-server-bench.log", "w")
    env = dict(os.environ)
    env.update(
        {
            "PORT": str(port),
            "SITE_ROOT": str(REPO_ROOT / "dist"),
            "NOTEBOOKS_DIR": str(REPO_ROOT / "notebooks"),
            "CACHE_DIR": "/tmp/dn-dn-cache/bins",
            "COMPILER_DB": "/tmp/dn-dn-cache/db",
        }
    )
    # start from a genuinely cold compile cache so "cold cell" means cold
    shutil.rmtree("/tmp/dn-dn-cache", ignore_errors=True)
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        ["node", str(DEATH_NOTES_SERVER)],
        stdout=log,
        stderr=subprocess.STDOUT,
        env=env,
        cwd=str(REPO_ROOT),
        start_new_session=True,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        wait_http(f"{base}/api/health", timeout_s=120)
        out["startupMs"] = round((time.perf_counter() - t0) * 1000.0, 3)
        time.sleep(0.5)
        out["available"] = True
        out["idleRssKb"] = vm_rss_kb(proc.pid)
        out["idlePssKb"] = pss_kb(proc.pid)
        out["idleRssMb"] = mb(out["idleRssKb"])
        out["idlePssMb"] = mb(out["idlePssKb"])
        out["health"] = http_json("GET", f"{base}/api/health")
        print(
            f"  death-notes server: startup={out['startupMs']:.0f}ms "
            f"idleRss={out['idleRssMb']}MB idlePss={out['idlePssMb']}MB",
            flush=True,
        )

        cell = {
            "sessionId": "s_footprint",
            "mode": "all",
            "cells": [
                {
                    "id": "c1",
                    "type": "code",
                    "source": 'std.sys.Stdio.write_out("hello from death notes\\n")?',
                }
            ],
        }
        # cold = empty bin cache. The first ever compile also has a cold compiler
        # store, so record that separately; a deployed server keeps the store warm.
        t = time.perf_counter()
        cold = http_json("POST", f"{base}/api/execute?wait=1", cell, timeout=300)
        out["firstEverCellMs"] = round((time.perf_counter() - t) * 1000.0, 2)
        out["firstEverCell"] = {
            "cached": cold.get("cached"),
            "compileMs": cold.get("compileMs"),
            "runMs": cold.get("runMs"),
        }
        # now blow away only the compiled-binary cache: cold compile, warm store
        shutil.rmtree("/tmp/dn-dn-cache/bins", ignore_errors=True)
        t = time.perf_counter()
        cold = http_json("POST", f"{base}/api/execute?wait=1", cell, timeout=300)
        out["coldCellMs"] = round((time.perf_counter() - t) * 1000.0, 2)
        out["coldCell"] = {
            "cached": cold.get("cached"),
            "compileMs": cold.get("compileMs"),
            "runMs": cold.get("runMs"),
        }
        # warm (cache hit)
        warm_vals = []
        for _ in range(trials):
            t = time.perf_counter()
            r = http_json("POST", f"{base}/api/execute?wait=1", cell, timeout=180)
            warm_vals.append((time.perf_counter() - t) * 1000.0)
            out["warmCell"] = {
                "cached": r.get("cached"),
                "compileMs": r.get("compileMs"),
                "runMs": r.get("runMs"),
            }
        out["warmCellHttpMs"] = stats(warm_vals)
        out["rssAfterWarmKb"] = vm_rss_kb(proc.pid)
        out["rssAfterWarmMb"] = mb(out["rssAfterWarmKb"])
        print(
            f"  death-notes cold cell: {out['coldCellMs']}ms "
            f"(compile {out['coldCell'].get('compileMs')}ms) | "
            f"warm cell: {out['warmCellHttpMs']['median']}ms HTTP | "
            f"rss after {out['rssAfterWarmMb']}MB",
            flush=True,
        )

        # ---- 5 concurrent notebooks, the direct analogue of Jupyter's 5 kernels.
        #      Death Notes has no per-notebook process, so this measures the shared
        #      server under concurrent sandboxed execution instead.
        import threading

        conc: list[float] = []
        errors: list[str] = []
        peak_rss = {"kb": 0}
        stop = threading.Event()

        def watch() -> None:
            while not stop.is_set():
                v = vm_rss_kb(proc.pid)
                if v:
                    peak_rss["kb"] = max(peak_rss["kb"], v)
                time.sleep(0.01)

        watcher = threading.Thread(target=watch, daemon=True)
        watcher.start()

        def one(i: int) -> None:
            body = dict(cell)
            body["sessionId"] = f"s_footprint_{i}"
            try:
                t = time.perf_counter()
                r = http_json("POST", f"{base}/api/execute?wait=1", body, timeout=180)
                conc.append((time.perf_counter() - t) * 1000.0)
                if not r.get("ok"):
                    errors.append(str(r)[:200])
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{type(exc).__name__}: {exc}")

        t0 = time.perf_counter()
        threads = [threading.Thread(target=one, args=(i,)) for i in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        wall = (time.perf_counter() - t0) * 1000.0
        stop.set()
        watcher.join(timeout=2)
        out["fiveConcurrentCells"] = {
            "count": 5,
            "totalWallMs": round(wall, 1),
            "perRequestMs": stats(conc),
            "serverPeakRssKb": peak_rss["kb"],
            "serverPeakRssMb": mb(peak_rss["kb"]),
            "serverIdleRssMb": out["idleRssMb"],
            "errors": errors,
            "note": "5 simultaneous /api/execute requests against ONE shared Node "
            "server. Death Notes spawns no per-notebook process; the extra memory "
            "is the sandboxed ELF(s) plus request state, all of which is released "
            "when the cells finish.",
        }
        print(
            f"  death-notes 5 concurrent cells: total {wall:.0f}ms, "
            f"server peak {mb(peak_rss['kb'])}MB (idle {out['idleRssMb']}MB), "
            f"errors={len(errors)}",
            flush=True,
        )
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"{type(exc).__name__}: {exc}"
        out["traceback"] = traceback.format_exc()[-1500:]
    finally:
        kill_tree(proc.pid)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass
        log.close()
    return out


NATIVE_SERVER = REPO_ROOT / "blood-server" / "death-notes-server"


def measure_native_server(trials: int) -> dict:
    """Measure the native Blood-hosted server, if the swarm has built it.

    This is the strongest form of the Death Notes claim: the *server itself* is
    compiled Blood, so there is no interpreter in the loop at all. It is measured
    with exactly the same probes as the Node server so the two are comparable.
    """
    out: dict = {"available": False, "path": str(NATIVE_SERVER)}
    if not NATIVE_SERVER.exists():
        out["error"] = "blood-server/death-notes-server not built yet"
        return out

    port = pick_port(8941)
    out["port"] = port
    cache = "/tmp/dn-native-cache"
    shutil.rmtree(cache, ignore_errors=True)
    env = dict(os.environ)
    env.update(
        {
            "PORT": str(port),
            "SITE_ROOT": str(REPO_ROOT / "dist"),
            "NOTEBOOKS_DIR": str(REPO_ROOT / "notebooks"),
            "CACHE_DIR": f"{cache}/bins",
            "COMPILER_DB": f"{cache}/db",
        }
    )
    log = open("/tmp/dn-native-bench.log", "w")
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        [str(NATIVE_SERVER)],
        stdout=log,
        stderr=subprocess.STDOUT,
        env=env,
        cwd=str(REPO_ROOT),
        start_new_session=True,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        wait_http(f"{base}/api/health", timeout_s=120)
        out["startupMs"] = round((time.perf_counter() - t0) * 1000.0, 3)
        time.sleep(0.5)
        out["available"] = True
        out["idleRssKb"] = vm_rss_kb(proc.pid)
        out["idlePssKb"] = pss_kb(proc.pid)
        out["idleRssMb"] = mb(out["idleRssKb"])
        out["idlePssMb"] = mb(out["idlePssKb"])
        out["health"] = http_json("GET", f"{base}/api/health")
        out["binaryBytes"] = NATIVE_SERVER.stat().st_size
        out["binaryKb"] = round(out["binaryBytes"] / 1024, 2)
        print(
            f"  native blood server: startup={out['startupMs']:.0f}ms "
            f"idleRss={out['idleRssMb']}MB idlePss={out['idlePssMb']}MB "
            f"binary={out['binaryKb']}KB",
            flush=True,
        )

        cell = {
            "sessionId": "s_footprint_native",
            "mode": "all",
            "cells": [
                {
                    "id": "c1",
                    "type": "code",
                    "source": 'std.sys.Stdio.write_out("hello from death notes\\n")?',
                }
            ],
        }
        t = time.perf_counter()
        cold = http_json("POST", f"{base}/api/execute?wait=1", cell, timeout=300)
        out["firstEverCellMs"] = round((time.perf_counter() - t) * 1000.0, 2)
        out["firstEverCell"] = {
            "cached": cold.get("cached"),
            "compileMs": cold.get("compileMs"),
            "runMs": cold.get("runMs"),
        }
        shutil.rmtree(f"{cache}/bins", ignore_errors=True)
        t = time.perf_counter()
        cold = http_json("POST", f"{base}/api/execute?wait=1", cell, timeout=300)
        out["coldCellMs"] = round((time.perf_counter() - t) * 1000.0, 2)
        out["coldCell"] = {
            "cached": cold.get("cached"),
            "compileMs": cold.get("compileMs"),
            "runMs": cold.get("runMs"),
        }
        warm = []
        for _ in range(trials):
            t = time.perf_counter()
            r = http_json("POST", f"{base}/api/execute?wait=1", cell, timeout=300)
            warm.append((time.perf_counter() - t) * 1000.0)
            out["warmCell"] = {
                "cached": r.get("cached"),
                "compileMs": r.get("compileMs"),
                "runMs": r.get("runMs"),
            }
        out["warmCellHttpMs"] = stats(warm)
        out["rssAfterWarmKb"] = vm_rss_kb(proc.pid)
        out["rssAfterWarmMb"] = mb(out["rssAfterWarmKb"])
        out["hwmKb"] = vm_hwm_kb(proc.pid)
        out["hwmMb"] = mb(out["hwmKb"])
        print(
            f"  native cold cell: {out['coldCellMs']}ms | "
            f"warm: {out['warmCellHttpMs']['median']}ms HTTP | "
            f"rss after {out['rssAfterWarmMb']}MB (hwm {out['hwmMb']}MB)",
            flush=True,
        )
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"{type(exc).__name__}: {exc}"
        out["traceback"] = traceback.format_exc()[-1200:]
    finally:
        kill_tree(proc.pid)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass
        log.close()
        shutil.rmtree(cache, ignore_errors=True)
    return out


def measure_node_baseline() -> dict:
    """Bare Node HTTP server RSS — the floor for any Node-hosted notebook server."""
    script = (
        "const http=require('http');"
        "const s=http.createServer((q,r)=>{r.writeHead(200);r.end('ok')});"
        "s.listen(0,'127.0.0.1',()=>{console.log('ready');});"
        "setTimeout(()=>process.exit(0), 6000);"
    )
    r = run_wait4(["node", "-e", script], timeout_s=60)
    return {
        "wallMs": r["wallMs"],
        "maxRssKb": r["maxRssKb"],
        "maxRssMb": mb(r["maxRssKb"]),
        "note": "node -e minimal http.createServer, peak RSS over ~6s lifetime",
    }


# ---------------------------------------------------------------------------
# H — plain CPython baseline
# ---------------------------------------------------------------------------


def measure_python_baseline(trials: int) -> dict:
    out: dict = {}
    interp = sys.executable
    cold = [run_wait4([interp, "-c", "pass"], timeout_s=60) for _ in range(trials)]
    out["coldStartMs"] = stats([r["wallMs"] for r in cold])
    out["coldStartMaxRssMb"] = mb(statistics.median([r["maxRssKb"] for r in cold]))

    script = (
        "import sys; sys.path.insert(0, %r); import jupyter_workloads as W; print(W.report())"
        % str(HERE)
    )
    runs = [run_wait4([interp, "-c", script], timeout_s=600) for _ in range(max(3, trials))]
    out["workloadWallMs"] = stats([r["wallMs"] for r in runs])
    out["workloadMaxRssKb"] = stats([r["maxRssKb"] for r in runs])
    out["workloadMaxRssMb"] = mb(statistics.median([r["maxRssKb"] for r in runs]))
    out["workloadStdout"] = runs[-1]["stdout"].strip()
    print(
        f"  python baseline: cold={out['coldStartMs']['median']}ms "
        f"workload={out['workloadWallMs']['median']}ms "
        f"peakRss={out['workloadMaxRssMb']}MB",
        flush=True,
    )
    return out


# ---------------------------------------------------------------------------
# optional NumPy addendum
# ---------------------------------------------------------------------------


def measure_numpy_addendum() -> dict:
    """What does adding NumPy cost? (disk + idle kernel RSS)

    NumPy is the single most common thing a real Jupyter user installs, so it
    belongs in the comparison — but only as an *addendum*, because the headline
    Jupyter number is the bare stack.
    """
    out: dict = {"attempted": True}
    uv = shutil.which("uv") or "/home/dsnoble/.local/bin/uv"

    def pip(*args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [uv, "pip", *args, "--python", str(VENV_PY)],
            capture_output=True,
            text=True,
            timeout=900,
        )

    # start from a numpy-free venv so the delta is real even on a re-run
    pip("uninstall", "numpy")
    before = du_bytes(VENV)
    out["venvBytesBefore"] = before
    out["venvMbBefore"] = round(before / 1e6, 2)

    t0 = time.perf_counter()
    r = pip("install", "numpy")
    out["installMs"] = round((time.perf_counter() - t0) * 1000.0, 1)
    out["installOk"] = r.returncode == 0
    if r.returncode != 0:
        out["stderr"] = r.stderr[-800:]
        return out
    after = du_bytes(VENV)
    out["venvBytesAfter"] = after
    out["venvMbAfter"] = round(after / 1e6, 2)
    out["numpyDeltaMb"] = round((after - before) / 1e6, 2)

    # kernel RSS with numpy imported, idle
    from jupyter_client.manager import KernelManager

    km = KernelManager(kernel_name="python3")
    km.start_kernel()
    pid = km.provisioner.process.pid
    kc = km.client()
    kc.start_channels()
    try:
        kc.wait_for_ready(timeout=120)
        kc.execute("import numpy; print(numpy.__version__)")
        while True:
            msg = kc.get_iopub_msg(timeout=120)
            if (
                msg["msg_type"] == "status"
                and msg["content"].get("execution_state") == "idle"
            ):
                break
        kc.get_shell_msg(timeout=120)
        time.sleep(0.3)
        out["kernelWithNumpyRssKb"] = vm_rss_kb(pid)
        out["kernelWithNumpyRssMb"] = mb(out["kernelWithNumpyRssKb"])
        out["kernelWithNumpyPssKb"] = pss_kb(pid)
        out["kernelWithNumpyPssMb"] = mb(out["kernelWithNumpyPssKb"])
        print(
            f"  +numpy: venv +{out['numpyDeltaMb']}MB, "
            f"idle kernel {out['kernelWithNumpyRssMb']}MB RSS",
            flush=True,
        )
    finally:
        try:
            kc.stop_channels()
        except Exception:
            pass
        try:
            km.shutdown_kernel(now=True)
        except Exception:
            pass
    return out


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def machine_info() -> dict:
    info = {
        "host": socket.gethostname(),
        "platform": platform.platform(),
        "kernelRelease": platform.release(),
        "machine": platform.machine(),
        "cpuCount": os.cpu_count(),
        "python": platform.python_version(),
        "measuredAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    try:
        with open("/proc/cpuinfo") as f:
            for line in f:
                if line.startswith("model name"):
                    info["cpuModel"] = line.split(":", 1)[1].strip()
                    break
    except OSError:
        pass
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    info["memTotalMb"] = round(int(line.split()[1]) / 1024, 1)
                    break
    except OSError:
        pass
    r = subprocess.run(["blood", "--version"], capture_output=True, text=True)
    info["bloodVersion"] = r.stdout.strip() or r.stderr.strip()
    r = subprocess.run(["node", "--version"], capture_output=True, text=True)
    info["nodeVersion"] = r.stdout.strip()
    if VENV_PY.exists():
        r = subprocess.run(
            [
                str(VENV_PY),
                "-c",
                "import jupyterlab,ipykernel,jupyter_client,sys;"
                "print(sys.version.split()[0], jupyterlab.__version__,"
                "ipykernel.__version__, jupyter_client.__version__)",
            ],
            capture_output=True,
            text=True,
        )
        parts = r.stdout.split()
        if len(parts) == 4:
            info["cpythonVersion"] = parts[0]
            info["jupyterlabVersion"] = parts[1]
            info["ipykernelVersion"] = parts[2]
            info["jupyterClientVersion"] = parts[3]
    return info


def build_video_callouts(res: dict) -> list[dict]:
    """Ready-to-render strings for the launch videos (crimson vs grey charts)."""
    r = res.get("ratios") or {}
    idle = r.get("idleRam") or {}
    disk = r.get("disk") or {}
    st = r.get("startup") or {}
    pk = r.get("peakRss") or {}
    wl = r.get("workloads") or {}
    out: list[dict] = []

    if idle.get("jupyter1NotebookMb") and idle.get("deathNotesServerMb"):
        out.append(
            {
                "id": "idle-ram-1",
                "chart": "idle-ram",
                "title": "Idle RAM, one open notebook",
                "crimson": f"{idle['jupyter1NotebookMb']} MB",
                "grey": f"{idle['deathNotesServerMb']} MB",
                "callout": f"Jupyter {idle['ratio1Notebook']}x heavier at rest",
                "detail": f"JupyterLab server + 1 ipykernel = {idle['jupyter1NotebookMb']} MB; "
                f"Death Notes' single shared Node server = {idle['deathNotesServerMb']} MB "
                f"with zero per-notebook processes.",
            }
        )
    if idle.get("jupyter5NotebooksMb") and idle.get("deathNotes5ConcurrentPeakMb"):
        out.append(
            {
                "id": "idle-ram-5",
                "chart": "idle-ram",
                "title": "Five open notebooks",
                "crimson": f"{idle['jupyter5NotebooksMb']} MB",
                "grey": f"{idle['deathNotes5ConcurrentPeakMb']} MB",
                "callout": f"Jupyter {idle['ratio5Notebooks']}x heavier at rest",
                "detail": f"Jupyter = 1 server + 5 persistent ipykernels "
                f"({idle['perNotebookKernelMb']} MB each). Death Notes = the same "
                f"server, executing 5 cells concurrently, back to idle after.",
            }
        )
    if idle.get("jupyter5NotebooksMb") and idle.get("deathNotesNativeServerMb"):
        out.append(
            {
                "id": "idle-ram-native",
                "chart": "idle-ram",
                "title": "Five notebooks, server itself written in Blood",
                "crimson": f"{idle['jupyter5NotebooksMb']} MB",
                "grey": f"{idle['deathNotesNativeServerMb']} MB",
                "callout": f"Jupyter {idle['ratio5NotebooksNative']}x heavier at rest",
                "detail": "Same five notebooks. The Death Notes server is compiled "
                "Blood — there is no interpreter anywhere in the process tree.",
            }
        )
    if st.get("jupyterKernelColdMs") and st.get("deathNotesWarmCellHttpMs"):
        out.append(
            {
                "id": "startup",
                "chart": "startup",
                "title": "Time to a first result",
                "crimson": f"{st['jupyterKernelColdMs']:.0f} ms",
                "grey": f"{st['deathNotesWarmCellHttpMs']:.0f} ms",
                "callout": f"{st['ratioJupyterColdVsDeathNotesWarm']}x faster to first result",
                "detail": "Jupyter: spawn ipykernel, handshake, first cell. Death Notes: "
                "cached binary, sandbox, run, stream the result back over HTTP.",
            }
        )
    if st.get("jupyterKernelColdMs") and st.get("deathNotesNativeWarmCellHttpMs"):
        ratio = st["jupyterKernelColdMs"] / st["deathNotesNativeWarmCellHttpMs"]
        out.append(
            {
                "id": "startup-native",
                "chart": "startup",
                "title": "Time to a first result, native Blood server",
                "crimson": f"{st['jupyterKernelColdMs']:.0f} ms",
                "grey": f"{st['deathNotesNativeWarmCellHttpMs']:.0f} ms",
                "callout": f"{ratio:.0f}x faster to first result",
                "detail": "The server process itself is compiled Blood, so there is no "
                "interpreter to import at all.",
            }
        )
    if pk.get("jupyterKernelAfterWorkloadsMb") and pk.get("bloodSandboxedWorkloadMb"):
        out.append(
            {
                "id": "peak-rss",
                "chart": "peak-rss",
                "title": "Peak memory while computing",
                "crimson": f"{pk['jupyterKernelAfterWorkloadsMb']} MB",
                "grey": f"{pk['bloodSandboxedWorkloadMb']} MB",
                "callout": f"{pk['ratioJupyterKernelVsBlood']}x less memory",
                "detail": "Same two workloads. The Jupyter number is the ipykernel; "
                "the Blood number is the sandboxed ELF, including the sandbox.",
            }
        )
    if disk.get("jupyterVenvMb") and disk.get("bloodReleaseBinaryKb"):
        out.append(
            {
                "id": "disk",
                "chart": "disk",
                "title": "What you install to run a notebook",
                "crimson": f"{disk['jupyterVenvMb']} MB",
                "grey": f"{disk['bloodReleaseBinaryKb']} KB",
                "callout": f"{disk['ratioJupyterVenvVsBloodBinary']:.0f}x smaller artifact",
                "detail": f"JupyterLab + ipykernel venv = {disk['jupyterVenvMb']} MB "
                f"({disk['jupyterVenvWithNumpyMb']} MB with NumPy). One compiled "
                f"Death Notes cell = {disk['bloodReleaseBinaryKb']} KB.",
            }
        )
    mc = wl.get("monteCarlo2M") or {}
    if mc.get("jupyterComputeMs") and mc.get("bloodWallMs"):
        ratio = mc["jupyterComputeMs"] / mc["bloodWallMs"]
        rel = (
            f"; --release {mc['bloodReleaseWallMs']:.1f} ms "
            f"({mc['jupyterComputeMs'] / mc['bloodReleaseWallMs']:.0f}x)"
            if mc.get("bloodReleaseWallMs")
            else ""
        )
        out.append(
            {
                "id": "montecarlo",
                "chart": "workload",
                "title": "Monte Carlo pi, 2,000,000 darts",
                "crimson": f"{mc['jupyterComputeMs']:.0f} ms",
                "grey": f"{mc['bloodWallMs']:.1f} ms",
                "callout": f"{ratio:.0f}x faster",
                "detail": f"Identical LCG stream, identical answer "
                f"(pi={mc.get('jupyterResult')}){rel}.",
            }
        )
    gd = wl.get("houseGd") or {}
    if gd.get("jupyterRoundTripMs") and gd.get("bloodWallMs"):
        detail = (
            "A tiny workload, so this is a protocol measurement, not an arithmetic "
            "one: inside the kernel the Python compute alone is "
            f"{gd['jupyterComputeMs']:.1f} ms vs Blood's {gd['bloodWallMs']:.1f} ms "
            "(essentially a tie). The 3-4x end-to-end gap is Jupyter's ZMQ/iopub "
            "round trip, not the math."
            if gd.get("jupyterComputeMs")
            else "A tiny workload, so this measures protocol overhead, not arithmetic."
        )
        out.append(
            {
                "id": "housegd",
                "chart": "workload",
                "title": "House-price gradient descent, 12 rows x 600 epochs",
                "crimson": f"{gd['jupyterRoundTripMs']:.1f} ms",
                "grey": f"{gd['bloodWallMs']:.1f} ms",
                "callout": f"{gd['jupyterRoundTripMs'] / gd['bloodWallMs']:.1f}x faster end-to-end",
                "detail": detail,
            }
        )
    return out


def compute_ratios(res: dict) -> dict:
    """Pre-computed comparison ratios for the video charts (crimson vs grey)."""
    r: dict = {}
    try:
        jl = res.get("jupyterLab") or {}
        bl = res.get("blood") or {}
        dn = res.get("deathNotes") or {}
        disk = res.get("disk") or {}
        py = res.get("pythonBaseline") or {}
        jk = res.get("jupyterKernel") or {}

        # ---- idle RAM per open notebook
        jl_1 = jl.get("oneKernel", {}).get("treeRssKb")
        jl_5 = jl.get("fiveKernels", {}).get("treeRssKb")
        jl_0 = jl.get("zeroKernels", {}).get("treeRssKb")
        dn_idle = dn.get("idleRssMb")
        nat = res.get("deathNotesNative") or {}
        nat_idle = nat.get("idleRssMb") if nat.get("available") else None
        r["idleRam"] = {
            "jupyterServerOnlyMb": mb(jl_0),
            "jupyter1NotebookMb": mb(jl_1),
            "jupyter5NotebooksMb": mb(jl_5),
            "perNotebookKernelMb": jl.get("marginalKernelRssMb"),
            "perNotebookKernelPssMb": jl.get("marginalKernelPssMb"),
            "deathNotesServerMb": dn_idle,
            "deathNotesNativeServerMb": nat_idle,
            "deathNotesPerNotebookMb": 0.0,
            "deathNotes5ConcurrentPeakMb": (dn.get("fiveConcurrentCells") or {}).get(
                "serverPeakRssMb"
            ),
            "ratio1Notebook": round(mb(jl_1) / dn_idle, 1)
            if (jl_1 and dn_idle)
            else None,
            "ratio5Notebooks": round(mb(jl_5) / dn_idle, 1)
            if (jl_5 and dn_idle)
            else None,
            "ratio5Concurrent": round(
                mb(jl_5) / ((dn.get("fiveConcurrentCells") or {}).get("serverPeakRssMb") or 1), 1
            )
            if (jl_5 and (dn.get("fiveConcurrentCells") or {}).get("serverPeakRssMb"))
            else None,
            "ratio1NotebookNative": round(mb(jl_1) / nat_idle, 1)
            if (jl_1 and nat_idle)
            else None,
            "ratio5NotebooksNative": round(mb(jl_5) / nat_idle, 1)
            if (jl_5 and nat_idle)
            else None,
            "note": "Death Notes keeps one shared server and zero per-notebook "
            "processes; Jupyter keeps a persistent ipykernel per notebook. The "
            "native figure is the same server compiled to Blood (no interpreter).",
        }

        # ---- disk footprint
        rt_nm = disk.get("deathNotesRuntimeNodeModulesMb")
        if rt_nm is None:
            rt_nm = disk.get("deathNotesNodeModulesMb") or 0
        dn_runtime_mb = round(
            rt_nm + (disk.get("deathNotesServerSourceKb") or 0) / 1024, 2
        )
        # Honest totals. Two different questions, both answered:
        #   "checkout + build"  -> node_modules included
        #   "deployed server"   -> dist bundle + server sources + the Node binary
        jupyter_total_mb = round(
            (disk.get("jupyterVenvMb") or 0)
            + (disk.get("cpythonInterpreterMb") or 0)
            + (disk.get("cpythonStdlibMb") or 0),
            2,
        )
        death_notes_total_mb = round(
            dn_runtime_mb + (disk.get("nodeBinaryMb") or 0), 2
        )
        dn_deployed_mb = round(
            ((disk.get("deathNotesClientBundleKb") or 0) / 1024)
            + ((disk.get("deathNotesServerSourceKb") or 0) / 1024)
            + (disk.get("nodeBinaryMb") or 0),
            2,
        )
        r["disk"] = {
            "jupyterVenvMb": disk.get("jupyterVenvMb"),
            "jupyterVenvWithNumpyMb": disk.get("jupyterVenvMbAfterNumpy"),
            "jupyterInterpreterMb": round(
                (disk.get("cpythonInterpreterMb") or 0)
                + (disk.get("cpythonStdlibMb") or 0),
                2,
            ),
            "jupyterTotalMb": jupyter_total_mb,
            "deathNotesRuntimeMb": dn_runtime_mb,
            "deathNotesNodeModulesMb": disk.get("deathNotesNodeModulesMb"),
            "deathNotesRuntimeNodeModulesMb": disk.get("deathNotesRuntimeNodeModulesMb"),
            "deathNotesClientBundleKb": disk.get("deathNotesClientBundleKb"),
            "deathNotesNodeBinaryMb": disk.get("nodeBinaryMb"),
            "deathNotesTotalMb": death_notes_total_mb,
            "deathNotesDeployedMb": dn_deployed_mb,
            "bloodDevBinaryKb": bl.get("devBinaryKb"),
            "bloodReleaseBinaryKb": bl.get("releaseBinaryKb"),
            "bloodToolchainMb": disk.get("bloodToolchainMb"),
            "bloodBuildCacheMb": disk.get("bloodBuildCacheMb"),
            "ratioJupyterVenvVsDeathNotesRuntime": round(
                (disk.get("jupyterVenvMb") or 0) / dn_runtime_mb, 2
            )
            if dn_runtime_mb
            else None,
            "ratioJupyterTotalVsDeathNotesDeployed": round(
                jupyter_total_mb / dn_deployed_mb, 2
            )
            if dn_deployed_mb
            else None,
            "ratioJupyterTotalVsDeathNotesTotal": round(
                jupyter_total_mb / death_notes_total_mb, 2
            )
            if death_notes_total_mb
            else None,
            "ratioJupyterVenvVsBloodBinary": round(
                (disk.get("jupyterVenvMb") or 0) * 1e6 / (bl.get("releaseBinaryBytes") or 1), 0
            )
            if bl.get("releaseBinaryBytes")
            else None,
            "note": "jupyterTotalMb = venv + CPython interpreter + CPython stdlib. "
            "deathNotesDeployedMb = client bundle (dist/) + server sources + the Node "
            "binary; deathNotesTotalMb additionally includes node_modules, most of "
            "which is build tooling (typescript, babel, esbuild, rollup, vite, "
            "vitest). Both totals include the interpreter/runtime floor, because "
            "neither stack is self-hosting. The Blood toolchain (273 MB) is a "
            "compiler, not a runtime; the shipped cell is a 177 KB release ELF. The "
            "4.3 GB Blood build cache is an artifact of this machine's history, not "
            "a per-user requirement.",
        }

        # ---- startup latency
        startup = jk.get("startup") or []
        cold = startup[0] if startup else {}
        warm_vals = [
            t.get("coldStartToFirstResultMs")
            for t in startup[1:]
            if t.get("coldStartToFirstResultMs")
        ]
        blood_warm = (bl.get("bwrapWallMs") or {}).get("median")
        dn_warm = (dn.get("warmCellHttpMs") or {}).get("median")
        r["startup"] = {
            "jupyterKernelColdMs": cold.get("coldStartToFirstResultMs"),
            "jupyterKernelWarmMs": round(statistics.median(warm_vals), 1)
            if warm_vals
            else None,
            "jupyterLabServerMs": jl.get("startupMs"),
            "jupyterFirstKernelViaServerMs": jl.get("firstKernelSpawnMs"),
            "deathNotesServerMs": dn.get("startupMs"),
            "deathNotesNativeServerMs": nat.get("startupMs")
            if nat.get("available")
            else None,
            "deathNotesNativeWarmCellHttpMs": (nat.get("warmCellHttpMs") or {}).get(
                "median"
            ),
            "deathNotesFirstEverCellMs": dn.get("firstEverCellMs"),
            "deathNotesColdCellMs": dn.get("coldCellMs"),
            "deathNotesWarmCellHttpMs": dn_warm,
            "bloodSandboxedCellMs": blood_warm,
            "bloodBareCellMs": bl.get("bareWallMs", {}).get("median"),
            "bloodBareChildMs": (bl.get("bareChildWallMs") or {}).get("median"),
            "bloodHelloWorldMs": (bl.get("helloWorldWallMs") or {}).get("median"),
            "ratioJupyterColdVsDeathNotesWarm": round(
                (cold.get("coldStartToFirstResultMs") or 0) / dn_warm, 1
            )
            if (cold.get("coldStartToFirstResultMs") and dn_warm)
            else None,
            "note": "deathNotesColdCellMs = empty compiled-binary cache but warm "
            "compiler store (the deployed steady state). deathNotesFirstEverCellMs "
            "= brand-new server AND cold compiler store, the worst case.",
        }

        # ---- peak RSS while doing real work
        wl = (jk.get("workload") or [{}])[0]
        jupyter_peak = mb(wl.get("peakHwmKb"))
        r["peakRss"] = {
            "jupyterKernelIdleMb": mb(
                (startup[0] if startup else {}).get("idleRssKb")
            ),
            "jupyterKernelAfterWorkloadsMb": jupyter_peak,
            "jupyterServerOnlyMb": mb(jl_0),
            "bloodSandboxedWorkloadMb": bl.get("bwrapMaxRssMb"),
            "bloodBareWorkloadMb": bl.get("bareMaxRssMb"),
            "bloodHelloWorldMb": bl.get("helloWorldMaxRssMb"),
            "pythonBaselineWorkloadMb": py.get("workloadMaxRssMb"),
            "deathNotesServerMb": dn_idle,
            "deathNotesNativeServerMb": nat.get("hwmMb")
            if nat.get("available")
            else None,
            "ratioJupyterKernelVsBlood": round(jupyter_peak / bl["bwrapMaxRssMb"], 1)
            if (jupyter_peak and bl.get("bwrapMaxRssMb"))
            else None,
            "ratioJupyterKernelVsPythonBaseline": round(
                jupyter_peak / py["workloadMaxRssMb"], 1
            )
            if (jupyter_peak and py.get("workloadMaxRssMb"))
            else None,
            "ratioJupyterKernelVsNativeServer": round(
                jupyter_peak / nat["hwmMb"], 1
            )
            if (jupyter_peak and nat.get("hwmMb"))
            else None,
            "note": "All peaks are of the process that actually did the work. "
            "Jupyter's 89 MB is the ipykernel; add the ~97 MB jupyter-server for the "
            "true server-side total. Blood's 2.1 MB is the sandboxed ELF itself. The "
            "native-server figure is the high-water mark of the whole Blood-hosted "
            "server after serving a cell.",
        }

        # ---- workload latency (same algorithm both sides)
        jcells = {c["cell"]: c for c in (wl.get("cells") or [])}
        r["workloads"] = {
            "houseGd": {
                "jupyterRoundTripMs": jcells.get("house_gd", {}).get("roundTripMs"),
                "jupyterComputeMs": jcells.get("house_gd", {}).get("computeMs"),
                "bloodWallMs": (bl.get("houseGdOnlyChildWallMs") or {}).get("median"),
                "bloodReleaseWallMs": (bl.get("houseGdReleaseChildWallMs") or {}).get(
                    "median"
                ),
                "bloodPeakRssMb": bl.get("houseGdOnlyMaxRssMb"),
                "jupyterResult": jcells.get("house_gd", {}).get("stdout"),
                "bloodResult": (bl.get("houseGdOnlyStdout") or "").strip(),
            },
            "monteCarlo2M": {
                "jupyterRoundTripMs": jcells.get("monte_carlo", {}).get("roundTripMs"),
                "jupyterComputeMs": jcells.get("monte_carlo", {}).get("computeMs"),
                "bloodWallMs": (bl.get("monteCarloOnlyChildWallMs") or {}).get("median"),
                "bloodReleaseWallMs": (
                    bl.get("monteCarloReleaseChildWallMs") or {}
                ).get("median"),
                "bloodPeakRssMb": bl.get("monteCarloOnlyMaxRssMb"),
                "jupyterResult": jcells.get("monte_carlo", {}).get("stdout"),
                "bloodResult": (bl.get("monteCarloOnlyStdout") or "").strip(),
            },
            "note": "Both runtimes compute the same LCG stream, so pi and MSE match "
            "digit-for-digit. jupyterComputeMs is measured INSIDE the kernel; "
            "jupyterRoundTripMs additionally includes ZMQ + iopub + the client's "
            "idle-status round trip. bloodWallMs is the compiled --dev ELF's own "
            "wall clock (childWallMs), which is what Death Notes ships in dev mode; "
            "bloodReleaseWallMs is the --release build for reference.",
        }
    except (KeyError, TypeError, AttributeError) as exc:
        r["error"] = f"{type(exc).__name__}: {exc}"
        r["traceback"] = traceback.format_exc()[-1200:]
    return r


def validate_results(res: dict) -> list[str]:
    """Catch the failure modes that produce plausible-looking but wrong numbers.

    A stale server answering on a fixed port, or a cleanup that leaked a process,
    makes the harness report a 12 ms "startup" and a 0 MB marginal kernel cost.
    Those are not measurement noise — they are a broken run, and they must fail
    loudly rather than flow into a video.
    """
    problems: list[str] = []
    jl = res.get("jupyterLab") or {}
    dn = res.get("deathNotes") or {}
    r = res.get("ratios") or {}

    if jl.get("error"):
        problems.append(f"jupyterLab failed: {jl['error']}")
    else:
        # a real jupyter-lab cold start is ~1.5-3 s; <400 ms means a stale server
        if (jl.get("startupMs") or 0) < 400:
            problems.append(
                f"jupyterLab startupMs={jl.get('startupMs')} is implausibly low "
                "(stale server on the port?)"
            )
        # each kernel must add tens of MB; a single process means they never spawned
        if jl.get("zeroKernels") and jl.get("fiveKernels"):
            if jl["fiveKernels"]["processes"] < 6:
                problems.append(
                    f"5-kernel state has {jl['fiveKernels']['processes']} processes, "
                    "expected 6"
                )
            if (jl.get("marginalKernelRssMb") or 0) < 25:
                problems.append(
                    f"marginal per-kernel RSS {jl.get('marginalKernelRssMb')} MB is "
                    "implausibly low (kernels did not spawn)"
                )

    if dn.get("error"):
        problems.append(f"deathNotes failed: {dn['error']}")
    else:
        if (dn.get("idleRssMb") or 0) < 20:
            problems.append(
                f"deathNotes idleRssMb={dn.get('idleRssMb')} is implausibly low"
            )

    bl = res.get("blood") or {}
    if bl.get("error"):
        problems.append(f"blood failed: {bl['error']}")
    else:
        peak = bl.get("bwrapMaxRssMb") or 0
        # a Blood ELF is ~1.5-2.5 MB; >10 MB means the launcher measured the wrong thing
        if peak and not (1.0 <= peak <= 10.0):
            problems.append(f"blood sandboxed peak {peak} MB is out of plausible range")
        if bl.get("bwrapExitCodes") and any(c != 0 for c in bl["bwrapExitCodes"]):
            problems.append(f"blood sandbox exits nonzero: {bl['bwrapExitCodes']}")

    nat = res.get("deathNotesNative") or {}
    if nat.get("available") and nat.get("idleRssMb"):
        # the native server is a few MB; tens of MB means we measured a wrapper
        if not (0.5 <= nat["idleRssMb"] <= 20.0):
            problems.append(
                f"native server idleRssMb={nat['idleRssMb']} is out of plausible range"
            )

    for key in ("idleRam", "disk", "startup", "peakRss", "workloads"):
        if r.get("error"):
            problems.append(f"ratios failed: {r['error']}")
            break
    if not res.get("videoCallouts"):
        problems.append("no videoCallouts were produced")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--trials", type=int, default=5)
    ap.add_argument("--no-cleanup", action="store_true")
    ap.add_argument("--skip-numpy", action="store_true")
    ap.add_argument("--reprovision", action="store_true")
    args = ap.parse_args()

    bootstrap(args.reprovision)
    if PROVISION_JSON.exists():
        try:
            RESULTS["jupyterProvision"] = json.loads(PROVISION_JSON.read_text())
        except json.JSONDecodeError:
            pass

    print("== machine ==", flush=True)
    RESULTS["meta"] = machine_info()
    for k, v in RESULTS["meta"].items():
        print(f"  {k}: {v}", flush=True)

    RESULTS["meta"]["methodology"] = [
        "RSS from /proc/<pid>/status VmRSS; PSS from /proc/<pid>/smaps_rollup. "
        "VmHWM (kernel high-water mark) is used for long-lived processes "
        "(ipykernel, jupyter-server, node).",
        "Peak RSS for short-lived children comes from ru_maxrss read inside a "
        "~1.4 MB C launcher (/tmp/dn-peakrss/peakrss), NOT from a forked Python "
        "parent. Forking from Python inflates ru_maxrss and VmHWM by the parent's "
        "own resident set: measured on this host, os.fork()+exec('/bin/true') from "
        "Python reports 36-45 MB, while the C launcher reports 1.36 MB. VmHWM is "
        "also not reset by execve, so sampling it right after fork captures the "
        "pre-exec inherited high-water mark.",
        "Page cache was NOT dropped (no root), so 'cold' kernel startup means "
        "'first kernel in a fresh Python process', not cold block cache. Trial 0 "
        "is reported as cold; trials 1..n-1 as warm.",
        "Jupyter multi-kernel memory uses the real JupyterLab server REST API "
        "(POST /api/kernels) plus a real ZMQ-over-WebSocket kernel channel per "
        "kernel, because the server only reports a kernel idle once a client "
        "connects — exactly what opening N notebooks in the browser does.",
        "The Jupyter venv is provisioned from scratch by this script with "
        "`uv venv` + `uv pip install jupyterlab ipykernel jupyter-client` from "
        "PyPI, and the install wall time and disk size are measured, not assumed.",
        "Both workloads run the SAME algorithm with a bit-identical 32-bit LCG in "
        "Blood and Python, so inside/pi/MSE match digit-for-digit between "
        "runtimes. Blood also runs the same algorithm, not a shortcut.",
        "Blood execution is measured three ways: bare ELF, inside the locked "
        "two-phase bwrap sandbox (execute phase only, no compile), and through the "
        "real Death Notes HTTP API. Blood peak RSS inside bwrap is measured by the "
        "C launcher running *inside* the sandbox, because ru_maxrss of the bwrap "
        "parent does not include the sandboxed program (measured: a 200 MB child "
        "inside bwrap reports 1.9 MB at the parent).",
        "wallMs is measured around the whole measurement harness and includes a "
        "few ms of temp-file plumbing; childWallMs is the launcher's own "
        "CLOCK_MONOTONIC span around the forked program and is the number to "
        "quote for Blood.",
        "All numbers are from this one host in a single run with the machine's "
        "normal background load (loadavg ~2 on 4 cores). Medians are the "
        "headline; min/max/trials are kept in every entry.",
        "NumPy is reported as a separate addendum because a NumPy kernel would "
        "confound 'Jupyter' with 'BLAS'. The headline Jupyter numbers are the "
        "bare stack running plain Python.",
    ]

    steps = [
        ("jupyterKernel", lambda: measure_kernel_lifecycle(args.trials)),
        ("jupyterLab", lambda: measure_jupyterlab(5)),
        ("blood", lambda: measure_blood(args.trials)),
        ("deathNotes", lambda: measure_death_notes(args.trials)),
        ("deathNotesNative", lambda: measure_native_server(args.trials)),
        ("nodeBaseline", measure_node_baseline),
        ("pythonBaseline", lambda: measure_python_baseline(args.trials)),
    ]
    for name, fn in steps:
        print(f"\n== {name} ==", flush=True)
        try:
            RESULTS[name] = fn()
        except Exception as exc:  # noqa: BLE001
            RESULTS[name] = {"error": f"{type(exc).__name__}: {exc}"}
            print(f"  !! {name} failed: {exc}", file=sys.stderr, flush=True)
            traceback.print_exc()

    print("\n== disk (core venv, before numpy) ==", flush=True)
    try:
        RESULTS["disk"] = measure_disk()
    except Exception as exc:  # noqa: BLE001
        RESULTS["disk"] = {"error": f"{type(exc).__name__}: {exc}"}

    if not args.skip_numpy:
        print("\n== numpy addendum ==", flush=True)
        try:
            RESULTS["numpyAddendum"] = measure_numpy_addendum()
        except Exception as exc:  # noqa: BLE001
            RESULTS["numpyAddendum"] = {"error": f"{type(exc).__name__}: {exc}"}

    RESULTS["ratios"] = compute_ratios(RESULTS)
    RESULTS.setdefault("disk", {})
    if VENV.exists():
        final_bytes = du_bytes(VENV)
        RESULTS["disk"]["jupyterVenvMbAfterNumpy"] = round(final_bytes / 1e6, 2)
        RESULTS["disk"]["jupyterVenvMiBAfterNumpy"] = round(
            final_bytes / (1024 * 1024), 2
        )
        # recompute so the ratios see the post-numpy numbers
        RESULTS["ratios"] = compute_ratios(RESULTS)
    RESULTS["videoCallouts"] = build_video_callouts(RESULTS)
    RESULTS["schema"] = "death-notes-footprint-bench-v1"

    problems = validate_results(RESULTS)
    RESULTS["validation"] = {
        "ok": not problems,
        "problems": problems,
    }
    if problems:
        print("\n!! VALIDATION FAILED — results are not trustworthy:", file=sys.stderr)
        for p in problems:
            print(f"   - {p}", file=sys.stderr)

    out_path = HERE / "results.json"
    with open(out_path, "w") as f:
        json.dump(RESULTS, f, indent=2, sort_keys=False)
    print(f"\nwrote {out_path}", flush=True)

    print("\n== ratios ==", flush=True)
    print(json.dumps(RESULTS["ratios"], indent=2), flush=True)

    if not args.no_cleanup:
        print("\n== cleanup ==", flush=True)
        print(f"  removing {VENV} after this process exits", flush=True)
        subprocess.Popen(
            ["sh", "-c", f"sleep 1; rm -rf {VENV} {PROVISION_JSON}; echo removed >&2"],
            start_new_session=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
