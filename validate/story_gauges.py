"""The Tampa Bay gauges for the story, defined exactly as they are scored: the same probe
cells as the committed hindcast, and the measured surge from validate/scoring.py
(measured minus NOAA's predicted tide, less the median of the first 12 hours).

    python validate/story_gauges.py helene-2024
    -> data/out/story/<storm>.json
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "validate"))

import numpy as np  # noqa: E402
from scoring import BASELINE_HOURS, epoch, residual  # noqa: E402
from summary import START, TAMPA_BAY, UNRESOLVED  # noqa: E402


def build(storm: str) -> dict:
    run = json.loads((ROOT / "validate" / "out" / f"hindcast_gpu_{storm}_bay.json").read_text())
    # the validated run's own scores at each gauge (validate/summary.py), for what-if comparisons
    scored = {r["id"]: r for r in json.loads((ROOT / "validate" / "out" / "summary.json").read_text())["storms"][storm]["gauges"]}
    if json.loads((ROOT / "validate" / "out" / "summary.json").read_text())["commit"] != run["stamp"]["commit"]:
        raise ValueError(f"{storm}: summary.json and the run come from different code")
    gauges = {g["id"]: g for g in json.loads((ROOT / "data" / "out" / "gauges" / f"{storm}.json").read_text())["stations"]}
    t0 = epoch(START[storm])
    t1 = t0 + run["times"][-1]
    out = []
    for g in run["gauges"]:
        if g["id"] not in TAMPA_BAY:
            continue
        st = gauges[g["id"]]
        r = residual(st["observed"], st["predicted"], t0, t1)
        early = r[r[:, 0] < BASELINE_HOURS * 3600, 1]
        base = float(np.median(early)) if len(early) else 0.0
        out.append({
            "id": g["id"], "name": g["name"], "lat": st["lat"], "lon": st["lon"],
            "grid": g["grid"], "cell": g["cell"], "probe_km": round(g["probe_km"], 2),
            "unresolved": UNRESOLVED.get(g["id"]),
            "model_peak": round(scored[g["id"]]["peak_model"], 3), "model_low": round(scored[g["id"]]["low_model"], 3),
            "measured": [[float(t), round(float(v - base), 3)] for t, v in r],
        })
    if len(out) != len(TAMPA_BAY):
        raise ValueError(f"{storm}: {len(out)} of {len(TAMPA_BAY)} Tampa Bay gauges in the run")
    return {"storm": storm, "start": START[storm], "run_commit": run["stamp"]["commit"], "gauges": out}


if __name__ == "__main__":
    dest = ROOT / "data" / "out" / "story"
    dest.mkdir(parents=True, exist_ok=True)
    for storm in sys.argv[1:] or ["helene-2024"]:
        d = build(storm)
        (dest / f"{storm}.json").write_text(json.dumps(d))
        # the validated run's highest water in every bay cell (float32, row 0 south), for the
        # what-if difference map
        run = json.loads((ROOT / "validate" / "out" / f"hindcast_gpu_{storm}_bay.json").read_text())
        eta_max = np.frombuffer(base64.b64decode(run["etaMax"]), dtype="<f4")
        (dest / f"{storm}_bay_etamax.bin").write_bytes(eta_max.tobytes())
        print(storm, [(g["name"], g["grid"], g["cell"]) for g in d["gauges"]])
