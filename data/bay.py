"""The Tampa Bay grid (L1): 150 m cells, metres above NAVD88, merged from the best
free source at each cell, in this order:

  1. lidar: NOAA NGS 2019 Tampa Bay topobathy (1 m) and USF 2022 lower-bay
     bathymetric lidar (2 m); turbid deep water has no returns, so both have holes
  2. USGS single-beam soundings 2001-2004 (DS1031, NAVD88 G03): tracks 500 m apart,
     binned per cell, then interpolated between tracks inside the surveyed water
  3. USGS 3DEP land elevation (ImageServer), for cells that are clearly land
  4. ETOPO 2022 15" for the open Gulf beyond the bay surveys

NOAA's Tampa Bay 1/3 arc-second DEM would replace 1-3, but NCEI's THREDDS service
is offline during its cloud migration (Dec 2026); swap it in when it returns.

    python data/bay.py     # writes data/out/grids/bay.npz (with a per-cell source code)
"""
from __future__ import annotations

import io
import json
from pathlib import Path

import numpy as np
import rasterio
import requests
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.env import Env
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds, from_origin
from rasterio.warp import reproject
from scipy.interpolate import griddata
from scipy.spatial import Delaunay

from domain import BAY
from terrain import OUT, RAW, UTM17, GridSpec, geometry

DX = float(__import__("os").environ.get("BAY_DX", 150.0))
NAME = "bay" if DX == 150.0 else f"bay{int(DX)}"
S3 = "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem"
NGS2019 = f"/vsicurl/{S3}/NGS_TampaBay_Topobathy_DEM_2019_9278/NGS_TampaBay_Topobathy_DEM_2019_m9278_EPSG-6346.vrt"
USF2022 = f"/vsicurl/{S3}/USF_Tampa_Bay_Bathy_2022_9856/DTM_Tampa_USF_topo_seabe_final.tif"
SOUNDINGS = RAW / "DS1031-TampaBay_WGS84_NAVD88-G03_SB.xyz.txt"
ETOPO = RAW / "ETOPO_2022_v1_15s_N30W090_surface.tif"
THREEDEP = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"

SOURCES = ["lidar NGS 2019", "lidar USF 2022", "USGS soundings (binned)", "USGS soundings (interpolated)",
           "3DEP land", "ETOPO 2022"]
# USF 2022 heights are ellipsoidal (its metadata: "Depths and elevations are Elipsoidal")
# although its VRT is labelled NAVD88. Against the NAVD88 soundings where both exist
# (1,284 cells) it sits 24.61 m lower (interquartile range 24.13-24.90 m); that offset,
# the local geoid separation, is added back. NGS 2019 agrees with the soundings to
# 0.33 m (median, lidar deeper), so it is used as is.
USF_TO_NAVD88 = 24.61
GDAL_ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif,.vrt",
                GDAL_HTTP_MULTIPLEX="YES", GDAL_HTTP_MAX_RETRY="5", GDAL_HTTP_RETRY_DELAY="2")


def warp_to_grid(src_path, transform, shape, coarse_factor=1, cache=None):
    """Cell-average a raster onto the grid. coarse_factor > 1 reads a decimated copy
    first (averaged), which keeps remote reads of metre-scale lidar affordable."""
    if cache and Path(cache).exists():
        return np.load(cache)
    with Env(**GDAL_ENV), rasterio.open(src_path) as src:
        if coarse_factor > 1:
            h, w = int(src.height / coarse_factor), int(src.width / coarse_factor)
            data = src.read(1, out_shape=(h, w), resampling=Resampling.average, masked=True).filled(np.nan)
            src_transform = from_bounds(*src.bounds, w, h)
        else:
            data = src.read(1, masked=True).filled(np.nan)
            src_transform = src.transform
        crs = src.crs
    dst = np.full(shape, np.nan)
    reproject(data.astype(np.float64), dst, src_transform=src_transform, src_crs=crs, src_nodata=np.nan,
              dst_transform=transform, dst_crs=UTM17, dst_nodata=np.nan, resampling=Resampling.average)
    if cache:
        np.save(cache, dst)
    return dst


def three_dep(x0, y0, nx, ny):
    params = {"bbox": f"{x0},{y0},{x0 + nx * DX},{y0 + ny * DX}", "bboxSR": 26917, "imageSR": 26917,
              "size": f"{nx},{ny}", "format": "tiff", "pixelType": "F32", "noDataInterpretation": "esriNoDataMatchAny",
              "interpolation": "RSP_BilinearInterpolation", "f": "image"}
    r = requests.get(THREEDEP, params=params, timeout=300)
    r.raise_for_status()
    with MemoryFile(io.BytesIO(r.content).read()) as mf, mf.open() as ds:
        a = ds.read(1).astype(np.float64)
        if ds.nodata is not None:
            a[a == ds.nodata] = np.nan
    a[a < -100] = np.nan
    return a  # rows north to south, like the other rasters here


