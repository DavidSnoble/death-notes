"""Boot a benchmark script under IPython without treating SystemExit(0) as failure."""
from __future__ import annotations

import os
import sys

script = os.environ["DN_BENCH_SCRIPT"]
args = os.environ.get("DN_BENCH_ARGS", "").split()
sys.argv = [script, *args]
try:
    with open(script, encoding="utf-8") as fh:
        code = compile(fh.read(), script, "exec")
    exec(code, {"__name__": "__main__", "__file__": script})
except SystemExit as exc:
    code = exc.code
    if code not in (0, None):
        raise
