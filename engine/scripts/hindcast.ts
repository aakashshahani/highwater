// Replay a storm on the GPU engine (in headless Chrome) and score it against tide gauges.
//
//   npx tsx scripts/hindcast.ts helene-2024 [shelf]
//
// Surge only: tides are not modelled yet, so the model is compared with each
// gauge's non-tidal residual (measured minus NOAA's harmonic prediction), after
// removing the residual's median over the first 12 hours (datum, seasonal level).
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openHarness } from '../test/browser';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const storm = process.argv[2] ?? 'helene-2024';
const gridName = process.argv[3] ?? 'shelf';

const WINDOWS: Record<string, [string, string]> = {
  'helene-2024': ['2024-09-25T00:00:00Z', '2024-09-27T18:00:00Z'],
  'milton-2024': ['2024-10-07T12:00:00Z', '2024-10-10T18:00:00Z'],
  'ian-2022': ['2022-09-26T12:00:00Z', '2022-09-29T18:00:00Z'],
  'idalia-2023': ['2023-08-28T18:00:00Z', '2023-08-31T00:00:00Z'],
  // the final test's storms (validate/LOCKED_TEST_SET.md)
  ...Object.fromEntries(Object.entries(JSON.parse(readFileSync(join(ROOT, 'data/final_test.json'), 'utf8')) as Record<string, { start: string; end: string }>)
    .map(([id, s]) => [id, [`${s.start}:00:00Z`, `${s.end}:00:00Z`]])),
};
// overrides for tuning runs (tuning uses Helene only; see validate/tune.md)
const MANNING = Number(process.env.MANNING ?? 0.022);
const TAG = process.env.TAG ? `_${process.env.TAG}` : '';
// convergence-study knobs (validate/convergence.md); defaults are the production settings
const PARENT = process.env.PARENT ?? 'shelf';
const QUANT = Number(process.env.QUANT ?? 300);   // storm forcing refresh, s
const CFL = Number(process.env.CFL ?? 0.45);
const CHUNK = Number(process.env.CHUNK ?? 120);   // nesting sample interval, s
// FORCING=hrrr: drive both grids with NOAA HRRR analyses instead of the parametric storm
const FORCING = process.env.FORCING ?? 'parametric';
// SKIP=0: the engine does the work of held steps and idle dry tiles (same results, slower; for timing and checks)
const SKIP = process.env.SKIP !== '0';
// LIVE=seed: step in random frames as the web app does (a check that how steps fall into
// frames changes nothing; only the highest water is then comparable, no gauge series)
const LIVE = process.env.LIVE ? { seed: Number(process.env.LIVE), maxParent: 30, maxChild: 45 } : undefined;
// STREET=<place> STREET_FROM=<hour>: a street grid (data/street.py) nested in the bay grid from
// that hour of the storm window, started from the bay's state then; written to
// validate/out/street_<storm>_<place>.json (the bay run itself is unchanged by it: one-way nesting)
const STREET = process.env.STREET;
const STREET_FROM = Number(process.env.STREET_FROM ?? 44);
const RAMP_S = 12 * 3600; // the storm fades in over 12 h so the sea doesn't ring at the start

const epoch = (s: string) => Date.parse(s.endsWith('Z') ? s : `${s}Z`) / 1000;
const b64 = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');

function loadGrid(name: string) {
  const meta = JSON.parse(readFileSync(join(ROOT, 'data/out/web', `${name}.json`), 'utf8'));
  const blob = readFileSync(join(ROOT, 'data/out/web', `${name}.bin`));
  const all = new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));
  const n = meta.nx * meta.ny;
  const layout: string[] = meta.layout ?? ['z', 'lat', 'lon'];
  if (all.length !== layout.length * n) throw new Error(`${name}.bin: ${all.length} values, expected ${layout.length} layers of ${n}`);
  if (layout.slice(0, 3).join() !== 'z,lat,lon') throw new Error(`${name}.json: layout ${layout} does not start z, lat, lon`);
  // the model's inputs only (z, lat, lon); display layers such as night lights are not part of a run
  const model = blob.subarray(0, 3 * n * 4);
  return { meta, n, model, z: all.subarray(0, n), lat: all.subarray(n, 2 * n), lon: all.subarray(2 * n, 3 * n) };
}
type Grid = ReturnType<typeof loadGrid>;

