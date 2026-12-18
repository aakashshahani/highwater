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
    cd_cap: float = 0.0025         # drag coefficient ceiling at high wind (Powell et al. 2003)
    b_min: float = 1.0
    b_max: float = 2.5
    # "radii": Holland (2010) profile fitted per quadrant to NHC's wind radii (like ADCIRC's GAHM);
    # "holland1980": the classic profile from max wind and pressure alone.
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
    # Holland (2010) shape per quadrant NE, SE, SW, NW: inner B, outer exponent xn, radius rn (m)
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
        self.shape = np.array([self._fit(f, ti) for f, ti in zip(fixes, self.t, strict=True)])  # (n, 4, 3)

    def _fit(self, fix: dict, t: float) -> np.ndarray:
        vt_e, vt_n = self._motion(t, float(self._lat(t)))
        vm = max(fix["vmax_ms"] - self.params.trans_factor * np.hypot(vt_e, vt_n), 0.5 * fix["vmax_ms"])
        return fit_quadrants(vm, fix["rmw_m"], fix["radii_m"], vt_e, vt_n, self.params)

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
        bq, xq, rq = (_azimuthal(state.shape[:, i], bearing) for i in range(3))
        speed = holland2010(r, v_sym_max, state.rmw, bq, xq, rq)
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
    """Garratt (1977) linear drag law, capped (Powell et al. 2003: Cd levels off near hurricane force)."""
    return np.minimum((0.75 + 0.067 * w10) * 1e-3, params.cd_cap)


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


# ---------------------------------------------------------------- Holland (2010) fitted to radii

QUADRANT_BEARINGS = np.radians([45.0, 135.0, 225.0, 315.0])


def holland2010(r, vm, rm, b, xn, rn):
    """Holland, Belanger & Fritz (2010) surface wind profile.

    V = Vm [ (Rm/r)^B exp(1 - (Rm/r)^B) ]^x, with x = 0.5 inside Rm and rising (or
    falling) linearly to xn at rn outside it. It peaks at Rm with speed Vm for any
    B; B sets the core's width and xn how slowly the outer winds decay."""
    r = np.maximum(r, 1.0)
    y = (rm / r) ** b
    base = np.clip(y * np.exp(1.0 - y), 1e-30, None)
    frac = np.clip((r - rm) / np.maximum(rn - rm, 1.0), 0.0, 1.0)
    x = np.where(r <= rm, 0.5, 0.5 + (xn - 0.5) * frac)
    return vm * base ** x


def _azimuthal(q: np.ndarray, bearing: np.ndarray) -> np.ndarray:
    """Periodic linear interpolation of four quadrant values (NE, SE, SW, NW) by bearing."""
    pos = (np.mod(bearing - QUADRANT_BEARINGS[0], 2 * np.pi)) / (np.pi / 2)  # 0 at NE, 1 at SE ...
    i = np.floor(pos).astype(int) % 4
    w = pos - np.floor(pos)
    return (1 - w) * q[i] + w * q[(i + 1) % 4]


def fit_quadrants(vm: float, rm: float, radii: dict, vt_e: float, vt_n: float, params: StormParams) -> np.ndarray:
    """Fit (B, xn, rn) in each quadrant so the profile passes through NHC's radii.

    NHC radii describe the total wind, forward motion included; the motion's share at
    each quadrant is removed first so the fit describes the symmetric vortex, which
    fields() then adds the motion back to. Quadrants without radii get a default shape."""
    from scipy.optimize import least_squares

    out = np.empty((4, 3))
    rot = np.radians(-params.trans_rotation_deg)
    mx = vt_e * np.cos(rot) - vt_n * np.sin(rot)
    my = vt_e * np.sin(rot) + vt_n * np.cos(rot)
    for q, theta in enumerate(QUADRANT_BEARINGS):
        # counter-clockwise tangent at this bearing (east, north components)
        t_e, t_n = -np.cos(theta), np.sin(theta)
        along = params.trans_factor * (mx * t_e + my * t_n)
        points = []
        for thr, quads in radii.items():
            rad = quads[q]
            if rad <= 0 or rad <= rm:
                continue
            target = int(thr) * 0.514444  # NHC radii are 1-minute winds, like the profile
            v_sym = target / (1.0 + along / max(vm, 1.0))
            if v_sym < vm:
                points.append((rad, v_sym))
        if not points:
            out[q] = (1.5, 0.5, 2.0 * rm)
            continue
        rn = max(p[0] for p in points)
        rs = np.array([p[0] for p in points])
        vs = np.array([p[1] for p in points])

        def resid(par, rs=rs, vs=vs, rn=rn):
            return np.log(holland2010(rs, vm, rm, par[0], par[1], rn) / vs)

        if len(points) == 1:
            sol = least_squares(lambda par, rs=rs, vs=vs, rn=rn: resid((1.5, par[0]), rs, vs, rn),
                                x0=[0.5], bounds=([0.05], [2.0]))
            out[q] = (1.5, sol.x[0], rn)
        else:
            sol = least_squares(resid, x0=[1.5, 0.5], bounds=([0.5, 0.05], [3.0, 2.0]))
            out[q] = (sol.x[0], sol.x[1], rn)
    return out
