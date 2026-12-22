"""A street grid (L2): 5 m cells around one neighbourhood, nested in the bay grid.

Ground is NOAA NGS 2019 Tampa Bay topobathy lidar (1 m, bare earth, NAVD88; the source the
bay grid is built from), averaged onto 5 m cells. Buildings are OpenStreetMap footprints
(Overpass API; ODbL), raised as solid blocks: a cell whose centre falls inside a footprint
stands at its ground plus the building's height, so water flows down streets and around
houses rather than through them. Heights come from the `height` tag, else `building:levels`
x 3 m, else 4 m (a one-storey Florida house): estimated heights only matter to drawing, since
any block stands well above the water. Shore Acres' footprints come from one import whose
`height` tags are in feet without a unit (median 11.4, 5th-95th percentile 9.4-18.6, top 37:
one- to three-storey homes in feet; in metres they would be a town of four-storey houses), so
each place says which unit its tags use, and the result must look like houses (checked).

Lidar has no returns in deeper, turbid water; those cells take the bay grid's bed there
(bilinear between its 150 m cells, which merge lidar and soundings).

The window is whole bay cells (150 m), so its edges fall on the bay grid's cell edges.

    python data/street.py shore-acres    # writes data/out/grids/street_shore-acres.npz
                                         #   and data/out/street/shore-acres_buildings.json
                                         #   (footprints, and roads for drawing only)
"""
from __future__ import annotations

import json
import sys

import numpy as np
import rasterio
import requests
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.env import Env
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.warp import reproject

from terrain import OUT, RAW, UTM17

# cell size: 5 m; STREET_DX=10 makes the lighter grid phones run (named <place>-10m)
DX = float(__import__("os").environ.get("STREET_DX", 5.0))
SUFFIX = "" if DX == 5.0 else f"-{int(DX)}m"
BAY = {"x0": 301950.0, "y0": 3020250.0, "dx": 150.0}   # data/out/grids/bay.npz meta
S3 = "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem"
NGS2019 = f"/vsicurl/{S3}/NGS_TampaBay_Topobathy_DEM_2019_9278/NGS_TampaBay_Topobathy_DEM_2019_m9278_EPSG-6346.vrt"
GDAL_ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif,.vrt",
                GDAL_HTTP_MULTIPLEX="YES", GDAL_HTTP_MAX_RETRY="5", GDAL_HTTP_RETRY_DELAY="2")
OVERPASS = "https://overpass-api.de/api/interpreter"
LEVEL_M = 3.0
DEFAULT_HEIGHT_M = 4.0

# name: (centre lat, lon, width and height in bay cells, unit of its OSM height tags)
PLACES = {
    "shore-acres": (27.811, -82.6045, 14, 14, "ft"),   # St. Petersburg; Helene flooded it widely
}
UNIT_M = {"m": 1.0, "ft": 0.3048}


def window(place: str):
    lat, lon, cw, ch, _ = PLACES[place]
    x, y = Transformer.from_crs("EPSG:4326", UTM17, always_xy=True).transform(lon, lat)
    i0 = round((x - BAY["x0"]) / BAY["dx"] - cw / 2)
    j0 = round((y - BAY["y0"]) / BAY["dx"] - ch / 2)
    x0, y0 = BAY["x0"] + i0 * BAY["dx"], BAY["y0"] + j0 * BAY["dx"]
    nx, ny = round(cw * BAY["dx"] / DX), round(ch * BAY["dx"] / DX)
    return x0, y0, nx, ny, (i0, j0)


def ground(x0, y0, nx, ny):
    """5 m cell averages of the 1 m lidar, rows south to north."""
    transform = from_origin(x0, y0 + ny * DX, DX, DX)
    dst = np.full((ny, nx), np.nan)
    with Env(**GDAL_ENV), rasterio.open(NGS2019) as src:
        # read the lidar window (with a margin) at full resolution, then average onto the grid
        to_src = Transformer.from_crs(UTM17, src.crs, always_xy=True)
        xs, ys = to_src.transform([x0 - 20, x0 + nx * DX + 20], [y0 - 20, y0 + ny * DX + 20])
        win = rasterio.windows.from_bounds(min(xs), min(ys), max(xs), max(ys), src.transform)
        data = src.read(1, window=win, masked=True).filled(np.nan).astype(np.float64)
        reproject(data, dst, src_transform=src.window_transform(win), src_crs=src.crs, src_nodata=np.nan,
                  dst_transform=transform, dst_crs=UTM17, dst_nodata=np.nan, resampling=Resampling.average)
    return dst[::-1]


