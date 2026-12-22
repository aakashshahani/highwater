// A moved storm is the same storm: positions move by exactly the distance asked, and its
// forward speed (as the GPU forcing derives it from the track) is unchanged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { shiftStorm } from '../src/whatif/shift.ts';

// Milton's real track from data/out/storms (git-ignored), with the long wind-profile blob cut short
const R = 6371000, rad = Math.PI / 180;
const milton = JSON.parse(readFileSync(new URL('./fixtures/milton-2024-track.json', import.meta.url), 'utf8'));
const km = (la1: number, lo1: number, la2: number, lo2: number) => {
  const a = Math.sin(((la2 - la1) * rad) / 2) ** 2 + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin(((lo2 - lo1) * rad) / 2) ** 2;
  return (2 * R * Math.asin(Math.sqrt(a))) / 1000;
};

test('every fix moves by the distance asked', () => {
  for (const [n, e] of [[50, 0], [0, -40], [30, 30]]) {
    const m = shiftStorm(milton, n, e);
    for (let k = 0; k < milton.t.length; k++) {
      const north = (m.lat[k] - milton.lat[k]) * rad * R / 1000;
      const east = (m.lon[k] - milton.lon[k]) * rad * R * Math.cos(m.lat[k] * rad) / 1000;
      assert.ok(Math.abs(north - n) < 1e-6 && Math.abs(east - e) < 1e-6, `fix ${k}: ${north}, ${east}`);
      assert.ok(Math.abs(km(milton.lat[k], milton.lon[k], m.lat[k], m.lon[k]) - Math.hypot(n, e)) < 0.5);
    }
  }
});

test('forward speed and everything but position are unchanged', () => {
  const m = shiftStorm(milton, 60, 0);
  for (let k = 0; k < milton.t.length; k++) {
    // storm.wgsl: vt_n = radians(dlat) R, vt_e = radians(dlon) R cos(lat)
    assert.ok(Math.abs(m.dlat[k] - milton.dlat[k]) < 1e-15);
    const e0 = milton.dlon[k] * rad * R * Math.cos(milton.lat[k] * rad);
    const e1 = m.dlon[k] * rad * R * Math.cos(m.lat[k] * rad);
    assert.ok(Math.abs(e1 - e0) < 1e-9, `fix ${k}: ${e0} vs ${e1}`);
  }
  for (const f of ['t', 'vmax', 'pc', 'pn', 'rmw', 'profiles', 'profile_n', 'profile_r0', 'profile_r1'] as const) assert.deepEqual(m[f], milton[f]);
});

test('refuses a shift that is not a number', () => {
  assert.throws(() => shiftStorm(milton, Number.NaN, 0));
});
