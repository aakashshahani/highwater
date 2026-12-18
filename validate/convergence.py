"""How much do the answers move when one numerical setting is refined?

For Helene (surge) and Ian (the bay draining), each variant changes one thing from the
production run: storm forcing refreshed every 60 s instead of 300 s, a smaller time step
(CFL 0.30 instead of 0.45), the bay grid at 100 m instead of 150 m, and the Gulf grid at
1.25 km instead of 2.5 km. Reported: the change in modelled peak and lowest level at the
Tampa Bay gauges, and in RMSE against the gauges.

    python validate/convergence.py     # writes validate/out/convergence.md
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
START = {"helene-2024": "2024-09-25T00:00:00Z", "ian-2022": "2022-09-26T12:00:00Z"}
TAMPA_BAY = {"8726384": "Port Manatee", "8726520": "St. Petersburg", "8726607": "Old Port Tampa",
             "8726674": "East Bay", "8726724": "Clearwater Beach"}
VARIANTS = {"conv_quant60": "forcing every 60 s", "conv_cfl030": "time step CFL 0.30",
            "conv_bay100": "bay grid 100 m", "conv_shelffine": "Gulf grid 1.25 km"}


def scores(path: Path, storm: str):
    run = json.loads(path.read_text())
    st = {g["id"]: g for g in json.loads((ROOT / "data/out/gauges" / f"{storm}.json").read_text())["stations"]}
    t0 = epoch(START[storm])
    times = np.array(run["times"])
    out = {}
    for i, r in enumerate(run["gauges"]):
        if r["id"] in TAMPA_BAY:
            g = st[r["id"]]
            out[r["id"]] = score(g["observed"], g["predicted"], times, np.array(run["series"][i]), t0, t0 + times[-1])
    return out, run.get("stamp", {})


def same_code(stamp: dict, base: dict, name: str) -> None:
    """A variant only means something beside a production run from the same, clean code."""
    if not stamp or stamp.get("dirty") or base.get("dirty") or stamp.get("commit") != base.get("commit"):
        raise SystemExit(f"{name}: run from {stamp.get('commit')} (dirty {stamp.get('dirty')}), production from "
                         f"{base.get('commit')} (dirty {base.get('dirty')}): rerun validate/convergence.sh")


def main():
    detail = {}
    commits = set()
    lines = ["# Convergence", "", __doc__.split("\n\n")[1].replace("\n", " "), ""]
    for storm in START:
        base, base_stamp = scores(OUT / f"hindcast_gpu_{storm}_bay.json", storm)
        commits.add(base_stamp.get("commit"))
        lines += [f"## {storm}", "", "| Variant | Largest change in peak | Largest change in lowest level | Mean change in RMSE |",
                  "|---|---|---|---|"]
        for tag, label in VARIANTS.items():
            p = OUT / f"hindcast_gpu_{storm}_{'bay100' if tag == 'conv_bay100' else 'bay'}_{tag}.json"
            if not p.exists():
                lines.append(f"| {label} | not run | | |")
                continue
            v, stamp = scores(p, storm)
            same_code(stamp, base_stamp, p.name)
            dp = max(abs(v[k].peak_model - base[k].peak_model) for k in base)
            dl = max(abs(v[k].low_model - base[k].low_model) for k in base)
            dr = np.mean([v[k].rmse - base[k].rmse for k in base])
            lines.append(f"| {label} | {dp:.3f} m | {dl:.3f} m | {dr:+.3f} m |")
            detail[(storm, tag)] = v
        lines.append("")
        lines += ["Per gauge, production grid against the 100 m bay grid (peak, lowest level, metres):", "",
                  "| Gauge | Measured | 150 m | 100 m |", "|---|---|---|---|"]
        fine = detail.get((storm, "conv_bay100"))
        for k, name in TAMPA_BAY.items():
            if fine is None:
                continue
            b, f = base[k], fine[k]
            lines.append(f"| {name} | {b.peak_obs:.2f} / {b.low_obs:.2f} | {b.peak_model:.2f} / {b.low_model:.2f} | "
                         f"{f.peak_model:.2f} / {f.low_model:.2f} |")
        lines.append("")
    if len(commits) != 1:
        raise SystemExit(f"production runs from several commits: {sorted(commits)}")
    lines.insert(1, f"\nAll runs from commit {commits.pop()}, clean.")
    (OUT / "convergence.md").write_text("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
