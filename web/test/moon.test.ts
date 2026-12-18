// The moon against dates any almanac gives: phases (to the minute, published by USNO)
// and where a full moon stands at local midnight.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moonAt } from '../src/moon.ts';

const at = (iso: string) => Date.parse(iso) / 1000;
const TAMPA = [27.95, -82.46] as const;

test('lit fraction at the 2024 phases (USNO times)', () => {
  assert.ok(moonAt(at('2024-09-18T02:34:00Z'), ...TAMPA).illuminated > 0.98, 'full moon');
  assert.ok(moonAt(at('2024-10-02T18:49:00Z'), ...TAMPA).illuminated < 0.02, 'new moon');
  assert.ok(Math.abs(moonAt(at('2024-10-10T18:55:00Z'), ...TAMPA).illuminated - 0.5) < 0.05, 'first quarter');
  assert.ok(Math.abs(moonAt(at('2024-09-24T18:50:00Z'), ...TAMPA).illuminated - 0.5) < 0.05, 'last quarter');
});

test('a full moon is high in the south near local midnight and below the horizon at noon', () => {
  const night = moonAt(at('2024-09-18T05:30:00Z'), ...TAMPA);   // 1:30 am EDT
  assert.ok(night.altitude > 50 * Math.PI / 180, `altitude ${night.altitude}`);
  const az = night.azimuth * 180 / Math.PI;
  assert.ok(az > 150 && az < 210, `azimuth ${az}`);
  assert.ok(moonAt(at('2024-09-18T17:30:00Z'), ...TAMPA).altitude < 0, 'noon');
});

test('direction is a unit vector that agrees with altitude and azimuth', () => {
  for (let h = 0; h < 48; h += 5) {
    const m = moonAt(at('2024-09-26T00:00:00Z') + h * 3600, ...TAMPA);
    const [e, n, u] = m.direction;
    assert.ok(Math.abs(Math.hypot(e, n, u) - 1) < 1e-12);
    assert.ok(Math.abs(Math.asin(u) - m.altitude) < 1e-12);
    assert.ok(m.azimuth >= 0 && m.azimuth < 2 * Math.PI);
  }
});

test('a full moon rises in the east at dusk and sets in the west at dawn', () => {
  const dusk = moonAt(at('2024-09-18T00:30:00Z'), ...TAMPA);    // 8:30 pm EDT
  const dawn = moonAt(at('2024-09-18T10:30:00Z'), ...TAMPA);    // 6:30 am EDT
  const deg = (r: number) => r * 180 / Math.PI;
  assert.ok(deg(dusk.altitude) > 0 && deg(dusk.altitude) < 25 && Math.abs(deg(dusk.azimuth) - 95) < 20, `dusk ${deg(dusk.altitude)} ${deg(dusk.azimuth)}`);
  assert.ok(deg(dawn.altitude) > 0 && deg(dawn.altitude) < 25 && Math.abs(deg(dawn.azimuth) - 265) < 20, `dawn ${deg(dawn.altitude)} ${deg(dawn.azimuth)}`);
  assert.ok(dusk.direction[0] > 0.9 && dawn.direction[0] < -0.9);
});
