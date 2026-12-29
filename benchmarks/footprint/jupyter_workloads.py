"""Death Notes footprint benchmark — Python side of the two shared workloads.

This module is imported BOTH by
  * the plain CPython baseline (`python3 measure.py` cold-start reference), and
  * the live Jupyter / IPython kernel (cells executed over ZMQ by
    `jupyter_client`),

so that the Python numbers and the Blood numbers are provably computing the
same thing. The 32-bit LCG is bit-identical to the one in
`blood/src/notebook.blood` and in `benchmarks/compute/monte_carlo.py`.

Workloads
---------
W1  house-price linear regression, 12-row locked dataset, lr=0.08, 600 epochs,
    feature-scaled (sqft/1000, beds/5), MSE recorded every epoch.
W2  Monte Carlo pi, 2_000_000 samples, seed 7, 32-bit LCG.

Both are deliberately written in *plain Python* — no NumPy — because the point
of this report is the notebook runtime's footprint, and a NumPy kernel would
confound "Jupyter" with "BLAS". (NumPy is measured separately by
`grok-bench-compute` in `benchmarks/compute/**`.)
"""

from __future__ import annotations

import math

# ---------------------------------------------------------------------------
# Shared 32-bit LCG (identical to benchmarks/compute/*.py and blood/*.blood)
# ---------------------------------------------------------------------------

LCG_A = 1664525
LCG_C = 1013904223
LCG_M = 4294967296


def lcg_next(state: int) -> int:
    return (state * LCG_A + LCG_C) % LCG_M


def lcg_unit(state: int) -> float:
    return state / 4294967296.0


# ---------------------------------------------------------------------------
# W1 — house price gradient descent
# ---------------------------------------------------------------------------

#: The locked 12-row Death Notes dataset.
HOUSES: list[tuple[float, float, float]] = [
    (720.0, 1.0, 168.0),
    (850.0, 2.0, 205.0),
    (980.0, 2.0, 232.0),
    (1100.0, 3.0, 268.0),
    (1240.0, 3.0, 301.0),
    (1380.0, 3.0, 329.0),
    (1500.0, 3.0, 355.0),
    (1650.0, 4.0, 392.0),
    (1820.0, 4.0, 428.0),
    (1980.0, 4.0, 461.0),
    (2150.0, 5.0, 505.0),
    (2400.0, 5.0, 548.0),
]

SQFT_SCALE = 1000.0
BEDS_SCALE = 5.0


def predict(b0: float, b1: float, b2: float, h: tuple[float, float, float]) -> float:
    return b0 + b1 * h[0] + b2 * h[1]


def mse(b0: float, b1: float, b2: float, data=HOUSES) -> float:
    s = 0.0
    for h in data:
        e = predict(b0, b1, b2, h) - h[2]
        s += e * e
    return s / len(data)


def gd(data=HOUSES, lr: float = 0.08, epochs: int = 600):
    """Scaled batch gradient descent. Returns (model, first_mse, last_mse, hist)."""
    b0 = 0.0
    b1 = 0.0
    b2 = 0.0
    n = float(len(data))
    hist = [mse(b0, b1, b2, data)]
    for _epoch in range(epochs):
        g0 = 0.0
        g1 = 0.0
        g2 = 0.0
        for h in data:
            xs = h[0] / SQFT_SCALE
            xb = h[1] / BEDS_SCALE
            yhat = b0 + b1 * xs + b2 * xb
            e = yhat - h[2]
            g0 += e
            g1 += e * xs
            g2 += e * xb
        b0 -= lr * (2.0 * g0 / n)
        b1 -= lr * (2.0 * g1 / n)
        b2 -= lr * (2.0 * g2 / n)
        hist.append(mse(b0, b1 / SQFT_SCALE, b2 / BEDS_SCALE, data))
    model = (b0, b1 / SQFT_SCALE, b2 / BEDS_SCALE)
    return model, hist[0], hist[-1], hist


# ---------------------------------------------------------------------------
# W2 — Monte Carlo pi
# ---------------------------------------------------------------------------


def monte_carlo_pi(samples: int = 2_000_000, seed: int = 7) -> tuple[float, int]:
    state = seed % LCG_M
    inside = 0
    for _i in range(samples):
        state = lcg_next(state)
        x = lcg_unit(state)
        state = lcg_next(state)
        y = lcg_unit(state)
        if x * x + y * y <= 1.0:
            inside += 1
    return 4.0 * inside / samples, inside


def report() -> str:
    """Human-readable one-liner summary, used by the plain-Python baseline."""
    model, first, last, _hist = gd()
    pi, inside = monte_carlo_pi()
    return (
        f"b0={model[0]} b_sqft={model[1]} b_beds={model[2]} "
        f"first_mse={first} mse={last} | "
        f"inside={inside} pi={pi} abs_err={abs(pi - math.pi)}"
    )


if __name__ == "__main__":
    print(report())
