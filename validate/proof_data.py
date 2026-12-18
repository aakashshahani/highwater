"""Everything the proof page shows, gathered from the committed validation outputs (nothing
is recomputed here except each gauge's measured series, by scoring.py's own rules):

- both summaries (parametric and HRRR winds): commit, settings, each storm's averaged row
  and every gauge's row, exactly as validate/summary.py wrote them
- each gauge's modelled series (from the hindcast run) and measured surge (NOAA, less the
  predicted tide and scoring.py's 12-hour baseline), for the plots
- the convergence report and the web parity checks

    python validate/proof_data.py      -> data/out/proof/proof.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "validate"))

import numpy as np  # noqa: E402
from scoring import BASELINE_HOURS, epoch, residual  # noqa: E402
from summary import START  # noqa: E402

OUT = ROOT / "validate" / "out"


def series(storm: str, tag: str, rows: list) -> dict:
    run = json.loads((OUT / f"hindcast_gpu_{storm}_bay{tag}.json").read_text())
    gauges = {g["id"]: g for g in json.loads((ROOT / "data" / "out" / "gauges" / f"{storm}.json").read_text())["stations"]}
    t0 = epoch(START[storm])
    t1 = t0 + run["times"][-1]
    by_id = {g["id"]: i for i, g in enumerate(run["gauges"])}
    out = {}
    for r in rows:
        i = by_id[r["id"]]
        st = gauges[r["id"]]
        m = residual(st["observed"], st["predicted"], t0, t1)
        early = m[m[:, 0] < BASELINE_HOURS * 3600, 1]
        base = float(np.median(early)) if len(early) else 0.0
        out[r["id"]] = {
            # hours since the window's start, metres; the model starts at rest (0) at hour 0
            "model": [[0.0, 0.0]] + [[round(t / 3600, 3), round(v, 3)] for t, v in zip(run["times"], run["series"][i], strict=True)],
            "measured": [[round(t / 3600, 3), round(v - base, 3)] for t, v in m],
        }
    return out


def build() -> dict:
    doc = {"start": START, "forcings": {}}
    for tag, label in (("", "parametric"), ("_hrrr", "hrrr")):
        summary = json.loads((OUT / f"summary{tag}.json").read_text())
        for storm, d in summary["storms"].items():
            s = series(storm, tag, d["gauges"])
            for r in d["gauges"]:
                r["series"] = s[r["id"]]
        doc["forcings"][label] = summary
    # the convergence study counts only if it was run on the same code as the runs above
    conv = (OUT / "convergence.md").read_text()
    made = next((ln.split("commit ")[1].split(",")[0] for ln in conv.splitlines() if ln.startswith("All runs from commit ")), None)
    current = doc["forcings"]["parametric"]["commit"]
    doc["convergence"] = conv if made == current else None
    doc["convergence_note"] = None if made == current else (
        f"The convergence study on record was run on earlier code ({made or 'unstamped'}); "
        f"it is being re-run on the current code ({current}).")
    doc["parity"] = [json.loads(p.read_text()) for p in sorted(OUT.glob("parity_*.json"))]
    return doc


if __name__ == "__main__":
    dest = ROOT / "data" / "out" / "proof"
    dest.mkdir(parents=True, exist_ok=True)
    d = build()
    (dest / "proof.json").write_text(json.dumps(d, separators=(",", ":")))
    print(f"proof.json: {(dest / 'proof.json').stat().st_size / 1e6:.2f} MB")
