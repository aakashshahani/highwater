// The engine skips work that cannot change anything: a held time step (waiting at a limit)
// and a tile of dry ground at rest with no water within reach (swe.wgsl clock, idle). The same
// runs with the skipping off must give the same water in every cell: the surface bit for bit,
// momentum and statistics as the same numbers (a momentum of -0 may read +0). And how steps
// fall into frames must not matter either: live frames as the web app steps give what
// lockstep chunks give.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SkipGrid, SkipOutput } from './harness';
import { type Harness, openHarness } from './browser';

let harness: Harness;
beforeAll(async () => { harness = await openHarness(); }, 120_000);
afterAll(async () => { await harness?.close(); });

const bytes = (s: string) => Buffer.from(s, 'base64');
const f32 = (s: string) => { const b = bytes(s); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const u32 = (s: string) => { const b = bytes(s); return new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

const run = (skip: boolean, live: number) =>
  harness.page.evaluate((input) => window.skipScenario(input), { skip, live } as never) as Promise<SkipOutput>;

/** Cells where two arrays differ: bit for bit, or as numbers (+0 equals -0). */
function differ(a: string, b: string, bits: boolean) {
  const x = bits ? u32(a) : f32(a), y = bits ? u32(b) : f32(b);
  let n = 0;
  for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) n++;
  return n;
}

function same(on: SkipGrid, off: SkipGrid) {
  expect(differ(on.eta, off.eta, true)).toBe(0);
  expect(differ(on.hu, off.hu, false)).toBe(0);
  expect(differ(on.hv, off.hv, false)).toBe(0);
  expect(differ(on.stats, off.stats, false)).toBe(0);
  expect([on.t, on.tComp, on.steps, on.bad]).toEqual([off.t, off.tComp, off.steps, 0]);
}

const runs = new Map<string, Promise<SkipOutput>>();
const get = (skip: boolean, live: number) => {
  const key = `${skip}:${live}`;
  if (!runs.has(key)) runs.set(key, run(skip, live));
  return runs.get(key)!;
};

describe('skipping held steps and idle dry tiles changes nothing', () => {
  for (const live of [0, 1]) {
    it(live ? 'live frames, as the web app steps' : 'lockstep chunks, as the validation runs', async () => {
      const on = await get(true, live);
      const off = await get(false, live);
      same(on.parent, off.parent);
      same(on.child, off.child);
      // the comparison means something only if tiles were skipped, and the flood then
      // reached some of them (each grid), and held steps were skipped
      for (const g of [on.parent, on.child]) {
        expect(g.idleEarly).toBeGreaterThan(5);
        expect(g.idleLate).toBeGreaterThan(0);
        expect(g.flooded).toBeGreaterThan(0);
      }
      expect(off.parent.idleEarly).toBe(on.parent.idleEarly);   // measured either way, used only when on
      expect(on.child.heldGates + on.parent.heldGates).toBeGreaterThan(0);
      expect(off.child.heldGates + off.parent.heldGates).toBe(0);
    }, 300_000);
  }
  it('a run and a nest wait for the tiny step after a step lands a rounding short of a limit', async () => {
    const r = await harness.page.evaluate(() => window.shortLanding());
    expect(r.single.t).toBe(1024);
    expect(r.single.steps).toBe(2);   // the landing step and the tiny one
    expect(r.live.frames).toBeGreaterThan(13);
    expect(r.lock.steps).toBeGreaterThan(13);   // a tiny step somewhere among 13 landings
    expect([r.live.t, r.live.steps]).toEqual([r.lock.t, r.lock.steps]);
    expect(differ(r.live.eta, r.lock.eta, true)).toBe(0);
  }, 120_000);

  // random step counts per frame, so a batch sometimes ends a rounding short of a limit
  it('live frames give what lockstep chunks give, however the steps fall into frames', async () => {
    const lock = await get(true, 0);
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const live = await get(true, seed);
      expect(live.frames).toBeGreaterThan(50);
      same(live.parent, lock.parent);
      same(live.child, lock.child);
    }
  }, 600_000);
});
