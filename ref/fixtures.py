"""Scenarios for the GPU engine's tests: inputs, the reference solver's answer and,
where one exists, the exact answer. The engine must match the reference (float64)
to float32 accuracy and the exact solution as closely as the reference does.

    python -m ref.fixtures      # writes engine/test/fixtures/*.json
"""
from __future__ import annotations

import base64
import json
from pathlib import Path

import numpy as np

from ref.exact import riemann, thacker_planar
from ref.swe import RHO_WATER, Boundary, Forcing, G, Model

OUT = Path(__file__).resolve().parents[1] / "engine" / "test" / "fixtures"


def b64(a) -> str:
    return base64.b64encode(np.ascontiguousarray(a, dtype=np.float32).tobytes()).decode()


def save(name, model: Model, eta0, hu0, hv0, t_end, *, dt_max=np.inf, forcing=None, exact=None, note=""):
    m = model
    eta, hu, hv, t, steps = m.run(eta0.copy(), hu0.copy(), hv0.copy(), t_end=t_end, dt_max=dt_max)
    f = m.forcing
    doc = {
        "name": name, "note": note, "nx": m.nx, "ny": m.ny, "dx": m.dx, "dy": m.dy, "order": m.order,
        "cfl": m.cfl, "dt_max": None if np.isinf(dt_max) else dt_max, "t_end": t_end,
        "bc": {"west": m.bc.west, "east": m.bc.east, "south": m.bc.south, "north": m.bc.north},
        "manning": float(f.manning) if np.isscalar(f.manning) else None,
        "coriolis": float(f.coriolis) if np.isscalar(f.coriolis) else None,
        "z": b64(m.z), "eta0": b64(eta0), "hu0": b64(hu0), "hv0": b64(hv0),
        "forcing": {k: b64(v) for k, v in (forcing or {}).items()},
        "ref": {"eta": b64(eta), "hu": b64(hu), "hv": b64(hv), "steps": steps, "t": t},
        "exact": {k: b64(v) for k, v in (exact or {}).items()},
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(doc))
    print(f"{name}: {m.nx}x{m.ny}, {steps} steps")


def channel(nx, dx, z_row):
    return Model(z=np.tile(z_row, (3, 1)), dx=dx, dy=dx)


def main():
    rng = np.random.default_rng(0)

    # lake at rest over bumps and an island
    ny, nx = 30, 40
    yy, xx = np.mgrid[0:ny, 0:nx]
    z = -2.0 + 1.5 * np.sin(xx / 3.0) * np.cos(yy / 4.0) + 0.3 * rng.standard_normal((ny, nx))
    z[10:15, 20:26] = 1.0
    eta0 = np.maximum(np.full_like(z, 0.2), z)
    save("lake_at_rest", Model(z=z, dx=50.0, dy=50.0), eta0, 0 * z, 0 * z, 600.0)

    # dam breaks, wet and dry bed
    for name, hR in (("dam_break_wet", 0.1), ("dam_break_dry", 0.0)):
        n, length = 400, 100.0
        dx = length / n
        x = (np.arange(n) + 0.5) * dx - length / 2
        m = channel(n, dx, np.zeros(n))
        eta = np.tile(np.where(x < 0, 1.0, hR), (3, 1))
        h_exact, _ = riemann(1.0, 0.0, hR, 0.0, x / 4.0)
        save(name, m, eta, 0 * eta, 0 * eta, 4.0, exact={"h_row": h_exact})

    # Thacker's planar oscillation, one period
    n, L = 100, 4.0
    d = L / n
    c = (np.arange(n) + 0.5) * d
    X, Y = np.meshgrid(c, c)
    z, h0, u0, v0, omega = thacker_planar(X, Y, 0.0)
    period = 2 * np.pi / omega
    _, h_exact, _, _, _ = thacker_planar(X, Y, period)
    save("thacker", Model(z=z, dx=d, dy=d), z + h0, h0 * u0, h0 * v0, period, exact={"h": h_exact})

    # closed basin with drying and friction (mass conservation)
    ny, nx = 40, 50
    yy, xx = np.mgrid[0:ny, 0:nx]
    z = -1.0 + 0.04 * xx + 0.2 * rng.standard_normal((ny, nx))
    eta = np.maximum(0.3 + 0.5 * np.exp(-((xx - 10) ** 2 + (yy - 20) ** 2) / 20.0), z)
    save("basin_drying", Model(z=z, dx=20.0, dy=20.0, forcing=Forcing(manning=0.03)), eta, 0 * z, 0 * z, 900.0)

    # wind over a closed channel: a spin-up from rest, 2 hours
    nx, dx, depth, tau = 100, 100.0, 5.0, 0.5
    m = channel(nx, dx, np.full(nx, -depth))
    tx = np.full_like(m.z, tau)
    m.forcing = Forcing(wind_stress=lambda t: (tx, 0 * tx), manning=0.03)
    save("wind_channel", m, 0 * m.z, 0 * m.z, 0 * m.z, 7200.0, forcing={"tauX": tx})

    # Coriolis: an inertial oscillation in a periodic box, a quarter period
    f = 1e-4
    m = Model(z=np.full((8, 8), -10.0), dx=1000.0, dy=1000.0,
              bc=Boundary("periodic", "periodic", "periodic", "periodic"), forcing=Forcing(coriolis=f))
    save("inertial", m, np.zeros((8, 8)), np.full((8, 8), 10.0), np.zeros((8, 8)), np.pi / (2 * f), dt_max=60.0)

    # a low-pressure spot in a closed basin with friction, 6 hours
    n, d = 40, 2000.0
    yy, xx = np.mgrid[0:n, 0:n]
    dp = -5000.0 * np.exp(-((xx - 20) ** 2 + (yy - 20) ** 2) / 40.0)
    m = Model(z=np.full((n, n), -20.0), dx=d, dy=d, forcing=Forcing(pressure=lambda t: dp, manning=0.03))
    save("barometer", m, np.zeros((n, n)), np.zeros((n, n)), np.zeros((n, n)), 6 * 3600.0,
         forcing={"pressure": dp}, note=f"steady eta would be {-dp.min() / (RHO_WATER * G):.3f} m")

    # prescribed surface on the west edge: a 0.5 m rise floods a sloping beach
    nx, dx = 120, 10.0
    zrow = np.linspace(-3.0, 1.5, nx)
    m = channel(nx, dx, zrow)
    m.bc = Boundary(west="eta", east="wall", south="wall", north="wall", eta=lambda t, edge: 0.5)
    m.forcing = Forcing(manning=0.025)
    eta = np.maximum(np.zeros_like(m.z), m.z)
    save("eta_boundary", m, eta, 0 * eta, 0 * eta, 600.0)

    # a pulse leaving through a radiating edge (outside level 0): almost nothing comes back
    n, dx, depth = 400, 1000.0, 50.0
    x = (np.arange(n) + 0.5) * dx
    m = channel(n, dx, np.full(n, -depth))
    m.bc = Boundary(west="wall", east="radiate", south="wall", north="wall", eta=lambda t, edge: 0.0)
    eta = np.tile(0.2 * np.exp(-((x - 300e3) / 10e3) ** 2), (3, 1))
    save("radiate_boundary", m, eta, 0 * eta, 0 * eta, 200e3 / np.sqrt(G * depth))