/** Cells joined to the grid's edge by water deeper than 0.3 m: the open sea, not ponds
 * or pits behind a dock wall that only fill once the surge overtops them. */
function seaMask(g: Grid) {
  const { nx, ny } = g.meta;
  const sea = new Uint8Array(g.n);
  const queue: number[] = [];
  const push = (k: number) => { if (!sea[k] && g.z[k] < -0.3) { sea[k] = 1; queue.push(k); } };
  for (let i = 0; i < nx; i++) { push(i); push((ny - 1) * nx + i); }
  for (let j = 0; j < ny; j++) { push(j * nx); push(j * nx + nx - 1); }
  while (queue.length) {
    const k = queue.pop()!;
    const i = k % nx, j = (k - i) / nx;
    if (i > 0) push(k - 1);
    if (i < nx - 1) push(k + 1);
    if (j > 0) push(k - nx);
    if (j < ny - 1) push(k + nx);
  }
  return sea;
}

/** Nearest sea cell (see seaMask) at least MIN_GAUGE_DEPTH deep, and how far it is (km).
 * Tide gauges sit where the water never runs out; a shallow model cell dries when the
 * wind pulls the sea away (Ian, Milton) and then reads its own bed, not the sea. This
 * rule was added after the first held-out run showed two cells doing that
 * (validate/out/heldout_run1). */
const MIN_GAUGE_DEPTH = 3.0;
function nearestWet(g: Grid, la: number, lo: number) {
  const sea = seaMask(g);
  let best = -1, bestD = Infinity;
  const c = Math.cos((la * Math.PI) / 180);
  for (let k = 0; k < g.n; k++) {
    if (!sea[k] || g.z[k] > -MIN_GAUGE_DEPTH) continue;
    const d = (g.lat[k] - la) ** 2 + ((g.lon[k] - lo) * c) ** 2;
    if (d < bestD) { bestD = d; best = k; }
  }
  return { cell: best, km: Math.sqrt(bestD) * 111 };
}

const asset = JSON.parse(readFileSync(join(ROOT, 'data/out/storms', `${storm}.json`), 'utf8'));
// Drag ceiling per wind source, each chosen on Helene alone and then frozen:
// parametric 0.0020 (validate/out/tuning_helene.json); HRRR 0.0030, at the top of the
// range measurements support, where HRRR's ~10% weak winds put it (tuning_helene_hrrr.json)
const HRRR_CD_CAP = 0.0030;
if (FORCING === 'hrrr') asset.params.cd_cap = HRRR_CD_CAP;
if (process.env.CD_CAP) asset.params.cd_cap = Number(process.env.CD_CAP);
if (process.env.DRAG_LAW) asset.params.drag_law = process.env.DRAG_LAW;
const gauges = JSON.parse(readFileSync(join(ROOT, 'data/out/gauges', `${storm}.json`), 'utf8')).stations;
const [start, end] = WINDOWS[storm];
const t0 = epoch(start), t1 = epoch(end);
const shelf = loadGrid(PARENT);
const grids: Grid[] = gridName === PARENT ? [shelf] : [shelf, loadGrid(gridName)];

// each gauge reads the finest grid with a deep-enough sea cell within 3 km of it; the
// distance is reported, since narrow port slips (East Bay) don't survive 150 m cells
const where = gauges.map((g: { lat: number; lon: number }) => {
  for (let level = grids.length - 1; level >= 0; level--) {
    const hit = nearestWet(grids[level], g.lat, g.lon);
    if (level === 0 || hit.km < 3.0) return { level, ...hit };
  }
  throw new Error('unreachable');
});
const probesOn = (level: number) => where.filter((w: { level: number }) => w.level === level).map((w: { cell: number }) => w.cell);
const gridInput = (g: Grid, level: number) => ({
  nx: g.meta.nx, ny: g.meta.ny, dx: g.meta.dx, x0: g.meta.x0, y0: g.meta.y0,
  z: b64(g.z), lat: b64(g.lat), lon: b64(g.lon), manning: MANNING, probes: probesOn(level), cfl: CFL,
});

