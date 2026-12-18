// Loaded in headless Chrome by test/browser.ts. Exposes functions the Node side calls.
import { Simulation, type Edge } from '../src/engine';
import { StormForcing, type StormAsset } from '../src/storm';

declare global {
  interface Window {
    harnessReady: boolean;
    adapterInfo: string;
    runFixture: (fx: FixtureInput) => Promise<FixtureOutput>;
    stormFields: (input: StormInput) => Promise<string[]>;
    runHindcast: (input: HindcastInput) => Promise<HindcastOutput>;
  }
}

export interface FixtureInput {
  nx: number; ny: number; dx: number; dy: number; order: 1 | 2; cfl: number; dt_max: number | null;
  t_end: number; bc: Record<string, Edge>; manning: number | null; coriolis: number | null;
  z: string; eta0: string; hu0: string; hv0: string; forcing: Record<string, string>; bndEta?: number;
}
export interface StormInput { asset: StormAsset; epoch0: number; nx: number; ny: number; lat: string; lon: string; times: number[] }
export interface HindcastInput {
  nx: number; ny: number; dx: number; z: string; lat: string; lon: string; manning: number;
  bc: Record<string, Edge>; asset: StormAsset; epoch0: number; tEnd: number; every: number; probes: number[]; ramp: number;
}
export interface HindcastOutput { times: number[]; probes: number[][]; etaMax: string; tMax: string; steps: number; ms: number }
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
window.adapterInfo = `${adapter!.info.vendor} ${adapter!.info.architecture} ${adapter!.info.description}`;

window.runFixture = async (fx) => {
  const sim = await Simulation.create(device, {
    nx: fx.nx, ny: fx.ny, dx: fx.dx, dy: fx.dy, z: f32(fx.z), order: fx.order, cfl: fx.cfl,
    dtMax: fx.dt_max ?? Infinity, bc: fx.bc, manning: fx.manning ?? 0, coriolis: fx.coriolis ?? 0,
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
  const sim = await Simulation.create(device, {
    nx: input.nx, ny: input.ny, dx: input.dx, dy: input.dx, z, manning: input.manning, coriolis, bc: input.bc,
  });
  const storm = await StormForcing.attach(device, sim, input.asset, lat, f32(input.lon), { epoch0: input.epoch0, ramp: input.ramp });
  sim.setState(z.map((zz) => Math.max(0, zz)));
  const times: number[] = [];
  const probes: number[][] = input.probes.map(() => []);
  const t0 = performance.now();
  let steps = 0;
  for (let t = input.every; t <= input.tEnd + 1e-6; t += input.every) {
    const c = await sim.runUntil(t, 200);
    steps = c.steps;
    const state = await sim.readState();
    times.push(c.t);
    input.probes.forEach((k, i) => probes[i].push(state.eta[k]));
  }
  const stats = await sim.readStats();
  const etaMax = new Float32Array(n);
  const tMax = new Float32Array(n);
  for (let k = 0; k < n; k++) { etaMax[k] = stats[4 * k]; tMax[k] = stats[4 * k + 1]; }
  const ms = performance.now() - t0;
  storm.destroy();
  sim.destroy();
  return { times, probes, etaMax: b64(etaMax), tMax: b64(tMax), steps, ms };
};

window.harnessReady = true;
