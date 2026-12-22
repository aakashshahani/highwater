"""Analysed winds and pressure for each storm from NOAA's HRRR (3 km, hourly), on a
3 km forcing grid in UTM 17N that covers the model domain.

Only three fields are fetched from each hourly analysis file, by byte range (the
.idx file gives the offsets): mean sea-level pressure (MSLMA) and the 10 m wind (UGRD,
VGRD). HRRR's winds are relative to its Lambert grid; they are rotated to true east and
north here (see `rotate_to_earth`, checked by tests and against buoy directions).

    python data/hrrr.py helene-2024     -> data/out/forcing/<storm>.npz and .bin/.json for the web
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import requests
import xarray as xr
from pyproj import Transformer

from domain import DOMAIN
from storms import FINAL
from terrain import UTM17

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw" / "hrrr"
OUT = ROOT / "out" / "forcing"
BUCKET = "https://noaa-hrrr-bdp-pds.s3.amazonaws.com"
FIELDS = {"MSLMA:mean sea level": "p", "UGRD:10 m above ground": "u", "VGRD:10 m above ground": "v"}
DX = 3000.0
WINDOWS = {"helene-2024": ("2024-09-25T00", "2024-09-27T18"), "milton-2024": ("2024-10-07T12", "2024-10-10T18"),
           "ian-2022": ("2022-09-26T12", "2022-09-29T18"), "idalia-2023": ("2023-08-28T18", "2023-08-31T00")}
FINAL_WINDOWS = {sid: (s["start"], s["end"]) for sid, s in FINAL.items()}
# HRRR's Lambert conformal projection (tangent at 38.5 N, central meridian 97.5 W)
LOV = -97.5
CONE = np.sin(np.radians(38.5))


def rotate_to_earth(u_grid, v_grid, lon_deg):
    """Grid-relative winds on HRRR's Lambert grid to true east/north components.
    The grid's y axis points to true north only on the central meridian; elsewhere it
    is turned by cone * (lon - LoV)."""
    a = np.radians(CONE * (np.asarray(lon_deg) - LOV))
    return np.cos(a) * u_grid + np.sin(a) * v_grid, -np.sin(a) * u_grid + np.cos(a) * v_grid


def byte_ranges(url_grib: str) -> dict[str, tuple[int, int]]:
    idx = requests.get(url_grib + ".idx", timeout=60)
    idx.raise_for_status()
    lines = [ln.split(":") for ln in idx.text.strip().splitlines()]
    out = {}
    for k, parts in enumerate(lines):
        key = f"{parts[3]}:{parts[4]}"
        if key in FIELDS and parts[5] == "anl":
            start = int(parts[1])
            end = int(lines[k + 1][1]) - 1 if k + 1 < len(lines) else None
            out[FIELDS[key]] = (start, end)
    if set(out) != set(FIELDS.values()):
        raise RuntimeError(f"{url_grib}: fields missing from the index ({sorted(out)})")
    return out


def find_hour(t: datetime) -> tuple[str, dict[str, tuple[int, int]]]:
    """The file holding this analysis, and where its fields are. NOAA's archive lacks the
    surface file for some hours. From 2017 on, the pressure-level file of the same analysis
    holds the same three fields (compared value for value in validate/LOCKED_TEST_SET.md)."""
    base = f"{BUCKET}/hrrr.{t:%Y%m%d}/conus/hrrr.t{t:%H}z"
    try:
        return f"{base}.wrfsfcf00.grib2", byte_ranges(f"{base}.wrfsfcf00.grib2")
    except requests.HTTPError as e:
        if e.response.status_code != 404:
            raise
        return f"{base}.wrfprsf00.grib2", byte_ranges(f"{base}.wrfprsf00.grib2")


def fetch_hour(t: datetime) -> dict[str, xr.DataArray]:
    RAW.mkdir(parents=True, exist_ok=True)
    out = {}
    ranges = {}
    for name in FIELDS.values():
        f = RAW / f"{t:%Y%m%d%H}_{name}.grib2"
        if not f.exists():
            if not ranges:
                url, ranges = find_hour(t)
            a, b = ranges[name]
            r = requests.get(url, headers={"Range": f"bytes={a}-{'' if b is None else b}"}, timeout=120)
            r.raise_for_status()
            f.write_bytes(r.content)
        ds = xr.open_dataset(f, engine="cfgrib", backend_kwargs={"indexpath": ""})
        out[name] = ds[list(ds.data_vars)[0]]
    return out


def forcing_grid():
    to_utm = Transformer.from_crs("EPSG:4326", UTM17, always_xy=True)
    xs, ys = to_utm.transform([DOMAIN["west"], DOMAIN["east"], DOMAIN["west"], DOMAIN["east"]],
                              [DOMAIN["south"], DOMAIN["south"], DOMAIN["north"], DOMAIN["north"]])
    x0, y0 = np.floor(min(xs) / DX) * DX, np.floor(min(ys) / DX) * DX
    nx, ny = int(np.ceil((max(xs) - x0) / DX)) + 1, int(np.ceil((max(ys) - y0) / DX)) + 1
    X, Y = np.meshgrid(x0 + np.arange(nx) * DX, y0 + np.arange(ny) * DX)  # nodes, row 0 south
    lon, lat = Transformer.from_crs(UTM17, "EPSG:4326", always_xy=True).transform(X, Y)
    return x0, y0, nx, ny, lat, lon


class Sampler:
    """Bilinear sampling of HRRR's regular Lambert grid at given lat/lon points."""

    def __init__(self, sample: xr.DataArray, lat, lon):
        a = sample.attrs
        self.proj = Transformer.from_crs("EPSG:4326", (
            f"+proj=lcc +lat_1={a['GRIB_Latin1InDegrees']} +lat_2={a['GRIB_Latin2InDegrees']} "
            f"+lat_0={a['GRIB_LaDInDegrees']} +lon_0={a['GRIB_LoVInDegrees']} +R=6371229 +units=m"), always_xy=True)
        lat0 = float(sample.latitude.values[0, 0])
        lon0 = float(sample.longitude.values[0, 0])
        gx0, gy0 = self.proj.transform(lon0, lat0)
        dx, dy = a["GRIB_DxInMetres"], a["GRIB_DyInMetres"]
        px, py = self.proj.transform(np.asarray(lon), np.asarray(lat))
        self.fi = (px - gx0) / dx
        self.fj = (py - gy0) / dy
        ny, nx = sample.shape
        # HRRR stops near 24 N by the Keys; the domain reaches 23.5 N. Nodes outside take the
        # nearest HRRR edge value, and how many do is recorded (meta "outside_hrrr").
        self.outside = (self.fi < 0) | (self.fj < 0) | (self.fi > nx - 1) | (self.fj > ny - 1)
        self.fi = np.clip(self.fi, 0, nx - 1.000001)
        self.fj = np.clip(self.fj, 0, ny - 1.000001)

    def __call__(self, field: np.ndarray) -> np.ndarray:
        i0 = np.floor(self.fi).astype(int)
        j0 = np.floor(self.fj).astype(int)
        wi, wj = self.fi - i0, self.fj - j0
        f = field
        return ((1 - wi) * (1 - wj) * f[j0, i0] + wi * (1 - wj) * f[j0, i0 + 1]
                + (1 - wi) * wj * f[j0 + 1, i0] + wi * wj * f[j0 + 1, i0 + 1])


