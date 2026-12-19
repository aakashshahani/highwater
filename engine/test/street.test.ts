// A street grid's starting water from its parent: the parent's level fills low ground joined
// to open water, never a pond behind higher ground, and a dry parent cell's land height never
// counts as a water level.
import { describe, expect, it } from 'vitest';
import { startFromParent } from '../src/street';

// parent: 4 x 4 cells of 100 m; the west half is sea 2 m deep at +0.5 m, the east half land at
// 1 m (dry: its surface is its ground)
const pz = new Float32Array(16).map((_, k) => (k % 4 < 2 ? -2 : 1));
const peta = pz.map((z) => (z < 0 ? 0.5 : z));
const parent = { nx: 4, ny: 4, x0: 0, y0: 0, dx: 100, z: pz, eta: peta };

// child: 40 x 40 cells of 10 m over the same square. West of x = 150 m: sea floor -1 m. Then
// low ground at 0.2 m, a ridge at 1.0 m (x 250-270), and behind it a pond floor at -0.5 m.
const nx = 40;
const cz = new Float32Array(nx * nx).map((_, k) => {
  const x = (k % nx) * 10 + 5;
  return x < 150 ? -1 : x < 250 ? 0.2 : x < 270 ? 1.0 : x < 330 ? -0.5 : 0.8;
});
const eta = startFromParent(parent, { nx, ny: nx, x0: 0, y0: 0, dx: 10, z: cz });
const at = (x: number, y = 200) => eta[Math.floor(y / 10) * nx + Math.floor(x / 10)];

describe('a street grid starts from its parent', () => {
  it('fills the sea and low ground joined to it to the parent sea level', () => {
    expect(at(55)).toBeCloseTo(0.5, 6);
    expect(at(205)).toBeCloseTo(0.5, 6);   // low ground (0.2 m) behind no barrier
  });
  it('leaves higher ground dry and a pond behind it at 0 m', () => {
    expect(at(255)).toBe(1.0);              // the ridge stands above the water
    expect(at(305)).toBe(0);                // the pond keeps its own level, not the sea's
    expect(at(355)).toBeCloseTo(0.8, 6);   // dry land: its own height
  });
  it('takes the level from wet parent cells only (not the land next to them)', () => {
    // between a sea cell (0.5) and a land cell (1.0) a plain bilinear level would be 0.75
    expect(at(205)).not.toBeCloseTo(0.75, 2);
  });
});
