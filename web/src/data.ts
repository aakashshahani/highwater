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
  /** night-lights brightness 0..1 (NASA Black Marble 2016), when the grid has it */
  light?: Float32Array;
}

const BASE = `${import.meta.env.BASE_URL}data/`;

export async function loadJSON<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error(`could not load ${path} (${r.status})`);
  return r.json() as Promise<T>;
}

export async function loadGrid(name: string): Promise<Grid> {
  const meta = await loadJSON<{ nx: number; ny: number; dx: number; x0: number; y0: number; layout?: string[] }>(`grids/${name}.json`);
  const r = await fetch(`${BASE}grids/${name}.bin`);
  if (!r.ok) throw new Error(`could not load grid ${name}`);
  const all = new Float32Array(await r.arrayBuffer());
  const n = meta.nx * meta.ny;
  const layout = meta.layout ?? ['z', 'lat', 'lon'];
  if (all.length !== layout.length * n) throw new Error(`grid ${name}: ${all.length} values, expected ${layout.length} layers of ${n}`);
  const layer = (key: string) => {
    const k = layout.indexOf(key);
    return k < 0 ? undefined : all.subarray(k * n, (k + 1) * n);
  };
  const need = (key: string) => {
    const a = layer(key);
    if (!a) throw new Error(`grid ${name}: no ${key} layer`);
    return a;
  };
  const { layout: _, ...head } = meta;
  return { name, ...head, z: need('z'), lat: need('lat'), lon: need('lon'), light: layer('light') };
}

/** The full model state of both grids at one moment of a storm, saved by the same code
 * (web/scripts/checkpoint.mjs) so a story can start there and compute on from it. */
export interface Checkpoint {
  storm: string;
  t: number;                 // seconds since the storm window's start
  shelf: { eta: Float32Array; hu: Float32Array; hv: Float32Array; stats: Float32Array; tComp: number };
  bay: { eta: Float32Array; hu: Float32Array; hv: Float32Array; stats: Float32Array; tComp: number };
}

export async function loadCheckpoint(storm: string, hour: number, shelf: Grid, bay: Grid): Promise<Checkpoint> {
  const name = `checkpoints/${storm}_h${hour}`;
  const meta = await loadJSON<{ storm: string; t: number; shelf: { nx: number; ny: number; tComp: number }; bay: { nx: number; ny: number; tComp: number }; layout: string[] }>(`${name}.json`);
  for (const g of [meta.shelf, meta.bay]) if (!Number.isFinite(g.tComp)) throw new Error(`${name}: no clock compensation saved; remake it`);
  if (meta.storm !== storm || meta.t !== hour * 3600) throw new Error(`${name}: holds ${meta.storm} at ${meta.t} s`);
  for (const [g, m] of [[shelf, meta.shelf], [bay, meta.bay]] as const) {
    if (g.nx !== m.nx || g.ny !== m.ny) throw new Error(`${name}: made for a ${m.nx}x${m.ny} ${g.name} grid, not ${g.nx}x${g.ny}`);
  }
  const r = await fetch(`${BASE}${name}.bin`);
  if (!r.ok) throw new Error(`could not load ${name}.bin (${r.status})`);
  const all = new Float32Array(await r.arrayBuffer());
  const ns = shelf.nx * shelf.ny, nb = bay.nx * bay.ny;
  if (all.length !== 7 * (ns + nb)) throw new Error(`${name}.bin: ${all.length} values, expected ${7 * (ns + nb)}`);
  let at = 0;
  const take = (n: number) => all.subarray(at, (at += n));
  const grid = (n: number, tComp: number) => ({ eta: take(n), hu: take(n), hv: take(n), stats: take(4 * n), tComp });
  return { storm, t: meta.t, shelf: grid(ns, meta.shelf.tComp), bay: grid(nb, meta.bay.tComp) };
}