def self_check(sample: xr.DataArray, sampler: "Sampler", lat, lon):
    """Two checks from HRRR's own coordinate arrays, not from our formulas:
    1. sampling HRRR's latitude/longitude at our nodes must give our nodes back
       (catches flipped rows, wrong origin or spacing);
    2. the true direction of HRRR's grid y axis, measured from its coordinates, must
       match the rotation rotate_to_earth applies (catches a wrong sign or cone)."""
    hlat = sample.latitude.values
    hlon = ((sample.longitude.values + 180) % 360) - 180
    inside = ~sampler.outside
    err = max(np.abs(sampler(hlat) - lat)[inside].max(), np.abs(sampler(hlon) - lon)[inside].max())
    if err > 0.01:
        raise RuntimeError(f"HRRR geolocation check failed: {err:.4f} degrees off")
    # grid +y direction at a few interior nodes, as a compass angle measured on the ground
    j, i = np.round(sampler.fj).astype(int), np.round(sampler.fi).astype(int)
    pick = (slice(None, None, 40), slice(None, None, 40))
    jj, ii = j[pick].ravel(), i[pick].ravel()
    dlat = hlat[jj + 1, ii] - hlat[jj, ii]
    dlon = (hlon[jj + 1, ii] - hlon[jj, ii]) * np.cos(np.radians(hlat[jj, ii]))
    measured = np.degrees(np.arctan2(dlon, dlat))           # clockwise from north
    # the rotation maps grid (0, 1) to earth (sin a, cos a): the same clockwise angle
    ue, ve = rotate_to_earth(np.zeros_like(dlat), np.ones_like(dlat), hlon[jj, ii])
    predicted = np.degrees(np.arctan2(ue, ve))
    worst = np.abs(measured - predicted).max()
    if worst > 0.2:
        raise RuntimeError(f"HRRR wind rotation check failed: {worst:.2f} degrees off")
    return err, worst


