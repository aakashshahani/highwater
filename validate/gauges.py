"""The tide gauge records the results are scored against, kept in the repo so that anyone
can rebuild the tables without downloading anything.

data/gauges.py downloads the full NOAA records to data/out/gauges (not in git, 8 MB). This
keeps the part inside each storm's scored window, for the gauges the runs report.

    python validate/gauges.py [final]    # data/out/gauges/<storm>.json -> validate/gauges/<storm>.json.gz
"""
from __future__ import annotations

import gzip
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "out" / "gauges"
PACKED = ROOT / "validate" / "gauges"


def load_gauges(storm: str) -> dict[str, dict]:
    """{station id: {id, name, observed, predicted}}, each series [[time, metres NAVD88], ...]."""
    doc = json.loads(gzip.decompress((PACKED / f"{storm}.json.gz").read_bytes()))
    return {g["id"]: g for g in doc["stations"]}


def pack(storm: str) -> dict:
    """The raw record cut to the scored window and the gauges in the run."""
    from validate.scoring import epoch
    from validate.summary import OUT, START
    run = json.loads((OUT / f"hindcast_gpu_{storm}_bay.json").read_text())
    ids = {g["id"] for g in run["gauges"]}
    t0 = epoch(START[storm])
    t1 = t0 + run["times"][-1]
    raw = json.loads((RAW / f"{storm}.json").read_text())

    def cut(series):
        return [row for row in series if t0 <= epoch(row[0]) <= t1]
    return {"source": "NOAA CO-OPS 6-minute water levels and tide predictions, NAVD88", "stations": [
        {"id": g["id"], "name": g["name"], "observed": cut(g["observed"]), "predicted": cut(g["predicted"])}
        for g in raw["stations"] if g["id"] in ids]}


if __name__ == "__main__":
    import sys
    sys.path.insert(0, str(ROOT))
    from validate.summary import FINAL, STORMS
    PACKED.mkdir(exist_ok=True)
    for name in FINAL if "final" in sys.argv else STORMS:
        # mtime=0 so the same data always gives the same file
        blob = gzip.compress(json.dumps(pack(name), separators=(",", ":")).encode(), mtime=0)
        (PACKED / f"{name}.json.gz").write_bytes(blob)
        print(f"{name}: {len(blob) / 1e3:.0f} KB")
