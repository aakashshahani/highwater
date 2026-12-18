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
