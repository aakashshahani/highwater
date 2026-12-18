// One-way nesting: still water stays still across the nested edge, and a wave that
// crosses into the child matches what the parent computes for the same water.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness, openHarness } from './browser';

const f32 = (s: string) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};

let harness: Harness;
beforeAll(async () => { harness = await openHarness(); }, 120_000);
afterAll(async () => { await harness?.close(); });

const run = (input: { ratio: number; hump: number; tEnd: number; chunk: number; velocity?: boolean }) =>
  harness.page.evaluate((x) => window.nestTest(x), input as never) as Promise<{
    parentEta: string; childEta: string; childHu: string; pnx: number; cnx: number; cny: number; ci0: number; cj0: number;
  }>;

/** The child's surface averaged back onto the parent cells it covers. */
function coarsen(o: Awaited<ReturnType<typeof run>>, ratio: number) {
  const c = f32(o.childEta);
  const w = o.cnx / ratio, h = o.cny / ratio;
  const out = new Float64Array(w * h);
  for (let j = 0; j < o.cny; j++) for (let i = 0; i < o.cnx; i++) {
    out[Math.floor(j / ratio) * w + Math.floor(i / ratio)] += c[j * o.cnx + i] / (ratio * ratio);
  }
  return { out, w, h };
}

describe('nesting', () => {
  it('keeps still water still across the nested edge (child 3x finer)', async () => {
    const o = await run({ ratio: 3, hump: 0, tEnd: 1200, chunk: 60 });
    const eta = f32(o.childEta), hu = f32(o.childHu);
    expect(Math.max(...eta.map(Math.abs))).toBeLessThan(1e-6);
    expect(Math.max(...hu.map(Math.abs))).toBeLessThan(1e-6);
  });

  /** Largest difference between the child (averaged to parent cells) and the parent. */
  async function waveError(ratio: number, chunk: number) {
    // the hump starts outside the child; after 400 s its front has crossed the child
    const o = await run({ ratio, hump: 0.5, tEnd: 400, chunk });
    const p = f32(o.parentEta);
    const { out, w, h } = coarsen(o, ratio);
    let err = 0, peak = 0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const pv = p[(o.cj0 + j) * o.pnx + o.ci0 + i];
      peak = Math.max(peak, Math.abs(pv));
      err = Math.max(err, Math.abs(out[j * w + i] - pv));
    }
    expect(peak).toBeGreaterThan(0.02); // the wave really is inside the child
    return err / peak;
  }

  it('reproduces the parent exactly in the limit: same cells, error shrinks with the sampling interval', async () => {
    const e30 = await waveError(1, 30);
    const e10 = await waveError(1, 10);
    const e5 = await waveError(1, 5);
    console.log(`same resolution: ${(100 * e30).toFixed(2)}% at 30 s, ${(100 * e10).toFixed(2)}% at 10 s, ${(100 * e5).toFixed(2)}% at 5 s`);
    expect(e10).toBeLessThan(e30);
    expect(e5).toBeLessThan(e10);
    expect(e5).toBeLessThan(0.01);
  });

  it('a 3x finer child stays close to its parent (the rest is the finer grid resolving more)', async () => {
    const e = await waveError(3, 5);
    console.log(`3x finer: ${(100 * e).toFixed(2)}% of the wave`);
    expect(e).toBeLessThan(0.12);
  });
});
