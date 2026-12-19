"""Write grids in the form the browser engine loads: a JSON header and a raw
little-endian float32 file holding z, then lat, then lon (row-major, row 0 south),
then, when data/lights.py has been run for the grid, the night-lights brightness, and for a
street grid the bare ground under its building blocks (for drawing).

    python data/export_web.py shelf [bay ...]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
GRIDS = ROOT / "out" / "grids"
LIGHTS = ROOT / "out" / "lights"
WEB = ROOT / "out" / "web"


def export(name: str) -> None:
    g = np.load(GRIDS / f"{name}.npz")
    meta = json.loads(str(g["meta"]))
    WEB.mkdir(parents=True, exist_ok=True)
    layers = {"z": g["z"], "lat": g["lat"], "lon": g["lon"]}
    if "ground" in g.files:
        layers["ground"] = g["ground"]
    lights = LIGHTS / f"{name}.npy"
    if lights.exists():
        light = np.load(lights)
        if light.shape != g["z"].shape:
            raise ValueError(f"{lights}: shape {light.shape} is not the grid's {g['z'].shape}; rerun data/lights.py")
        layers["light"] = light
    blob = np.concatenate([v.astype("<f4").ravel() for v in layers.values()])
    blob.tofile(WEB / f"{name}.bin")
    meta["layout"] = list(layers)
    (WEB / f"{name}.json").write_text(json.dumps(meta, indent=1))
    print(f"{name}: {meta['nx']}x{meta['ny']} -> {blob.nbytes / 1e6:.1f} MB")


if __name__ == "__main__":
    for n in sys.argv[1:] or ["shelf"]:
        export(n)
