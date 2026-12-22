# Audit

Every part of highwater, the checks that show it is right, and their status. A box is
ticked only when a test or a measurement in this repository backs it; the evidence is
named. Open items are listed as open, never left out.

## Data

- [x] Best tracks parse into one record per time, radii per threshold and quadrant (`data/storms.py`; Helene peak 120 kt / 941 hPa matches NHC's report)
- [x] Gauge water levels and tide predictions in the same datum, NAVD88 (`data/gauges.py` requests `datum=NAVD` for both)
- [x] USF 2022 lidar converted from ellipsoid heights: measured offset 24.61 m against NAVD88 soundings, IQR 0.77 m (`data/bay.py`)
- [x] NGS 2019 lidar agrees with soundings to 0.33 m (median)
- [ ] Bay bathymetry against an independent source (charted depths, published mean depth)
- [ ] ETOPO (EGM2008) vs NAVD88 offset quantified at the gauges, not assumed
- [x] Pipeline assertions: time order, value ranges, gaps, stuck sensors, datum labels, grid shape and orientation, stale exports, wind tables (`data/checks.py`, each check tested to fire)
- [ ] Gauge stations: sensor outages in storms detected and excluded explicitly (Fort Myers in Ian)

## Solver

- [x] Exact solutions: wet and dry dam breaks, Thacker's bowl, wind setup, inertial oscillation, inverse barometer, friction decay (`ref/tests`)
- [x] Well balanced: a lake at rest stays still (float64 to 1e-12, float32 exactly)
- [x] Mass conserved: closed basins in tests, and the real shelf grid under Helene for 66 h with wetting and drying (1.8e-10 relative)
- [x] GPU matches the float64 reference on every test case, and on a full 66 h Helene run of the Gulf grid within 1.2 mm at all 22 gauges (same cells, same settings, current engine: `validate/hindcast_ref.py`, `validate/out/hindcast_ref_helene-2024.json`)
- [x] Convergence (`validate/convergence.md`): forcing every 60 s, CFL 0.30 and a 1.25 km Gulf grid change no Tampa Bay gauge by more than 2 cm in Helene or Ian; a 100 m bay grid changes four of five gauges by at most 2 cm. East Bay is not converged (0.40 m, 0.28 m) and is left out of averages under a fixed 5 cm rule
- [x] Ian's set-down shortfall is not resolution: St. Petersburg reads -1.49 m on every grid (measured -2.06 m)
- [x] Open boundaries: the held-level edge first used on the Gulf grid reflected 80% of an outgoing wave (measured); open-sea edges now radiate (characteristic boundary: outgoing invariant from inside, incoming from the outside sea at the inverse barometer), reflecting 0.00% in the reference and under 1% on the GPU, while still bringing a raised outside level in (`ref/tests/test_swe.py`, `engine/test/engine.test.ts`)
- [ ] Known limit documented: the cell against a wall keeps a small velocity under steady wind

## Storm

- [x] GPU forcing matches the reference within 0.1 Pa and 0.005% of peak stress
- [x] Wind profile through NHC's radii; always decays outward (tests)
- [x] Open-water wind checked against NDBC buoys and C-MAN stations (`validate/winds_buoys.py`): above 10 m/s the model is within about 15% (median ratio near 1.0; worst 0.60 at the C10 buoy in Milton, 1.33 at Venice in Milton). Harbour tide-station anemometers read 20-60% below the model (`validate/winds.py`), as expected for sheltered sensors: the storm's open-sea wind is not the main error
- [x] Drag law: the tuned cap (0.0020) sits at the peak of Zijlema et al. (2012)'s observed curve (2.03e-3); the published law, tried with a rule fixed beforehand, ran 4-5 cm low on Helene and was not adopted (`validate/drag_law.md`)
- [x] Parametric winds near Tampa Bay run high in Helene (+6-14% at buoys) and low in Ian (-11%) and Milton (-15 to -40%); with surge ~ wind squared, tuning on Helene left Ian/Milton set-down short
- [x] Replays of real storms also run on NOAA HRRR analysed winds (3 km, hourly; `data/hrrr.py`): consistently ~7% low at buoys in all four storms (0.7-3.0 m/s RMSE); rotation and geolocation checked against HRRR's own coordinates; GPU forcing matches the reference (`engine/test/gridded.test.ts`). Drag ceiling re-chosen on Helene only (0.0030). Tampa Bay lowest-level error: Milton 0.53 -> 0.11 m, Ian 0.46 -> 0.34 m; Helene peaks unchanged (`validate/out/summary_hrrr.md`)
- [ ] HRRR limits: its 3 km grid under-resolves the hurricane core near landfall (Cedar Key in Helene 2.13 vs 2.82 m); it stops near 24 N, so Milton's core is outside it before Oct 9 (edge values used there)
- [ ] **Open: Ian and Milton set-down about 30% too weak, on the Gulf side (Clearwater, Cedar Key) as well as in the bay.** Candidates: near-shore depth and resolution (convergence test), drag law, wind direction errors (station medians up to 20 deg)
- [ ] Over-land wind reduction (land cover), which professional models include
- [ ] Sensitivity: inflow angle, forward-motion share, boundary-layer factor

## Nesting

- [x] Still water stays still across a nested edge (child 3x finer) (`engine/test/nest.test.ts`)
- [x] A wave crossing into the child matches the parent: at equal resolution the difference falls 5.1% -> 1.3% -> 0.36% of the wave as edge sampling goes 30 -> 10 -> 5 s; a 3x finer child stays within 10% (the rest is the finer grid resolving more)
- [x] Found by that test: with one ghost layer the scheme fell to first order at the edge (15% error); nested edges now get two ghost layers of the parent's level and current
- [x] Found by a probe of the live web view: the site sampled the Gulf grid for the bay labelled with the time it *asked for*, but when playback outruns the GPU the grids lag the request (measured: bay 0.2-0.5 h behind the Gulf grid), so the bay's edge could come from the wrong time. The nest now stamps each sample with the parent's own GPU clock, the child cannot step past the newest sample nor the parent run more than one sample interval beyond it (limits set on the GPU), and a stage outside the two samples stops the run. A live view held back by step caps matches lockstep bit for bit (`engine/test/nest.test.ts`); the validated lockstep runs are unchanged (Helene gauges 1.2e-6 m, max-surface field 4e-6 m, same step counts)
- [ ] Volume budget across the nested edge
- [x] Found by seeded random live stepping (`LIVE=seed` hindcasts, as the web app steps): a step that ends at a time limit can land a rounding short of it (the clock's running compensation), leaving a tiny step to close the gap. The nest took its next sample once the child was within a tolerance, and a lockstep run ended within 1e-6 of its end, so whether that tiny step came first depended on where a batch of steps happened to end: on some frame patterns one bay step in 58,697 went missing and the highest water moved by up to 0.03 mm across the bay. A sample, and the end of a lockstep run, now wait for each grid's clock to read dt = 0. The committed runs never hit it (a lockstep rerun is identical in every cell); the seeds that differed now match exactly; a forced short landing checks both halves (`engine/test/skip.test.ts`)
- [x] A nested edge where the parent has no water is land: it now holds the child's water like a wall. Before, a pond against it drained out (97% in 20 min in the test; one 0.44 m pond on the bay grid's east edge in Milton). All eight hindcasts re-run (a5db67d): Tampa Bay gauges moved at most 1 cm, no summary average changed (`engine/test/nest.test.ts`, `validate/rerun.sh`)

## Street level

- [x] A 5 m street grid nests in the bay grid (three grids in a chain, each time limit in its own slot: live frames match lockstep exactly, `engine/test/nest.test.ts`). Ground: NOAA NGS 2019 lidar averaged to 5 m (the bay grid's source; deep-water lidar gaps from the bay grid). Buildings: OpenStreetMap footprints raised as solid blocks (Shore Acres' height tags are feet, checked against house-like heights)
- [x] The street grid starts at hour 44 of Helene from the bay's state (its level, wet cells only, fills low ground joined to open water; ponds keep their own level: `engine/test/street.test.ts`), before water reaches land (3% of land below the water then)
- [x] Its open water follows the bay cell over it to 3.5 cm at most (mean +0.8 cm) through the storm (`validate/street_report.py`)
- [x] Resolution: at 10 m the street run floods the same 80% of open land, median depth 0.63 m both, 90th percentile 1.02 vs 1.03 m, inland peak 1.74 vs 1.75 m; phones run the 10 m grid
- [x] The street page is the validated street run: replayed from its start in the real page, the highest water in all 176,400 street cells matches the committed run exactly, same 262,505 steps (`web/scripts/street-parity.mjs`)
- [ ] Not checked against observations yet: no gauge sits in the street window, and the USGS high-water marks are still blocked (see Validation)
- [ ] The model's absolute water level leaves out the tide and the sea's height before the storm: at Helene's peak at St. Petersburg the gauge read 2.16 m (NAVD88) against the model's 1.75 m (tide 0.10 m, pre-storm offset about 0.31 m), so street depths are about 0.4 m short there; the page says so. Next physics pass: start from the observed pre-storm level
- [ ] Street water has no drains or soaking in: after the surge, low ground keeps water the real streets would lose

## Validation

- [x] Scoring rules tested on synthetic gauges with known answers (`validate/tests/test_scoring.py`)
- [x] Python and TypeScript scoring agree on every gauge of every storm (`test_python_scoring_agrees_with_what_the_gpu_runs_printed`; median definition fixed 2026-12-18)
- [x] Repeatability: three Helene runs are bit-for-bit identical (series, max-surface field, step counts)
- [x] Tuning on Helene only; held-out storms run once; rule changes disclosed with the earlier run kept
- [x] A fresh test set locked before further physics changes (`validate/LOCKED_TEST_SET.md`), then run once on 2026-12-22 by rules committed before the download; Helene reproduced exactly first
- [ ] **Blocked:** high-water marks. USGS STN (stn.wim.usgs.gov, apps.usgs.gov/stnweb) answers 403 "Access forbidden" to scripts and to a real browser (checked 2026-12-18); no other official copy of the Helene marks found. Retry later
- [x] Over-land wind: in HRRR mode the weather model already slows wind over land; the parametric storm does not (stated as a limit of what-if runs)
- [ ] Initial water level from the observed pre-storm level for inundation runs

## Engine runtime guards

- [x] Every step the GPU counts non-finite values (by bit pattern, checked before any clamp), water below the bed, and currents over 20 m/s; the host reads the count after each batch and stops the run naming the first bad cell (test: a NaN injected into a dam break stops the run)
- [x] Found by that test: GPU max() turns NaN into the other operand, so a NaN surface used to become dry ground silently; now caught before the clamp
- [x] Host inputs checked: state sizes, finite boundary levels
- [x] The web app runs the same check every few frames and shows the error instead of drawing nonsense
- [x] Found by Milton's web parity: a grid held at a time limit still ran its statistics pass, recording its starting state as a highest water (one cell, 14 mm). Statistics now update only after a step that advances time; lockstep runs unchanged (Helene 1.2e-6 m, same steps); web parity now Helene 0.004 mm, Milton 0.019 mm
- [x] Work that cannot change anything is skipped, and checked to change nothing: a held step (dt = 0, waiting at a limit) returns at once once the state has had a real step with friction on, and a 16x16 tile of dry ground at rest with no water within the four cells two RK stages reach (none of them ghosts) is copied instead of computed. Skipping on and off agree on a flooding coast with ponds, wind, a pressure low, friction and Coriolis (surface bit for bit), and so do lockstep and six random live frame patterns; enough tiles are skipped and later flooded for the test to mean something, and breaking the tile rule fails it (`engine/test/skip.test.ts`). Helene hindcast 70 s instead of 84 s, identical in every cell and gauge value
 used to share one staging buffer: the second failed ('map pending') and stopped the app. Each read in flight now gets its own buffer (test fires 12 at once; fails on the old code)
- [x] Volume drift: audited on the real grid (closed basin), not per batch

## Web

- [x] WGSL derivative calls in uniform control flow (pipeline failed silently before)
- [ ] Every number on screen traced to a model output or a cited source
- [x] The site replays the validated model exactly: full Helene and Milton replays in the real app (live playback, step caps, rendering) give the committed hindcasts' highest water in all 294,336 bay cells with a difference of 0 (`web/scripts/parity.mjs`, `validate/out/parity_*.json`)
- [x] Story checkpoints are the validated model: Helene resumed from hours 36, 40, 47 and 49 and Milton from hour 56 give the hindcasts' highest water in every bay cell with a difference of 0 (the checkpoint keeps each clock's Kahan compensation; without it a resumed clock was a millisecond off and 7 cells moved over 1 mm)
- [x] What-if difference map checked end to end: Milton moved by 0 km gives a neutral map everywhere in the bay (the app's run and the validated run agree exactly), so any colour in a moved run is the move (`web/scripts/whatif-shot.mjs milton-2024 0`). Moves keep strength, size and forward speed exactly (`web/test/shift.test.ts`); strength and size edits are not offered, since the forcing's pressure shape depends on wind minus a forward-motion share and would not scale exactly
- [x] Night lights (NASA Black Marble 2016) are display only: not read by the model, not part of a run's fingerprint, labelled on screen as a picture of the flood and not of outages; their alignment with the coast is checked (`data/checks.py`)
