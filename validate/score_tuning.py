"""Score the Helene drag-ceiling sweep with one rule fixed before looking at results:
mean of (|peak error| + RMSE) over the Gulf-coast gauges the grids resolve. Excluded:
the Atlantic coast (outside the shelf the domain is built for) and Fort Myers (its
gauge sits up a river the 2.5 km shelf grid cannot see)."""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent / "out"
EXCLUDE = {"8725520"}


def gulf(gid: str) -> bool:
    return gid >= "8724580" and gid not in EXCLUDE  # Key West round to Pensacola


rows = []
for f in sorted(OUT.glob("hindcast_gpu_helene-2024_bay_cd*.json")):
    run = json.loads(f.read_text())
    g = [x for x in run["gauges"] if gulf(x["id"])]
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
(OUT / "tuning_helene.json").write_text(json.dumps({"rule": __doc__, "rows": rows, "chosen_cd_cap": best[0]}, indent=1))
