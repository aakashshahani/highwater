"""Is the storm right? Model wind against the wind NOAA's tide stations measured.

This checks the forcing on its own, apart from the water: if surge errors come from
the wind, it shows here. CO-OPS anemometers stand a few metres above the water and
report 6-minute means; the model gives a 10 m, 10-minute mean, so a few per cent of
speed difference is expected from that alone. Gaps (sensors fail in hurricanes) are
skipped.

    python validate/winds.py            # all four storms -> validate/out/winds.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ref.storm import StormParams, Track, fields  # noqa: E402
from validate.scoring import epoch  # noqa: E402

API = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
CACHE = ROOT / "data" / "raw" / "winds"
STATIONS = ["8726520", "8726724", "8726384", "8726607", "8726674", "8727520", "8725114", "8725520", "8728690",
            "8724580", "8729840"]
WINDOWS = {"helene-2024": ("20240925", "20240927"), "milton-2024": ("20241008", "20241010"),
           "ian-2022": ("20220927", "20220929"), "idalia-2023": ("20230829", "20230830")}


def fetch(station: str, begin: str, end: str) -> list[tuple[str, float, float]]:
    CACHE.mkdir(parents=True, exist_ok=True)
    f = CACHE / f"{station}_{begin}_{end}.json"
    if not f.exists():
        r = requests.get(API, params={"product": "wind", "station": station, "begin_date": begin, "end_date": end,
                                      "units": "metric", "time_zone": "gmt", "format": "json", "application": "highwater"},
                         timeout=120)
        f.write_text(r.text)
    body = json.loads(f.read_text())
    out = []
    for row in body.get("data", []):
        try:
            out.append((row["t"].replace(" ", "T") + ":00Z", float(row["s"]), float(row["d"])))
        except (ValueError, KeyError):
            continue
    return out


def main():
    gauges = {s["id"]: s for s in json.loads((ROOT / "data/out/gauges/stations.json").read_text())}
    report = {}
    for storm, (b, e) in WINDOWS.items():
        track = Track(json.loads((ROOT / "data/out/tracks" / f"{storm}.json").read_text())["fixes"], StormParams())
        rows = []
        for sid in STATIONS:
            obs = [o for o in fetch(sid, b, e) if o[1] > 0]
            if len(obs) < 50:
                continue
            g = gauges[sid]
            t = np.array([epoch(o[0]) for o in obs])
            ws = np.array([o[1] for o in obs])
            wd = np.array([o[2] for o in obs])
            ms, md = [], []
            for tt in t:
                _, u, v, _, _ = fields(track.at(tt), np.array([g["lat"]]), np.array([g["lon"]]), track.params)
                ms.append(float(np.hypot(u, v)[0]))
                md.append(float((np.degrees(np.arctan2(-u, -v))[0]) % 360))  # direction the wind blows FROM
            ms, md = np.array(ms), np.array(md)
            strong = ws > 10  # judge direction only where there is real wind
            ddir = (md - wd + 180) % 360 - 180
            rows.append({
                "id": sid, "name": g["name"], "n": len(t),
                "obs_peak": float(ws.max()), "model_peak": float(ms.max()),
                "bias_ms": float(np.mean(ms - ws)), "rmse_ms": float(np.sqrt(np.mean((ms - ws) ** 2))),
                "speed_ratio_strong": float(np.median(ms[strong] / ws[strong])) if strong.any() else None,
                "dir_bias_deg_strong": float(np.median(ddir[strong])) if strong.any() else None,
            })
            r = rows[-1]
            print(f"{storm:12s} {g['name'][:20]:20s} peak obs {r['obs_peak']:5.1f} model {r['model_peak']:5.1f} m/s | "
                  f"bias {r['bias_ms']:+5.1f} | model/obs (>10 m/s) {r['speed_ratio_strong'] or float('nan'):.2f} | "
                  f"direction {r['dir_bias_deg_strong'] if r['dir_bias_deg_strong'] is not None else float('nan'):+.0f} deg")
        report[storm] = rows
    (ROOT / "validate/out/winds.json").write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