// the street grid's probes: its deepest open-water cell (beside the bay cell over it, to check
// the two grids agree on the sea's level) and three bare ground points (no building) nearest
// its centre at 0.8, 1.2 and 1.6 m
let streetGrid: Grid | undefined, streetProbes: { name: string; cell: number; ground: number }[] = [];
let streetInput: Record<string, unknown> | undefined;
let streetResult: Record<string, unknown> | undefined;
if (STREET) {
  if (grids.length !== 2 || grids[1].meta.name !== 'bay') throw new Error('STREET needs the bay grid as the child');
  const sg = loadGrid(`street_${STREET}`);
  streetGrid = sg;
  const all = new Float32Array(readFileSync(join(ROOT, 'data/out/web', `street_${STREET}.bin`)).buffer.slice(0));
  const ground = all.subarray(3 * sg.n, 4 * sg.n);
  const { nx, ny } = sg.meta;
  let deep = 0;
  for (let k = 0; k < sg.n; k++) if (sg.z[k] < sg.z[deep]) deep = k;
  streetProbes.push({ name: 'open water', cell: deep, ground: ground[deep] });
  for (const h of [0.8, 1.2, 1.6]) {
    let best = -1, bd = Infinity;
    for (let k = 0; k < sg.n; k++) {
      if (sg.z[k] !== ground[k] || Math.abs(ground[k] - h) > 0.03) continue;   // bare ground at that height
      const i = k % nx, j = (k - i) / nx;
      const d = (i - nx / 2) ** 2 + (j - ny / 2) ** 2;
      if (d < bd) { bd = d; best = k; }
    }
    if (best >= 0) streetProbes.push({ name: `ground ${h} m`, cell: best, ground: ground[best] });
  }
  const bay = grids[1].meta;
  const bayCell = (k: number) => {
    const x = sg.meta.x0 + ((k % nx) + 0.5) * sg.meta.dx, y = sg.meta.y0 + (Math.floor(k / nx) + 0.5) * sg.meta.dx;
    return Math.floor((y - bay.y0) / bay.dx) * bay.nx + Math.floor((x - bay.x0) / bay.dx);
  };
  streetInput = {
    nx, ny, dx: sg.meta.dx, x0: sg.meta.x0, y0: sg.meta.y0, z: b64(sg.z), lat: b64(sg.lat), lon: b64(sg.lon), manning: MANNING, cfl: CFL,
    probes: streetProbes.map((p) => p.cell), bayProbes: streetProbes.map((p) => bayCell(p.cell)), from: STREET_FROM * 3600,
  };
}

// The stamp: which code, settings and input files made this run. validate/summary.py
// refuses runs without one, from uncommitted code, or from different code or settings.
// The code's state is read before the run (a failed git call must not waste one) and again
// after it: code that changed during the run makes the run dirty.
function git(args: string): string {
  for (let tries = 1; ; tries++) {
    try { return execSync(`git ${args}`, { cwd: ROOT }).toString().trim(); } catch (e) {
      if (tries >= 5) throw e;   // e.g. another git command holding the index lock
      execSync(process.platform === 'win32' ? 'ping -n 3 127.0.0.1 >NUL' : 'sleep 2');
    }
  }
}
const SOURCE = 'engine/src engine/scripts engine/test ref data/*.py validate/*.py';
const codeState = () => ({ commit: git('log -1 --format=%h -- engine/src engine/scripts data/*.py'), dirty: git(`status --porcelain -- ${SOURCE}`) !== '' });
const before = codeState();

