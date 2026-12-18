// Loaded in headless Chrome by test/browser.ts. Exposes functions the Node side calls.
import { Simulation, type Edge } from '../src/engine';
import { StormForcing, type StormAsset } from '../src/storm';
import { Nest } from '../src/nest';
import { GriddedForcing, type ForcingMeta } from '../src/gridded';

declare global {
  interface Window {
    harnessReady: boolean;
    adapterInfo: string;
    runFixture: (fx: FixtureInput) => Promise<FixtureOutput>;
    stormFields: (input: StormInput) => Promise<string[]>;
    runHindcast: (input: HindcastInput) => Promise<HindcastOutput>;
    runNested: (input: NestedInput) => Promise<NestedOutput>;
    nestTest: (input: NestTestInput) => Promise<NestTestOutput>;
    benchSteps: (n: number, steps: number) => Promise<number>;
    concurrentReads: (n: number, reads: number) => Promise<{ wrong: number; errors: string[] }>;
    nestGuard: () => Promise<{ before: number; after: number; stopped: string }>;
    cellReads: () => Promise<{ same: boolean; rejected: string }>;
    nestDryEdge: () => Promise<{ v0: number; v1: number; maxSpeed: number }>;
    griddedFields: (input: { meta: ForcingMeta; data: string; cell: { x0: number; y0: number; dx: number; nx: number; ny: number };
      epoch0: number; ramp: number; law: string; times: number[] }) => Promise<string[]>;
  }
}

export interface FixtureInput {
  nx: number; ny: number; dx: number; dy: number; order: 1 | 2; cfl: number; dt_max: number | null;
  t_end: number; bc: Record<string, Edge>; manning: number | null; coriolis: number | null;
  z: string; eta0: string; hu0: string; hv0: string; forcing: Record<string, string>; bndEta?: number; fused?: boolean;
}
export interface StormInput { asset: StormAsset; epoch0: number; nx: number; ny: number; lat: string; lon: string; times: number[] }
export interface HindcastInput {
  nx: number; ny: number; dx: number; z: string; lat: string; lon: string; manning: number;
  bc: Record<string, Edge>; asset: StormAsset; epoch0: number; tEnd: number; every: number; probes: number[]; ramp: number;
  closed?: boolean;  // all edges walls, no inverse-barometer edges: total water volume must not change
}
export interface HindcastOutput { times: number[]; probes: number[][]; etaMax: string; tMax: string; steps: number; ms: number; volume: number[] }
export interface GridInput { nx: number; ny: number; dx: number; x0: number; y0: number; z: string; lat: string; lon: string; manning: number; probes: number[]; cfl?: number }
export interface NestedInput { parent: GridInput; child: GridInput; asset: StormAsset; epoch0: number; tEnd: number; every: number; chunk: number; ramp: number; quant?: number;
  /** analysed winds instead of the parametric storm: URLs of the forcing header and data */
  forcing?: { metaUrl: string; binUrl: string; dragLaw: string; cdCap: number } }
export interface NestedOutput { times: number[]; parent: number[][]; child: number[][]; childEtaMax: string; childTMax: string; steps: [number, number]; ms: number }
export interface NestTestInput {
  ratio: number; hump: number; tEnd: number; chunk: number; velocity?: boolean;
  /** step as a live view does instead of in lockstep chunks */
  live?: { frame: number; parentSteps: number; childSteps: number; maxLead: number };
}
export interface NestTestOutput {
  parentEta: string; childEta: string; childHu: string; pnx: number; cnx: number; cny: number; ci0: number; cj0: number;
  childT: number; parentT: number; bad: number; frames: number;
}
export interface FixtureOutput { eta: string; hu: string; hv: string; t: number; steps: number; ms: number }