def soundings(transform, shape):
    xyz = np.loadtxt(SOUNDINGS, delimiter=",", skiprows=1, usecols=(1, 2, 4))
    x, y = Transformer.from_crs("EPSG:4326", UTM17, always_xy=True).transform(xyz[:, 0], xyz[:, 1])
    col = np.floor((x - transform.c) / DX).astype(int)
    row = np.floor((transform.f - y) / DX).astype(int)
    ok = (col >= 0) & (col < shape[1]) & (row >= 0) & (row < shape[0])
    s = np.zeros(shape)
    n = np.zeros(shape)
    np.add.at(s, (row[ok], col[ok]), xyz[ok, 2])
    np.add.at(n, (row[ok], col[ok]), 1)
    binned = np.where(n > 0, s / np.maximum(n, 1), np.nan)
    return binned, (x[ok], y[ok])


def main():
    spec = GridSpec(NAME, BAY, DX, [])
    x0, y0, nx, ny = geometry(spec)
    shape = (ny, nx)
    transform = from_origin(x0, y0 + ny * DX, DX, DX)
    cache = RAW / "cache"
    cache.mkdir(exist_ok=True)
    print(f"{NAME} grid {nx} x {ny} cells of {DX:.0f} m")

    layers = {}
    layers["ngs"] = warp_to_grid(NGS2019, transform, shape, coarse_factor=40, cache=cache / f"{NAME}_ngs2019.npy")
    layers["usf"] = warp_to_grid(USF2022, transform, shape, coarse_factor=20, cache=cache / f"{NAME}_usf2022.npy") + USF_TO_NAVD88
    binned, _ = soundings(transform, shape)
    land = three_dep(x0, y0, nx, ny)
    etopo = warp_to_grid(str(ETOPO), transform, shape)

    z = np.full(shape, np.nan)
    src = np.full(shape, -1, dtype=np.int8)

    def take(values, code, where=None):
        m = np.isnan(z) & ~np.isnan(values)
        if where is not None:
            m &= where
        z[m] = values[m]
        src[m] = code

    take(layers["ngs"], 0)
    take(layers["usf"], 1)
    take(binned, 2)
    # between sounding tracks: interpolate inside the surveyed water only (triangles no
    # longer than ~1.5 km, so it never bridges across land)
    have = ~np.isnan(z) & (z < 0.5)
    rows, cols = np.nonzero(have)
    pts = np.column_stack([cols, rows]).astype(float)
    tri = Delaunay(pts)
    edge = np.max([np.linalg.norm(pts[tri.simplices[:, i]] - pts[tri.simplices[:, (i + 1) % 3]], axis=1)
                   for i in range(3)], axis=0)
    good = edge * DX < 1500.0
    gr, gc = np.mgrid[0:ny, 0:nx]
    target = np.isnan(z)
    simplex = tri.find_simplex(np.column_stack([gc[target], gr[target]]).astype(float))
    inside = np.zeros(shape, bool)
    inside[target] = (simplex >= 0) & good[np.maximum(simplex, 0)]
    interp = np.full(shape, np.nan)
    interp[inside] = griddata(pts, z[have], (gc[inside], gr[inside]), method="linear")
    clearly_land = land > 0.5
    take(interp, 3, where=~clearly_land)
    take(land, 4, where=clearly_land)
    take(etopo, 5)
    take(land, 4)  # anything left (hydro-flattened water on land, ponds)
    if np.isnan(z).any():
        raise RuntimeError(f"{np.isnan(z).sum()} cells without elevation")

    z, src = z[::-1], src[::-1]  # row 0 = south
    xc = x0 + (np.arange(nx) + 0.5) * DX
    yc = y0 + (np.arange(ny) + 0.5) * DX
    X, Y = np.meshgrid(xc, yc)
    lon, lat = Transformer.from_crs(UTM17, "EPSG:4326", always_xy=True).transform(X, Y)
    meta = {"name": NAME, "crs": "EPSG:26917", "datum": "NAVD88", "x0": x0, "y0": y0, "dx": DX,
            "nx": nx, "ny": ny, "sources": SOURCES}
    OUT.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(OUT / f"{NAME}.npz", z=z.astype(np.float32), lat=lat, lon=lon, source=src, meta=json.dumps(meta))
    for k, name in enumerate(SOURCES):
        print(f"  {name}: {(src == k).sum()} cells")
    print(f"z {z.min():.1f} to {z.max():.1f} m; water (z < 0): {(z < 0).mean():.0%}")


if __name__ == "__main__":
    main()