const harness = await openHarness();
console.log(`${storm} on ${grids.map((g) => `${g.meta.name} ${g.meta.nx}x${g.meta.ny}`).join(' + ')}, ${((t1 - t0) / 3600).toFixed(0)} h`);
let out: { times: number[]; series: number[][]; steps: number[]; ms: number; etaMax: string };
if (grids.length === 1) {
  const r = (await harness.page.evaluate((input) => window.runHindcast(input), {
    nx: shelf.meta.nx, ny: shelf.meta.ny, dx: shelf.meta.dx, z: b64(shelf.z), lat: b64(shelf.lat), lon: b64(shelf.lon),
    manning: MANNING, bc: { west: 'radiate', east: 'radiate', south: 'radiate', north: 'wall' }, asset, epoch0: t0,
    tEnd: t1 - t0, every: 600, probes: probesOn(0), ramp: RAMP_S, closed: process.env.CLOSED === '1',
  } as never)) as { times: number[]; probes: number[][]; etaMax: string; steps: number; ms: number; volume: number[] };
  out = { times: r.times, series: r.probes, steps: [r.steps], ms: r.ms, etaMax: r.etaMax };
  if (process.env.CLOSED === '1') {
    const v0 = r.volume[0];
    const worst = Math.max(...r.volume.map((v) => Math.abs(v - v0) / v0));
    console.log(`closed basin: total volume ${v0.toExponential(6)} m, worst relative change ${worst.toExponential(2)}`);
  }
} else {
  const r = (await harness.page.evaluate((input) => window.runNested(input), {
    parent: gridInput(shelf, 0), child: gridInput(grids[1], 1), asset, epoch0: t0, tEnd: t1 - t0,
    every: 600, chunk: CHUNK, ramp: RAMP_S, quant: QUANT, skip: SKIP, live: LIVE, street: streetInput,
    forcing: FORCING === 'hrrr' ? {
      metaUrl: `/@fs/${join(ROOT, 'data/out/forcing', `${storm}.json`).replace(/\\/g, '/')}`,
      binUrl: `/@fs/${join(ROOT, 'data/out/forcing', `${storm}.bin`).replace(/\\/g, '/')}`,
      dragLaw: asset.params.drag_law ?? 'garratt_cap', cdCap: asset.params.cd_cap,
    } : undefined,
  } as never)) as { times: number[]; parent: number[][]; child: number[][]; childEtaMax: string; steps: number[]; ms: number; street?: Record<string, unknown> };
  streetResult = r.street;
  // put each gauge's series back in gauge order
  const iters = [r.parent[Symbol.iterator](), r.child[Symbol.iterator]()];
  const series = where.map((w: { level: number }) => iters[w.level].next().value as number[]);
  out = { times: r.times, series, steps: r.steps, ms: r.ms, etaMax: r.childEtaMax };
}
await harness.close();
console.log(`${out.steps.join(' + ')} steps in ${(out.ms / 1000).toFixed(1)} s on the GPU`);

