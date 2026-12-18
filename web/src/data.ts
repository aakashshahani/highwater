// Loading the grids and storms the app ships with (copied into public/data by
// scripts/prepare.mjs from the pipeline's output).
export interface Grid {
  name: string;
  nx: number;
  ny: number;
  dx: number;
  x0: number;   // south-west corner, UTM 17N metres
  y0: number;
  z: Float32Array;
  lat: Float32Array;
  lon: Float32Array;
}

const BASE = `${import.meta.env.BASE_URL}data/`;

export async function loadJSON<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error(`could not load ${path} (${r.status})`);
  return r.json() as Promise<T>;
}

export async function loadGrid(name: string): Promise<Grid> {
  const meta = await loadJSON<{ nx: number; ny: number; dx: number; x0: number; y0: number }>(`grids/${name}.json`);
  const r = await fetch(`${BASE}grids/${name}.bin`);
  if (!r.ok) throw new Error(`could not load grid ${name}`);
  const all = new Float32Array(await r.arrayBuffer());
  const n = meta.nx * meta.ny;
  return { name, ...meta, z: all.subarray(0, n), lat: all.subarray(n, 2 * n), lon: all.subarray(2 * n, 3 * n) };
}