def buildings(place, x0, y0, nx, ny):
    """OSM footprints in the window as (ring in local metres, height m, height estimated?)."""
    cache = RAW / f"osm_buildings_{place}.json"
    to_ll = Transformer.from_crs(UTM17, "EPSG:4326", always_xy=True)
    lon0, lat0 = to_ll.transform(x0, y0)
    lon1, lat1 = to_ll.transform(x0 + nx * DX, y0 + ny * DX)
    if not cache.exists():
        q = f'[out:json][timeout:120];(way["building"]({lat0},{lon0},{lat1},{lon1}););out geom tags;'
        r = requests.post(OVERPASS, data={"data": q}, timeout=180, headers={"User-Agent": "highwater (research)"})
        r.raise_for_status()
        cache.write_text(r.text)
    els = json.loads(cache.read_text())["elements"]
    to_utm = Transformer.from_crs("EPSG:4326", UTM17, always_xy=True)
    out = []
    for e in els:
        g = e.get("geometry")
        if not g or len(g) < 4:
            continue
        xs, ys = to_utm.transform([p["lon"] for p in g], [p["lat"] for p in g])
        ring = [(float(a - x0), float(b - y0)) for a, b in zip(xs, ys, strict=True)]
        tags = e.get("tags", {})
        h, est = None, True
        unit = UNIT_M[PLACES[place][4]]
        try:
            if "height" in tags:
                h, est = float(str(tags["height"]).split()[0]) * unit, False
            elif "building:levels" in tags:
                h = float(tags["building:levels"]) * LEVEL_M
        except ValueError:
            h = None
        out.append((ring, h if h and 1.0 < h < 200.0 else DEFAULT_HEIGHT_M, est))
    med = float(np.median([h for _, h, _ in out])) if out else DEFAULT_HEIGHT_M
    if not 2.5 <= med <= 8.0:
        raise ValueError(f"{place}: median building height {med:.1f} m does not look like houses; check the tags' unit")
    return out


# drawn width of each kind of road (m); roads are for drawing only (asphalt and street lamps)
ROAD_WIDTH = {"motorway": 14, "trunk": 13, "primary": 12, "secondary": 10, "tertiary": 9, "residential": 7,
              "unclassified": 7, "living_street": 6, "service": 4}


def roads(place, x0, y0, nx, ny):
    cache = RAW / f"osm_roads_{place}.json"
    to_ll = Transformer.from_crs(UTM17, "EPSG:4326", always_xy=True)
    lon0, lat0 = to_ll.transform(x0, y0)
    lon1, lat1 = to_ll.transform(x0 + nx * DX, y0 + ny * DX)
    if not cache.exists():
        kinds = "|".join(ROAD_WIDTH)
        q = f'[out:json][timeout:120];(way["highway"~"^({kinds})$"]({lat0},{lon0},{lat1},{lon1}););out geom tags;'
        r = requests.post(OVERPASS, data={"data": q}, timeout=180, headers={"User-Agent": "highwater (research)"})
        r.raise_for_status()
        cache.write_text(r.text)
    to_utm = Transformer.from_crs("EPSG:4326", UTM17, always_xy=True)
    out = []
    for e in json.loads(cache.read_text())["elements"]:
        g = e.get("geometry")
        if not g or len(g) < 2:
            continue
        xs, ys = to_utm.transform([p["lon"] for p in g], [p["lat"] for p in g])
        out.append({"line": [[round(a - x0, 2), round(b - y0, 2)] for a, b in zip(xs, ys, strict=True)],
                    "w": ROAD_WIDTH.get(e.get("tags", {}).get("highway"), 6), "name": e.get("tags", {}).get("name", "")})
    return out