def build(storm: str):
    start, end = (datetime.strptime(s, "%Y-%m-%dT%H").replace(tzinfo=timezone.utc) for s in (WINDOWS | FINAL_WINDOWS)[storm])
    hours = int((end - start).total_seconds() // 3600) + 1
    x0, y0, nx, ny, lat, lon = forcing_grid()
    first = fetch_hour(start)
    sampler = Sampler(first["u"], lat, lon)
    geo_err, rot_err = self_check(first["u"], sampler, lat, lon)
    print(f"  checks: geolocation within {geo_err:.5f} deg, wind rotation within {rot_err:.3f} deg")
    data = np.empty((hours, 3, ny, nx), np.float32)
    for h in range(hours):
        t = start + timedelta(hours=h)
        f = first if h == 0 else fetch_hour(t)
        p = sampler(f["p"].values)
        ug, vg = sampler(f["u"].values), sampler(f["v"].values)
        u, v = rotate_to_earth(ug, vg, lon)
        if not (np.all(np.isfinite(p)) and np.all(np.isfinite(u)) and np.all(np.isfinite(v))):
            raise RuntimeError(f"{storm} {t}: non-finite values after regridding")
        if not (85000 < p.min() and p.max() < 106000) or np.hypot(u, v).max() > 95:
            raise RuntimeError(f"{storm} {t}: pressure {p.min():.0f}..{p.max():.0f} Pa or wind "
                               f"{np.hypot(u, v).max():.1f} m/s outside plausible ranges")
        data[h] = (p, u, v)
        if h % 12 == 0:
            print(f"  {storm} {t:%Y-%m-%d %H}Z: min pressure {p.min() / 100:.0f} hPa, max wind {np.hypot(u, v).max():.1f} m/s",
                  flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    meta = {"storm": storm, "source": "NOAA HRRR analysis (f00), 3 km hourly", "crs": "EPSG:26917",
            "x0": x0, "y0": y0, "dx": DX, "nx": nx, "ny": ny, "hours": hours, "start": start.isoformat(),
            "fields": ["pressure_pa", "u10_east_ms", "v10_north_ms"], "layout": "[hour][field][row south->north][col]",
            "wind": "instantaneous 10 m wind, earth-relative",
            "outside_hrrr": {"nodes": int(sampler.outside.sum()), "share": float(sampler.outside.mean()),
                             "note": "south of HRRR's coverage (Florida Straits): nearest HRRR edge value"}}
    np.savez_compressed(OUT / f"{storm}.npz", data=data, lat=lat, lon=lon, outside=sampler.outside, meta=json.dumps(meta))
    data.astype("<f4").tofile(OUT / f"{storm}.bin")
    (OUT / f"{storm}.json").write_text(json.dumps(meta, indent=1))
    print(f"{storm}: {hours} hours on {nx}x{ny} nodes of {DX / 1000:.0f} km")


if __name__ == "__main__":
    for s in sys.argv[1:] or list(WINDOWS):
        build(s)