const rows = [];
for (const [i, g] of LIVE ? [] : gauges.entries()) {
  const pred = new Map<string, number>(g.predicted);
  const resid: [number, number][] = [];
  for (const [ts, v] of g.observed as [string, number][]) {
    const p = pred.get(ts);
    const t = epoch(ts);
    if (p !== undefined && t >= t0 && t <= t1) resid.push([t - t0, v - p]);
  }
  if (!resid.length) continue;
  const early = resid.filter(([t]) => t < 12 * 3600).map(([, v]) => v).sort((a, b) => a - b);
  // median as numpy defines it (mean of the two middle values when the count is even)
  const mid = Math.floor(early.length / 2);
  const base = !early.length ? 0 : early.length % 2 ? early[mid] : 0.5 * (early[mid - 1] + early[mid]);
  const model = (t: number) => {
    const ts = out.times;
    if (t <= ts[0]) return out.series[i][0] * (t / ts[0]);
    for (let k = 1; k < ts.length; k++) {
      if (t <= ts[k]) {
        const w = (t - ts[k - 1]) / (ts[k] - ts[k - 1]);
        return (1 - w) * out.series[i][k - 1] + w * out.series[i][k];
      }
    }
    return out.series[i][ts.length - 1];
  };
  const obs = resid.map(([t, v]) => [t, v - base]);
  const mod = obs.map(([t]) => model(t));
  const peakObs = Math.max(...obs.map(([, v]) => v)), peakMod = Math.max(...mod);
  const lowObs = Math.min(...obs.map(([, v]) => v)), lowMod = Math.min(...mod);
  const rmse = Math.sqrt(obs.reduce((s, [, v], k) => s + (mod[k] - v) ** 2, 0) / obs.length);
  rows.push({ id: g.id, name: g.name, grid: grids[where[i].level].meta.name, cell: where[i].cell, probe_km: where[i].km, peakObs, peakMod, lowObs, lowMod, rmse });
  console.log(`${g.id} ${grids[where[i].level].meta.name.padEnd(5)} ${g.name.slice(0, 24).padEnd(24)} surge peak obs ${peakObs.toFixed(2).padStart(5)} model ${peakMod.toFixed(2).padStart(5)} | low obs ${lowObs.toFixed(2).padStart(5)} model ${lowMod.toFixed(2).padStart(5)} | rmse ${rmse.toFixed(2)} | probe ${where[i].km.toFixed(1)} km`);
}
const fingerprint = (rel: string) => createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex').slice(0, 16);
// `commit` is the last commit that changed the code that makes a run (the engine and this
// script, the data pipeline), so commits elsewhere (pages, docs) during a batch of runs do
// not split it; `head` is where the repository was.
const after = codeState();
const stamp = {
  commit: before.commit,
  head: git('rev-parse --short HEAD'),
  dirty: before.dirty || after.dirty || after.commit !== before.commit,
  settings: { manning: MANNING, ramp_s: RAMP_S, cd_cap: asset.params.cd_cap, drag_law: asset.params.drag_law ?? 'garratt_cap', quant_s: QUANT, cfl: CFL, chunk_s: CHUNK,
              parent: PARENT, child: grids.length > 1 ? gridName : null, min_gauge_depth_m: MIN_GAUGE_DEPTH, forcing: FORCING,
              ...(SKIP ? {} : { skip: false }), ...(LIVE ? { live: LIVE } : {}) },
  inputs: Object.fromEntries([
    // z, lat, lon only: the same bytes as the whole file before display layers were added
    ...grids.map((g) => [`grid:${g.meta.name}`, createHash('sha256').update(g.model).digest('hex').slice(0, 16)]),
    ['storm', fingerprint(`data/out/storms/${storm}.json`)],
    ...(FORCING === 'hrrr' ? [['forcing', fingerprint(`data/out/forcing/${storm}.bin`)]] : []),
    ['gauges', fingerprint(`data/out/gauges/${storm}.json`)],
  ]),
  made: new Date().toISOString(),
};
mkdirSync(join(ROOT, 'validate/out'), { recursive: true });
// a street run writes the street grid's result only (the bay run under it is the production one)
if (!STREET) writeFileSync(join(ROOT, 'validate/out', `hindcast_gpu_${storm}_${gridName}${TAG}.json`), JSON.stringify({
  storm, grid: gridName, stamp, steps: out.steps, gpu_seconds: out.ms / 1000, manning: MANNING, cd_cap: asset.params.cd_cap, gauges: rows,
  times: out.times, series: out.series, etaMax: out.etaMax,
}));
if (streetResult && streetGrid) {
  writeFileSync(join(ROOT, 'validate/out', `street_${storm}_${STREET}${TAG}.json`), JSON.stringify({
    storm, place: STREET, stamp: { ...stamp, settings: { ...stamp.settings, street_from_h: STREET_FROM } },
    grid: { nx: streetGrid.meta.nx, ny: streetGrid.meta.ny, dx: streetGrid.meta.dx, x0: streetGrid.meta.x0, y0: streetGrid.meta.y0 },
    probes: streetProbes, ...streetResult,
  }));
  console.log(`street ${STREET}: ${(streetResult as { steps: number }).steps} steps from hour ${STREET_FROM}`);
}
process.exit(0);
