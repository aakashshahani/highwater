// Loaded in headless Chrome by test/browser.ts. Exposes functions the Node side calls.
import { Simulation, type Edge } from '../src/engine';
import { StormForcing, type StormAsset } from '../src/storm';
import { Nest } from '../src/nest';
import { GriddedForcing, type ForcingMeta } from '../src/gridded';
import { startFromParent } from '../src/street';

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
    skipScenario: (input: { skip: boolean; live: number }) => Promise<SkipOutput>;
    nest3: (input: { live: number }) => Promise<{ child: string; mid: string; t: number[]; steps: number[]; bad: number; frames: number; childMax: number }>;
    shortLanding: () => Promise<{ single: { t: number; steps: number }; lock: ShortRun; live: ShortRun }>;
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
  skip?: boolean;   // false: no skipping of held steps or idle tiles (Simulation spec.skip)
  /** step as the web app does: frames of random step counts toward a moving target, the
   * parent at most `chunk` ahead (seeded, so a failing pattern can be replayed) */
  live?: { seed: number; maxParent: number; maxChild: number };
  /** a street grid nested in the child, started from the child's state at `from` s (lockstep only) */
  street?: GridInput & { from: number; bayProbes: number[] }
  /** analysed winds instead of the parametric storm: URLs of the forcing header and data */
  forcing?: { metaUrl: string; binUrl: string; dragLaw: string; cdCap: number } }
export interface NestedOutput { times: number[]; parent: number[][]; child: number[][]; childEtaMax: string; childTMax: string; steps: number[]; ms: number;
  street?: { times: number[]; series: number[][]; bay: number[][]; etaMax: string; tMax: string; firstWet: string; eta0: string; steps: number; startT: number } }
export interface NestTestInput {
  ratio: number; hump: number; tEnd: number; chunk: number; velocity?: boolean;
  /** step as a live view does instead of in lockstep chunks */
  live?: { frame: number; parentSteps: number; childSteps: number; maxLead: number };
}
export interface NestTestOutput {
  parentEta: string; childEta: string; childHu: string; pnx: number; cnx: number; cny: number; ci0: number; cj0: number;
  childT: number; parentT: number; bad: number; frames: number;
}
export interface SkipGrid { eta: string; hu: string; hv: string; stats: string; t: number; tComp: number; steps: number; bad: number;
  idleEarly: number; idleLate: number; flooded: number; heldGates: number }
