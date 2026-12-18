# highwater: plan

A hurricane storm-surge model that runs in the browser, phone first. You pick a real
storm (or drag your own across the Gulf), the storm's wind and pressure push the sea
across the shelf and into Tampa Bay, and the water floods the streets around an address
you type, in 3D. Every number it shows is checked against tide gauges and USGS
high-water marks from four real hurricanes.

Not a forecast. For hurricane decisions, follow the National Hurricane Center and your
county's evacuation orders. That line is on every screen.

---

## 1. What already exists, and what is different here

| Project | What it does | What it does not do |
|---|---|---|
| Deluge (SteelHacks, Oct 2026) | WebGPU local-inertial flood solver on USGS terrain, any US address, many hazards, 1043 tests. Surge = still water at one gauge's statistical level. HWM check on one event (Ian, Fort Myers, 25 marks) with the boundary set to the gauged peak | No wind, no pressure, no surge dynamics: the answer is given at the boundary. Not built for phones. One validation event |
| SLOSH (NOAA), ADCIRC (academic/operational) | Physics surge models used for real forecasts | Not interactive, not in a browser, need experts and clusters or desktops |
| FloodGame, Mago Fluid, Reading neighbourhood sim | Browser flood demos | Rain/river or scripted scenarios, no validated surge physics |
| "Storm surge simulator" sites (getsupers etc.) | Formula calculators | No physics |

What highwater does that none of them do together:

1. **The storm makes the surge.** Wind stress and air pressure from the hurricane's
   actual track (NHC best track: position, central pressure, max wind, radius of max
   wind) drive the 2D shallow-water equations over the real seafloor. Nobody tells the
   model how high the water got; it has to work it out. Gauges are only used to score it.
2. **You can change the storm.** Drag the track, move landfall by hours against the tide,
   change size, strength, speed. Milton 30 miles north (the direct hit on Tampa that was
   feared) is one drag away. The answer comes from physics in seconds.
3. **Nested grids from Gulf to doorstep:** kilometre cells on the shelf, ~150 m in the
   bay, ~5 m on your street, all on the GPU in the browser, one-way nested.
4. **Validation the way ScholarLens does it:** tune global parameters on one storm
   (Helene), freeze them, score three held-out storms once (Milton, Ian, Idalia).
   Gauge time series (peak, timing, RMSE, skill) and hundreds of high-water marks,
   against a still-water baseline (the Deluge method). Milton's Tampa Bay blowout,
   where the bay drained, is a test a still-water model cannot pass at all.
5. **Phone first**, and designed to be beautiful: one continuous camera from the storm
   over the Gulf down to water at your front door.

Honest limits: parametric wind fields are the main error source (SLOSH has the same
limit); no waves, no rain, no rivers in v1; tide added by superposition at first.

---

## 2. The experience

1. **Open:** the Gulf at night. A hurricane spirals in (wind as moving streaks), the sea
   under it bulges. Four storms to pick: Helene 2024, Milton 2024, Ian 2022, Idalia 2023,
   or "make your own".
2. **Play:** time runs. The camera follows the surge into Tampa Bay. A gauge chart at the
   bottom shows model vs measured at the nearest tide gauge, filling in as time runs.
3. **Your street:** type an address. The camera dives to 3D terrain and buildings; water
   rises street by street. Readout: depth at the address, when it arrived, when it peaked,
   the nearest USGS high-water mark and how close the model got.
4. **What if:** grab the eye and drag the track; sliders for strength, size, speed, and
   landfall time vs tide. Re-run in seconds. Side by side: real storm vs yours.
5. **Proof:** every gauge plot, every high-water mark on a map with its error, the
   still-water baseline next to the physics, the in-sample vs held-out split, every
   ablation. Method and limits in plain words.
6. **Share:** a link encodes storm + edits + address + time.

---

## 3. Physics

**Equations.** 2D nonlinear shallow-water equations, conservative form, on a local
projected plane (UTM 17N), with sources: bed slope, bottom friction (Manning,
semi-implicit), wind stress, atmospheric pressure gradient, Coriolis (f varying with
latitude).

**Scheme.** Godunov-type finite volume: HLLC fluxes, hydrostatic reconstruction
(Audusse et al. 2004) for well-balancing and positivity, MUSCL with a slope limiter for
second order, SSP-RK2 in time, CFL-limited global dt per grid level, wet/dry threshold.
Same scheme on every grid level.

**Storm forcing.** Holland (1980) pressure and gradient-wind profile, B from max wind and
pressure deficit; radius of max wind from the best track; asymmetry from forward motion;
inflow angle; gradient-to-10 m reduction and averaging-period factors; drag coefficient
(Garratt 1977 capped at high wind, following Powell 2003). Track interpolated in time
(cubic for position, linear for intensity). Computed on the GPU every step.

**Tide.** v1: modeled surge + NOAA harmonic tide prediction, interpolated between gauges
(linear superposition, interaction ignored, stated). v2: tide forced at the bay's open
boundary so it propagates physically.

**Grids (targets).**

| Level | Area | Cell | Cells | Role |
|---|---|---|---|---|
| L0 shelf | ~24.5-30.5 N, 87-80.5 W | 2-3 km | ~130k | storm builds the surge on the West Florida Shelf |
| L1 bay | Tampa Bay + Pinellas/Manatee coast | ~150 m | ~280k | surge enters and amplifies up-bay |
| L2 street | 3 x 3 km around the address | 5 m (10 m on phones) | ~360k | flooding over land, buildings as blocks |

One-way nesting: each parent writes water level and velocity at the child's boundary,
interpolated in space and time.

---

## 4. Data (all free; checked Dec 17 2026)

