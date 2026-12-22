"""What a street run did: the deepest water over the ground in each 5 m cell (buildings left
out), how much of the land flooded and how deep, and whether the street grid and the bay grid
over it agree on the sea's level (one-way nesting: the street grid's open water should follow
the bay's to within centimetres).

    python validate/street_report.py validate/out/street_helene-2024_shore-acres.json
    -> prints a summary, writes <same name>.png
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def f32(s: str) -> np.ndarray:
    return np.frombuffer(base64.b64decode(s), "<f4")


def main(path: str) -> None:
    r = json.loads(Path(path).read_text())
    nx, ny = r["grid"]["nx"], r["grid"]["ny"]
    g = np.load(ROOT / "data" / "out" / "grids" / f"street_{r['place']}.npz")
    ground, building = g["ground"].astype(np.float64), g["building"] > 0
    eta_max = f32(r["etaMax"]).reshape(ny, nx).astype(np.float64)
    land = (ground > 0.05) & ~building
    depth = np.where(land, np.maximum(eta_max - ground, 0.0), np.nan)
    wet = land & (depth > 0.05)
    t = np.array(r["times"]) / 3600
    print(f"{r['storm']} {r['place']}: street run from hour {r['startT'] / 3600:.0f}, {r['steps']} steps, "
          f"commit {r['stamp']['commit']}{' DIRTY' if r['stamp']['dirty'] else ''}")
    print(f"  land cells (no building) flooded over 5 cm: {wet.sum() / land.sum():.0%} of {land.sum()};"
          f" depth over flooded land: median {np.nanmedian(depth[wet]):.2f} m, "
          f"90th pct {np.nanpercentile(depth[wet], 90):.2f} m, max {np.nanmax(depth[wet]):.2f} m")
    for ft, m in [(1, 0.3), (3, 0.91), (6, 1.83)]:
        print(f"    deeper than {ft} ft: {(depth[wet] > m).mean():.0%} of flooded land")
    for p, s, b in zip(r["probes"], r["series"], r["bay"], strict=True):
        s, b = np.array(s), np.array(b)
        line = f"  {p['name']:12s} (ground {p['ground']:5.2f}): highest {s.max():5.2f} m at hour {t[s.argmax()]:.1f}"
        if p["name"] == "open water":
            line += (f" | bay cell over it: highest {b.max():5.2f}; "
                     f"largest difference {np.abs(s - b).max():.3f} m, mean {np.mean(s - b):+.3f}")
        print(line)

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import BoundaryNorm, ListedColormap
    fig, ax = plt.subplots(1, 2, figsize=(15, 7), gridspec_kw={"width_ratios": [1.1, 1]})
    shade = np.where(building, 0.55, np.clip((ground + 1) / 4, 0, 1))
    ax[0].imshow(shade, origin="lower", cmap="gray", vmin=0, vmax=1.4)
    cmap = ListedColormap(["#4f9efa", "#fadb4c", "#ff8c29", "#ed3833"])
    im = ax[0].imshow(np.where(wet, depth, np.nan), origin="lower", cmap=cmap, norm=BoundaryNorm([0.05, 0.3, 0.91, 1.83, 9], 4))
    ax[0].imshow(np.where(~land & ~building & (ground <= 0.05), 1.0, np.nan), origin="lower", cmap="Blues", vmin=0, vmax=3, alpha=0.6)
    cb = fig.colorbar(im, ax=ax[0], shrink=0.7, ticks=[0.05, 0.3, 0.91, 1.83])
    cb.ax.set_yticklabels(["5 cm", "1 ft", "3 ft", "6 ft"])
    ax[0].set_title(f"Deepest water over the ground, {r['storm']} ({r['place']}, 5 m cells; buildings grey)")
    for p, s in zip(r["probes"], r["series"], strict=True):
        ax[1].plot(t, s, label=f"{p['name']} (ground {p['ground']:.2f} m)")
    ax[1].plot(t, r["bay"][0], "k--", lw=1, label="bay grid cell over the open-water point")
    ax[1].set_xlabel("hour of the storm window")
    ax[1].set_ylabel("water level (m, NAVD88)")
    ax[1].legend(fontsize=8)
    ax[1].grid(alpha=0.3)
    fig.tight_layout()
    out = Path(path).with_suffix(".png")
    fig.savefig(out, dpi=80)
    print(f"  wrote {out}")


if __name__ == "__main__":
    main(sys.argv[1])
