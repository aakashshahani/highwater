// A packed checkpoint unpacks to exactly the state that was packed, every bit, including
// values that arithmetic would disturb (-0, NaN payloads, subnormals), and against the wrong
// bed it does not come back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bedHash, pack, unpack } from '../src/pack.ts';

function grid(n: number, seed: number) {
  let s = seed;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
  const z = new Float32Array(n).map(() => (r() - 0.5) * 40);
  const eta = z.map((zz) => (r() < 0.4 ? zz : Math.max(zz, 0) + r()));   // dry land holds its bed exactly
  const hu = new Float32Array(n).map(() => (r() < 0.4 ? 0 : (r() - 0.5) * 3));
  const hv = new Float32Array(n).map(() => (r() - 0.5) * 3);
  const stats = new Float32Array(4 * n).map(() => r() * 100);
  // awkward bit patterns
  hu[0] = -0; hv[1] = 1e-42; stats[2] = -1; eta[3] = z[3];
  new Uint32Array(stats.buffer)[5] = 0x7fc01234;   // a NaN with a payload
  return { z, state: { eta, hu, hv, stats } };
}

const bits = (a: Float32Array) => Array.from(new Uint32Array(a.buffer, a.byteOffset, a.length));

test('unpack(pack(x)) is x, bit for bit, for two grids of different sizes', () => {
  const g = [grid(1000, 1), grid(357, 2)];
  const back = unpack(pack(g), g.map((x) => x.z));
  g.forEach((x, i) => {
    for (const k of ['eta', 'hu', 'hv', 'stats'] as const) assert.deepEqual(bits(back[i][k]), bits(x.state[k]), `${k} of grid ${i}`);
  });
});

test('dry land packs to zeros (the point of storing the surface XOR the bed)', () => {
  const n = 4000, g = grid(n, 3);
  const p = pack([g]);
  // the surface is the first n values of each of the four byte planes (7n values each)
  let zeros = 0;
  for (let b = 0; b < 4; b++) for (let i = 0; i < n; i++) if (p[b * 7 * n + i] === 0) zeros++;
  assert.ok(zeros > 0.35 * 4 * n, `${zeros} of ${4 * n} surface bytes are zero`);
});

test('a different bed gives a different hash and a different state', () => {
  const g = grid(500, 4);
  const other = g.z.map((v) => v + 1);
  assert.notEqual(bedHash(g.z), bedHash(other));
  const back = unpack(pack([g]), [other]);
  assert.notDeepEqual(bits(back[0].eta), bits(g.state.eta));
  assert.throws(() => unpack(pack([g]).subarray(4), [g.z]), /bytes, expected/);
});
