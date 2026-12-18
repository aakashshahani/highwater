// The GPU engine against the float64 reference solver (ref/swe.py) and exact solutions,
// on fixtures written by `python -m ref.fixtures`.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Edge } from '../src/engine';
import { type Harness, openHarness } from './browser';

interface Fixture {
  name: string; nx: number; ny: number; dx: number; dy: number; order: 1 | 2; cfl: number;
  dt_max: number | null; t_end: number; bc: Record<string, Edge>;
  manning: number | null; coriolis: number | null;
  z: string; eta0: string; hu0: string; hv0: string;
  forcing: Record<string, string>;
  ref: { eta: string; hu: string; hv: string; steps: number; t: number };
  exact: Record<string, string>;
}

const DIR = join(__dirname, 'fixtures');
const f32 = (s: string) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const load = (name: string): Fixture => JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'));

let harness: Harness;
beforeAll(async () => { harness = await openHarness(); }, 120_000);
afterAll(async () => { await harness?.close(); });

async function run(fx: Fixture, fused = true) {
  const needsEta = Object.values(fx.bc).includes('eta');
  const needsZero = Object.values(fx.bc).includes('radiate');
  const out = await harness.page.evaluate((input) => window.runFixture(input),
    { ...fx, fused, bndEta: needsEta ? 0.5 : needsZero ? 0 : undefined } as never) as { eta: string; hu: string; hv: string; t: number; steps: number };
  return { eta: f32(out.eta), hu: f32(out.hu), hv: f32(out.hv), t: out.t, steps: out.steps, z: f32(fx.z) };
}

const maxAbs = (a: Float32Array, b: Float32Array) => a.reduce((m, x, k) => Math.max(m, Math.abs(x - b[k])), 0);
const l1 = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let num = 0, den = 0;
  for (let k = 0; k < a.length; k++) { num += Math.abs(a[k] - b[k]); den += Math.abs(b[k]); }
  return num / den;
};

describe('engine vs reference solver', () => {
  it('has a fixture for every scenario', () => {
    expect(readdirSync(DIR).length).toBeGreaterThanOrEqual(9);
  });

  it('keeps a lake at rest exactly still over rough ground and an island, in float32', async () => {
    const fx = load('lake_at_rest');
    const r = await run(fx);
    expect(r.steps).toBe(fx.ref.steps);
    expect(maxAbs(r.hu, new Float32Array(r.hu.length))).toBeLessThan(1e-12);
    expect(maxAbs(r.hv, new Float32Array(r.hv.length))).toBeLessThan(1e-12);
    expect(maxAbs(r.eta, f32(fx.eta0))).toBeLessThan(1e-12);
  });

  for (const [name, exactBound] of [['dam_break_wet', 0.012], ['dam_break_dry', 0.02]] as const) {
    it(`${name}: matches the reference and the exact Riemann solution`, async () => {
      const fx = load(name);
      const r = await run(fx);
      const row = r.eta.slice(fx.nx, 2 * fx.nx);
      const refRow = f32(fx.ref.eta).slice(fx.nx, 2 * fx.nx);
      expect(l1(row, refRow)).toBeLessThan(1e-4);
      expect(l1(row, f32(fx.exact.h_row))).toBeLessThan(exactBound);
      expect(Math.min(...r.eta)).toBeGreaterThanOrEqual(0);
    });
  }

  it("Thacker's bowl: moving shoreline, one period", async () => {
    const fx = load('thacker');
    const r = await run(fx);
    const h = r.eta.map((e, k) => e - r.z[k]);
    const hRef = f32(fx.ref.eta).map((e, k) => e - r.z[k]);
    expect(l1(h, hRef)).toBeLessThan(2e-3);
    expect(l1(h, f32(fx.exact.h))).toBeLessThan(0.12);
    expect(Math.min(...h)).toBeGreaterThanOrEqual(0);
  });

  it('conserves mass in a closed basin with drying and friction', async () => {
    const fx = load('basin_drying');
    const r = await run(fx);
    const vol = (eta: Float32Array) => eta.reduce((s, e, k) => s + (e - r.z[k]), 0);
    const v0 = vol(f32(fx.eta0));
    expect(Math.abs(vol(r.eta) - v0) / v0).toBeLessThan(1e-5); // float32 sums
    expect(l1(r.eta.map((e, k) => e - r.z[k]), f32(fx.ref.eta).map((e, k) => e - r.z[k]))).toBeLessThan(1e-3);
  });

  for (const name of ['thacker', 'basin_drying', 'wind_channel', 'eta_boundary', 'radiate_boundary']) {
    it(`${name}: the fused tiled kernels give bit-identical results to the original four`, async () => {
      const fx = load(name);
      const a = await run(fx, true);
      const b = await run(fx, false);
      expect(a.steps).toBe(b.steps);
      expect(maxAbs(a.eta, b.eta)).toBe(0);
      expect(maxAbs(a.hu, b.hu)).toBe(0);
      expect(maxAbs(a.hv, b.hv)).toBe(0);
    });
  }

  it('stops a run loudly when the state goes non-finite', async () => {
    const fx = load('dam_break_wet');
    const eta = f32(fx.eta0);
    eta[fx.nx + 7] = NaN;
    const bad = { ...fx, eta0: Buffer.from(eta.buffer).toString('base64') };
    await expect(harness.page.evaluate((input) => window.runFixture(input), bad as never)).rejects.toThrow(/unhealthy/);
  });

  it('lets an outgoing wave leave through a radiating edge (reference reflects 0%)', async () => {
    const fx = load('radiate_boundary');
    const r = await run({ ...fx, bc: fx.bc } as Fixture);
    let reflected = 0;
    for (let i = fx.nx / 2; i < fx.nx; i++) reflected = Math.max(reflected, Math.abs(r.eta[fx.nx + i]));
    expect(reflected / 0.1).toBeLessThan(0.01);
    expect(l1(r.eta.slice(fx.nx, 2 * fx.nx).map(Math.abs), f32(fx.ref.eta).slice(fx.nx, 2 * fx.nx).map(Math.abs)) || 0).toBeLessThan(1);
  });

  for (const name of ['wind_channel', 'inertial', 'barometer', 'eta_boundary', 'radiate_boundary']) {
    it(`${name}: matches the reference`, async () => {
      const fx = load(name);
      const r = await run(fx);
      const ref = { eta: f32(fx.ref.eta), hu: f32(fx.ref.hu), hv: f32(fx.ref.hv) };
      const scaleQ = Math.max(1e-3, ...ref.hu.map(Math.abs), ...ref.hv.map(Math.abs));
      const scaleE = Math.max(1e-3, ...ref.eta.map((e, k) => Math.abs(e - f32(fx.eta0)[k])));
      expect(maxAbs(r.eta, ref.eta) / scaleE).toBeLessThan(2e-3);
      expect(maxAbs(r.hu, ref.hu) / scaleQ).toBeLessThan(2e-3);
      expect(maxAbs(r.hv, ref.hv) / scaleQ).toBeLessThan(2e-3);
    });
  }
});

describe('reading the GPU back', () => {
  it('reads single cells (gauge probes, now and highest) exactly as whole-grid reads do, and refuses bad indices', async () => {
    const r = await harness.page.evaluate(() => window.cellReads());
    expect(r.same).toBe(true);
    expect(r.rejected).toMatch(/indices/);
  });

  it('serves many reads of the same size at once, each with the right data', async () => {
    const r = await harness.page.evaluate(() => window.concurrentReads(64, 6));
    expect(r.errors).toEqual([]);
    expect(r.wrong).toBe(0);
  });
});
