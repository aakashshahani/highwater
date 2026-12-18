"""Hurricane wind and pressure fields from a best track (parametric model).

The storm is described by its track: centre position, central pressure, maximum
wind and radius of maximum wind every few hours. From those, the Holland (1980)
profile gives pressure and gradient wind at any distance; boundary-layer
reduction, inflow angle and the storm's forward motion turn that into a surface
wind; a drag law turns wind into stress on the water.

Every coefficient is a named parameter with its source, so the validation can
say which ones were tuned (on Helene only) and which were fixed in advance.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.interpolate import PchipInterpolator

RHO_AIR = 1.15        # kg/m^3, near-surface air in a hurricane
OMEGA = 7.2921e-5     # rad/s, Earth's rotation
R_EARTH = 6371000.0   # m
E = np.e


@dataclass
class StormParams:
    p_ambient_hpa: float = 1013.0  # used when the best track has no outer isobar
    bl_factor: float = 0.9         # gradient wind -> 10 m wind (Powell et al. 2003 ~0.9 over sea)
    avg_factor: float = 0.93       # 1-minute sustained -> 10-minute mean (WMO 2010, at sea)
    inflow_deg: float = 20.0       # surface inflow angle toward the centre
    trans_factor: float = 0.55     # share of forward motion added to the wind (Lin & Chavas 2012)
    trans_rotation_deg: float = 20.0  # that added vector is turned clockwise (Lin & Chavas 2012)
    # Drag coefficient ceiling at high wind. Powell et al. (2003) found drag levels off
    # near hurricane force; 0.0020 was chosen on Helene alone (validate/score_tuning.py,
    # validate/out/tuning_helene.json) from 0.0018-0.0028 and then frozen before the
    # held-out storms were run.
    cd_cap: float = 0.0020
    # "garratt_cap": Garratt (1977) capped at cd_cap; "zijlema2012": Zijlema et al. (2012),
    # fitted to observations, no parameter tuned here (validate/drag_law.md)
    drag_law: str = "garratt_cap"
    b_min: float = 1.0
    b_max: float = 2.5
    # "radii": per quadrant, a profile through the eyewall max and NHC's 64/50/34 kt radii
    # (the information ADCIRC's GAHM fits to); "holland1980": max wind and pressure alone.
    wind_model: str = "radii"


@dataclass
class TrackState:
    lat: float
    lon: float
    vmax: float       # 1-minute 10 m wind, m/s
    pc: float         # central pressure, Pa
    pn: float         # ambient pressure, Pa
    rmw: float        # m
    vt_east: float    # forward motion, m/s
    vt_north: float
    # vortex speed table per quadrant (NE, SE, SW, NW) at PROFILE_R, from NHC's radii
    shape: np.ndarray | None = None


class Track:
    """A best track that can be sampled at any time in its span."""

    def __init__(self, fixes: list[dict], params: StormParams | None = None):
        self.params = params or StormParams()
        fixes = [f for f in fixes if f["pmin_hpa"] and f["rmw_m"]]
        self.t = np.array([np.datetime64(f["time"].rstrip("Z")).astype("datetime64[s]").astype(float)
                           for f in fixes])
        self.lat = np.array([f["lat"] for f in fixes])
        self.lon = np.array([f["lon"] for f in fixes])
        self.vmax = np.array([f["vmax_ms"] for f in fixes])
        self.pc = np.array([f["pmin_hpa"] for f in fixes]) * 100.0
        self.pn = np.array([f["poci_hpa"] or self.params.p_ambient_hpa for f in fixes]) * 100.0
        self.rmw = np.array([f["rmw_m"] for f in fixes])
        self._lat = PchipInterpolator(self.t, self.lat)
        self._lon = PchipInterpolator(self.t, self.lon)
        # per fix: (4 quadrants, len(PROFILE_R)) vortex speed table
        self.shape = np.array([self._fit(f, ti) for f, ti in zip(fixes, self.t, strict=True)])

    def _fit(self, fix: dict, t: float) -> np.ndarray:
        vt_e, vt_n = self._motion(t, float(self._lat(t)))
        vm = max(fix["vmax_ms"] - self.params.trans_factor * np.hypot(vt_e, vt_n), 0.5 * fix["vmax_ms"])
        return quadrant_profiles(vm, fix["rmw_m"], fix["radii_m"], vt_e, vt_n, self.params)

    def _motion(self, t: float, lat: float) -> tuple[float, float]:
        dlat, dlon = float(self._lat(t, 1)), float(self._lon(t, 1))  # degrees per second
        return np.radians(dlon) * R_EARTH * np.cos(np.radians(lat)), np.radians(dlat) * R_EARTH

    @property
    def span(self) -> tuple[float, float]:
        return float(self.t[0]), float(self.t[-1])

    def at(self, t: float) -> TrackState:
        t = float(np.clip(t, self.t[0], self.t[-1]))
        lat, lon = float(self._lat(t)), float(self._lon(t))
        vt_east, vt_north = self._motion(t, lat)

        def lin(a):
            return float(np.interp(t, self.t, a))

        k = int(np.clip(np.searchsorted(self.t, t) - 1, 0, len(self.t) - 2))
        w = (t - self.t[k]) / (self.t[k + 1] - self.t[k])
        shape = (1 - w) * self.shape[k] + w * self.shape[k + 1]
        return TrackState(lat, lon, lin(self.vmax), lin(self.pc), lin(self.pn), lin(self.rmw),
                          vt_east, vt_north, shape)


def holland_b(vmax_gradient: float, dp: float, params: StormParams) -> float:
    """Holland's B from the gradient-level maximum wind: B = rho e Vmax^2 / dp."""
    if dp <= 0:
        return params.b_min
    return float(np.clip(RHO_AIR * E * vmax_gradient ** 2 / dp, params.b_min, params.b_max))


