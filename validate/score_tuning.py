"""Score the Helene drag-ceiling sweep with one rule fixed before looking at results:
mean of (|peak error| + RMSE) over the Gulf-coast gauges the grids resolve. Excluded:
the Atlantic coast (outside the shelf the domain is built for) and Fort Myers (its
gauge sits up a river the 2.5 km shelf grid cannot see)."""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent / "out"
EXCLUDE = {"8725520"}
# For HRRR forcing (scored after the convergence study) East Bay is also left out: its
# modelled value is not converged in grid spacing (validate/convergence.md).
EXCLUDE_HRRR = {"8725520", "8726674"}


def gulf(gid: str) -> bool:
    return gid >= "8724580" and gid not in EXCLUDE  # Key West round to Pensacola


import sys  # noqa: E402

forcing = sys.argv[1] if len(sys.argv) > 1 else "parametric"
pattern = "hindcast_gpu_helene-2024_bay_hrrr*.json" if forcing == "hrrr" else "hindcast_gpu_helene-2024_bay_cd*.json"
excluded = EXCLUDE_HRRR if forcing == "hrrr" else EXCLUDE
rows = []
for f in sorted(OUT.glob(pattern)):
    run = json.loads(f.read_text())
    g = [x for x in run["gauges"] if gulf(x["id"]) and x["id"] not in excluded]
    peak = sum(abs(x["peakMod"] - x["peakObs"]) for x in g) / len(g)
    rmse = sum(x["rmse"] for x in g) / len(g)
    bay = [x for x in g if x["grid"] == "bay"]
    bay_peak = sum(abs(x["peakMod"] - x["peakObs"]) for x in bay) / len(bay)
    rows.append((run["cd_cap"], peak + rmse, peak, rmse, bay_peak, len(g)))
print("cd_cap  score  |peak err|  rmse   bay |peak err|  gauges")
for r in sorted(rows):
    print(f"{r[0]:.4f}  {r[1]:.3f}  {r[2]:.3f}      {r[3]:.3f}  {r[4]:.3f}           {r[5]}")
best = min(rows, key=lambda r: r[1])
print(f"best: cd_cap {best[0]}")
name = "tuning_helene.json" if forcing == "parametric" else f"tuning_helene_{forcing}.json"
(OUT / name).write_text(json.dumps({"rule": __doc__, "rows": rows, "chosen_cd_cap": best[0]}, indent=1))
