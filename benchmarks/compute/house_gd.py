#!/usr/bin/env python3
"""House-price linear regression via scaled gradient descent (pure Python).

Args: [n] [epochs]
  n=12 (default) uses the locked 12-row Death Notes dataset, 600 epochs.
  n!=12 generates a deterministic synthetic dataset (same LCG as Blood).
Feature scale: sqft/1000, beds/5. lr=0.08.
"""
from __future__ import annotations

import math
import sys

LOCKED = [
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


def lcg_next(state: int) -> int:
    return (state * 1664525 + 1013904223) % 4294967296


def lcg_unit(state: int) -> float:
    return state / 4294967296.0


def synthetic_dataset(n: int, seed: int = 7) -> list[tuple[float, float, float]]:
    data: list[tuple[float, float, float]] = []
    state = seed
    for _ in range(n):
        state = lcg_next(state)
        u_sqft = lcg_unit(state)
        state = lcg_next(state)
        u_beds = lcg_unit(state)
        state = lcg_next(state)
        u_noise = lcg_unit(state)
        sqft = 700.0 + u_sqft * 1800.0
        beds = 1.0 + math.floor(u_beds * 5.0)
        noise = (u_noise - 0.5) * 20.0
        price_k = 40.0 + 0.18 * sqft + 12.0 * beds + noise
        data.append((sqft, beds, price_k))
    return data


def dataset(n: int) -> list[tuple[float, float, float]]:
    if n == 12:
        return list(LOCKED)
    return synthetic_dataset(n, 7)


def predict(b0: float, b_sqft: float, b_beds: float, sqft: float, beds: float) -> float:
    return b0 + b_sqft * sqft + b_beds * beds


def mse(b0: float, b_sqft: float, b_beds: float, data: list[tuple[float, float, float]]) -> float:
    s = 0.0
    for sqft, beds, price_k in data:
        e = predict(b0, b_sqft, b_beds, sqft, beds) - price_k
        s += e * e
    return s / float(len(data))


def gd(data: list[tuple[float, float, float]], lr: float, epochs: int) -> tuple[float, float, float, float, float]:
    b0 = 0.0
    b1 = 0.0
    b2 = 0.0
    n = float(len(data))
    sqft_scale = 1000.0
    beds_scale = 5.0
    first = mse(b0, b1, b2, data)
    for _ in range(epochs):
        g0 = 0.0
        g1 = 0.0
        g2 = 0.0
        for sqft, beds, price_k in data:
            xs = sqft / sqft_scale
            xb = beds / beds_scale
            yhat = b0 + b1 * xs + b2 * xb
            e = yhat - price_k
            g0 += e
            g1 += e * xs
            g2 += e * xb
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