const f32 = (s: string) => new Float32Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer);
const b64 = (a: Float32Array) => {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
const device = await adapter!.requestDevice();
// any WebGPU validation error fails loudly in the test output instead of silently skipping work
device.addEventListener('uncapturederror', (e) => console.error('WebGPU:', (e as GPUUncapturedErrorEvent).error.message));
window.adapterInfo = `${adapter!.info.vendor} ${adapter!.info.architecture} ${adapter!.info.description}`;

window.runFixture = async (fx) => {
  const sim = await Simulation.create(device, {
    nx: fx.nx, ny: fx.ny, dx: fx.dx, dy: fx.dy, z: f32(fx.z), order: fx.order, cfl: fx.cfl,
    dtMax: fx.dt_max ?? Infinity, bc: fx.bc, manning: fx.manning ?? 0, coriolis: fx.coriolis ?? 0, fused: fx.fused ?? true,
  });
  if (Object.keys(fx.forcing).length) {
    sim.setStaticForcing({
      pressure: fx.forcing.pressure ? f32(fx.forcing.pressure) : undefined,
      tauX: fx.forcing.tauX ? f32(fx.forcing.tauX) : undefined,
      tauY: fx.forcing.tauY ? f32(fx.forcing.tauY) : undefined,
    });
  }
  if (fx.bndEta !== undefined) sim.setBoundaryEta(new Float32Array(2 * fx.nx + 2 * fx.ny).fill(fx.bndEta));
  sim.setState(f32(fx.eta0), f32(fx.hu0), f32(fx.hv0));
  const t0 = performance.now();
  const c = await sim.runUntil(fx.t_end, 100);
  const s = await sim.readState();
  const ms = performance.now() - t0;
  sim.destroy();
  return { eta: b64(s.eta), hu: b64(s.hu), hv: b64(s.hv), t: c.t, steps: c.steps, ms };
};

// Forcing fields only (no flow): F = (pressure, tau_x, tau_y) at each requested time.
window.stormFields = async (input) => {
  const n = input.nx * input.ny;
  const sim = await Simulation.create(device, { nx: input.nx, ny: input.ny, dx: 1000, dy: 1000, z: new Float32Array(n).fill(-100) });
  const storm = await StormForcing.attach(device, sim, input.asset, f32(input.lat), f32(input.lon), { epoch0: input.epoch0 });
  const out: string[] = [];
  for (const t of input.times) {
    sim.setState(new Float32Array(n), undefined, undefined, t);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    storm.encode(pass);
    pass.end();
    device.queue.submit([enc.finish()]);
    out.push(b64(new Float32Array(await sim.read(sim.F, n * 16))));
  }
  storm.destroy();
  sim.destroy();
  return out;
};

// A storm replay: water level at probe cells every `every` seconds, and the max surface.
window.runHindcast = async (input) => {
  const n = input.nx * input.ny;
  const z = f32(input.z);
  const lat = f32(input.lat);
  const coriolis = lat.map((la) => 2 * 7.2921e-5 * Math.sin((la * Math.PI) / 180));
  const bc = input.closed ? { west: 'wall', east: 'wall', south: 'wall', north: 'wall' } as Record<string, Edge> : input.bc;
  const sim = await Simulation.create(device, {
    nx: input.nx, ny: input.ny, dx: input.dx, dy: input.dx, z, manning: input.manning, coriolis, bc,
  });
  const storm = await StormForcing.attach(device, sim, input.asset, lat, f32(input.lon),
    { epoch0: input.epoch0, ramp: input.ramp, openBoundary: !input.closed });
  // total water volume in float64, per output time (m^3 per m^2 of cell: sum of depths)
  const volume: number[] = [];
  const vol = (eta: Float32Array) => { let v = 0; for (let k = 0; k < n; k++) v += Math.max(eta[k] - z[k], 0); return v; };
  sim.setState(z.map((zz) => Math.max(0, zz)));
  volume.push(vol(z.map((zz) => Math.max(0, zz))));
  const times: number[] = [];
  const probes: number[][] = input.probes.map(() => []);
  const t0 = performance.now();
  let steps = 0;
  for (let t = input.every; t <= input.tEnd + 1e-6; t += input.every) {
    const c = await sim.runUntil(t, 200);
    steps = c.steps;
    const state = await sim.readState();
    times.push(c.t);
    volume.push(vol(state.eta));
    input.probes.forEach((k, i) => probes[i].push(state.eta[k]));
  }
  const stats = await sim.readStats();
  const etaMax = new Float32Array(n);
  const tMax = new Float32Array(n);
  for (let k = 0; k < n; k++) { etaMax[k] = stats[4 * k]; tMax[k] = stats[4 * k + 1]; }
  const ms = performance.now() - t0;
  storm.destroy();
  sim.destroy();
  return { times, probes, etaMax: b64(etaMax), tMax: b64(tMax), steps, ms, volume };
};

// A shelf grid driving a nested bay grid, both forced by the storm, in lockstep chunks.
window.runNested = async (input) => {
  const make = async (g: GridInput, bc: Record<string, Edge>, nested = false) => {
    const z = f32(g.z);
    const lat = f32(g.lat);
    const coriolis = lat.map((la) => 2 * 7.2921e-5 * Math.sin((la * Math.PI) / 180));
    const sim = await Simulation.create(device, { nx: g.nx, ny: g.ny, dx: g.dx, dy: g.dx, z, manning: g.manning, coriolis, bc, nested, cfl: g.cfl });
    sim.setState(z.map((zz) => Math.max(0, zz)));
    return { sim, z, lat, lon: f32(g.lon) };
  };
  const P = await make(input.parent, { west: 'radiate', east: 'radiate', south: 'radiate', north: 'wall' });
  const C = await make(input.child, { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, true);
  let ps: { destroy(): void };
  let cs: { destroy(): void };
  if (input.forcing) {
    const meta = (await (await fetch(input.forcing.metaUrl)).json()) as ForcingMeta;
    const data = new Float32Array(await (await fetch(input.forcing.binUrl)).arrayBuffer());
    const common = { epoch0: input.epoch0, ramp: input.ramp, dragLaw: input.forcing.dragLaw as 'garratt_cap' | 'zijlema2012', cdCap: input.forcing.cdCap };
    ps = await GriddedForcing.attach(device, P.sim, meta, data, { ...common, cellX0: input.parent.x0, cellY0: input.parent.y0, cellDx: input.parent.dx });
    cs = await GriddedForcing.attach(device, C.sim, meta, data, { ...common, cellX0: input.child.x0, cellY0: input.child.y0, cellDx: input.child.dx, openBoundary: false });
  } else {
    ps = await StormForcing.attach(device, P.sim, input.asset, P.lat, P.lon, { epoch0: input.epoch0, ramp: input.ramp, quant: input.quant });
    cs = await StormForcing.attach(device, C.sim, input.asset, C.lat, C.lon,
      { epoch0: input.epoch0, ramp: input.ramp, quant: input.quant, openBoundary: false });
  }
  const geom = (g: GridInput) => ({ x0: g.x0, y0: g.y0, dx: g.dx, nx: g.nx, ny: g.ny });
  const nest = await Nest.link(device, P.sim, geom(input.parent), C.sim, geom(input.child));
  nest.prime();
  const times: number[] = [];
  const parentSeries: number[][] = input.parent.probes.map(() => []);
  const childSeries: number[][] = input.child.probes.map(() => []);
  const t0 = performance.now();
  let steps: [number, number] = [0, 0];
  let nextOut = input.every;
  for (let t = input.chunk; t <= input.tEnd + 1e-6; t += input.chunk) {
    const a = await P.sim.runUntil(t, 'auto');
    nest.sample();
    const b = await C.sim.runUntil(t, 'auto');
    steps = [a.steps, b.steps];
    if (t >= nextOut - 1e-6) {
      nextOut += input.every;
      const ps_ = await P.sim.readState();
      const cs_ = await C.sim.readState();
      times.push(t);
      input.parent.probes.forEach((k, i) => parentSeries[i].push(ps_.eta[k]));
      input.child.probes.forEach((k, i) => childSeries[i].push(cs_.eta[k]));
    }
  }
  const stats = await C.sim.readStats();
  const n = input.child.nx * input.child.ny;
  const etaMax = new Float32Array(n);
  const tMax = new Float32Array(n);
  for (let k = 0; k < n; k++) { etaMax[k] = stats[4 * k]; tMax[k] = stats[4 * k + 1]; }
  const ms = performance.now() - t0;
  for (const x of [ps, cs, nest, P.sim, C.sim]) x.destroy();
  return { times, parent: parentSeries, child: childSeries, childEtaMax: b64(etaMax), childTMax: b64(tMax), steps, ms };
};

// Nesting on synthetic grids: a flat 10 m deep basin of 120 x 80 parent cells (100 m),
// walls all round, with an optional hump of water near the west wall; the child covers
// parent cells [40, 100) x [20, 60) at `ratio` times finer spacing.
window.nestTest = async (input) => {
  const pnx = 120, pny = 80, pdx = 100;
  const ci0 = 40, cj0 = 20, cw = 60, ch = 40;
  const r = input.ratio;
  const cnx = cw * r, cny = ch * r, cdx = pdx / r;
  const pz = new Float32Array(pnx * pny).fill(-10);
  const cz = new Float32Array(cnx * cny).fill(-10);
  const peta = new Float32Array(pnx * pny);
  for (let j = 0; j < pny; j++) for (let i = 0; i < pnx; i++) {
    const d2 = ((i - 15) ** 2 + (j - 40) ** 2) / 36;
    peta[j * pnx + i] = input.hump * Math.exp(-d2);
  }
  const parent = await Simulation.create(device, { nx: pnx, ny: pny, dx: pdx, dy: pdx, z: pz });
  const child = await Simulation.create(device, { nx: cnx, ny: cny, dx: cdx, dy: cdx, z: cz,
    bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
  parent.setState(peta);
  const ceta = new Float32Array(cnx * cny);
  for (let j = 0; j < cny; j++) for (let i = 0; i < cnx; i++) {
    ceta[j * cnx + i] = peta[(cj0 + Math.floor(j / r)) * pnx + ci0 + Math.floor(i / r)];
  }
  child.setState(ceta);
  const live = input.live;
  const nest = await Nest.link(device, parent, { x0: 0, y0: 0, dx: pdx, nx: pnx, ny: pny },
    child, { x0: ci0 * pdx, y0: cj0 * pdx, dx: cdx, nx: cnx, ny: cny }, { maxLead: live?.maxLead });
  nest.prime();
  let frames = 0;
  if (live) {
    // as the web app does: each frame asks for a time far ahead with a few steps each, so
    // the grids lag the request and each other; the nest must keep the child honest
    let target = 0;
    for (;;) {
      target = Math.min(input.tEnd, target + live.frame);
      const enc = device.createCommandEncoder();
      parent.encodeUntil(enc, target, live.parentSteps);
      nest.encodeSample(enc);
      child.encodeUntil(enc, target, live.childSteps);
      device.queue.submit([enc.finish()]);
      frames++;
      if (frames % 10 === 0 && (await child.readControl()).t >= input.tEnd - 1e-3) break;
      if (frames > 1e5) throw new Error('live nesting never reached the end');
    }
  } else {
    for (let t = input.chunk; t <= input.tEnd + 1e-6; t += input.chunk) {
      await parent.runUntil(t, 'auto');
      nest.sample();
      await child.runUntil(t, 'auto');
    }
  }
  const p = await parent.readState();
  const c = await child.readState();
  const cc = await child.readControl();
  const pc = await parent.readControl();
  for (const x of [nest, parent, child]) x.destroy();
  return { parentEta: b64(p.eta), childEta: b64(c.eta), childHu: b64(c.hu), pnx, cnx, cny, ci0, cj0,
    childT: cc.t, parentT: pc.t, bad: cc.bad + pc.bad, frames };
};

// Gridded forcing only (no flow): F at each requested run time.
window.griddedFields = async (input) => {
  const c = input.cell;
  const n = c.nx * c.ny;
  const sim = await Simulation.create(device, { nx: c.nx, ny: c.ny, dx: c.dx, dy: c.dx, z: new Float32Array(n).fill(-50) });
  const g = await GriddedForcing.attach(device, sim, input.meta, f32(input.data), {
    epoch0: input.epoch0, cellX0: c.x0, cellY0: c.y0, cellDx: c.dx, ramp: input.ramp,
    dragLaw: input.law as 'garratt_cap' | 'zijlema2012', cdCap: 0.002,
  });
  const out: string[] = [];
  for (const t of input.times) {
    sim.setState(new Float32Array(n), undefined, undefined, t);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    g.encode(pass);
    pass.end();
    device.queue.submit([enc.finish()]);
    out.push(b64(new Float32Array(await sim.read(sim.F, n * 16))));
  }
  g.destroy();
  sim.destroy();
  return out;
};

// Cost per step at a given grid size (flat 10 m basin with a hump; no forcing).
window.benchSteps = async (n: number, steps: number) => {
  const z = new Float32Array(n * n).fill(-10);
  const eta = new Float32Array(n * n).map((_, k) => 0.5 * Math.exp(-(((k % n) - n / 2) ** 2 + (Math.floor(k / n) - n / 2) ** 2) / (n * 2)));
  const sim = await Simulation.create(device, { nx: n, ny: n, dx: 100, dy: 100, z });
  sim.setState(eta);
  const warm = device.createCommandEncoder();  // warm up: compile and first runs
  sim.encodeUntil(warm, 1e9, 50);
  device.queue.submit([warm.finish()]);
  await sim.readControl();
  const t0 = performance.now();
  const enc = device.createCommandEncoder();
  sim.encodeUntil(enc, 1e9, steps);
  device.queue.submit([enc.finish()]);
  await sim.readControl();
  const ms = performance.now() - t0;
  sim.destroy();
  return ms / steps;
};

// Many reads of the same size at once (as when an inspection script reads while the app
// does): every one must return the right data, none may fail.
window.concurrentReads = async (n: number, reads: number) => {
  const z = new Float32Array(n * n).fill(-10);
  const sim = await Simulation.create(device, { nx: n, ny: n, dx: 100, dy: 100, z });
  const eta = new Float32Array(n * n).map((_, k) => (k % 97) * 0.01);
  sim.setState(eta);
  const errors: string[] = [];
  let wrong = 0;
  const all = await Promise.allSettled([
    ...Array.from({ length: reads }, () => sim.readState()),
    ...Array.from({ length: reads }, () => sim.readControl()),
  ]);
  for (const r of all) {
    if (r.status === 'rejected') { errors.push(String(r.reason)); continue; }
    const v = r.value as { eta?: Float32Array; t?: number };
    if (v.eta && v.eta.some((x, k) => x !== eta[k])) wrong++;
    if (v.t !== undefined && v.t !== 0) wrong++;
  }
  sim.destroy();
  return { wrong, errors };
};

// A child whose clock is outside the parent's two samples is reading its edge from the
// wrong time: the nest must count that as unhealthy.
window.nestGuard = async () => {
  const z = new Float32Array(20 * 20).fill(-10);
  const parent = await Simulation.create(device, { nx: 20, ny: 20, dx: 100, dy: 100, z });
  const child = await Simulation.create(device, { nx: 30, ny: 30, dx: 33.3333, dy: 33.3333, z: new Float32Array(900).fill(-10),
    bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
  const nest = await Nest.link(device, parent, { x0: 0, y0: 0, dx: 100, nx: 20, ny: 20 },
    child, { x0: 500, y0: 500, dx: 33.3333, nx: 30, ny: 30 });
  nest.prime();
  await child.runUntil(10, 4);   // held at the parent's time (0): fine
  const before = (await child.readControl()).bad;
  child.setState(new Float32Array(900), undefined, undefined, 100);   // now 100 s past both samples
  let stopped = '';
  try { await child.runUntil(200, 2); } catch (e) { stopped = String(e); }   // runUntil checks health
  const after = (await child.readControl()).bad;
  for (const x of [nest, parent, child]) x.destroy();
  return { before, after, stopped };
};

// A few cells read back on their own must equal the same cells from a whole-grid read.
window.cellReads = async () => {
  const n = 50;
  const sim = await Simulation.create(device, { nx: n, ny: n, dx: 100, dy: 100, z: new Float32Array(n * n).fill(-10) });
  sim.setState(new Float32Array(n * n).map((_, k) => Math.sin(k) * 0.3));
  await sim.runUntil(60, 20);
  const cells = [0, 7, 1234, n * n - 1, 1234];
  const [some, all, highs, stats] = await Promise.all([sim.readCells(cells), sim.readState(), sim.readCells(cells, 'max'), sim.readStats()]);
  let rejected = '';
  try { await sim.readCells([n * n]); } catch (e) { rejected = String(e); }
  sim.destroy();
  return { same: cells.every((k, i) => some[i] === all.eta[k] && highs[i] === stats[4 * k]), rejected };
};

// A pond in the child whose whole edge borders dry land in the parent: the edge is land, so
// the pond must keep its water and stay still (it must not drain out through the edge).
window.nestDryEdge = async () => {
  const pz = new Float32Array(30 * 30).fill(5);   // parent: all land, no water anywhere
  const parent = await Simulation.create(device, { nx: 30, ny: 30, dx: 100, dy: 100, z: pz });
  parent.setState(pz);
  const cn = 60, cdx = 25;
  const cz = new Float32Array(cn * cn).fill(-1);  // child: a 1 m deep pond out to its edges
  const child = await Simulation.create(device, { nx: cn, ny: cn, dx: cdx, dy: cdx, z: cz,
    bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
  child.setState(new Float32Array(cn * cn));
  const nest = await Nest.link(device, parent, { x0: 0, y0: 0, dx: 100, nx: 30, ny: 30 },
    child, { x0: 750, y0: 750, dx: cdx, nx: cn, ny: cn });
  nest.prime();
  const vol = async () => (await child.readState()).eta.reduce((a, e, k) => a + Math.max(e - cz[k], 0), 0) * cdx * cdx;
  const v0 = await vol();
  for (let t = 60; t <= 1200; t += 60) {
    await parent.runUntil(t, 'auto');
    nest.sample();
    await child.runUntil(t, 'auto');
  }
  const st = await child.readState();
  let maxSpeed = 0;
  for (let k = 0; k < cn * cn; k++) maxSpeed = Math.max(maxSpeed, Math.hypot(st.hu[k], st.hv[k]));
  const v1 = await vol();
  for (const x of [nest, parent, child]) x.destroy();
  return { v0, v1, maxSpeed };
};

window.harnessReady = true;
