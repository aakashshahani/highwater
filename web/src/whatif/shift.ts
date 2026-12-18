// "What if" storms: the same storm, moved. Every fix of the best track is displaced by the
// same distance north and east; intensity, size, wind radii and forward speed stay exactly
// as the Hurricane Center recorded them (the wind tables depend only on those), so the
// moved storm is the real one somewhere else, nothing invented.
import type { StormAsset } from '../../../engine/src/storm';

const M_PER_DEG = (Math.PI / 180) * 6371000;   // the R_EARTH the GPU forcing uses (storm.wgsl)

export function shiftStorm(s: StormAsset, northKm: number, eastKm: number): StormAsset {
  if (!Number.isFinite(northKm) || !Number.isFinite(eastKm)) throw new Error('shift must be finite');
  const lat = s.lat.map((la) => la + (northKm * 1000) / M_PER_DEG);
  if (lat.some((la) => Math.abs(la) > 60)) throw new Error('moved too far north or south');
  const cos = (d: number) => Math.cos((d * Math.PI) / 180);
  // east distance and east speed in metres are kept: degrees of longitude scale with 1/cos(lat)
  const lon = s.lon.map((lo, k) => lo + (eastKm * 1000) / (M_PER_DEG * cos(lat[k])));
  const dlon = s.dlon.map((d, k) => (d * cos(s.lat[k])) / cos(lat[k]));
  return { ...s, id: `${s.id}-moved`, lat, lon, dlon };
}
