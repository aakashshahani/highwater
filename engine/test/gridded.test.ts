// Gridded (HRRR) forcing on the GPU against ref/gridded.py: time and space interpolation,
// both drag laws, the fade-in ramp, and the wind speed carried for the map.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness, openHarness } from './browser';

const f32 = (s: string) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};

let harness: Harness;
beforeAll(async () => { harness = await openHarness(); }, 120_000);
afterAll(async () => { await harness?.close(); });

describe('gridded forcing on the GPU', () => {
  const fx = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'gridded.json'), 'utf8'));
  for (const law of ['garratt_cap', 'zijlema2012']) {
    it(`${law}: matches the reference at three times`, async () => {
      const cases = fx.cases.filter((c: { law: string }) => c.law === law);
      const out = (await harness.page.evaluate((x) => window.griddedFields(x), {
        meta: fx.meta, data: fx.data, cell: fx.cell, epoch0: fx.epoch0, ramp: fx.ramp, law,
        times: cases.map((c: { t: number }) => c.t),
      } as never)) as string[];
      for (const [i, c] of cases.entries()) {
        const F = f32(out[i]);
        const p = f32(c.p), tx = f32(c.tauX), ty = f32(c.tauY), w = f32(c.w);
        const tauMax = Math.max(1e-6, ...tx.map(Math.abs), ...ty.map(Math.abs));
        for (let k = 0; k < p.length; k++) {
          expect(Math.abs(F[4 * k] - p[k])).toBeLessThan(0.5);
          expect(Math.abs(F[4 * k + 1] - tx[k]) / tauMax).toBeLessThan(1e-4);
          expect(Math.abs(F[4 * k + 2] - ty[k]) / tauMax).toBeLessThan(1e-4);
          expect(Math.abs(F[4 * k + 3] - w[k])).toBeLessThan(1e-3);
        }
      }
    });
  }
});
