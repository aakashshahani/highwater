"""The four storms highwater replays, and their NHC best tracks.

Best tracks come from the NHC ATCF archive (b-decks). Each 6-hourly fix (plus
special fixes such as landfall) has several rows, one per wind-radii threshold
(34/50/64 kt); they are merged into one record per time.

    python data/storms.py            # download and write data/out/tracks/<id>.json
    python data/storms.py final      # the five storms of the final test instead
"""
from __future__ import annotations

import gzip
import json
import sys
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out" / "tracks"
RAW = ROOT / "raw" / "atcf"

# id -> (ATCF basin+number+year, display name, role in validation)
STORMS = {
    "helene-2024": ("al092024", "Helene", "tuning"),
    "milton-2024": ("al142024", "Milton", "held-out"),
    "ian-2022": ("al092022", "Ian", "held-out"),
    "idalia-2023": ("al102023", "Idalia", "held-out"),
}
# the storms of validate/LOCKED_TEST_SET.md with their windows, kept apart so that nothing
# else (the site, tuning, the other reports) picks them up
FINAL = json.loads((ROOT / "final_test.json").read_text())


def chosen(argv: list[str]) -> dict[str, tuple[str, str, str]]:
    """The storms a data script works on: the four, or with `final` the final test's five."""
    if "final" in argv:
        return {sid: (s["atcf"], s["name"], "final test") for sid, s in FINAL.items()}
    return STORMS

KT = 0.514444  # m/s per knot
NM = 1852.0    # m per nautical mile


@dataclass
class Fix:
    time: str            # ISO 8601 UTC
    lat: float           # degrees north
    lon: float           # degrees east (negative west)
    vmax_ms: float       # 1-minute sustained 10 m wind, m/s
    pmin_hpa: float | None
    rmw_m: float | None  # radius of maximum wind
    poci_hpa: float | None  # pressure of the outermost closed isobar
    roci_m: float | None
    status: str
    # wind radii in metres by threshold (kt) and quadrant NE, SE, SW, NW
    radii_m: dict[int, list[float]] = field(default_factory=dict)


def _latlon(tok: str) -> float:
    tok = tok.strip()
    value = int(tok[:-1]) / 10.0
    return -value if tok[-1] in "SW" else value


def _num(tok: str) -> float | None:
    tok = tok.strip()
    if not tok:
        return None
    v = float(tok)
    return v if v > 0 else None


def parse_bdeck(text: str) -> list[Fix]:
    """Merge the per-threshold rows of an ATCF b-deck into one Fix per time."""
    fixes: dict[str, Fix] = {}
    for line in text.splitlines():
        cols = [c.strip() for c in line.split(",")]
        if len(cols) < 11 or cols[4] != "BEST":
            continue
        t = datetime.strptime(cols[2], "%Y%m%d%H").replace(tzinfo=timezone.utc)
        minutes = int(cols[3]) if cols[3] else 0
        t = t.replace(minute=minutes)
        key = t.isoformat().replace("+00:00", "Z")

        cols += [""] * (25 - len(cols))  # short rows omit trailing fields

        def col(i: int, cols: list[str] = cols) -> str:
            return cols[i]

        fix = fixes.get(key)
        if fix is None:
            fix = Fix(
                time=key, lat=_latlon(cols[6]), lon=_latlon(cols[7]),
                vmax_ms=float(cols[8]) * KT, pmin_hpa=_num(col(9)),
                rmw_m=(_num(col(19)) or 0) * NM or None,
                poci_hpa=_num(col(17)), roci_m=(_num(col(18)) or 0) * NM or None,
                status=col(10),
            )
            fixes[key] = fix
        threshold = _num(col(11))
        if threshold and col(12) == "NEQ":
            quads = [(_num(col(i)) or 0.0) * NM for i in range(13, 17)]
            if any(quads):
                fix.radii_m[int(threshold)] = quads
    return [fixes[k] for k in sorted(fixes)]


def fetch_bdeck(atcf_id: str) -> str:
    RAW.mkdir(parents=True, exist_ok=True)
    cached = RAW / f"b{atcf_id}.dat"
    if cached.exists():
        return cached.read_text()
    year = atcf_id[-4:]
    url = f"https://ftp.nhc.noaa.gov/atcf/archive/{year}/b{atcf_id}.dat.gz"
    r = requests.get(url, timeout=60)
    r.raise_for_status()
    text = gzip.decompress(r.content).decode()
    cached.write_text(text)
    return text


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for sid, (atcf_id, name, role) in chosen(sys.argv).items():
        fixes = parse_bdeck(fetch_bdeck(atcf_id))
        doc = {"id": sid, "name": name, "role": role, "atcf": atcf_id,
               "source": "NHC ATCF best track archive", "fixes": [asdict(f) for f in fixes]}
        (OUT / f"{sid}.json").write_text(json.dumps(doc, indent=1))
        peak = max(fixes, key=lambda f: f.vmax_ms)
        print(f"{sid}: {len(fixes)} fixes, peak {peak.vmax_ms / KT:.0f} kt "
              f"{peak.pmin_hpa} hPa at {peak.time}, rmw {peak.rmw_m and peak.rmw_m / NM:.0f} nm")


if __name__ == "__main__":
    main()