export interface SkipOutput { parent: SkipGrid; child: SkipGrid; frames: number }
export interface ShortRun { t: number; steps: number; eta: string; frames: number }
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
    const sim = await Simulation.create(device, { nx: g.nx, ny: g.ny, dx: g.dx, dy: g.dx, z, manning: g.manning, coriolis, bc, nested, cfl: g.cfl, skip: input.skip });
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
  const nest = await Nest.link(device, P.sim, geom(input.parent), C.sim, geom(input.child), input.live ? { maxLead: input.chunk } : {});
  nest.prime();
  const times: number[] = [];
  const parentSeries: number[][] = input.parent.probes.map(() => []);
  const childSeries: number[][] = input.child.probes.map(() => []);
  const t0 = performance.now();
  let steps: number[] = [0, 0];
  let nextOut = input.every;
  // the street grid: made when the run reaches its start, from the child's state then
  type StreetRun = { sim: Simulation; forcing: { destroy(): void }; nest: Nest; eta0: Float32Array; startT: number };
  let street = null as StreetRun | null;   // (cast: assigned inside startStreet)
  const streetTimes: number[] = [];
  const streetSeries: number[][] = input.street?.probes.map(() => []) ?? [];
  const streetBay: number[][] = input.street?.bayProbes.map(() => []) ?? [];   // the bay cells over them
  const startStreet = async (t: number) => {
    const g = input.street!;
    const S = await make(g, { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, true);
    const bs = await C.sim.readState();
    const eta0 = startFromParent({ ...geom(input.child), eta: bs.eta, z: C.z }, { ...geom(g), z: S.z });
    S.sim.setState(eta0, undefined, undefined, t);
    let forcing: { destroy(): void };
    if (input.forcing) {
      const meta = (await (await fetch(input.forcing.metaUrl)).json()) as ForcingMeta;
      const data = new Float32Array(await (await fetch(input.forcing.binUrl)).arrayBuffer());
      forcing = await GriddedForcing.attach(device, S.sim, meta, data, { epoch0: input.epoch0, ramp: input.ramp,
        dragLaw: input.forcing.dragLaw as 'garratt_cap' | 'zijlema2012', cdCap: input.forcing.cdCap, cellX0: g.x0, cellY0: g.y0, cellDx: g.dx, openBoundary: false });
    } else {
      forcing = await StormForcing.attach(device, S.sim, input.asset, S.lat, S.lon, { epoch0: input.epoch0, ramp: input.ramp, quant: input.quant, openBoundary: false });
    }
    const n2 = await Nest.link(device, C.sim, geom(input.child), S.sim, geom(g));
    n2.prime();
    street = { sim: S.sim, forcing, nest: n2, eta0, startT: t };
  };
  if (input.live && input.street) throw new Error('a street grid runs in lockstep only');
  if (input.live) {
    let seed = input.live.seed >>> 0;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    let target = 0, frames = 0;
    for (;;) {
      target = Math.min(input.tEnd, target + rand() * 3 * input.chunk);
      const tEnd = Math.min(input.tEnd, Math.ceil(target / input.chunk - 1e-9) * input.chunk);
      const enc = device.createCommandEncoder();
      P.sim.encodeUntil(enc, tEnd, 1 + Math.floor(rand() * input.live.maxParent));
      nest.encodeSample(enc);
      C.sim.encodeUntil(enc, tEnd, 1 + Math.floor(rand() * input.live.maxChild));
      device.queue.submit([enc.finish()]);
      if (++frames % 4 === 0) {
        const [a, b] = await Promise.all([P.sim.readControl(), C.sim.readControl()]);
        P.sim.check(a);
        C.sim.check(b);
        steps = [a.steps, b.steps];
        if (b.t >= input.tEnd - 1e-3) break;
      }
    }
  }
  for (let t = input.chunk; !input.live && t <= input.tEnd + 1e-6; t += input.chunk) {
    const a = await P.sim.runUntil(t, 'auto');
    nest.sample();
    const b = await C.sim.runUntil(t, 'auto');
    steps = [a.steps, b.steps];
    if (input.street && !street && t >= input.street.from - 1e-6) await startStreet(t);
    else if (street) {
      street.nest.sample();
      const s = await street.sim.runUntil(t, 'auto');
      steps = [a.steps, b.steps, s.steps];
      const [ss, bb] = await Promise.all([street.sim.readCells(input.street!.probes), C.sim.readCells(input.street!.bayProbes)]);
      streetTimes.push(t);
      input.street!.probes.forEach((_, i) => streetSeries[i].push(ss[i]));
      input.street!.bayProbes.forEach((_, i) => streetBay[i].push(bb[i]));
    }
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
  let streetOut: NestedOutput['street'];
  if (street) {
    const s = street;
    const st = await s.sim.readStats();
    const m = st.length / 4;
    const em = new Float32Array(m), tm = new Float32Array(m), fw = new Float32Array(m);
    for (let k = 0; k < m; k++) { em[k] = st[4 * k]; tm[k] = st[4 * k + 1]; fw[k] = st[4 * k + 2]; }
    streetOut = { times: streetTimes, series: streetSeries, bay: streetBay, etaMax: b64(em), tMax: b64(tm), firstWet: b64(fw), eta0: b64(s.eta0),
      steps: (await s.sim.readControl()).steps, startT: s.startT };
    for (const x of [s.forcing, s.nest, s.sim]) x.destroy();
  }
  const ms = performance.now() - t0;
  for (const x of [ps, cs, nest, P.sim, C.sim]) x.destroy();
  return { times, parent: parentSeries, child: childSeries, childEtaMax: b64(etaMax), childTMax: b64(tMax), steps, ms, street: streetOut };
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

// A surge over a coast with ponds and dry land, on a parent grid and a nested child, forced by
// steady wind and a pressure low, with friction and Coriolis: the same run with the engine's
// skipping of held steps and idle dry tiles on or off. Lockstep chunks, or live frames as the
// web app steps (many held steps; live > 0 seeds random step counts per frame). Also counts the tiles idle early and late, and those idle
// early that the flood reached, so a comparison cannot pass by skipping nothing.
window.skipScenario = async (input) => {
  const bed = (x: number, y: number) => -8 + 0.11 * x + 1.6 * Math.sin(y / 7) * Math.cos(x / 9);   // parent cell units
  const pnx = 160, pny = 120, pdx = 200;
  const ci0 = 70, cj0 = 30, cw = 60, ch = 60, r = 3;
  const cnx = cw * r, cny = ch * r, cdx = pdx / r;
  const grid = (nx: number, ny: number, at: (i: number, j: number) => [number, number]) => {
    const z = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) z[j * nx + i] = bed(...at(i, j));
    return z;
  };
  const pz = grid(pnx, pny, (i, j) => [i, j]);
  const cz = grid(cnx, cny, (i, j) => [ci0 - 0.5 + (i + 0.5) / r, cj0 - 0.5 + (j + 0.5) / r]);
  const start = (z: Float32Array, nx: number, at: (i: number, j: number) => [number, number]) => z.map((zz, k) => {
    const [x, y] = at(k % nx, Math.floor(k / nx));
    return Math.max(0, zz) + (zz < 0 ? 2.5 * Math.exp(-((x - 45) ** 2 + (y - 60) ** 2) / 250) : 0);
  });
  const forcing = (nx: number, ny: number, at: (i: number, j: number) => [number, number]) => {
    const n = nx * ny, pressure = new Float32Array(n), tauX = new Float32Array(n), tauY = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const [x, y] = at(k % nx, Math.floor(k / nx));
      pressure[k] = 101000 - 2500 * Math.exp(-((x - 60) ** 2 + (y - 60) ** 2) / 900);
      tauX[k] = 1.8;
      tauY[k] = 0.6 * Math.sin(x / 13);
    }
    return { pressure, tauX, tauY };
  };
  const pAt = (i: number, j: number): [number, number] => [i, j];
  const cAt = (i: number, j: number): [number, number] => [ci0 - 0.5 + (i + 0.5) / r, cj0 - 0.5 + (j + 0.5) / r];
  const common = { manning: 0.025, coriolis: 6e-5, skip: input.skip };
  const parent = await Simulation.create(device, { nx: pnx, ny: pny, dx: pdx, dy: pdx, z: pz, ...common,
    bc: { west: 'radiate', east: 'wall', south: 'wall', north: 'wall' } });
  const child = await Simulation.create(device, { nx: cnx, ny: cny, dx: cdx, dy: cdx, z: cz, ...common,
    bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
  parent.setBoundaryEta(new Float32Array(2 * (pnx + pny)));
  parent.setState(start(pz, pnx, pAt));
  child.setState(start(cz, cnx, cAt));
  parent.setStaticForcing(forcing(pnx, pny, pAt));
  child.setStaticForcing(forcing(cnx, cny, cAt));
  const nest = await Nest.link(device, parent, { x0: 0, y0: 0, dx: pdx, nx: pnx, ny: pny },
    child, { x0: ci0 * pdx, y0: cj0 * pdx, dx: cdx, nx: cnx, ny: cny }, { maxLead: input.live ? 60 : undefined });
  nest.prime();
  // tiles idle by the rule in swe.wgsl `idle`, from the water bits
  const idleTiles = async (sim: Simulation) => {
    const { act, tilesX, tilesY } = await sim.readSkip();
    const a = (x: number, y: number) => act[y * tilesX + x];
    const out = new Set<number>();
    for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
      if (x * 16 < 4 || y * 16 < 4 || x * 16 + 20 > sim.nx || y * 16 + 20 > sim.ny) continue;
      if ((a(x, y) & 1) || (a(x - 1, y) & 4) || (a(x + 1, y) & 2) || (a(x, y - 1) & 16) || (a(x, y + 1) & 8)
        || (a(x - 1, y - 1) & 256) || (a(x + 1, y - 1) & 128) || (a(x - 1, y + 1) & 64) || (a(x + 1, y + 1) & 32)) continue;
      out.add(y * tilesX + x);
    }
    return out;
  };
  const tEnd = 5400, early = 300;
  let idle0: [Set<number>, Set<number>] | undefined;
  let frames = 0;
  if (input.live) {
    let target = 0;
    let seed = input.live >>> 0;
    const rand = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return 1 + Math.floor((seed / 2 ** 32) * n); };
    for (;;) {
      // as the web app does: stop only on a sample mark (a stop elsewhere cuts a step short)
      target = Math.min(tEnd, target + rand(90));
      const mark = Math.min(tEnd, Math.ceil(target / 60 - 1e-9) * 60);
      const enc = device.createCommandEncoder();
      parent.encodeUntil(enc, mark, rand(12));
      nest.encodeSample(enc);
      child.encodeUntil(enc, mark, rand(36));
      device.queue.submit([enc.finish()]);
      frames++;
      if (!idle0 && (await child.readControl()).t >= early) idle0 = [await idleTiles(parent), await idleTiles(child)];
      if (frames % 10 === 0 && (await child.readControl()).t >= tEnd - 1e-3) break;
      if (frames > 1e5) throw new Error('never reached the end');
    }
  } else {
    for (let t = 60; t <= tEnd + 1e-6; t += 60) {
      await parent.runUntil(t, 'auto');
      nest.sample();
      await child.runUntil(t, 'auto');
      if (!idle0 && t >= early) idle0 = [await idleTiles(parent), await idleTiles(child)];
    }
  }
  const grab = async (sim: Simulation, before: Set<number>) => {
    const [s, st, c, late, sk] = await Promise.all([sim.readState(), sim.readStats(), sim.readControl(), idleTiles(sim), sim.readSkip()]);
    return { eta: b64(s.eta), hu: b64(s.hu), hv: b64(s.hv), stats: b64(st), t: c.t, tComp: c.tComp, steps: c.steps, bad: c.bad,
      idleEarly: before.size, idleLate: late.size, flooded: [...before].filter((k) => !late.has(k)).length,
      heldGates: sk.held ? 1 : 0 };
  };
  const out = { parent: await grab(parent, idle0![0]), child: await grab(child, idle0![1]), frames };
  for (const x of [nest, parent, child]) x.destroy();
  return out;
};

