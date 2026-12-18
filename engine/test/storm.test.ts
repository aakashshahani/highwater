// The GPU storm forcing against ref/storm.py `fields` for Helene.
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

describe('storm forcing on the GPU', () => {
  for (const file of ['storm_helene', 'storm_helene_zijlema']) it(`${file}: matches the reference pressure and wind stress across the Gulf at three times`, async () => {
    const fx = JSON.parse(readFileSync(join(__dirname, 'fixtures', `${file}.json`), 'utf8'));
    const times = fx.cases.map((c: { t_rel: number }) => c.t_rel);
    const out = (await harness.page.evaluate((input) => window.stormFields(input),
      { asset: fx.asset, epoch0: fx.epoch0, nx: fx.nx, ny: fx.ny, lat: fx.lat, lon: fx.lon, times } as never)) as string[];
    const errs: string[] = [];
    for (const [i, c] of fx.cases.entries()) {
      const F = f32(out[i]);
      const p = f32(c.p), tx = f32(c.tauX), ty = f32(c.tauY);
      const tauMax = Math.max(...tx.map(Math.abs), ...ty.map(Math.abs));
      let pErr = 0, tErr = 0;
      for (let k = 0; k < p.length; k++) {
        pErr = Math.max(pErr, Math.abs(F[4 * k] - p[k]));
        tErr = Math.max(tErr, Math.abs(F[4 * k + 1] - tx[k]), Math.abs(F[4 * k + 2] - ty[k]));
      }
      errs.push(`t=${c.t_rel}s: pressure off by ${pErr.toFixed(3)} Pa, stress by ${(tErr / tauMax).toExponential(1)} of peak`);
      expect(pErr).toBeLessThan(1);             // Pa, out of ~100,000 (float32)
      expect(tErr / tauMax).toBeLessThan(1e-3);  // relative to the storm's peak stress
    }
    console.log(errs.join(' | '));
  });
});
