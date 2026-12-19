// Starting a nested street grid partway through a storm, from its parent's state at that
// moment. The parent's water level (bilinear over its wet cells only: a dry cell's "surface"
// is its land) fills every street cell below it that is joined to open water, meaning a parent
// cell at least 0.3 m deep. Other cells below 0 m hold water to 0 m, as the parent's own
// start does (ponds); the rest are dry. There are no currents at the start: the nest brings
// them in through the edges, so a street run should start well before water reaches land.

export interface GridGeom { nx: number; ny: number; x0: number; y0: number; dx: number }

const WET = 0.05;     // parent depth that counts as water (nest.wgsl H_WET)
const OPEN = 0.3;     // parent depth that counts as open water to fill from

export function startFromParent(parent: GridGeom & { eta: Float32Array; z: Float32Array }, child: GridGeom & { z: Float32Array }): Float32Array {
  const { nx, ny } = child;
  const level = new Float32Array(nx * ny).fill(NaN);
  const open = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = child.x0 + (i + 0.5) * child.dx, y = child.y0 + (j + 0.5) * child.dx;
      // parent cell coordinates (centres at integer + 0.5)
      const fx = (x - parent.x0) / parent.dx - 0.5, fy = (y - parent.y0) / parent.dx - 0.5;
      const i0 = Math.floor(fx), j0 = Math.floor(fy);
      let sum = 0, w = 0;
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const pi = i0 + di, pj = j0 + dj;
        if (pi < 0 || pj < 0 || pi >= parent.nx || pj >= parent.ny) continue;
        const k = pj * parent.nx + pi;
        const wk = (di ? fx - i0 : 1 - (fx - i0)) * (dj ? fy - j0 : 1 - (fy - j0));
        if (parent.eta[k] - parent.z[k] > WET && wk > 0) { sum += wk * parent.eta[k]; w += wk; }
      }
      const k = j * nx + i;
      if (w > 0) level[k] = sum / w;
      const pi = Math.min(parent.nx - 1, Math.max(0, Math.floor(fx + 0.5))), pj = Math.min(parent.ny - 1, Math.max(0, Math.floor(fy + 0.5)));
      const pk = pj * parent.nx + pi;
      open[k] = parent.eta[pk] - parent.z[pk] > OPEN ? 1 : 0;
    }
  }
  // fill from open water through cells below the local level
  const eta = child.z.map((z) => Math.max(z, 0));
  const filled = new Uint8Array(nx * ny);
  const queue: number[] = [];
  const below = (k: number) => Number.isFinite(level[k]) && child.z[k] < level[k];
  for (let k = 0; k < nx * ny; k++) if (open[k] && below(k)) { filled[k] = 1; queue.push(k); }
  while (queue.length) {
    const k = queue.pop()!;
    const i = k % nx, j = (k - i) / nx;
    for (const n of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, j > 0 ? k - nx : -1, j < ny - 1 ? k + nx : -1]) {
      if (n >= 0 && !filled[n] && below(n)) { filled[n] = 1; queue.push(n); }
    }
  }
  for (let k = 0; k < nx * ny; k++) if (filled[k]) eta[k] = level[k];
  return eta;
}
