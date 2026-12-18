"""Plot modelled surge against each gauge's non-tidal residual for one hindcast.

    python validate/plot_gauges.py validate/out/hindcast_gpu_helene-2024_shelf.json
"""
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
WINDOW_START = {"helene-2024": "2024-09-25T00:00", "milton-2024": "2024-10-07T12:00",
                "ian-2022": "2022-09-26T12:00", "idalia-2023": "2023-08-28T18:00"}


def epoch(s):
    return np.datetime64(s.rstrip("Z")).astype("datetime64[s]").astype(float)


def main(path):
    run = json.loads(Path(path).read_text())
    storm = run["storm"]
    gauges = {g["id"]: g for g in json.loads((ROOT / "data/out/gauges" / f"{storm}.json").read_text())["stations"]}
    t0 = epoch(WINDOW_START[storm])
    rows = [r for r in run["gauges"] if r["id"].startswith(("8725", "8726", "8727", "8728"))]
    fig, axes = plt.subplots(len(rows), 1, figsize=(9, 1.9 * len(rows)), sharex=True)
    series = {g: s for g, s in zip([r["id"] for r in run["gauges"]], run["series"], strict=False)}
    ids_all = list(gauges)
    for ax, r in zip(axes, rows, strict=True):
        g = gauges[r["id"]]
        pred = dict(g["predicted"])
        obs = [(epoch(t) - t0, v - pred[t]) for t, v in g["observed"] if t in pred]
        obs = np.array([o for o in obs if 0 <= o[0] <= run["times"][-1]])
        base = np.median(obs[obs[:, 0] < 12 * 3600, 1])
        ax.plot(obs[:, 0] / 3600, obs[:, 1] - base, color="k", lw=1, label="gauge (measured minus tide)")
        i = ids_all.index(r["id"])
        ax.plot(np.array(run["times"]) / 3600, run["series"][i], color="tab:blue", lw=1.2, label="model surge")
        ax.set_ylabel("m")
        ax.set_title(f"{r['name']}: peak {r['peakObs']:.2f} measured, {r['peakMod']:.2f} model", fontsize=9, loc="left")
        ax.grid(alpha=0.3)
    del series
    axes[0].legend(fontsize=8, loc="upper left")
    axes[-1].set_xlabel(f"hours after {WINDOW_START[storm]} UTC")
    fig.tight_layout()
    out = Path(path).with_suffix(".png")
    fig.savefig(out, dpi=90)
    print(out)


if __name__ == "__main__":
    main(sys.argv[1])
