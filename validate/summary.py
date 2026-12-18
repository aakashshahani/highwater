"""The proof table: every storm, every resolved Gulf gauge, model against measurement.

For each gauge: peak surge measured and modelled, peak timing error, the lowest
level (the sea pulled out of Tampa Bay in Ian and Milton), and RMSE over the run.
Helene is in-sample (the drag ceiling was chosen on it); the others are held out.

    python validate/summary.py   # prints markdown, writes validate/out/summary.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from validate.scoring import epoch, score  # noqa: E402

OUT = ROOT / "validate" / "out"
STORMS = {"helene-2024": "in-sample", "milton-2024": "held out", "ian-2022": "held out", "idalia-2023": "held out"}
START = {"helene-2024": "2024-09-25T00:00", "milton-2024": "2024-10-07T12:00",
         "ian-2022": "2022-09-26T12:00", "idalia-2023": "2023-08-28T18:00"}
EXCLUDE = {"8725520": "gauge up the Caloosahatchee River; the 2.5 km shelf grid cannot see it"}
TAMPA_BAY = {"8726384", "8726520", "8726607", "8726674", "8726724"}
# Gauges whose modelled value is not converged in grid spacing: shown in the tables,
# left out of the averages. Rule (validate/convergence.md): a gauge counts only if its
# modelled peak and lowest level move by less than 5 cm between the 150 m and 100 m bay grids.
UNRESOLVED = {"8726674": "East Bay: moves 0.40 m (Helene peak) and 0.28 m (Ian low) between 150 m and 100 m bay grids; "
                         "its port channel is not resolved"}


TAG = ""  # "" = parametric storm runs; "_hrrr" = HRRR analysed winds (python validate/summary.py hrrr)


def run_path(storm: str) -> Path:
    return OUT / f"hindcast_gpu_{storm}_bay{TAG}.json"


def score_storm(storm: str):
    run = json.loads(run_path(storm).read_text())
    gauges = {g["id"]: g for g in json.loads((ROOT / "data/out/gauges" / f"{storm}.json").read_text())["stations"]}
    t0 = epoch(START[storm] + ":00Z")
    times = np.array(run["times"])
    rows = []
    for i, r in enumerate(run["gauges"]):
        gid = r["id"]
        if gid < "8724580" or gid in EXCLUDE:  # Gulf coast only: Key West round to Pensacola
            continue
        g = gauges[gid]
        s = score(g["observed"], g["predicted"], times, np.array(run["series"][i]), t0, t0 + times[-1])
        if s is None:
            continue
        rows.append({
            "id": gid, "name": r["name"], "grid": r["grid"], "tampa_bay": gid in TAMPA_BAY,
            "peak_obs": s.peak_obs, "peak_model": s.peak_model, "peak_err": s.peak_err,
            "peak_time_err_h": s.peak_time_err_h, "low_obs": s.low_obs, "low_model": s.low_model,
            "low_time_err_h": s.low_time_err_h, "rmse": s.rmse, "probe_km": r.get("probe_km"),
        })
    return rows


def check_stamps(storms):
    """Refuse to mix runs: every run must carry a stamp (git commit, clean tree, settings),
    and all must share the commit and settings. A stale or hand-edited run stops the report."""
    stamps = {}
    for storm in storms:
        run = json.loads(run_path(storm).read_text())
        st = run.get("stamp")
        if not st:
            raise SystemExit(f"{storm}: run has no stamp (made before stamping, or by hand); rerun it")
        if st.get("dirty"):
            raise SystemExit(f"{storm}: run was made from uncommitted code ({st['commit']}); commit and rerun")
        stamps[storm] = (st["commit"], json.dumps(st["settings"], sort_keys=True))
    if len(set(stamps.values())) > 1:
        lines = "; ".join(f"{k}: {v[0]} {v[1]}" for k, v in stamps.items())
        raise SystemExit(f"runs come from different code or settings: {lines}")
    return next(iter(stamps.values())) if stamps else None


def main():
    doc = {}
    present = [s for s in STORMS if run_path(s).exists()]
    stamp = check_stamps(present)
    print(f"All runs from commit {stamp[0]} with settings {stamp[1]}" if stamp else "No runs")
    print()
    print("| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |")
    print("|---|---|---|---|---|---|---|")
    for storm, role in STORMS.items():
        if not run_path(storm).exists():
            continue
        rows = score_storm(storm)
        doc[storm] = {"role": role, "gauges": rows}
        counted = [r for r in rows if r["id"] not in UNRESOLVED]
        pe = np.mean([abs(r["peak_err"]) for r in counted])
        tb = [abs(r["peak_err"]) for r in counted if r["tampa_bay"]]
        tl = [abs(r["low_model"] - r["low_obs"]) for r in counted if r["tampa_bay"]]
        rm = np.mean([r["rmse"] for r in counted])
        print(f"| {storm} | {role} | {len(counted)} | {pe:.2f} m | {np.mean(tb):.2f} m | {np.mean(tl):.2f} m | {rm:.2f} m |")
        doc[storm]["averages"] = {"gauges": len(counted), "mean_abs_peak_err": float(pe), "tampa_bay_abs_peak_err": float(np.mean(tb)),
                                  "tampa_bay_abs_low_err": float(np.mean(tl)), "mean_rmse": float(rm)}
    print()
    for storm, d in doc.items():
        print(f"### {storm} ({d['role']})")
        print("| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |")
        print("|---|---|---|---|---|---|---|")
        for r in d["gauges"]:
            mark = " (unresolved, not averaged)" if r["id"] in UNRESOLVED else ""
            print(f"| {r['name']}{mark} | {r['peak_obs']:.2f} | {r['peak_model']:.2f} | {r['peak_time_err_h']:+.1f} | "
                  f"{r['low_obs']:.2f} | {r['low_model']:.2f} | {r['rmse']:.2f} |")
        print()
    print("Not averaged: " + "; ".join(UNRESOLVED.values()))
    head = {"commit": stamp[0], "settings": json.loads(stamp[1])} if stamp else {}
    doc = {**head, "excluded": EXCLUDE, "unresolved": UNRESOLVED, "storms": doc}
    (OUT / f"summary{TAG}.json").write_text(json.dumps(doc, indent=1))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "hrrr":
        TAG = "_hrrr"
        # every storm was seen before with parametric winds; HRRR's drag ceiling was chosen on Helene only
        STORMS = {"helene-2024": "in-sample", "milton-2024": "not tuned on (seen before)",
                  "ian-2022": "not tuned on (seen before)", "idalia-2023": "not tuned on (seen before)"}
    main()
