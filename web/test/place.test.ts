// A pin lands in the cell it was put in: the click undoes the drawing, and the gauges'
// positions give the cells the validation scores.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toUTM17 } from '../src/geo.ts';
import { cellAt, feet, parsePlace, pick, reading, say, unproject } from '../src/pin/place.ts';
import { lookAt, multiply, perspective, project } from '../src/render/math.ts';

const BAY = { nx: 438, ny: 672, dx: 150, x0: 301950, y0: 3020250 };
const W = 1440, H = 900;
const view = (distance: number, pitch: number, yaw: number) => {
  const horiz = Math.sin(pitch) * distance;
  const eye = [Math.sin(yaw) * -horiz, -Math.cos(yaw) * horiz, Math.cos(pitch) * distance];
  return multiply(perspective(0.75, W / H, distance * 0.02, distance * 30), lookAt(eye, [0, 0, 0], [Math.sin(yaw), Math.cos(yaw), 0]));
};

test('unproject undoes project at any height, tilt and turn', () => {
  for (const [d, pitch, yaw] of [[95_000, 0.8, 0.15], [2_000, 1.25, -2], [1_150_000, 0.5, 0], [900, 0, 1]]) {
    const m = view(d, pitch, yaw);
    for (const [fx, fy, fz] of [[0, 0, 0], [0.1, -0.12, 0.001], [-0.2, 0.15, 0.002]]) {
      const p = [fx * d, fy * d, fz * d];
      const s = project(m, p, W, H)!;
      const back = unproject(m, s[0], s[1], W, H, p[2])!;
      assert.ok(Math.hypot(back[0] - p[0], back[1] - p[1]) < d * 1e-4, `${d}: ${back} against ${p}`);
    }
  }
});

test('a pixel above the horizon is no place', () => {
  assert.equal(unproject(view(95_000, 1.25, 0), W / 2, -400, W, H, 0), null);
});

test('pick finds the ground where the ground is drawn stretched', () => {
  const m = view(95_000, 0.8, 0.15), height = (x: number, y: number) => 25 * (5 + x / 4000 + Math.sin(y / 3000));
  const p = [9_000, -7_000];
  const s = project(m, [...p, height(p[0], p[1])], W, H)!;
  const back = pick(m, s[0], s[1], W, H, height)!;
  assert.ok(Math.hypot(back[0] - p[0], back[1] - p[1]) < 20, `${back}`);
});

test('the middles of the cells the validation scores fall in those cells', () => {
  // cell numbers and their latitude and longitude, from the bay grid's own layers
  for (const [cell, lat, lon] of [[110667, 27.638404846, -82.564277649], [150047, 27.759529114, -82.626884460],
    [181632, 27.857847214, -82.553703308], [197043, 27.906562805, -82.430961609], [222184, 27.980314255, -82.833000183]]) {
    assert.equal(cellAt(BAY, ...toUTM17(lat, lon)), cell);
  }
  assert.equal(cellAt(BAY, BAY.x0 - 1, BAY.y0 + 10), -1);
  assert.equal(cellAt(BAY, BAY.x0 + 438 * 150, BAY.y0 + 10), -1);
});

test('typed places', () => {
  for (const s of ['27.811, -82.604', '27.811 -82.604', ' 27.811,-82.604 ', '27.811° N, 82.604° W', '27.811N 82.604W', '27.811, −82.604']) {
    assert.deepEqual(parsePlace(s), [27.811, -82.604], s);
  }
  for (const s of ['', '27.811', 'Tampa', '95, -82', '27.8, -182', '27.8, -82, 3', '27.8.1, -82']) assert.equal(parsePlace(s), null, s);
});

test('depth on land, level in open water', () => {
  assert.deepEqual(reading(1.2, 1.2), { land: true, value: 0 });
  assert.deepEqual(reading(-3, -0.4), { land: false, value: -0.4 });
  assert.equal(say(true, 0.01), 'dry');
  assert.equal(say(true, 0.97), '3 ft 2 in (0.97 m)');
  assert.equal(say(false, -0.4), '−1 ft 4 in (−0.40 m)');
  assert.equal(feet(0.3048 * 1.999), '2 ft 0 in');
});
