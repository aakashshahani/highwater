"""The proof table: every storm, every resolved Gulf gauge, model against measurement.

For each gauge: peak surge measured and modelled, peak timing error, the lowest
level (the sea pulled out of Tampa Bay in Ian and Milton), and RMSE over the run.
Helene is in-sample (the drag ceiling was chosen on it); the others are held out.

    python validate/summary.py   # prints markdown, writes validate/out/summary.json
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "validate" / "out"
STORMS = {"helene-2024": "in-sample", "milton-2024": "held out", "ian-2022": "held out", "idalia-2023": "held out"}
START = {"helene-2024": "2024-09-25T00:00", "milton-2024": "2024-10-07T12:00",
         "ian-2022": "2022-09-26T12:00", "idalia-2023": "2023-08-28T18:00"}
EXCLUDE = {"8725520": "gauge up the Caloosahatchee River; the 2.5 km shelf grid cannot see it"}
TAMPA_BAY = {"8726384", "8726520", "8726607", "8726674", "8726724"}


def epoch(s):
    return np.datetime64(s.rstrip("Z")).astype("datetime64[s]").astype(float)


def score(storm: str):
    run = json.loads((OUT / f"hindcast_gpu_{storm}_bay.json").read_text())
    gauges = {g["id"]: g for g in json.loads((ROOT / "data/out/gauges" / f"{storm}.json").read_text())["stations"]}
    t0 = epoch(START[storm])
    times = np.array(run["times"])
    rows = []
    for i, r in enumerate(run["gauges"]):
        gid = r["id"]
        if gid < "8724580" or gid in EXCLUDE:  # Gulf coast only: Key West round to Pensacola
            continue
        g = gauges[gid]
        pred = dict(g["predicted"])
        obs = np.array([(epoch(t) - t0, v - pred[t]) for t, v in g["observed"] if t in pred])
        obs = obs[(obs[:, 0] >= 0) & (obs[:, 0] <= times[-1])]
        base = np.median(obs[obs[:, 0] < 12 * 3600, 1])
        model = np.array(run["series"][i])
        t_obs = obs[np.argmax(obs[:, 1]), 0]
        t_mod = times[np.argmax(model)]
        rows.append({
            "id": gid, "name": r["name"], "grid": r["grid"], "tampa_bay": gid in TAMPA_BAY,
            "peak_obs": r["peakObs"], "peak_model": r["peakMod"], "peak_err": r["peakMod"] - r["peakObs"],
            "peak_time_err_h": (t_mod - t_obs) / 3600, "low_obs": r["lowObs"], "low_model": r["lowMod"],
            "rmse": r["rmse"], "probe_km": r.get("probe_km"),
        })
        del base
    return rows


def main():
    doc = {}
    print("| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |")
    print("|---|---|---|---|---|---|---|")
    for storm, role in STORMS.items():
        if not (OUT / f"hindcast_gpu_{storm}_bay.json").exists():
            continue
        rows = score(storm)
        doc[storm] = {"role": role, "gauges": rows}
        pe = np.mean([abs(r["peak_err"]) for r in rows])
        tb = [abs(r["peak_err"]) for r in rows if r["tampa_bay"]]
        tl = [abs(r["low_model"] - r["low_obs"]) for r in rows if r["tampa_bay"]]
        rm = np.mean([r["rmse"] for r in rows])
        print(f"| {storm} | {role} | {len(rows)} | {pe:.2f} m | {np.mean(tb):.2f} m | {np.mean(tl):.2f} m | {rm:.2f} m |")
    print()
    for storm, d in doc.items():
        print(f"### {storm} ({d['role']})")
        print("| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |")
        print("|---|---|---|---|---|---|---|")
        for r in d["gauges"]:
            print(f"| {r['name']} | {r['peak_obs']:.2f} | {r['peak_model']:.2f} | {r['peak_time_err_h']:+.1f} | "
                  f"{r['low_obs']:.2f} | {r['low_model']:.2f} | {r['rmse']:.2f} |")
        print()
    (OUT / "summary.json").write_text(json.dumps({"excluded": EXCLUDE, "storms": doc}, indent=1))


if __name__ == "__main__":
    main()
