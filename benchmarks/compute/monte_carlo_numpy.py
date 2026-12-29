#!/usr/bin/env python3
"""Monte Carlo π using NumPy PCG64 (optional comparison row).

This is the realistic NumPy path: vectorized uniforms from NumPy's Generator.
The stream is NOT the shared 32-bit LCG used by Blood / pure Python, so
`inside` will not match those rows. π accuracy is still checked.
"""
from __future__ import annotations

import math
import sys

import numpy as np


def monte_carlo_pi(samples: int, seed: int) -> tuple[float, int]:
    rng = np.random.default_rng(seed)
    x = rng.random(samples)
    y = rng.random(samples)
    inside = int(np.count_nonzero(x * x + y * y <= 1.0))
    return 4.0 * inside / samples, inside


def main() -> int:
    samples = int(sys.argv[1]) if len(sys.argv) > 1 else 5_000_000
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 7
    pi, inside = monte_carlo_pi(samples, seed)
    err = abs(pi - math.pi)
    sys.stdout.write(
        f"samples={samples} seed={seed} inside={inside} pi={pi} abs_err={err}\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
