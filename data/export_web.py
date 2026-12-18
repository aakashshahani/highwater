"""Write grids in the form the browser engine loads: a JSON header and a raw
little-endian float32 file holding z, then lat, then lon (row-major, row 0 south).

    python data/export_web.py shelf [bay ...]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
GRIDS = ROOT / "out" / "grids"
WEB = ROOT / "out" / "web"


def export(name: str) -> None:
    g = np.load(GRIDS / f"{name}.npz")
    meta = json.loads(str(g["meta"]))
    WEB.mkdir(parents=True, exist_ok=True)
    blob = np.concatenate([g["z"].astype("<f4").ravel(), g["lat"].astype("<f4").ravel(), g["lon"].astype("<f4").ravel()])
    blob.tofile(WEB / f"{name}.bin")
    meta["layout"] = ["z", "lat", "lon"]
    (WEB / f"{name}.json").write_text(json.dumps(meta, indent=1))
    print(f"{name}: {meta['nx']}x{meta['ny']} -> {blob.nbytes / 1e6:.1f} MB")


if __name__ == "__main__":
    for n in sys.argv[1:] or ["shelf"]:
        export(n)
