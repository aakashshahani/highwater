"""Model grids: bed elevation on square cells in UTM zone 17N, metres above NAVD88.

Each grid is built from a stack of elevation sources, finest first; a cell takes
the first source that covers it (cell-average resampling). Output per grid:
data/out/grids/<name>.npz with z, lat, lon (cell centres) and the geometry.

    python data/terrain.py shelf      # L0: eastern Gulf, ETOPO 2022
    python data/terrain.py bay        # L1: Tampa Bay (needs the NCEI Tampa Bay DEM)

Vertical datum: ETOPO 2022 heights are relative to the EGM2008 geoid, which sits
close to local mean sea level; at the Tampa Bay gauges mean sea level is about
0.1-0.2 m above NAVD88. On the shelf that offset is irrelevant to depth, so ETOPO
is used as is; where NAVD88 sources exist (bay, coast) they take precedence.
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.crs import CRS
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject

from domain import BAY, DOMAIN

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw" / "dem"
OUT = ROOT / "out" / "grids"
UTM17 = CRS.from_epsg(26917)  # NAD83 / UTM 17N


@dataclass
class GridSpec:
    name: str
    bbox: dict          # south, north, west, east in degrees
    dx: float           # metres
    sources: list[str]  # raster paths (or GDAL URLs), finest first


def geometry(spec: GridSpec):
    """Snap the lat/lon box to a whole number of square UTM cells."""
    to_utm = Transformer.from_crs("EPSG:4326", UTM17, always_xy=True)
    lons = [spec.bbox["west"], spec.bbox["east"], spec.bbox["west"], spec.bbox["east"]]
    lats = [spec.bbox["south"], spec.bbox["south"], spec.bbox["north"], spec.bbox["north"]]
    xs, ys = to_utm.transform(lons, lats)
    x0 = np.floor(min(xs) / spec.dx) * spec.dx
    y0 = np.floor(min(ys) / spec.dx) * spec.dx
    nx = int(np.ceil((max(xs) - x0) / spec.dx))
    ny = int(np.ceil((max(ys) - y0) / spec.dx))
    return x0, y0, nx, ny


def build(spec: GridSpec) -> dict:
    x0, y0, nx, ny = geometry(spec)
    # rasterio rows run north to south; the model's run south to north
    transform = from_origin(x0, y0 + ny * spec.dx, spec.dx, spec.dx)
    z = np.full((ny, nx), np.nan, dtype=np.float64)
    used = np.full((ny, nx), -1, dtype=np.int16)
    for k, src_path in enumerate(spec.sources):
        with rasterio.open(src_path) as src:
            dst = np.full((ny, nx), np.nan, dtype=np.float64)
            reproject(
                source=rasterio.band(src, 1), destination=dst,
                dst_transform=transform, dst_crs=UTM17, dst_nodata=np.nan,
                src_nodata=src.nodata, resampling=Resampling.average,
            )
        fill = np.isnan(z) & ~np.isnan(dst)
        z[fill] = dst[fill]
        used[fill] = k
        print(f"  {Path(src_path).name}: {fill.sum()} cells")
    if np.isnan(z).any():
        raise RuntimeError(f"{np.isnan(z).sum()} cells have no elevation source")
    z, used = z[::-1], used[::-1]  # row 0 = south

    xc = x0 + (np.arange(nx) + 0.5) * spec.dx
    yc = y0 + (np.arange(ny) + 0.5) * spec.dx
    X, Y = np.meshgrid(xc, yc)
    to_ll = Transformer.from_crs(UTM17, "EPSG:4326", always_xy=True)
    lon, lat = to_ll.transform(X, Y)
    meta = {"name": spec.name, "crs": "EPSG:26917", "datum": "NAVD88 (see terrain.py)",
            "x0": x0, "y0": y0, "dx": spec.dx, "nx": nx, "ny": ny,
            "sources": [Path(s).name for s in spec.sources]}
    OUT.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(OUT / f"{spec.name}.npz", z=z.astype(np.float32), lat=lat, lon=lon,
                        source=used, meta=json.dumps(meta))
    print(f"{spec.name}: {nx} x {ny} cells of {spec.dx:.0f} m, z {z.min():.0f} to {z.max():.0f} m")
    return meta


SPECS = {
    "shelf": GridSpec("shelf", DOMAIN, 2500.0, [
        str(RAW / "ETOPO_2022_v1_15s_N30W090_surface.tif"),
        str(RAW / "ETOPO_2022_v1_15s_N45W090_surface.tif"),
    ]),
    # half the spacing, for the convergence study (validate/convergence.md)
    "shelf_fine": GridSpec("shelf_fine", DOMAIN, 1250.0, [
        str(RAW / "ETOPO_2022_v1_15s_N30W090_surface.tif"),
        str(RAW / "ETOPO_2022_v1_15s_N45W090_surface.tif"),
    ]),
    "bay": GridSpec("bay", BAY, 150.0, [
        "netcdf:" + str(RAW / "tampa_bay_13_navd88_2014.nc") + ":Band1",
        str(RAW / "ETOPO_2022_v1_15s_N30W090_surface.tif"),
    ]),
}


if __name__ == "__main__":
    for name in sys.argv[1:] or ["shelf"]:
        build(SPECS[name])
