// The storm's best-track values at a moment, for the words on screen (the GPU has its own
// copy for the wind field): position by the same Hermite curve as engine/src/storm.wgsl,
// strength and pressure linear between NHC's six-hourly fixes.
import type { StormAsset } from '../../../engine/src/storm';

export function trackAt(s: StormAsset, epoch: number): { lat: number; lon: number; vmax: number; pc: number } | null {
  const n = s.t.length;
  if (n < 2 || epoch < s.t[0] || epoch > s.t[n - 1]) return null;
  let k = 0;
  while (k < n - 2 && epoch > s.t[k + 1]) k++;
  const h = s.t[k + 1] - s.t[k];
  const u = (epoch - s.t[k]) / h;
  const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
  const herm = (y: number[], m: number[]) => h00 * y[k] + h10 * h * m[k] + h01 * y[k + 1] + h11 * h * m[k + 1];
  const lin = (y: number[]) => y[k] + (y[k + 1] - y[k]) * u;
  return { lat: herm(s.lat, s.dlat), lon: herm(s.lon, s.dlon), vmax: lin(s.vmax), pc: lin(s.pc) };
}

const FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
export const clockText = (epoch: number) => FMT.format(new Date(epoch * 1000));