def storm_fixture(drag_law: str = "garratt_cap", name: str = "storm_helene"):
    """Pressure and wind stress from the reference storm at sample points and times."""
    from ref.storm import StormParams, Track, fields
    from ref.storm_asset import asset

    root = Path(__file__).resolve().parents[1]
    doc = json.loads((root / "data" / "out" / "tracks" / "helene-2024.json").read_text())
    track = Track(doc["fixes"], StormParams(drag_law=drag_law))
    lat1, lon1 = np.linspace(23.6, 30.4, 30), np.linspace(-87.9, -80.1, 40)
    LON, LAT = np.meshgrid(lon1, lat1)
    epoch0 = np.datetime64("2024-09-25T00:00").astype("datetime64[s]").astype(float)
    cases = []
    for hours in (6.0, 30.0, 51.0):  # multiples of the 300 s refresh clock
        t = epoch0 + hours * 3600
        p, u10, v10, tx, ty = fields(track.at(t), LAT, LON, track.params)
        cases.append({"t_rel": hours * 3600, "p": b64(p), "tauX": b64(tx), "tauY": b64(ty)})
    out = {"asset": asset(track, "helene-2024", "Helene"), "epoch0": epoch0, "nx": 40, "ny": 30,
           "lat": b64(LAT), "lon": b64(LON), "cases": cases}
    (OUT / f"{name}.json").write_text(json.dumps(out))
    print(f"{name}: 40x30 points, 3 times, {drag_law}")


def gridded_fixture():
    """Gridded hourly forcing (synthetic, smooth) sampled by a simulation grid, for the GPU's parity test."""
    from ref.gridded import gridded_fields
    from ref.storm import StormParams

    rng = np.random.default_rng(3)
    meta = {"x0": 100000.0, "y0": 3000000.0, "dx": 10000.0, "nx": 12, "ny": 10, "hours": 4, "start": "2024-09-26T00:00:00"}
    jj, ii = np.mgrid[0:10, 0:12]
    data = np.empty((4, 3, 10, 12), np.float32)
    for k in range(4):
        data[k, 0] = 101000 - 3000 * np.exp(-((ii - 5 - k) ** 2 + (jj - 4) ** 2) / 8.0) + rng.normal(0, 5, (10, 12))
        data[k, 1] = 20 * np.sin(jj / 3.0 + k) + rng.normal(0, 0.5, (10, 12))
        data[k, 2] = 25 * np.cos(ii / 4.0 - k) + rng.normal(0, 0.5, (10, 12))
    cell = {"x0": 103000.0, "y0": 3004000.0, "dx": 7000.0, "nx": 14, "ny": 11}
    xc = cell["x0"] + (np.arange(cell["nx"]) + 0.5) * cell["dx"]
    yc = cell["y0"] + (np.arange(cell["ny"]) + 0.5) * cell["dx"]
    X, Y = np.meshgrid(xc, yc)
    epoch_start = np.datetime64("2024-09-26T00:00").astype("datetime64[s]").astype(float)
    epoch0 = epoch_start + 1800.0  # the run starts half an hour into the forcing
    cases = []
    for law in ("garratt_cap", "zijlema2012"):
        for t_run in (0.0, 3600.0 * 1.25, 3600.0 * 2.5):
            p, tx, ty, w = gridded_fields(data, meta, epoch0 + t_run - epoch_start, X, Y, StormParams(drag_law=law),
                                          ramp_s=7200.0, t_since_run=t_run)
            cases.append({"law": law, "t": t_run, "p": b64(p), "tauX": b64(tx), "tauY": b64(ty), "w": b64(w)})
    out = {"meta": meta, "data": b64(data), "cell": cell, "epoch0": epoch0, "ramp": 7200.0, "cases": cases}
    (OUT / "gridded.json").write_text(json.dumps(out))
    print("gridded: 14x11 cells, 2 drag laws x 3 times")


if __name__ == "__main__":
    main()
    storm_fixture()
    storm_fixture("zijlema2012", "storm_helene_zijlema")
    gridded_fixture()
