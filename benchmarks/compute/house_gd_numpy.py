#!/usr/bin/env python3
"""House-price GD using NumPy arrays (optional comparison row).

Same dataset and hyperparameters as house_gd.py. Vectorized reductions may
differ from sequential Python/Blood by a few ULPs; the harness checks MSE
within a relative tolerance.
"""
from __future__ import annotations

import math
import sys

import numpy as np

LOCKED = np.array(
    [
        [720.0, 1.0, 168.0],
        [850.0, 2.0, 205.0],
        [980.0, 2.0, 232.0],
        [1100.0, 3.0, 268.0],
        [1240.0, 3.0, 301.0],
        [1380.0, 3.0, 329.0],
        [1500.0, 3.0, 355.0],
        [1650.0, 4.0, 392.0],
        [1820.0, 4.0, 428.0],
        [1980.0, 4.0, 461.0],
        [2150.0, 5.0, 505.0],
        [2400.0, 5.0, 548.0],
    ],
    dtype=np.float64,
)


def lcg_next(state: int) -> int:
    return (state * 1664525 + 1013904223) % 4294967296


def synthetic_dataset(n: int, seed: int = 7) -> np.ndarray:
    data = np.empty((n, 3), dtype=np.float64)
    state = seed
    for i in range(n):
        state = lcg_next(state)
        u_sqft = state / 4294967296.0
        state = lcg_next(state)
        u_beds = state / 4294967296.0
        state = lcg_next(state)
        u_noise = state / 4294967296.0
        sqft = 700.0 + u_sqft * 1800.0
        beds = 1.0 + math.floor(u_beds * 5.0)
        noise = (u_noise - 0.5) * 20.0
        price_k = 40.0 + 0.18 * sqft + 12.0 * beds + noise
        data[i, 0] = sqft
        data[i, 1] = beds
        data[i, 2] = price_k
    return data


def dataset(n: int) -> np.ndarray:
    if n == 12:
        return LOCKED.copy()
    return synthetic_dataset(n, 7)


def mse(b0: float, b_sqft: float, b_beds: float, data: np.ndarray) -> float:
    yhat = b0 + b_sqft * data[:, 0] + b_beds * data[:, 1]
    err = yhat - data[:, 2]
    return float(np.mean(err * err))


def gd(data: np.ndarray, lr: float, epochs: int) -> tuple[float, float, float, float, float]:
    b0 = 0.0
    b1 = 0.0
    b2 = 0.0
    n = float(data.shape[0])
    sqft_scale = 1000.0
    beds_scale = 5.0
    xs = data[:, 0] / sqft_scale
    xb = data[:, 1] / beds_scale
    y = data[:, 2]
    first = mse(b0, b1, b2, data)
    for _ in range(epochs):
        yhat = b0 + b1 * xs + b2 * xb
        e = yhat - y
        g0 = float(np.sum(e))
        g1 = float(np.sum(e * xs))
        g2 = float(np.sum(e * xb))
        b0 -= lr * (2.0 * g0 / n)
        b1 -= lr * (2.0 * g1 / n)
        b2 -= lr * (2.0 * g2 / n)
    b_sqft = b1 / sqft_scale
    b_beds = b2 / beds_scale
    last = mse(b0, b_sqft, b_beds, data)
    return b0, b_sqft, b_beds, first, last


def main() -> int:
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 12
    if len(sys.argv) > 2:
        epochs = int(sys.argv[2])
    else:
        epochs = 600 if n == 12 else 500
    lr = 0.08
    data = dataset(n)
    b0, b_sqft, b_beds, first, last = gd(data, lr, epochs)
    sys.stdout.write(
        f"n={n} epochs={epochs} lr={lr} b0={b0} b_sqft={b_sqft} b_beds={b_beds} first_mse={first} mse={last}\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