| Need | Source | Status |
|---|---|---|
| Storm tracks | NHC ATCF best track archive (`ftp.nhc.noaa.gov/atcf/archive/YYYY/bal..dat.gz`): position, pressure, max wind, RMW, wind radii | works |
| Gauge water levels + tide predictions | NOAA CO-OPS API, datum NAVD88 | works, CORS open |
| High-water marks | USGS STN Services | endpoint to confirm |
| Topobathy near shore | NOAA CUDEM 1/9 arc-second (land + seafloor, NAVD88) | index reachable |
| Land elevation | USGS 3DEP ImageServer exportImage | works, CORS open |
| Shelf bathymetry | NOAA Coastal Relief Model vol 3 / GEBCO fallback | CRM server 503 today, retry |
| Buildings | OpenStreetMap via Overpass (POST) | to confirm |
| Roughness | NLCD 2021 land cover (MRLC) to Manning n | to confirm |
| Imagery | USGS National Map imagery tiles | works, CORS open |
| Geocoding | US Census geocoder (no CORS: bake or proxy) / Photon | decide |

Vertical datum: NAVD88 metres everywhere; gauge MSL/NAVD offsets from CO-OPS datums.

---

## 5. Architecture

```
highwater/
  ref/        Python float64 reference solver (numpy) + analytic tests
  engine/     TypeScript + WGSL engine: grids, kernels, forcing, nesting, max/arrival
              tracking; runs in the browser and in Node (Dawn via the `webgpu` package)
  data/       pipeline: download, reproject, merge topobathy, rasterize buildings and
              roughness, quantize to tiles + manifest
  validate/   runs the shipping engine on every storm, scores gauges and HWMs, writes
              results JSON for the proof page; ablations; grid convergence
  web/        Vite + TS app: WebGPU renderer, UI, workers
  docs/       PLAN, ARCHITECTURE, CASE_STUDY, proof write-up
```

Rules: validation runs the same engine that ships. GPU engine must match the reference
solver on every analytic case. Results that change a public number are committed with
the script that made them.

---

## 6. Tests

Analytic and conservation cases, run on the reference and the GPU engine:
lake at rest over rough bed (velocity stays ~0), wet-bed dam break (Stoker), dry-bed
dam break (Ritter), Thacker's oscillating paraboloid (moving shoreline), steady wind
setup in a closed basin (surface slope = wind stress / (rho g h)), inertial oscillation
under Coriolis, mass conservation in closed domains, positivity, Manning normal depth on
a slope, Holland profile (max at RMW, pressure deficit, symmetry). Second-order
convergence on a smooth case. GPU vs reference agreement within a stated tolerance.

---

## 7. Validation protocol

- Events: Helene 2024 (tuning), Milton 2024, Ian 2022, Idalia 2023 (held out, scored once).
- Tuned globally on Helene only: drag cap, wind reduction factor, bay Manning n. Frozen
  before the held-out runs. In-sample and held-out reported apart.
- Gauges: peak error, peak timing error, time-series RMSE, Willmott skill.
- High-water marks: bias, RMSE, share within 0.3 m and 0.5 m; filtered by STN quality;
  wave-exposed marks flagged.
- Baseline: still water at the nearest gauge's peak (the method other browser tools use).
- Ablations: no wind, no pressure, no Coriolis, first vs second order, resolutions,
  buildings on/off. Grid convergence on L2.
- Failures are published with the successes.

---

## 8. Rendering and art direction

- Look: cartographic night. Deep navy ground, hillshaded terrain in muted tones, soft
  lit building extrusions, water luminous from shallow cyan to deep blue with depth
  absorption, fresnel, foam where it runs fast. Wind as advected streaks (GPU
  particles). Optional daylight imagery mode (USGS tiles).
- One continuous camera from Gulf to doorstep across nested levels.
- Render straight from the simulation buffers (no CPU readback).
- HDR, tonemapping, light bloom; budgets: 60 fps laptop, 30 fps phone.
- Type and UI: restrained, plain labels, numbers with units.

---

## 9. Performance targets

GTX 1650: Helene L0+L1 3-day replay under 30 s; L2 street run under 20 s.
iPhone 16 (Safari WebGPU): under 2 min at phone resolution. Memory under 500 MB on
phones. Measured and published per device.

---

## 10. Milestones (each ends with something that works)

| # | Milestone | Exit criterion |
|---|---|---|
| M0 | Scaffold + data reconnaissance | Helene inputs for Tampa Bay downloaded by scripts; data notes written |
| M1 | Reference solver + analytic tests | every analytic case passes in float64 |
| M2 | Storm forcing | Holland tests pass; Helene wind field plotted against best-track radii |
| M3 | WebGPU engine (browser + Node) | matches reference on every case; speed measured |
| M4 | Helene hindcast L0+L1 | gauge plots, first numbers vs observed |
| M5 | L2 street level + buildings | HWM scores vs still-water baseline on Helene |
| M6 | Held-out storms | Milton, Ian, Idalia scored once with frozen parameters |
| M7 | Renderer + art direction | Gulf to doorstep camera, water, wind streaks, buildings |
| M8 | Interaction | drag the storm, what-if, timeline, address, share links |
| M9 | Phones | adaptive resolution; real iPhone test (needs Aakash) |
| M10 | Write-up | README, CASE_STUDY, proof page, demo video, CI; deploy after Aakash says yes |

Stretch: replay NHC forecast advisories as ensembles against what happened; tide at the
open boundary; rainfall for Milton; more coastlines.

---

## 11. Risks

- Parametric wind error dominates surge error; report it, compare to published
  hindcast skill as context.
- Bathymetry gaps or datum mistakes; check every merge against gauges' still-water level.
- Phone GPU limits; adaptive resolution and precomputed L0/L1 for the four real storms.
- Third-party data servers going down; bake everything for the four storms.
- Scope: v1 stops at M10; stretch only after.