def fields(state: TrackState, lat: np.ndarray, lon: np.ndarray, params: StormParams | None = None):
    """Surface pressure (Pa), 10 m wind (10-minute mean, m/s) and wind stress (Pa)
    at each point. Returns p, u10, v10, tau_x, tau_y with the shape of lat."""
    params = params or StormParams()
    # local east/north offsets from the centre (equirectangular, fine within ~1000 km)
    dx = np.radians(lon - state.lon) * R_EARTH * np.cos(np.radians(0.5 * (lat + state.lat)))
    dy = np.radians(lat - state.lat) * R_EARTH
    r = np.maximum(np.hypot(dx, dy), 1.0)
    f = 2 * OMEGA * np.sin(np.radians(lat))

    dp = state.pn - state.pc
    vt = np.hypot(state.vt_east, state.vt_north)
    # the best-track maximum includes forward motion; the symmetric vortex does not
    v_sym_max = max(state.vmax - params.trans_factor * vt, 0.5 * state.vmax)
    b = holland_b(v_sym_max / params.bl_factor, dp, params)

    x = (state.rmw / r) ** b
    p = state.pc + dp * np.exp(-x)
    vg = np.sqrt(b * dp / RHO_AIR * x * np.exp(-x) + (0.5 * r * f) ** 2) - 0.5 * r * np.abs(f)
    if params.wind_model == "radii" and state.shape is not None:
        bearing = np.arctan2(dx, dy)  # radians clockwise from north
        speed = profile_speed(state.shape, r, bearing)
        vg = speed / params.bl_factor
    else:
        speed = params.bl_factor * vg

    # counter-clockwise in the north, turned inward by the inflow angle
    ex, ey = dx / r, dy / r                       # unit vector outward from the centre
    tx, ty = -ey, ex                              # counter-clockwise tangent
    a = np.radians(params.inflow_deg)
    u = speed * (tx * np.cos(a) - ex * np.sin(a))
    v = speed * (ty * np.cos(a) - ey * np.sin(a))

    # forward motion, turned clockwise, fading with distance like the vortex
    rot = np.radians(-params.trans_rotation_deg)
    mx = state.vt_east * np.cos(rot) - state.vt_north * np.sin(rot)
    my = state.vt_east * np.sin(rot) + state.vt_north * np.cos(rot)
    f0 = 2 * OMEGA * np.sin(np.radians(state.lat))
    vg_at_rmw = np.sqrt(b * dp / (RHO_AIR * E) + (0.5 * state.rmw * f0) ** 2) - 0.5 * state.rmw * abs(f0)
    fade = np.clip(vg / max(vg_at_rmw, 1e-6), 0.0, 1.0)
    u = u + params.trans_factor * mx * fade
    v = v + params.trans_factor * my * fade

    u10, v10 = params.avg_factor * u, params.avg_factor * v
    w = np.hypot(u10, v10)
    cd = drag_coefficient(w, params)
    return p, u10, v10, RHO_AIR * cd * w * u10, RHO_AIR * cd * w * v10


def drag_coefficient(w10: np.ndarray, params: StormParams) -> np.ndarray:
    """Sea-surface drag coefficient for a 10 m wind speed (m/s)."""
    if params.drag_law == "zijlema2012":
        x = np.asarray(w10) / 31.5
        return np.maximum((0.55 + 2.97 * x - 1.49 * x * x) * 1e-3, ZIJLEMA_FLOOR)
    # Garratt (1977) linear law, capped (Powell et al. 2003: Cd levels off near hurricane force)
    return np.minimum((0.75 + 0.067 * w10) * 1e-3, params.cd_cap)


ZIJLEMA_FLOOR = 1.0e-3  # beyond ~60 m/s the fit falls toward zero, outside its data


def radius_of_wind(state: TrackState, threshold: float, bearing_deg: float, params: StormParams,
                   r_max: float = 1.2e6) -> float:
    """Outermost distance (m) along a bearing at which the 1-minute 10 m wind reaches threshold (m/s).
    Used to compare the model storm with the best track's wind radii."""
    rs = np.linspace(1000.0, r_max, 2400)
    b = np.radians(bearing_deg)
    lat = state.lat + np.degrees(rs * np.cos(b) / R_EARTH)
    lon = state.lon + np.degrees(rs * np.sin(b) / (R_EARTH * np.cos(np.radians(state.lat))))
    _, u10, v10, _, _ = fields(state, lat, lon, params)
    one_minute = np.hypot(u10, v10) / params.avg_factor
    above = np.nonzero(one_minute >= threshold)[0]
    return float(rs[above[-1]]) if above.size else 0.0


