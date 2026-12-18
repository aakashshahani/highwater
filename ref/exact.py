"""Exact solutions the solvers are tested against.

- riemann: the exact 1D shallow-water Riemann problem (dam breaks, wet or dry
  bed), following Toro, "Shock-Capturing Methods for Free-Surface Shallow
  Flows" (2001), chapters 5 and 6.
- thacker_planar: Thacker's (1981) planar surface oscillating in a paraboloid,
  in the form given by SWASHES (Delestre et al. 2013), with a moving shoreline.
"""
from __future__ import annotations

import numpy as np

G = 9.81


def _f(h, hk):
    """Velocity jump across a rarefaction (h <= hk) or shock (h > hk)."""
    if h <= hk:
        return 2.0 * (np.sqrt(G * h) - np.sqrt(G * hk))
    return (h - hk) * np.sqrt(0.5 * G * (h + hk) / (h * hk))


def _df(h, hk):
    if h <= hk:
        return np.sqrt(G / h)
    s = np.sqrt(0.5 * G * (h + hk) / (h * hk))
    return s - (h - hk) * G / (4.0 * h * h * s)


def riemann(hL: float, uL: float, hR: float, uR: float, xi: np.ndarray):
    """Depth and velocity at similarity coordinate xi = x / t."""
    xi = np.asarray(xi, dtype=np.float64)
    cL, cR = np.sqrt(G * hL), np.sqrt(G * hR)
    h = np.zeros_like(xi)
    u = np.zeros_like(xi)

    if hL <= 0 and hR <= 0:
        return h, u
    if hR <= 0:  # dry bed on the right
        head, tail = uL - cL, uL + 2 * cL
        fan = (xi > head) & (xi < tail)
        h[xi <= head], u[xi <= head] = hL, uL
        h[fan] = (uL + 2 * cL - xi[fan]) ** 2 / (9 * G)
        u[fan] = (uL + 2 * cL + 2 * xi[fan]) / 3
        return h, u
    if hL <= 0:  # dry bed on the left
        head, tail = uR + cR, uR - 2 * cR
        fan = (xi > tail) & (xi < head)
        h[xi >= head], u[xi >= head] = hR, uR
        h[fan] = (-uR + 2 * cR + xi[fan]) ** 2 / (9 * G)
        u[fan] = (uR - 2 * cR + 2 * xi[fan]) / 3
        return h, u
    if uR - uL >= 2 * (cL + cR):
        raise ValueError("dry region forms in the middle; not needed by the tests")

    hs = (0.5 * (cL + cR) + 0.25 * (uL - uR)) ** 2 / G  # two-rarefaction guess
    for _ in range(100):
        fval = _f(hs, hL) + _f(hs, hR) + uR - uL
        step = fval / (_df(hs, hL) + _df(hs, hR))
        hs = max(hs - step, 1e-12)
        if abs(step) < 1e-14 * hs:
            break
    us = 0.5 * (uL + uR) + 0.5 * (_f(hs, hR) - _f(hs, hL))
    cs = np.sqrt(G * hs)

    left = xi <= us
    # left wave
    if hs > hL:  # shock
        sL = uL - cL * np.sqrt(0.5 * hs * (hs + hL)) / hL
        m = left & (xi <= sL)
        h[m], u[m] = hL, uL
        m = left & (xi > sL)
        h[m], u[m] = hs, us
    else:  # rarefaction
        head, tail = uL - cL, us - cs
        m = left & (xi <= head)
        h[m], u[m] = hL, uL
        m = left & (xi > head) & (xi < tail)
        h[m] = (uL + 2 * cL - xi[m]) ** 2 / (9 * G)
        u[m] = (uL + 2 * cL + 2 * xi[m]) / 3
        m = left & (xi >= tail)
        h[m], u[m] = hs, us
    right = ~left
    if hs > hR:
        sR = uR + cR * np.sqrt(0.5 * hs * (hs + hR)) / hR
        m = right & (xi >= sR)
        h[m], u[m] = hR, uR
        m = right & (xi < sR)
        h[m], u[m] = hs, us
    else:
        head, tail = uR + cR, us + cs
        m = right & (xi >= head)
        h[m], u[m] = hR, uR
        m = right & (xi < head) & (xi > tail)
        h[m] = (-uR + 2 * cR + xi[m]) ** 2 / (9 * G)
        u[m] = (uR - 2 * cR + 2 * xi[m]) / 3
        m = right & (xi <= tail)
        h[m], u[m] = hs, us
    return h, u


def thacker_planar(x, y, t, a=1.0, h0=0.1, eta=0.5, L=4.0):
    """Bed, depth and velocity of Thacker's planar oscillation. Domain [0, L]^2."""
    omega = np.sqrt(2 * G * h0) / a
    xr, yr = x - L / 2, y - L / 2
    z = -h0 * (1 - (xr ** 2 + yr ** 2) / a ** 2)
    surface = eta * h0 / a ** 2 * (2 * xr * np.cos(omega * t) + 2 * yr * np.sin(omega * t) - eta)
    h = np.maximum(surface - z, 0.0)
    u = np.where(h > 0, -eta * omega * np.sin(omega * t), 0.0)
    v = np.where(h > 0, eta * omega * np.cos(omega * t), 0.0)
    return z, h, u, v, omega
