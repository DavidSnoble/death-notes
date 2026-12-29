#!/usr/bin/env python3
"""Run one command and report wall time (ms) and peak RSS (KB).

Peak RSS is taken from wait4 ru_maxrss (Linux KB) and cross-checked against
/proc/<pid>/status VmHWM while the child is alive. Stdout/stderr are captured.
"""
from __future__ import annotations

import json
import os
import sys
import time


def read_vmhwm_kb(pid: int) -> int | None:
    try:
        with open(f"/proc/{pid}/status", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmHWM:"):
                    return int(line.split()[1])
    except (FileNotFoundError, ProcessLookupError, PermissionError, ValueError):
        return None
    return None


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("usage: measure.py CMD [ARGS...]\n")
        return 2
    cmd = sys.argv[1:]
    out_r, out_w = os.pipe()
    err_r, err_w = os.pipe()
    t0 = time.perf_counter()
    pid = os.fork()
    if pid == 0:
        os.close(out_r)
        os.close(err_r)
        os.dup2(out_w, 1)
        os.dup2(err_w, 2)
        os.close(out_w)
        os.close(err_w)
        try:
            os.execvp(cmd[0], cmd)
        except OSError as exc:
            os.write(2, f"exec failed: {exc}\n".encode())
            os._exit(127)
    os.close(out_w)
    os.close(err_w)
    peak_vmhwm = 0
    stdout_chunks: list[bytes] = []
    stderr_chunks: list[bytes] = []
    os.set_blocking(out_r, False)
    os.set_blocking(err_r, False)
    alive = True
    while alive:
        vm = read_vmhwm_kb(pid)
        if vm is not None and vm > peak_vmhwm:
            peak_vmhwm = vm
        try:
            chunk = os.read(out_r, 65536)
            if chunk:
                stdout_chunks.append(chunk)
        except BlockingIOError:
            pass
        try:
            chunk = os.read(err_r, 65536)
            if chunk:
                stderr_chunks.append(chunk)
        except BlockingIOError:
            pass
        waited_pid, status, ru = os.wait4(pid, os.WNOHANG)
        if waited_pid == pid:
            alive = False
            # Drain remaining pipe data after exit.
            os.set_blocking(out_r, True)
            os.set_blocking(err_r, True)
            while True:
                chunk = os.read(out_r, 65536)
                if not chunk:
                    break
                stdout_chunks.append(chunk)
            while True:
                chunk = os.read(err_r, 65536)
                if not chunk:
                    break
                stderr_chunks.append(chunk)
            wall_ms = (time.perf_counter() - t0) * 1000.0
            if os.WIFEXITED(status):
                exit_code = os.WEXITSTATUS(status)
            elif os.WIFSIGNALED(status):
                exit_code = 128 + os.WTERMSIG(status)
            else:
                exit_code = 1
            peak_rss_kb = int(ru.ru_maxrss)
            if peak_vmhwm > peak_rss_kb:
                peak_rss_kb = peak_vmhwm
            payload = {
                "cmd": cmd,
                "wall_ms": wall_ms,
                "peak_rss_kb": peak_rss_kb,
                "peak_rss_mb": peak_rss_kb / 1024.0,
                "ru_maxrss_kb": int(ru.ru_maxrss),
                "vmhwm_kb": peak_vmhwm,
                "exit_code": exit_code,
                "stdout": b"".join(stdout_chunks).decode("utf-8", "replace"),
                "stderr": b"".join(stderr_chunks).decode("utf-8", "replace"),
            }
            sys.stdout.write(json.dumps(payload) + "\n")
            os.close(out_r)
            os.close(err_r)
            return 0 if exit_code == 0 else 1
        time.sleep(0.0005)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
