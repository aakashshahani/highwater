"""Export a storm for the GPU engine: the track (with the PCHIP slopes the reference
uses for position) and each fix's wind-profile table.

    python -m ref.storm_asset [final]    # writes data/out/storms/<id>.json for every storm
"""
from __future__ import annotations

import base64
import json
import sys
from dataclasses import asdict
from pathlib import Path

import numpy as np

from ref.storm import PROFILE_R, StormParams, Track

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "data"))


def b64(a) -> str:
    return base64.b64encode(np.ascontiguousarray(a, dtype=np.float32).tobytes()).decode()


def asset(track: Track, storm_id: str = "", name: str = "") -> dict:
    t = track.t
    return {
        "id": storm_id, "name": name,
        "t": [float(x) for x in t],                       # epoch seconds (float64 kept in JSON)
        "lat": track.lat.tolist(), "lon": track.lon.tolist(),
        "dlat": [float(track._lat(x, 1)) for x in t],     # degrees per second at each fix
        "dlon": [float(track._lon(x, 1)) for x in t],
        "vmax": track.vmax.tolist(), "pc": track.pc.tolist(), "pn": track.pn.tolist(), "rmw": track.rmw.tolist(),
        "profile_r0": float(PROFILE_R[0]), "profile_r1": float(PROFILE_R[-1]), "profile_n": int(PROFILE_R.size),
        "profiles": b64(track.shape),                     # (n_fix, 4, profile_n)
        "params": asdict(track.params),
    }


def main() -> None:
    from storms import chosen  # data/storms.py

    out = ROOT / "data" / "out" / "storms"
    out.mkdir(parents=True, exist_ok=True)
    for sid, (_, name, _) in chosen(sys.argv).items():
        doc = json.loads((ROOT / "data" / "out" / "tracks" / f"{sid}.json").read_text())
        a = asset(Track(doc["fixes"], StormParams()), sid, name)
        (out / f"{sid}.json").write_text(json.dumps(a))
        print(f"{sid}: {len(a['t'])} fixes")


if __name__ == "__main__":
    main()
