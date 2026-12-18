"""Sanity checks over everything the data pipeline writes. Run after any download or
rebuild; it exits non-zero and says what is wrong instead of letting a bad number
flow into a model run. Warnings are kept for things that are real but must be
handled by the caller (a gauge that failed during a storm).

    python data/checks.py
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out"
errors: list[str] = []
warnings: list[str] = []


def err(msg):
    errors.append(msg)


def warn(msg):
    warnings.append(msg)


def epoch(s):
    return float(np.datetime64(s.rstrip("Z")).astype("datetime64[s]").astype(float))


def check_tracks():
    for f in sorted((OUT / "tracks").glob("*.json")):
        d = json.loads(f.read_text())
        fx = d["fixes"]
        t = np.array([epoch(x["time"]) for x in fx])
        if np.any(np.diff(t) <= 0):
            err(f"{f.name}: fix times not strictly increasing")
        for x in fx:
            where = f"{f.name} {x['time']}"
            if not (5 <= x["lat"] <= 50 and -100 <= x["lon"] <= -50):
                err(f"{where}: position {x['lat']},{x['lon']} outside the Atlantic basin")
            if not (5 <= x["vmax_ms"] <= 95):
                err(f"{where}: max wind {x['vmax_ms']:.1f} m/s implausible")
            if x["pmin_hpa"] is not None and not (870 <= x["pmin_hpa"] <= 1020):
                err(f"{where}: central pressure {x['pmin_hpa']} hPa implausible")
            if x["rmw_m"] is not None and not (3e3 <= x["rmw_m"] <= 4e5):
                err(f"{where}: radius of max wind {x['rmw_m']} m implausible")
            radii = {int(k): v for k, v in x["radii_m"].items()}
            for q in range(4):
                vals = [radii[k][q] for k in (34, 50, 64) if k in radii and radii[k][q] > 0]
                if vals != sorted(vals, reverse=True):
                    err(f"{where}: wind radii not nested in quadrant {q} ({vals})")


def check_gauges():
    for f in sorted((OUT / "gauges").glob("*.json")):
        if f.name == "stations.json":
            continue
        d = json.loads(f.read_text())
        if d.get("datum") != "NAVD88":
            err(f"{f.name}: datum is {d.get('datum')}, expected NAVD88")
        for s in d["stations"]:
            obs = np.array([v for _, v in s["observed"]])
            t = np.array([epoch(x) for x, _ in s["observed"]])
            name = f"{f.name} {s['id']} {s['name']}"
            if np.any(~np.isfinite(obs)):
                err(f"{name}: non-finite water levels")
            if obs.min() < -4 or obs.max() > 7:
                err(f"{name}: level {obs.min():.2f}..{obs.max():.2f} m outside any plausible range")
            if np.any(np.diff(t) <= 0):
                err(f"{name}: times not increasing")
            gaps = np.diff(t)
            big = gaps[gaps > 3600]
            if big.size:
                warn(f"{name}: {big.size} gap(s) over an hour, longest {big.max() / 3600:.1f} h (sensor outage?)")
            # flat line: 3+ hours of identical readings means a stuck sensor
            run, longest = 1, 1
            for a, b in zip(obs[:-1], obs[1:], strict=True):
                run = run + 1 if a == b else 1
                longest = max(longest, run)
            if longest * 6 >= 180:
                warn(f"{name}: {longest} identical readings in a row (stuck sensor?)")
            pred = dict(s["predicted"])
            missing = sum(1 for x, _ in s["observed"] if x not in pred)
            if missing > 0.02 * len(obs):
                err(f"{name}: {missing} observed times lack a tide prediction")


def b64(s):
    return np.frombuffer(base64.b64decode(s), dtype=np.float32)


def check_grids():
    for f in sorted((OUT / "grids").glob("*.npz")):
        g = np.load(f)
        meta = json.loads(str(g["meta"]))
        z, lat, lon = g["z"], g["lat"], g["lon"]
        if z.shape != (meta["ny"], meta["nx"]) or lat.shape != z.shape or lon.shape != z.shape:
            err(f"{f.name}: array shapes disagree with the header")
        if not np.all(np.isfinite(z)):
            err(f"{f.name}: {np.sum(~np.isfinite(z))} cells without elevation")
        if z.min() < -4500 or z.max() > 400:
            err(f"{f.name}: elevation {z.min():.0f}..{z.max():.0f} m implausible for Florida")
        if np.any(np.diff(lat[:, 0]) <= 0):
            err(f"{f.name}: rows must run south to north")
        if np.any(np.diff(lon[0, :]) <= 0):
            err(f"{f.name}: columns must run west to east")
        if "source" in g.files and np.any(g["source"] < 0):
            err(f"{f.name}: {np.sum(g['source'] < 0)} cells with no recorded source")
        web = OUT / "web" / f"{meta['name']}.bin"
        if web.exists():
            blob = np.fromfile(web, dtype="<f4")
            n = meta["nx"] * meta["ny"]
            head = OUT / "web" / f"{meta['name']}.json"
            layout = json.loads(head.read_text()).get("layout", []) if head.exists() else []
            lights = OUT / "lights" / f"{meta['name']}.npy"
            stale = (blob.size != len(layout) * n or layout[:3] != ["z", "lat", "lon"]
                     or not np.allclose(blob[:n].reshape(z.shape), z)
                     or ("light" in layout) != lights.exists())
            if not stale and "light" in layout:
                k = layout.index("light")
                stale = not np.array_equal(blob[k * n:(k + 1) * n].reshape(z.shape), np.load(lights).astype("<f4"))
            if stale:
                err(f"{web.name}: stale or wrong export (rerun data/export_web.py)")


def check_lights():
    """Night lights must belong to their grid and line up with it: bright on land, dark at sea.
    A shifted or flipped map would light the water and leave the coast dark."""
    for f in sorted((OUT / "lights").glob("*.npy")):
        grid = OUT / "grids" / f"{f.stem}.npz"
        if not grid.exists():
            err(f"lights/{f.name}: no grid {grid.name} for it")
            continue
        z = np.load(grid)["z"]
        light = np.load(f)
        if light.shape != z.shape:
            err(f"lights/{f.name}: shape {light.shape} is not the grid's {z.shape}")
            continue
        if not np.all(np.isfinite(light)) or light.min() < 0 or light.max() > 1:
            err(f"lights/{f.name}: brightness outside 0..1 or non-finite")
            continue
        land, sea = light[z > 2], light[z < -10]
        if land.size < 100 or sea.size < 100:
            continue
        if not (land.mean() > 4 * sea.mean() + 0.02):
            err(f"lights/{f.name}: land {land.mean():.3f} vs sea {sea.mean():.3f}; the map does not line up with the grid")


def check_storm_assets():
    for f in sorted((OUT / "storms").glob("*.json")):
        a = json.loads(f.read_text())
        n = len(a["t"])
        flat = b64(a["profiles"])
        if flat.size != n * 4 * a["profile_n"]:
            err(f"{f.name}: wind tables are the wrong size ({flat.size} values for {n} fixes)")
            continue
        prof = flat.reshape(n, 4, a["profile_n"])
        r = np.geomspace(a["profile_r0"], a["profile_r1"], a["profile_n"])
        if not np.all(np.isfinite(prof)) or prof.min() < 0:
            err(f"{f.name}: wind tables contain negative or non-finite speeds")
        for k in range(n):
            outside = r >= a["rmw"][k]
            if np.any(np.diff(prof[k][:, outside], axis=1) > 1e-6):
                err(f"{f.name}: fix {k}: wind rises with distance outside the eyewall")
        if np.any(np.diff(a["t"]) <= 0):
            err(f"{f.name}: fix times not increasing")


def main():
    for check in (check_tracks, check_gauges, check_grids, check_lights, check_storm_assets):
        check()
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"ERROR: {e}")
    print(f"{len(errors)} errors, {len(warnings)} warnings")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