// A step that ends at a limit can land a rounding short of it (here forced through the clock's
// running compensation), leaving a tiny step to close the gap. A run must not end, and a nest
// must not take its next sample, before that tiny step, or the result depends on where a batch
// of steps happened to end. Each interval here is one step long, so every step lands on a limit.
window.shortLanding = async () => {
  const L = 1024, ulp = 2 ** -13;   // spacing of float32 just below 1024 is ulp / 2
  const lake = (n: number) => new Float32Array(n * n).fill(-10);
  // one grid: a step from L - 1 with compensation 2 ulp lands at L - ulp
  const one = await Simulation.create(device, { nx: 32, ny: 32, dx: 100, dy: 100, z: lake(32) });
  one.setState(new Float32Array(32 * 32), undefined, undefined, L - 1, ulp);
  const c1 = await one.runUntil(L, 1);
  one.destroy();
  const nested = async (live: boolean): Promise<ShortRun> => {
    const pn = 20, cn = 30, cdx = 100 / 3;
    const parent = await Simulation.create(device, { nx: pn, ny: pn, dx: 100, dy: 100, z: lake(pn), manning: 0.02 });
    const child = await Simulation.create(device, { nx: cn, ny: cn, dx: cdx, dy: cdx, z: lake(cn), manning: 0.02,
      bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
    const peta = new Float32Array(pn * pn).map((_, k) => 0.3 * Math.exp(-(((k % pn) - 4) ** 2 + (Math.floor(k / pn) - 10) ** 2) / 6));
    parent.setState(peta, undefined, undefined, L - 1);
    child.setState(new Float32Array(cn * cn), undefined, undefined, L - 1, ulp);
    const nest = await Nest.link(device, parent, { x0: 0, y0: 0, dx: 100, nx: pn, ny: pn },
      child, { x0: 500, y0: 500, dx: cdx, nx: cn, ny: cn }, live ? { maxLead: 1 } : {});
    nest.prime();
    const end = L + 12;
    let frames = 0;
    if (live) {
      // the child gets one step a frame, so its batch ends right after each landing
      let mark = L - 1;
      for (;;) {
        mark = Math.min(end, mark + 1);
        const enc = device.createCommandEncoder();
        parent.encodeUntil(enc, mark, 4);
        nest.encodeSample(enc);
        child.encodeUntil(enc, mark, 1);
        device.queue.submit([enc.finish()]);
        frames++;
        const c = await child.readControl();
        if (c.t >= end && c.dt === 0) break;
        if (frames > 500) throw new Error('never reached the end');
      }
    } else {
      for (let t = L; t <= end; t++) {
        await parent.runUntil(t, 'auto');
        nest.sample();
        await child.runUntil(t, 'auto');
      }
    }
    const [s, c] = await Promise.all([child.readState(), child.readControl()]);
    for (const x of [nest, parent, child]) x.destroy();
    return { t: c.t, steps: c.steps, eta: b64(s.eta), frames };
  };
  return { single: { t: c1.t, steps: c1.steps }, lock: await nested(false), live: await nested(true) };
};

// Three grids nested in a chain, as Gulf -> bay -> street: a wave raised in the outer grid
// runs through the middle one into the inner. The middle grid is a child and a parent at
// once (two time limits). Lockstep chunks and seeded random live frames must agree exactly.
window.nest3 = async (input) => {
  const flat = (n: number, d: number) => new Float32Array(n).fill(-d);
  const P = await Simulation.create(device, { nx: 90, ny: 60, dx: 300, dy: 300, z: flat(90 * 60, 12), manning: 0.02 });
  const M = await Simulation.create(device, { nx: 90, ny: 60, dx: 100, dy: 100, z: flat(90 * 60, 10), manning: 0.02,
    bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
  // the inner grid: a sloping shore with a dry strip, so it floods as the wave arrives
  const cn = 96, cdx = 25;
  const cz = new Float32Array(cn * cn).map((_, k) => -6 + 7.5 * ((k % cn) / cn));
  const C = await Simulation.create(device, { nx: cn, ny: cn, dx: cdx, dy: cdx, z: cz, manning: 0.02,
    bc: { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, nested: true });
  const peta = new Float32Array(90 * 60).map((_, k) => 0.8 * Math.exp(-(((k % 90) - 20) ** 2 + (Math.floor(k / 90) - 30) ** 2) / 20));
  P.setState(peta);
  M.setState(new Float32Array(90 * 60));
  C.setState(cz.map((z) => Math.max(0, z)));
  const lead = input.live ? 30 : undefined;
  // middle grid covers outer cells [30, 60) x [15, 35); inner covers middle cells [30, 54) x [18, 42)
  const n1 = await Nest.link(device, P, { x0: 0, y0: 0, dx: 300, nx: 90, ny: 60 }, M, { x0: 9000, y0: 4500, dx: 100, nx: 90, ny: 60 }, { maxLead: lead });
  const n2 = await Nest.link(device, M, { x0: 9000, y0: 4500, dx: 100, nx: 90, ny: 60 }, C, { x0: 12000, y0: 6300, dx: cdx, nx: cn, ny: cn }, { maxLead: lead });
  n1.prime();
  n2.prime();
  const tEnd = 1800, chunk = 30;
  let frames = 0;
  if (input.live) {
    let seed = input.live >>> 0;
    const rand = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return 1 + Math.floor((seed / 2 ** 32) * n); };
    let target = 0;
    for (;;) {
      target = Math.min(tEnd, target + rand(60));
      const mark = Math.min(tEnd, Math.ceil(target / chunk - 1e-9) * chunk);
      const enc = device.createCommandEncoder();
      P.encodeUntil(enc, mark, rand(6));
      n1.encodeSample(enc);
      M.encodeUntil(enc, mark, rand(12));
      n2.encodeSample(enc);
      C.encodeUntil(enc, mark, rand(40));
      device.queue.submit([enc.finish()]);
      frames++;
      if (frames % 8 === 0) {
        const c = await C.readControl();
        if (c.t >= tEnd && c.dt === 0) break;
      }
      if (frames > 20000) throw new Error('never reached the end');
    }
  } else {
    for (let t = chunk; t <= tEnd; t += chunk) {
      await P.runUntil(t, 'auto');
      n1.sample();
      await M.runUntil(t, 'auto');
      n2.sample();
      await C.runUntil(t, 'auto');
    }
  }
  const [cs, ms, cc, mc, pc, cst] = await Promise.all([C.readState(), M.readState(), C.readControl(), M.readControl(), P.readControl(), C.readStats()]);
  let childMax = -1e9;
  for (let k = 0; k < cn * cn; k++) childMax = Math.max(childMax, cst[4 * k] - Math.max(0, cz[k]));
  for (const x of [n2, n1, C, M, P]) x.destroy();
  return { child: b64(cs.eta), mid: b64(ms.eta), t: [pc.t, mc.t, cc.t], steps: [pc.steps, mc.steps, cc.steps], bad: pc.bad + mc.bad + cc.bad, frames, childMax };
};

window.harnessReady = true;
