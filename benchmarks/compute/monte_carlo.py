#!/usr/bin/env python3
"""Monte Carlo π with a shared 32-bit LCG (same sequence as Blood).

Args: [samples] [seed]
Default: 5_000_000 samples, seed 7.
"""
from __future__ import annotations

import math
import sys


def lcg_next(state: int) -> int:
    return (state * 1664525 + 1013904223) % 4294967296


def lcg_unit(state: int) -> float:
    return state / 4294967296.0


def monte_carlo_pi(samples: int, seed: int) -> tuple[float, int]:
    state = seed % 4294967296
    inside = 0
    for _ in range(samples):
        state = lcg_next(state)
        x = lcg_unit(state)
        state = lcg_next(state)
        y = lcg_unit(state)
        if x * x + y * y <= 1.0:
            inside += 1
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
