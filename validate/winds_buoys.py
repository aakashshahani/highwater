"""The storm's wind against open-water measurements: NDBC buoys and C-MAN stations.

Tide-station anemometers stand in harbours, where land slows the wind; buoys measure
open-sea wind, which is what the model computes. Buoy wind is an 8-minute mean (C-MAN:
2-minute) at the anemometer's height; it is brought to 10 m with a neutral log profile
over the sea (roughness 0.0002 m), and compared with the model's 10 m, 10-minute wind.

    python validate/winds_buoys.py      -> validate/out/winds_buoys.json
"""
from __future__ import annotations

import gzip
import io
import json
import sys
from pathlib import Path

import numpy as np
import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ref.storm import StormParams, Track, fields  # noqa: E402

CACHE = ROOT / "data" / "raw" / "ndbc"
Z0_SEA = 0.0002
# station: (name, lat, lon, anemometer height m) from NDBC station pages
STATIONS = {
    "42036": ("West Tampa buoy", 28.501, -84.508, 4.1),
    "42013": ("C10 buoy (USF COMPS)", 27.173, -82.924, 3.0),
    "42003": ("East Gulf buoy", 25.925, -85.615, 4.1),
    "42039": ("Pensacola buoy", 28.787, -86.007, 4.1),
    "CDRF1": ("Cedar Key C-MAN", 29.136, -83.029, 12.0),
    "VENF1": ("Venice C-MAN", 27.072, -82.453, 11.9),
    "SANF1": ("Sand Key C-MAN", 24.456, -81.877, 13.4),
}
WINDOWS = {"helene-2024": ("2024-09-25T00:00", "2024-09-27T18:00"), "milton-2024": ("2024-10-07T12:00", "2024-10-10T18:00"),
           "ian-2022": ("2022-09-26T12:00", "2022-09-29T18:00"), "idalia-2023": ("2023-08-28T18:00", "2023-08-31T00:00")}


def epoch(s):
    return float(np.datetime64(s).astype("datetime64[s]").astype(float))


def ndbc_year(station: str, year: int) -> np.ndarray | None:
    """Rows of (epoch, wdir, wspd) from NDBC's historical standard meteorological file."""
    CACHE.mkdir(parents=True, exist_ok=True)
    f = CACHE / f"{station}h{year}.txt"
    if not f.exists():
        url = f"https://www.ndbc.noaa.gov/data/historical/stdmet/{station.lower()}h{year}.txt.gz"
        r = requests.get(url, timeout=120)
        if r.status_code != 200:
            return None
        f.write_bytes(gzip.decompress(r.content))
    rows = []
    for line in io.StringIO(f.read_text()):
        if line.startswith("#"):
            continue
        p = line.split()
        if len(p) < 7:
            continue
        y, mo, d, h, mi = (int(x) for x in p[:5])
        wdir, wspd = float(p[5]), float(p[6])
        if wspd >= 99 or wdir >= 999:
            continue
        t = epoch(f"{y:04d}-{mo:02d}-{d:02d}T{h:02d}:{mi:02d}")
        rows.append((t, wdir, wspd))
    return np.array(rows) if rows else None


def to_10m(speed, height):
    return speed * np.log(10.0 / Z0_SEA) / np.log(height / Z0_SEA)


def main():
    report = {}
    for storm, (start, end) in WINDOWS.items():
        track = Track(json.loads((ROOT / "data/out/tracks" / f"{storm}.json").read_text())["fixes"], StormParams())
        t0, t1 = epoch(start), epoch(end)
        rows = []
        for sid, (name, la, lo, hgt) in STATIONS.items():
            data = ndbc_year(sid, int(start[:4]))
            if data is None:
                print(f"{storm:12s} {name:24s} no data file")
                continue
            data = data[(data[:, 0] >= t0) & (data[:, 0] <= t1)]
            if len(data) < 20:
                print(f"{storm:12s} {name:24s} {len(data)} records in the window (sensor out?)")
                continue
            obs = to_10m(data[:, 2], hgt)
            mod = np.array([float(np.hypot(*fields(track.at(t), np.array([la]), np.array([lo]), track.params)[1:3]).ravel()[0])
                            for t in data[:, 0]])
            strong = obs > 10
            rows.append({"id": sid, "name": name, "n": len(data), "obs_peak": float(obs.max()), "model_peak": float(mod.max()),
                         "bias": float(np.mean(mod - obs)), "rmse": float(np.sqrt(np.mean((mod - obs) ** 2))),
                         "ratio_strong": float(np.median(mod[strong] / obs[strong])) if strong.sum() > 5 else None})
            r = rows[-1]
            ratio = f"{r['ratio_strong']:.2f}" if r["ratio_strong"] else "  - "
            print(f"{storm:12s} {name:24s} peak obs {r['obs_peak']:5.1f} model {r['model_peak']:5.1f} | bias {r['bias']:+5.1f} | "
                  f"rmse {r['rmse']:4.1f} | model/obs above 10 m/s {ratio}")
        report[storm] = rows
    (ROOT / "validate/out/winds_buoys.json").write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
