"""How big is the model storm compared with the best track's wind radii?

For every fix inside the domain, the distance at which the model's 1-minute
surface wind falls below 34, 50 and 64 kt in each quadrant (NE, SE, SW, NW) is
compared with the radius NHC analysed. Radii are not used to build the storm,
so for the classic Holland (1980) storm this is an independent check of the wind
profile. The "radii" storm is built through these radii, so its numbers are only a
consistency check (forward motion and blending between quadrants), not a test.

    python validate/wind_radii.py   # prints a summary, writes validate/out/wind_radii.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "data"))

from domain import DOMAIN  # noqa: E402
from storms import STORMS  # noqa: E402

from ref.storm import StormParams, Track, radius_of_wind  # noqa: E402

KT = 0.514444
BEARINGS = {"NE": 45, "SE": 135, "SW": 225, "NW": 315}


def main() -> None:
    for model in ("holland1980", "radii"):
        print(f"--- {model}")
        compare(StormParams(wind_model=model))


def compare(params: StormParams) -> None:
    out = {"params": params.__dict__, "storms": {}}
    all_logs = {34: [], 50: [], 64: []}
    for sid in STORMS:
        doc = json.loads((ROOT / "data" / "out" / "tracks" / f"{sid}.json").read_text())
        track = Track(doc["fixes"], params)
        rows = []
        for fix in doc["fixes"]:
            inside = DOMAIN["south"] <= fix["lat"] <= DOMAIN["north"] and DOMAIN["west"] <= fix["lon"] <= DOMAIN["east"]
            if not inside or not fix["rmw_m"] or not fix["pmin_hpa"]:
                continue
            t = np.datetime64(fix["time"].rstrip("Z")).astype("datetime64[s]").astype(float)
            state = track.at(t)
            for thr, quads in fix["radii_m"].items():
                for (name, bearing), obs in zip(BEARINGS.items(), quads, strict=True):
                    if obs <= 0:
                        continue
                    model = radius_of_wind(state, int(thr) * KT, bearing, params)
                    rows.append({"time": fix["time"], "kt": int(thr), "quadrant": name,
                                 "observed_km": obs / 1000, "model_km": model / 1000})
                    if model > 0:
                        all_logs[int(thr)].append(np.log(model / obs))
        out["storms"][sid] = rows
        print(f"{sid}: {len(rows)} radii compared")
    summary = {}
    for thr, logs in all_logs.items():
        logs = np.array(logs)
        summary[thr] = {"n": int(logs.size), "median_ratio": float(np.exp(np.median(logs))),
                        "within_factor_1_5": float(np.mean(np.abs(logs) < np.log(1.5)))}
        print(f"{thr} kt: n={logs.size}, model/observed median {summary[thr]['median_ratio']:.2f}, "
              f"within x1.5: {summary[thr]['within_factor_1_5']:.0%}")
    out["summary"] = summary
    (ROOT / "validate" / "out").mkdir(parents=True, exist_ok=True)
    (ROOT / "validate" / "out" / f"wind_radii_{params.wind_model}.json").write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