# ---------------------------------------------------------------- profile through NHC's radii

QUADRANT_BEARINGS = np.radians([45.0, 135.0, 225.0, 315.0])
# radii at which each quadrant's profile is tabulated (log spaced, 1 km to 2000 km)
PROFILE_R = np.geomspace(1.0e3, 2.0e6, 96)
CORE_B = 1.5  # shape of the eye inside the radius of max wind (Holland 1980 core)


def radii_profile(vm: float, rm: float, knots: list[tuple[float, float]]) -> np.ndarray:
    """Symmetric 1-minute surface wind at PROFILE_R for one quadrant.

    Inside rm: a Holland (1980) core peaking at vm. Outside: a power law
    V ~ r^-a through each (radius, speed) knot in turn, extended past the last
    knot with the last segment's exponent. Passing through NHC's radii exactly
    and decaying between them, it always weakens outward."""
    pts = [(rm, vm)]
    for r, v in sorted(knots):
        if r > pts[-1][0] and v < pts[-1][1]:
            pts.append((r, v))
    r = PROFILE_R
    y = (rm / r) ** CORE_B
    core = vm * np.sqrt(np.clip(y * np.exp(1.0 - y), 0.0, None))
    out = np.where(r <= rm, core, 0.0)
    if len(pts) == 1:  # no radii: a Holland (1980)-like decay outside too
        return np.where(r <= rm, core, core)
    exps = [np.log(v0 / v1) / np.log(r1 / r0) for (r0, v0), (r1, v1) in zip(pts[:-1], pts[1:], strict=True)]
    for (r0, v0), a, nxt in zip(pts[:-1], exps, pts[1:] + [(np.inf, 0.0)], strict=False):
        seg = (r > r0) & (r <= nxt[0])
        out = np.where(seg, v0 * (r0 / r) ** a, out)
    r_last, v_last = pts[-1]
    out = np.where(r > r_last, v_last * (r_last / r) ** exps[-1], out)
    return out


def quadrant_profiles(vm: float, rm: float, radii: dict, vt_e: float, vt_n: float,
                      params: StormParams) -> np.ndarray:
    """(4, len(PROFILE_R)) symmetric profiles, one per quadrant (NE, SE, SW, NW).

    NHC radii describe the total wind, forward motion included. fields() adds
    trans_factor * motion * (V / Vm) to the vortex, so at a radius where the total
    is the threshold the vortex alone is threshold / |d + k m / Vm|, d being the
    vortex's wind direction there; that is the knot used."""
    rot = np.radians(-params.trans_rotation_deg)
    mx = vt_e * np.cos(rot) - vt_n * np.sin(rot)
    my = vt_e * np.sin(rot) + vt_n * np.cos(rot)
    a = np.radians(params.inflow_deg)
    k = params.trans_factor / max(vm, 1.0)
    out = np.empty((4, PROFILE_R.size))
    for q, theta in enumerate(QUADRANT_BEARINGS):
        e_e, e_n = np.sin(theta), np.cos(theta)
        t_e, t_n = -np.cos(theta), np.sin(theta)
        d_e, d_n = t_e * np.cos(a) - e_e * np.sin(a), t_n * np.cos(a) - e_n * np.sin(a)
        gain = np.hypot(d_e + k * mx, d_n + k * my)
        knots = [(quads[q], int(thr) * 0.514444 / gain)
                 for thr, quads in radii.items() if quads[q] > rm]
        out[q] = radii_profile(vm, rm, knots)
    return out


def _azimuthal_weights(bearing: np.ndarray):
    """Indices and weights to blend the two quadrant profiles around a bearing."""
    pos = np.mod(bearing - QUADRANT_BEARINGS[0], 2 * np.pi) / (np.pi / 2)  # 0 at NE, 1 at SE ...
    i = np.floor(pos).astype(int) % 4
    return i, (i + 1) % 4, pos - np.floor(pos)


def profile_speed(profiles: np.ndarray, r: np.ndarray, bearing: np.ndarray) -> np.ndarray:
    """Vortex speed at each point from the quadrant table (linear in log r, then by bearing)."""
    lr = np.log(np.clip(r, PROFILE_R[0], PROFILE_R[-1]))
    grid = np.log(PROFILE_R)
    j = np.clip(np.searchsorted(grid, lr) - 1, 0, grid.size - 2)
    wr = (lr - grid[j]) / (grid[j + 1] - grid[j])
    i0, i1, wb = _azimuthal_weights(bearing)

    def at(q):
        return (1 - wr) * profiles[q, j] + wr * profiles[q, j + 1]

    return (1 - wb) * at(i0) + wb * at(i1)
