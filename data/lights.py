"""City lights at night for each model grid, from NASA's Black Marble 2016 (VIIRS
day/night band composite, grayscale map, 15 arc-second tiles; public domain).

This is a picture, not a measurement: the map is a stretched, cloud-free composite
made for display (city centres saturate at 255), so it is used only to light the
land in the web view. Nothing in the model reads it.

    python data/lights.py            # all grids in out/grids
    python data/lights.py bay

Each cell gets the mean brightness (0..1) of the map over the cell's footprint: a
box average where a cell spans several map pixels (the 2.5 km shelf grid), bilinear
where it is smaller than one (the 150 m bay grid). The map is softened by a one-pixel
Gaussian first: it is VIIRS's ~750 m pixels resampled to 500 m, and sampled finer
than that its square blocks show.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw" / "lights"
GRIDS = ROOT / "out" / "grids"
LIGHTS = ROOT / "out" / "lights"

TILE = "BlackMarble_2016_B1_geo_gray.tif"   # tile B1 covers 90 W..0, 0..90 N
URL = ("https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/"
       "144000/144897/" + TILE)
M_PER_DEG = 111_320.0
BLUR_PX = 1.0


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    """Separable Gaussian blur; edges padded by repeating the border pixel."""
    r = int(np.ceil(3 * sigma))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    a = np.pad(a, r, mode="edge")
    a = np.apply_along_axis(lambda v: np.convolve(v, k, mode="valid"), 1, a)
    return np.apply_along_axis(lambda v: np.convolve(v, k, mode="valid"), 0, a)


def read_window(lat, lon, pad=0.1):
    """The map's pixels over the grid (with a margin), plus the window's geometry."""
    import rasterio
    from rasterio.windows import from_bounds

    path = RAW / TILE
    if not path.exists():
        sys.exit(f"missing {path}; download it from {URL}")
    with rasterio.open(path) as r:
        if r.crs.to_epsg() != 4326:
            raise ValueError(f"{TILE}: expected EPSG:4326, got {r.crs}")
        w = from_bounds(lon.min() - pad, lat.min() - pad, lon.max() + pad, lat.max() + pad, r.transform)
        w = w.round_offsets().round_lengths()
        a = r.read(1, window=w).astype(np.float64) / 255.0
        t = r.window_transform(w)
    # pixel (col, row) of a point: col = (lon - west) / dlon, row = (north - lat) / dlat
    return a, t.c, t.f, t.a, -t.e


def sample(a, west, north, dlon, dlat, lat, lon, dx_m):
    """Mean of the map over each cell's footprint (dx_m square, centred on lat/lon)."""
    ny, nx = a.shape
    # continuous pixel coordinates of the cell centres (pixel centres at k + 0.5)
    col = (lon - west) / dlon
    row = (north - lat) / dlat
    half_c = 0.5 * dx_m / (M_PER_DEG * np.cos(np.radians(lat))) / dlon
    half_r = 0.5 * dx_m / M_PER_DEG / dlat
    if np.all(half_c < 0.5) and np.all(half_r < 0.5):
        # cell smaller than a map pixel: bilinear between pixel centres
        c = np.clip(col - 0.5, 0, nx - 1.000001)
        r = np.clip(row - 0.5, 0, ny - 1.000001)
        c0, r0 = np.floor(c).astype(int), np.floor(r).astype(int)
        fc, fr = c - c0, r - r0
        return ((1 - fr) * ((1 - fc) * a[r0, c0] + fc * a[r0, c0 + 1])
                + fr * ((1 - fc) * a[r0 + 1, c0] + fc * a[r0 + 1, c0 + 1]))
    # box mean with a summed-area table; the box is snapped to whole pixels
    sat = np.zeros((ny + 1, nx + 1))
    sat[1:, 1:] = a.cumsum(0).cumsum(1)
    c0 = np.clip(np.round(col - half_c).astype(int), 0, nx - 1)
    c1 = np.clip(np.round(col + half_c).astype(int), c0 + 1, nx)
    r0 = np.clip(np.round(row - half_r).astype(int), 0, ny - 1)
    r1 = np.clip(np.round(row + half_r).astype(int), r0 + 1, ny)
    total = sat[r1, c1] - sat[r0, c1] - sat[r1, c0] + sat[r0, c0]
    # the table's differences leave round-off of ~1e-13 around 0 and 1
    return np.clip(total / ((r1 - r0) * (c1 - c0)), 0.0, 1.0)


def build(name: str) -> np.ndarray:
    g = np.load(GRIDS / f"{name}.npz")
    meta = json.loads(str(g["meta"]))
    lat, lon = g["lat"].astype(np.float64), g["lon"].astype(np.float64)
    a, west, north, dlon, dlat = read_window(lat, lon)
    light = sample(blur(a, BLUR_PX), west, north, dlon, dlat, lat, lon, meta["dx"]).astype(np.float32)
    LIGHTS.mkdir(parents=True, exist_ok=True)
    np.save(LIGHTS / f"{name}.npy", light)
    lit = (light > 0.25).mean()
    print(f"{name}: {meta['nx']}x{meta['ny']} lights, {100 * lit:.1f}% of cells lit, max {light.max():.2f}")
    return light


if __name__ == "__main__":
    for n in sys.argv[1:] or sorted(p.stem for p in GRIDS.glob("*.npz")):
        build(n)
