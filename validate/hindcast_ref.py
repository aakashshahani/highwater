"""A storm replayed on the shelf grid with the float64 reference solver.

Slow (tens of minutes) and coarse (2.5 km cells, no bays resolved); it exists to
check the physics and forcing early and to be the yardstick for the GPU engine.
Compares modelled surge with each gauge's non-tidal residual (measured minus the
harmonic prediction): tides are not modelled yet, so neither side includes them.

    python validate/hindcast_ref.py helene-2024

Each gauge reads the same cell as the GPU run of the shelf grid alone
(validate/out/hindcast_gpu_<storm>_shelf.json, engine/scripts/hindcast.ts <storm> shelf),
and the two runs' gauge series are compared at the end (largest difference per gauge).
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ref.storm import StormParams, Track, fields  # noqa: E402
from ref.swe import RHO_WATER, Boundary, Forcing, G, Model  # noqa: E402

P_AMBIENT = 101300.0
MANNING_SEA = 0.022
RAMP_S = 12 * 3600.0  # the storm fades in over 12 h (raised cosine), as in the GPU runs
START = {"helene-2024": "2024-09-25T00:00", "milton-2024": "2024-10-07T12:00",
         "ian-2022": "2022-09-26T12:00", "idalia-2023": "2023-08-28T18:00"}
END = {"helene-2024": "2024-09-27T18:00", "milton-2024": "2024-10-10T18:00",
       "ian-2022": "2022-09-29T18:00", "idalia-2023": "2023-08-31T00:00"}


def epoch(s: str) -> float:
    return np.datetime64(s.rstrip("Z")).astype("datetime64[s]").astype(float)


def main(storm: str) -> None:
    grid = np.load(ROOT / "data" / "out" / "grids" / "shelf.npz")
    meta = json.loads(str(grid["meta"]))
    z, lat, lon = grid["z"].astype(np.float64), grid["lat"], grid["lon"]
    track = Track(json.loads((ROOT / "data" / "out" / "tracks" / f"{storm}.json").read_text())["fixes"],
                  StormParams())
    gauges = json.loads((ROOT / "data" / "out" / "gauges" / f"{storm}.json").read_text())["stations"]

    t0, t1 = epoch(START[storm]), epoch(END[storm])
    cache = {"t": None}

    def forcing_at(t):
        tq = np.floor(t / 300.0) * 300.0  # refresh the storm every 5 minutes
        if cache["t"] != tq:
            p, _, _, tx, ty = fields(track.at(tq), lat, lon, track.params)
            r = 0.5 * (1 - np.cos(np.pi * min(1.0, (tq - t0) / RAMP_S)))
            cache.update(t=tq, p=P_AMBIENT + r * (p - P_AMBIENT), tx=r * tx, ty=r * ty)
        return cache

    def ib(t, edge):
        p = forcing_at(t)["p"]
        sl = {"west": p[:, 0], "east": p[:, -1], "south": p[0, :], "north": p[-1, :]}[edge]
        return (P_AMBIENT - sl) / (RHO_WATER * G)

    f = 2 * 7.2921e-5 * np.sin(np.radians(lat))
    model = Model(
        z=z, dx=meta["dx"], dy=meta["dx"],
        bc=Boundary(west="radiate", east="radiate", south="radiate", north="wall", eta=ib),
        forcing=Forcing(wind_stress=lambda t: (forcing_at(t)["tx"], forcing_at(t)["ty"]),
                        pressure=lambda t: forcing_at(t)["p"], coriolis=f, manning=MANNING_SEA),
    )

    # each gauge reads the cell the GPU run of this grid reads (its probe rule: hindcast.ts)
    gpu = json.loads((ROOT / "validate" / "out" / f"hindcast_gpu_{storm}_shelf.json").read_text())
    cells = {g["id"]: g["cell"] for g in gpu["gauges"]}
    nx = z.shape[1]
    probes = [(g["id"], g["name"], cells[g["id"]] // nx, cells[g["id"]] % nx) for g in gauges if g["id"] in cells]

    eta = np.maximum(np.zeros_like(z), z)
    hu, hv = np.zeros_like(z), np.zeros_like(z)
    series = {pid: [] for pid, *_ in probes}
    eta_max = eta.copy()
    clock = time.time()
    t, steps, next_out = t0, 0, t0
    while t < t1:
        dt = min(model.max_dt(eta, hu, hv), 30.0, t1 - t)
        eta, hu, hv = model.step(eta, hu, hv, t, dt)
        t += dt
        steps += 1
        np.maximum(eta_max, eta, out=eta_max)
        if t >= next_out:
            for pid, _, j, i in probes:
                series[pid].append((t, float(eta[j, i])))
            next_out += 600.0
            if steps % 500 < 2:
                hours = (t - t0) / 3600
                print(f"  {hours:5.1f} h, {steps} steps, {time.time() - clock:5.0f} s wall", flush=True)

    out = {"storm": storm, "grid": "shelf", "steps": steps, "wall_s": time.time() - clock, "gpu_run": gpu["stamp"]["commit"],
           "params": track.params.__dict__, "manning": MANNING_SEA, "gauges": []}
    by_id = {g["id"]: g for g in gauges}
    gpu_series = dict(zip([g["id"] for g in gpu["gauges"]], gpu["series"], strict=True))
    for pid, name, j, i in probes:
        g = by_id[pid]
        obs = dict(g["observed"])
        pred = dict(g["predicted"])
        resid = [(epoch(k), v - pred[k]) for k, v in obs.items() if k in pred]
        resid = [(tt, v) for tt, v in resid if t0 <= tt <= t1]
        if not resid:
            continue
        rt, rv = np.array(resid).T
        base = np.median(rv[rt < t0 + 12 * 3600])  # remove the pre-storm offset (datum, seasonal level)
        mt, mv = np.array(series[pid]).T
        model_at_obs = np.interp(rt, mt, mv)
        peak_obs, peak_mod = float(np.max(rv - base)), float(np.max(model_at_obs))
        low_obs, low_mod = float(np.min(rv - base)), float(np.min(model_at_obs))
        out["gauges"].append({
            "id": pid, "name": name, "lat": float(lat[j, i]), "lon": float(lon[j, i]), "z": float(z[j, i]),
            "peak_obs": peak_obs, "peak_model": peak_mod, "low_obs": low_obs, "low_model": low_mod,
            "rmse": float(np.sqrt(np.mean((model_at_obs - (rv - base)) ** 2))),
            "series_model": [(float(a), float(b)) for a, b in zip(mt, mv, strict=True)][::3],
            # largest difference from the GPU run's series at its output times (s since t0)
            "vs_gpu_max_m": float(np.max(np.abs(np.interp(np.array(gpu["times"]) + t0, mt, mv) - np.array(gpu_series[pid])))),
        })
        print(f"{pid} {name[:24]:24s} surge peak obs {peak_obs:5.2f} model {peak_mod:5.2f} | "
              f"low obs {low_obs:5.2f} model {low_mod:5.2f} | vs GPU {out['gauges'][-1]['vs_gpu_max_m']:.3f} m")
    (ROOT / "validate" / "out").mkdir(parents=True, exist_ok=True)
    (ROOT / "validate" / "out" / f"hindcast_ref_{storm}.json").write_text(json.dumps(out))
    np.save(ROOT / "validate" / "out" / f"eta_max_ref_{storm}.npy", eta_max.astype(np.float32))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "helene-2024")
