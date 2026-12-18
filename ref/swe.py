"""Reference solver for the 2D shallow-water equations (float64, numpy).

This is the oracle: the WebGPU engine must reproduce it. It favours clarity over
speed. Arrays are indexed [j, i] = [y, x], row 0 at the south edge.

State: eta (water surface elevation, m), hu, hv (discharge per unit width, m^2/s).
Depth h = eta - z, never negative. Storing eta rather than h keeps a lake at rest
exactly at rest in float32 too, where eta ~ 0 and h ~ 3000 m in the deep Gulf.

Scheme
------
- Finite volume, HLLC flux (Toro), dry-bed wave speeds.
- MUSCL reconstruction of eta, h, u, v with the minmod limiter (order=2), or
  piecewise constant (order=1).
- Hydrostatic reconstruction (Audusse et al. 2004): well balanced and depth
  positive under CFL <= 0.5 per stage.
- SSP-RK2 (Heun) in time; friction split off and treated semi-implicitly.
- Sources: bed slope (through the reconstruction), Coriolis, wind stress,
  atmospheric pressure gradient, Manning friction.

Boundary conditions per edge: "wall", "open" (zero gradient), "eta" (prescribed
surface, velocity zero gradient), "radiate" (outgoing waves leave, the outside sea
level comes in: characteristic boundary), "periodic".

"eta" holds the edge at the given level and so reflects almost all of an outgoing wave
(80% measured); open-sea edges use "radiate", which lets it out (tests).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

import numpy as np

G = 9.81          # m/s^2
RHO_WATER = 1025.0  # kg/m^3, sea water
H_DRY = 1e-6      # m: below this a cell has no velocity
H_WIND = 0.05     # m: wind stress ramps in over this depth so a wetting front isn't flung
NG = 2            # ghost cells per side

Edge = str  # "wall" | "open" | "eta" | "radiate" | "periodic"


@dataclass
class Boundary:
    west: Edge = "wall"
    east: Edge = "wall"
    south: Edge = "wall"
    north: Edge = "wall"
    # outside surface for "eta" and "radiate" edges: f(t, edge) -> array along the edge (or scalar)
    eta: Callable[[float, str], np.ndarray | float] | None = None


@dataclass
class Forcing:
    """Fields that drive the water. Each callable returns an (ny, nx) array at time t."""
    wind_stress: Callable[[float], tuple[np.ndarray, np.ndarray]] | None = None  # Pa
    pressure: Callable[[float], np.ndarray] | None = None  # Pa (absolute or anomaly)
    coriolis: np.ndarray | float = 0.0  # f, 1/s
    manning: np.ndarray | float = 0.0   # n, s/m^(1/3)


@dataclass
class Model:
    z: np.ndarray            # bed elevation (ny, nx), m
    dx: float
    dy: float
    bc: Boundary = field(default_factory=Boundary)
    forcing: Forcing = field(default_factory=Forcing)
    order: int = 2
    cfl: float = 0.45

    def __post_init__(self) -> None:
        self.z = np.asarray(self.z, dtype=np.float64)
        self.ny, self.nx = self.z.shape
        self.zp = self._pad(self.z, kind="z")


# ---------------------------------------------------------------- ghosts

    def _pad(self, a: np.ndarray, kind: str, t: float = 0.0) -> np.ndarray:
        """Pad an (ny, nx) field with NG ghost cells. kind: z, h, u (x-normal), v (y-normal), s (scalar)."""
        p = np.pad(a, NG, mode="edge")
        for edge in ("west", "east", "south", "north"):
            mode = getattr(self.bc, edge)
            ghost, mirror, _ = self._slices(edge)
            if mode == "periodic":
                p[ghost] = p[self._wrap(edge)]
            elif mode == "wall":
                p[ghost] = p[mirror]
                normal = (kind == "u" and edge in ("west", "east")) or (kind == "v" and edge in ("south", "north"))
                if normal:
                    p[ghost] = -p[ghost]
            # "open" and "eta": edge padding already gives zero gradient
        return p

    def _slices(self, edge: str):
        n = NG
        if edge == "west":
            return np.s_[:, :n], np.s_[:, 2 * n - 1:n - 1:-1], np.s_[:, n]
        if edge == "east":
            return np.s_[:, -n:], np.s_[:, -n - 1:-2 * n - 1:-1], np.s_[:, -n - 1]
        if edge == "south":
            return np.s_[:n, :], np.s_[2 * n - 1:n - 1:-1, :], np.s_[n, :]
        return np.s_[-n:, :], np.s_[-n - 1:-2 * n - 1:-1, :], np.s_[-n - 1, :]

    def _wrap(self, edge: str):
        n = NG
        if edge == "west":
            return np.s_[:, -2 * n:-n]
        if edge == "east":
            return np.s_[:, n:2 * n]
        if edge == "south":
            return np.s_[-2 * n:-n, :]
        return np.s_[n:2 * n, :]

    def _padded_state(self, eta: np.ndarray, hu: np.ndarray, hv: np.ndarray, t: float):
        h = np.maximum(eta - self.z, 0.0)
        u, v = velocity(h, hu), velocity(h, hv)
        hp = self._pad(h, "h")
        up = self._pad(u, "u")
        vp = self._pad(v, "v")
        zp = self.zp
        etap = hp + zp
        for edge in ("west", "east", "south", "north"):
            kind = getattr(self.bc, edge)
            if kind not in ("eta", "radiate"):
                continue
            ghost, _, inner = self._slices(edge)
            target = self.bc.eta(t, edge) if self.bc.eta else 0.0
            target = np.asarray(target, dtype=np.float64)
            if target.ndim == 1:  # one value per cell along the edge
                target = np.pad(target, NG, mode="edge")
            else:
                target = np.full(hp[inner].shape, float(target))
            if kind == "eta":
                t2 = target[None, :] if edge in ("south", "north") else target[:, None]
                etap[ghost] = np.maximum(t2, zp[ghost])
                hp[ghost] = etap[ghost] - zp[ghost]
                continue
            # characteristic boundary: the outgoing Riemann invariant u_n + 2c comes from the
            # edge cell, the incoming one -2c from the outside sea at rest at `target`
            sign = -1.0 if edge in ("west", "south") else 1.0
            normal = up if edge in ("west", "east") else vp
            h_in = hp[inner]
            un_in = sign * normal[inner]
            z_e = zp[inner]
            c_in = np.sqrt(G * h_in)
            c_ext = np.sqrt(G * np.maximum(target - z_e, 0.0))
            r_out = un_in + 2.0 * c_in
            r_in = -2.0 * c_ext
            un_g = 0.5 * (r_out + r_in)
            h_g = np.maximum(0.25 * (r_out - r_in), 0.0) ** 2 / G
            dry = h_in <= H_DRY  # nothing to radiate from a dry edge cell: hold the outside level
            h_g = np.where(dry, np.maximum(target - z_e, 0.0), h_g)
            un_g = np.where(dry, 0.0, un_g)
            col = (lambda a: a[None, :]) if edge in ("south", "north") else (lambda a: a[:, None])
            hp[ghost] = col(h_g)
            etap[ghost] = hp[ghost] + zp[ghost]
            normal[ghost] = col(sign * un_g)
        return etap, hp, up, vp


# ---------------------------------------------------------------- spatial operator

    def rhs(self, eta, hu, hv, t):
        """Time derivative of (eta, hu, hv) from fluxes and non-friction sources."""
        etap, hp, up, vp = self._padded_state(eta, hu, hv, t)
        d_eta = np.zeros_like(eta)
        d_hu = np.zeros_like(eta)
        d_hv = np.zeros_like(eta)

        for axis, dxa in ((1, self.dx), (0, self.dy)):
            # normal velocity is u along x, v along y
            un, ut = (up, vp) if axis == 1 else (vp, up)
            (eL, eR), (hL, hR), (uL, uR), (tL, tR) = (
                self._faces(q, axis) for q in (etap, hp, un, ut))
            zL, zR = eL - hL, eR - hR
            zf = np.maximum(zL, zR)
            hLs = np.maximum(0.0, eL - zf)
            hRs = np.maximum(0.0, eR - zf)
            fm, fn, ft = hllc(hLs, uL, tL, hRs, uR, tR)
            # Audusse corrections: the cell on each side sees its own hydrostatic push
            fn_left_cell = fn + 0.5 * G * (hL ** 2 - hLs ** 2)   # face seen from the cell to its left
            fn_right_cell = fn + 0.5 * G * (hR ** 2 - hRs ** 2)  # seen from the cell to its right

            dm = -_face_difference(fm, fm, axis, dxa)
            dn = -_face_difference(fn_right_cell, fn_left_cell, axis, dxa)
            dt_ = -_face_difference(ft, ft, axis, dxa)
            if self.order == 2:
                # centred bed-slope source from the cell's own reconstructed sides
                if axis == 1:
                    h_lo, h_hi = hR[:, :-1], hL[:, 1:]
                    z_lo, z_hi = zR[:, :-1], zL[:, 1:]
                else:
                    h_lo, h_hi = hR[:-1, :], hL[1:, :]
                    z_lo, z_hi = zR[:-1, :], zL[1:, :]
                dn -= G * 0.5 * (h_lo + h_hi) * (z_hi - z_lo) / dxa
            d_eta += dm
            if axis == 1:
                d_hu += dn
                d_hv += dt_
            else:
                d_hv += dn
                d_hu += dt_

        h = np.maximum(eta - self.z, 0.0)
        f = self.forcing
        if np.any(f.coriolis):
            d_hu += f.coriolis * hv
            d_hv -= f.coriolis * hu
        if f.wind_stress is not None:
            tx, ty = f.wind_stress(t)
            ramp = np.clip(h / H_WIND, 0.0, 1.0)
            d_hu += ramp * tx / RHO_WATER
            d_hv += ramp * ty / RHO_WATER
        if f.pressure is not None:
            p = self._pad(f.pressure(t), "s")
            dpdx = (p[NG:-NG, NG + 1:-NG + 1] - p[NG:-NG, NG - 1:-NG - 1]) / (2 * self.dx)
            dpdy = (p[NG + 1:-NG + 1 or None, NG:-NG] - p[NG - 1:-NG - 1, NG:-NG]) / (2 * self.dy)
            d_hu -= h * dpdx / RHO_WATER
            d_hv -= h * dpdy / RHO_WATER
        return d_eta, d_hu, d_hv

    def _faces(self, qp: np.ndarray, axis: int):
        """Left and right states at the nx+1 (or ny+1) faces of the interior cells."""
        n = NG
        if axis == 1:
            c = qp[n:-n, n - 1:qp.shape[1] - n + 1]     # interior plus one ghost each side
            lo = qp[n:-n, n - 2:qp.shape[1] - n]
            hi = qp[n:-n, n:qp.shape[1] - n + 2]
            s = minmod(c - lo, hi - c) if self.order == 2 else np.zeros_like(c)
            left = c[:, :-1] + 0.5 * s[:, :-1]
            right = c[:, 1:] - 0.5 * s[:, 1:]
        else:
            c = qp[n - 1:qp.shape[0] - n + 1, n:-n]
            lo = qp[n - 2:qp.shape[0] - n, n:-n]
            hi = qp[n:qp.shape[0] - n + 2, n:-n]
            s = minmod(c - lo, hi - c) if self.order == 2 else np.zeros_like(c)
            left = c[:-1, :] + 0.5 * s[:-1, :]
            right = c[1:, :] - 0.5 * s[1:, :]
        return left, right


# ---------------------------------------------------------------- time stepping

    def max_dt(self, eta, hu, hv) -> float:
        h = np.maximum(eta - self.z, 0.0)
        c = np.sqrt(G * h)
        u, v = np.abs(velocity(h, hu)), np.abs(velocity(h, hv))
        sx = np.max(u + c) / self.dx
        sy = np.max(v + c) / self.dy
        speed = max(sx, sy)
        return np.inf if speed == 0 else self.cfl / speed

    def step(self, eta, hu, hv, t, dt):
        """One SSP-RK2 step of length dt, then semi-implicit friction."""
        def euler(e, a, b, tt):
            de, da, db = self.rhs(e, a, b, tt)
            e1 = np.maximum(e + dt * de, self.z)
            a1, b1 = a + dt * da, b + dt * db
            dry = (e1 - self.z) <= H_DRY
            a1[dry] = 0.0
            b1[dry] = 0.0
            return e1, a1, b1

        e1, a1, b1 = euler(eta, hu, hv, t)
        e2, a2, b2 = euler(e1, a1, b1, t + dt)
        eta = np.maximum(0.5 * (eta + e2), self.z)
        hu = 0.5 * (hu + a2)
        hv = 0.5 * (hv + b2)
        return self.friction(eta, hu, hv, dt)

    def friction(self, eta, hu, hv, dt):
        n = self.forcing.manning
        if not np.any(n):
            return eta, hu, hv
        h = np.maximum(eta - self.z, 0.0)
        wet = h > H_DRY
        hs = np.where(wet, h, 1.0)
        speed = np.hypot(hu, hv) / hs
        k = G * np.asarray(n) ** 2 * speed / hs ** (4.0 / 3.0)
        denom = 1.0 + dt * k
        return eta, np.where(wet, hu / denom, 0.0), np.where(wet, hv / denom, 0.0)

    def run(self, eta, hu, hv, t_end, t0=0.0, max_steps=10_000_000, dt_max=np.inf, on_step=None):
        t = t0
        steps = 0
        while t < t_end - 1e-12 and steps < max_steps:
            dt = min(self.max_dt(eta, hu, hv), dt_max, t_end - t)
            eta, hu, hv = self.step(eta, hu, hv, t, dt)
            t += dt
            steps += 1
            if on_step is not None:
                on_step(t, eta, hu, hv)
        return eta, hu, hv, t, steps


# ---------------------------------------------------------------- building blocks

def _face_difference(f_low_face, f_high_face, axis, d):
    """(flux at a cell's high face - flux at its low face) / d. Cell k has its low face
    at index k and its high face at k + 1. The two arrays let each cell use the face
    value seen from its own side (the hydrostatic corrections differ)."""
    if axis == 1:
        return (f_high_face[:, 1:] - f_low_face[:, :-1]) / d
    return (f_high_face[1:, :] - f_low_face[:-1, :]) / d


def minmod(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.where(a * b > 0, np.sign(a) * np.minimum(np.abs(a), np.abs(b)), 0.0)


def velocity(h: np.ndarray, q: np.ndarray) -> np.ndarray:
    """q / h, zero where the cell is dry."""
    return np.where(h > H_DRY, q / np.where(h > H_DRY, h, 1.0), 0.0)


def hllc(hL, uL, vL, hR, uR, vR):
    """HLLC flux for the shallow-water equations along the face normal.

    u is the normal velocity, v the tangential one. Returns the fluxes of
    (h, h*u, h*v). Handles dry states on either side (Toro 2001, ch. 10)."""
    cL = np.sqrt(G * hL)
    cR = np.sqrt(G * hR)
    dryL = hL <= H_DRY
    dryR = hR <= H_DRY
    # two-rarefaction estimates for the star region
    h_star = (0.5 * (cL + cR) + 0.25 * (uL - uR)) ** 2 / G
    u_star = 0.5 * (uL + uR) + cL - cR
    c_star = np.sqrt(G * h_star)
    sL = np.minimum(uL - cL, u_star - c_star)
    sR = np.maximum(uR + cR, u_star + c_star)
    sL = np.where(dryL, uR - 2.0 * cR, np.where(dryR, uL - cL, sL))
    sR = np.where(dryR, uL + 2.0 * cL, np.where(dryL, uR + cR, sR))

    fL_m, fL_n = hL * uL, hL * uL * uL + 0.5 * G * hL * hL
    fR_m, fR_n = hR * uR, hR * uR * uR + 0.5 * G * hR * hR
    width = sR - sL
    safe = np.where(np.abs(width) > 1e-14, width, 1.0)
    hll_m = (sR * fL_m - sL * fR_m + sL * sR * (hR - hL)) / safe
    hll_n = (sR * fL_n - sL * fR_n + sL * sR * (hR * uR - hL * uL)) / safe
    fm = np.where(sL >= 0, fL_m, np.where(sR <= 0, fR_m, hll_m))
    fn = np.where(sL >= 0, fL_n, np.where(sR <= 0, fR_n, hll_n))
    # contact wave speed decides which side's tangential velocity is carried
    num = sL * hR * (uR - sR) - sR * hL * (uL - sL)
    den = hR * (uR - sR) - hL * (uL - sL)
    s_star = np.where(np.abs(den) > 1e-14, num / np.where(np.abs(den) > 1e-14, den, 1.0), 0.0)
    ft = fm * np.where(s_star >= 0, vL, vR)
    both_dry = dryL & dryR
    return (np.where(both_dry, 0.0, fm), np.where(both_dry, 0.0, fn), np.where(both_dry, 0.0, ft))
