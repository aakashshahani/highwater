# highwater

**Live: https://highwater-brown.vercel.app** · [the story](https://highwater-brown.vercel.app/?story) · [what if](https://highwater-brown.vercel.app/?whatif=milton-2024&north=50) · [how well it works](https://highwater-brown.vercel.app/proof.html) (WebGPU: Chrome, Edge, or Safari 26 and later)

A hurricane storm-surge model that runs in the browser, on the visitor's own GPU (WebGPU).
A hurricane's wind and low pressure push the Gulf of Mexico into Tampa Bay, computed live on
two nested grids: the eastern Gulf at 2.5 km and Tampa Bay at 150 m. It is checked against
NOAA tide gauges in nine storms, and the site replays exactly the model that was checked.

## How well it works

Tuned on one storm (one number, the ceiling on the sea surface's drag), then run once on
three others. Surge is the measured level minus NOAA's predicted tide. Errors are in metres,
each next to the error of predicting no surge at all:

| Storm | Set | Peak: model / no surge | Lowest level: model / no surge | Whole record (RMSE): model / no surge |
|---|---|---|---|---|
| Helene 2024 | tuned on | 0.03 / 1.81 | 0.04 / 0.08 | 0.13 / 0.46 |
| Idalia 2023 | held out | 0.09 / 1.21 | 0.12 / 0.15 | 0.10 / 0.30 |
| Ian 2022 | held out | 0.03 / 0.04 | 0.47 / 1.85 | 0.23 / 0.57 |
| Milton 2024 | held out | 0.22 / 0.22 | 0.41 / 0.76 | 0.18 / 0.21 |

Peaks and lowest levels are mean absolute errors at four Tampa Bay gauges; the RMSE is over all
10 or 11 Gulf gauges scored. A fifth Tampa Bay gauge, East Bay, is left out because its value still
changes with the grid size. With it, the lowest-level errors are larger (0.53 for Milton, 0.79 for
Ian).

Over the whole record the model beats "no surge" in all four storms, though only narrowly in
Milton. Its held-out skill at peaks rests on Idalia: Ian and Milton pushed water out of the bay,
so there was almost no peak to predict there and a small error proves nothing.

The weak point is how far the bay drains when the wind blows the water out (Ian, Milton).
That error is in the storm's wind, not the solver: the wind built from the Hurricane
Center's track runs 11-40% below buoy measurements near the bay in those storms, and driven
by NOAA's analysed HRRR winds instead, the same model's lowest-level errors fall to 0.35 m
(Ian) and 0.11 m (Milton). Full tables: `validate/out/summary.md`, `summary_hrrr.md`.

### The final test: five more storms, each run once

Five storms were set aside before any further work on the physics. Their windows, scoring and
what would be reported were committed before any of their data was downloaded
([the rules](validate/LOCKED_TEST_SET.md)), and nothing was changed after seeing the results:

| Storm | Peak: model / no surge | Lowest level: model / no surge | Whole record (RMSE): model / no surge |
|---|---|---|---|
| Hermine 2016 | 0.16 / 0.79 | 0.07 / 0.10 | 0.15 / 0.24 |
| Irma 2017 | 0.13 / 0.59 | 0.08 / 1.39 | 0.17 / 0.47 |
| Michael 2018 | 0.14 / 0.54 | 0.06 / 0.10 | 0.14 / 0.30 |
| Eta 2020 | 0.20 / 0.76 | 0.10 / 0.14 | 0.14 / 0.22 |
| Debby 2024 | 0.11 / 0.99 | 0.06 / 0.10 | 0.14 / 0.30 |

The model beats "no surge" on all three measures in all five. In Irma, which emptied Tampa Bay,
the lowest levels are off by 0.08 m, so the error in Ian and Milton is not in every storm that
drains the bay. The largest misses are outside Tampa Bay: in Irma, Cedar Key fell to -2.78 m and
the model to -1.78 m, and Key West peaked at 0.95 m against 0.30 m; in Michael, Apalachicola
peaked at 2.16 m against 1.66 m. In Hermine, Eta and Debby the model's Tampa Bay peaks are
mostly too high, by up to 0.25 m. HRRR's winds do as well or better over the whole record but worse on
the bay's peaks in Irma (0.41 m) and Debby (0.15 m); Hermine has no HRRR run because NOAA's archive lacks 21 of its hours. Every gauge:
`validate/out/summary_final.md`, `summary_final_hrrr.md`.

## What it is made of

- **Solver** (`engine/src/swe.wgsl`): 2D shallow-water equations, finite volume, HLLC
  fluxes with hydrostatic reconstruction (Audusse et al. 2004), MUSCL-minmod, SSP-RK2,
  semi-implicit Manning friction, wetting and drying. A lake at rest stays exactly still in
  float32. Each RK stage is one tiled kernel (cells loaded to workgroup memory once).
- **Storm** (`engine/src/storm.wgsl`): Holland (1980) pressure; wind through the Hurricane
  Center's 64/50/34-knot radii in each quadrant; forward-motion asymmetry; capped drag.
  Or NOAA HRRR analysed wind and pressure (`engine/src/gridded.wgsl`).
- **Nesting** (`engine/src/nest.wgsl`): the bay grid takes two ghost layers of water level
  and current from the Gulf grid. Samples are stamped with the Gulf grid's own GPU clock,
  and the bay cannot step past them, so a live view gives the same answer as a lockstep run.
- **Terrain** (`data/`): NOAA NGS 2019 and USF 2022 lidar, USGS soundings, 3DEP and ETOPO
  2022, in NAVD88, with a checker that proves each of its checks fires (`data/checks.py`).
- **Reference** (`ref/`): a float64 Python solver with exact solutions (dam breaks,
  Thacker's bowl, wind setup, inverse barometer); the GPU matches it on every case.
- **Site** (`web/`): the map drawn straight from the simulation's buffers, wind streaks
  advected on the GPU, NASA Black Marble city lights that go dark where the model floods, a
  scrolling story (`?story`) and a proof page (`proof.html`).
- **Pin** (`web/src/pin`): click the map, or type a latitude and longitude, to follow the water
  in one 150 m cell: depth now, a chart, the deepest so far and when. The peak is the model's own
  record since the storm began, so a pin placed late still shows it. A link reopens the pin, and
  in a what-if the card also gives the real track's peak there. Run to the end of Helene, the
  peaks it reads match the validated run in all 15,954 flooded land cells.

## How it is checked

- 38 GPU tests in headless Chrome (`engine/test`), run locally because they need a GPU; 61 Python
  tests (`ref`, `data`, `validate`), of which CI runs 46 (the other 15 need the storm and gauge
  downloads or a stored run); and 12 web unit tests (`web/test`), which CI runs.
- Every validated run is stamped with its commit, settings and input hashes; the summary
  refuses unstamped, uncommitted or mixed runs, and rebuilding it from the committed runs and
  gauge records (`validate/gauges`) must give the same report (`validate/tests`).
- Convergence: refining the forcing interval, time step or Gulf grid moves no Tampa Bay gauge
  by more than about 2 cm, and the 100 m bay grid moves four of five by at most 2 cm; the
  fifth (East Bay) is marked unresolved and left out of averages (`validate/out/convergence.md`,
  run on the same commit as the results; the report refuses mixed code).
- The site is the model: a storm replayed in the real site gives the checked run's highest
  water in all 294,336 bay cells, difference 0 (`web/scripts/parity.mjs`).
- Every runtime step counts impossible states on the GPU (non-finite values, water below
  the bed, runaway currents) and stops the run, naming the cell.
- `docs/AUDIT.md` lists every check, ticked only with evidence, and what is still open.

## Running it

```
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt
python -m pytest                       # reference solver, data checks, scoring
cd engine && npm install && npm test   # GPU tests (Chrome with WebGPU, NVIDIA)
cd web && npm install && node scripts/prepare.mjs && npm run dev
```

The data pipeline (`data/*.py`) downloads public data on first run; see each script's header.

## What it does not model

Tides (it is scored against surge), waves, rain and river flow, slower wind over land in the
track-built storm. High-water marks on land are not scored yet: the USGS service holding them
refused access when checked.

## Data

NOAA National Hurricane Center best tracks; NOAA CO-OPS tide gauges; NOAA HRRR analyses;
NOAA NGS 2019 Tampa Bay topobathy lidar; USF 2022 bathymetric lidar; USGS Data Series 1031
soundings; USGS 3DEP; NOAA ETOPO 2022; NDBC buoys; NASA Black Marble 2016 night lights.

The code is under the MIT licence. The data belongs to the agencies above.

Not a forecast. For hurricane decisions, follow the National Hurricane Center and your
county's evacuation orders.