def main(place: str) -> None:
    x0, y0, nx, ny, parent_cell = window(place)
    z_ground = ground(x0, y0, nx, ny)
    holes = int(np.isnan(z_ground).sum())
    if holes:
        from scipy.interpolate import RegularGridInterpolator
        bay = np.load(OUT / "bay.npz")
        bm = json.loads(str(bay["meta"]))
        if (bm["x0"], bm["y0"], bm["dx"]) != (BAY["x0"], BAY["y0"], BAY["dx"]):
            raise ValueError("bay grid geometry changed: update BAY")
        cxs = bm["x0"] + (np.arange(bm["nx"]) + 0.5) * bm["dx"]
        cys = bm["y0"] + (np.arange(bm["ny"]) + 0.5) * bm["dx"]
        f = RegularGridInterpolator((cys, cxs), bay["z"].astype(np.float64))
        jj, ii = np.nonzero(np.isnan(z_ground))
        z_ground[jj, ii] = f(np.column_stack([y0 + (jj + 0.5) * DX, x0 + (ii + 0.5) * DX]))
    blds = buildings(place, x0, y0, nx, ny)
    # rasterize: rows south to north, so flip a north-up raster
    shapes = [({"type": "Polygon", "coordinates": [[(x0 + a, y0 + b) for a, b in ring]]}, k + 1)
              for k, (ring, _, _) in enumerate(blds)]
    ids = rasterize(shapes, out_shape=(ny, nx), transform=from_origin(x0, y0 + ny * DX, DX, DX), fill=0, dtype="int32")[::-1]
    heights = np.array([0.0] + [h for _, h, _ in blds])
    block = ids > 0
    z = np.where(block, z_ground + np.maximum(heights[ids], 3.0), z_ground)
    X, Y = np.meshgrid(x0 + (np.arange(nx) + 0.5) * DX, y0 + (np.arange(ny) + 0.5) * DX)
    lon, lat = Transformer.from_crs(UTM17, "EPSG:4326", always_xy=True).transform(X, Y)
    meta = {"name": f"street_{place}{SUFFIX}", "crs": "EPSG:26917", "datum": "NAVD88", "x0": x0, "y0": y0,
            "dx": DX, "nx": nx, "ny": ny,
            "parent": "bay", "parent_cell": parent_cell, "lidar_gaps_filled": holes, "buildings": len(blds),
            "heights_estimated": int(sum(e for _, _, e in blds)),
            "sources": ["NOAA NGS 2019 Tampa Bay topobathy lidar (1 m)", "OpenStreetMap buildings (ODbL)"]}
    OUT.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(OUT / f"street_{place}{SUFFIX}.npz", z=z.astype(np.float32), ground=z_ground.astype(np.float32),
                        building=ids.astype(np.int32), lat=lat.astype(np.float32), lon=lon.astype(np.float32), meta=json.dumps(meta))
    (OUT.parent / "street").mkdir(parents=True, exist_ok=True)   # footprints and roads, the same at any cell size
    (OUT.parent / "street" / f"{place}_buildings.json").write_text(json.dumps({
        "place": place, "origin": [x0, y0], "attribution": "© OpenStreetMap contributors (ODbL)",
        "buildings": [{"ring": [[round(a, 2), round(b, 2)] for a, b in ring], "h": round(h, 1), "est": est} for ring, h, est in blds],
        "roads": roads(place, x0, y0, nx, ny)}))
    land = z_ground > 0
    print(f"{place}: {nx} x {ny} cells at {DX} m from ({x0}, {y0}); bay cells from {parent_cell}; "
          f"{len(blds)} buildings ({meta['heights_estimated']} heights estimated) on {block.mean():.1%} of cells; "
          f"ground {np.nanmin(z_ground):.2f}..{np.nanmax(z_ground):.2f} m, land {land.mean():.0%}, "
          f"land below 1.8 m: {((z_ground > 0) & (z_ground < 1.8)).mean():.0%}; lidar gaps filled: {holes}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "shore-acres")
