"""Forcing from gridded hourly fields (HRRR): the reference the GPU must match.

At time t the hourly fields are interpolated linearly in time and bilinearly in space
(forcing nodes on a regular UTM grid), and wind stress is computed from the 10 m wind
with the same drag law as the parametric storm. The same fade-in ramp applies.
"""
from __future__ import annotations

import numpy as np

from ref.storm import RHO_AIR, StormParams, drag_coefficient


def gridded_fields(data: np.ndarray, meta: dict, t_rel_start: float, x: np.ndarray, y: np.ndarray,
                   params: StormParams | None = None, ramp_s: float = 0.0, t_since_run: float | None = None,
                   p_ambient: float = 101300.0):
    """Pressure (Pa), stress (Pa) and wind speed (m/s) at points (x, y) in UTM metres.

    data: [hour][field: p, u, v][row][col]; t_rel_start: seconds since the forcing's first hour.
    ramp_s / t_since_run: the raised-cosine fade-in measured from the run's start."""
    params = params or StormParams()
    h = np.clip(t_rel_start / 3600.0, 0.0, meta["hours"] - 1)
    k0 = int(min(np.floor(h), meta["hours"] - 2))
    wt = h - k0
    fi = np.clip((x - meta["x0"]) / meta["dx"], 0, meta["nx"] - 1.000001)
    fj = np.clip((y - meta["y0"]) / meta["dx"], 0, meta["ny"] - 1.000001)
    i0, j0 = np.floor(fi).astype(int), np.floor(fj).astype(int)
    wi, wj = fi - i0, fj - j0

    def at(k, f):
        a = data[k, f]
        return ((1 - wi) * (1 - wj) * a[j0, i0] + wi * (1 - wj) * a[j0, i0 + 1]
                + (1 - wi) * wj * a[j0 + 1, i0] + wi * wj * a[j0 + 1, i0 + 1])

    p, u, v = ((1 - wt) * at(k0, f) + wt * at(k0 + 1, f) for f in range(3))
    w = np.hypot(u, v)
    cd = drag_coefficient(w, params)
    r = 1.0
    if ramp_s > 0 and t_since_run is not None:
        r = 0.5 * (1 - np.cos(np.pi * min(1.0, max(0.0, t_since_run / ramp_s))))
    return p_ambient + r * (p - p_ambient), r * RHO_AIR * cd * w * u, r * RHO_AIR * cd * w * v, r * w
