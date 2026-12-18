// Replay a storm on the GPU engine (in headless Chrome) and score it against tide gauges.
//
//   npx tsx scripts/hindcast.ts helene-2024 [shelf]
//
// Surge only: tides are not modelled yet, so the model is compared with each
// gauge's non-tidal residual (measured minus NOAA's harmonic prediction), after
// removing the residual's median over the first 12 hours (datum, seasonal level).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openHarness } from '../test/browser';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const storm = process.argv[2] ?? 'helene-2024';
const gridName = process.argv[3] ?? 'shelf';

const WINDOWS: Record<string, [string, string]> = {
  'helene-2024': ['2024-09-25T00:00:00Z', '2024-09-27T18:00:00Z'],
  'milton-2024': ['2024-10-07T12:00:00Z', '2024-10-10T18:00:00Z'],
  'ian-2022': ['2022-09-26T12:00:00Z', '2022-09-29T18:00:00Z'],
  'idalia-2023': ['2023-08-28T18:00:00Z', '2023-08-31T00:00:00Z'],
};
const MANNING = 0.022;
const RAMP_S = 12 * 3600; // the storm fades in over 12 h so the sea doesn't ring at the start

const epoch = (s: string) => Date.parse(s.endsWith('Z') ? s : `${s}Z`) / 1000;
const meta = JSON.parse(readFileSync(join(ROOT, 'data/out/web', `${gridName}.json`), 'utf8'));
const blob = readFileSync(join(ROOT, 'data/out/web', `${gridName}.bin`));
const all = new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));
const n = meta.nx * meta.ny;
const z = all.subarray(0, n), lat = all.subarray(n, 2 * n), lon = all.subarray(2 * n, 3 * n);
const b64 = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const asset = JSON.parse(readFileSync(join(ROOT, 'data/out/storms', `${storm}.json`), 'utf8'));
const gauges = JSON.parse(readFileSync(join(ROOT, 'data/out/gauges', `${storm}.json`), 'utf8')).stations;

// each gauge reads the nearest cell that starts wet
const probes = gauges.map((g: { lat: number; lon: number }) => {
  let best = -1, bestD = Infinity;
  const c = Math.cos((g.lat * Math.PI) / 180);
  for (let k = 0; k < n; k++) {
    if (z[k] >= -0.5) continue;
    const d = (lat[k] - g.lat) ** 2 + ((lon[k] - g.lon) * c) ** 2;
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
});

const [start, end] = WINDOWS[storm];
const t0 = epoch(start), t1 = epoch(end);
const harness = await openHarness();
console.log(`${storm} on ${gridName} (${meta.nx}x${meta.ny}), ${((t1 - t0) / 3600).toFixed(0)} h of storm`);
const out = (await harness.page.evaluate((input) => window.runHindcast(input), {
  nx: meta.nx, ny: meta.ny, dx: meta.dx, z: b64(z), lat: b64(lat), lon: b64(lon), manning: MANNING,
  bc: { west: 'eta', east: 'eta', south: 'eta', north: 'wall' }, asset, epoch0: t0, tEnd: t1 - t0,
  every: 600, probes, ramp: RAMP_S,
} as never)) as { times: number[]; probes: number[][]; etaMax: string; steps: number; ms: number };
await harness.close();
console.log(`${out.steps} steps in ${(out.ms / 1000).toFixed(1)} s on the GPU`);

const rows = [];
for (const [i, g] of gauges.entries()) {
  const pred = new Map<string, number>(g.predicted);
  const resid: [number, number][] = [];
  for (const [ts, v] of g.observed as [string, number][]) {
    const p = pred.get(ts);
    const t = epoch(ts);
    if (p !== undefined && t >= t0 && t <= t1) resid.push([t - t0, v - p]);
  }
  if (!resid.length) continue;
  const early = resid.filter(([t]) => t < 12 * 3600).map(([, v]) => v).sort((a, b) => a - b);
  const base = early.length ? early[Math.floor(early.length / 2)] : 0;
  const model = (t: number) => {
    const ts = out.times;
    if (t <= ts[0]) return out.probes[i][0] * (t / ts[0]);
    for (let k = 1; k < ts.length; k++) {
      if (t <= ts[k]) {
        const w = (t - ts[k - 1]) / (ts[k] - ts[k - 1]);
        return (1 - w) * out.probes[i][k - 1] + w * out.probes[i][k];
      }
    }
    return out.probes[i][ts.length - 1];
  };
  const obs = resid.map(([t, v]) => [t, v - base]);
  const mod = obs.map(([t]) => model(t));
  const peakObs = Math.max(...obs.map(([, v]) => v)), peakMod = Math.max(...mod);
  const lowObs = Math.min(...obs.map(([, v]) => v)), lowMod = Math.min(...mod);
  const rmse = Math.sqrt(obs.reduce((s, [, v], k) => s + (mod[k] - v) ** 2, 0) / obs.length);
  rows.push({ id: g.id, name: g.name, cell: probes[i], peakObs, peakMod, lowObs, lowMod, rmse });
  console.log(`${g.id} ${g.name.slice(0, 24).padEnd(24)} surge peak obs ${peakObs.toFixed(2).padStart(5)} model ${peakMod.toFixed(2).padStart(5)} | low obs ${lowObs.toFixed(2).padStart(5)} model ${lowMod.toFixed(2).padStart(5)} | rmse ${rmse.toFixed(2)}`);
}
mkdirSync(join(ROOT, 'validate/out'), { recursive: true });
writeFileSync(join(ROOT, 'validate/out', `hindcast_gpu_${storm}_${gridName}.json`), JSON.stringify({
  storm, grid: gridName, steps: out.steps, gpu_seconds: out.ms / 1000, manning: MANNING, gauges: rows,
  times: out.times, series: out.probes, etaMax: out.etaMax,
}));
process.exit(0);
