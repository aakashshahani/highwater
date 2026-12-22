"""NOAA CO-OPS tide gauges inside the model domain: measured water level and the
harmonic tide prediction for each storm window, in metres above NAVD88.

    python data/gauges.py [final]     # writes data/out/gauges/<storm>.json and stations.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import requests

from domain import DOMAIN
from storms import FINAL, chosen

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out" / "gauges"
API = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
MDAPI = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi"

# UTC windows that cover the surge at every gauge in the domain, with a day of
# calm water before so the model's start can be checked against it.
WINDOWS = {
    "helene-2024": ("20240924", "20240929"),
    "milton-2024": ("20241007", "20241012"),
    "ian-2022": ("20220926", "20221002"),
    "idalia-2023": ("20230828", "20230901"),
    **{sid: (s["start"][:10].replace("-", ""), s["end"][:10].replace("-", "")) for sid, s in FINAL.items()},
}


def stations() -> list[dict]:
    r = requests.get(f"{MDAPI}/stations.json", params={"type": "waterlevels"}, timeout=60)
    r.raise_for_status()
    s, n, w, e = DOMAIN["south"], DOMAIN["north"], DOMAIN["west"], DOMAIN["east"]
    return [
        {"id": st["id"], "name": st["name"], "lat": st["lat"], "lon": st["lng"]}
        for st in r.json()["stations"]
        if s <= st["lat"] <= n and w <= st["lng"] <= e
    ]


def series(station: str, product: str, begin: str, end: str) -> list[tuple[str, float]]:
    params = {
        "product": product, "station": station, "begin_date": begin, "end_date": end,
        "datum": "NAVD", "units": "metric", "time_zone": "gmt", "format": "json",
        "application": "highwater",
    }
    if product == "predictions":
        params["interval"] = "6"
    r = requests.get(API, params=params, timeout=120)
    r.raise_for_status()
    body = r.json()
    rows = body.get("data") or body.get("predictions") or []
    out = []
    for row in rows:
        if row.get("v") in ("", None):
            continue
        out.append((row["t"].replace(" ", "T") + ":00Z", float(row["v"])))
    return out


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    sts = stations()
    (OUT / "stations.json").write_text(json.dumps(sts, indent=1))
    print(f"{len(sts)} water-level stations in the domain")
    for sid in chosen(sys.argv):
        begin, end = WINDOWS[sid]
        doc = {"storm": sid, "datum": "NAVD88", "units": "m", "stations": []}
        for st in sts:
            try:
                obs = series(st["id"], "water_level", begin, end)
            except requests.HTTPError:
                obs = []
            if len(obs) < 100:
                continue  # no NAVD88 tie, or the gauge was down
            pred = series(st["id"], "predictions", begin, end)
            peak = max(obs, key=lambda p: p[1])
            doc["stations"].append({**st, "observed": obs, "predicted": pred})
            print(f"  {sid} {st['id']} {st['name'][:28]:28s} peak {peak[1]:5.2f} m at {peak[0]}")
        (OUT / f"{sid}.json").write_text(json.dumps(doc))
        print(f"{sid}: {len(doc['stations'])} gauges with NAVD88 data")


if __name__ == "__main__":
    main()
