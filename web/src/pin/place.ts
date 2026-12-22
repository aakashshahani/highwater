// Where a pin is: from a point on the screen or a typed latitude and longitude to a cell of
// the bay grid. Plain maths, no page and no GPU, so it runs under node --test.
import type { Mat4 } from '../render/math';

export interface GridShape { nx: number; ny: number; dx: number; x0: number; y0: number }

const FT = 0.3048;
export const WET_M = 0.02;   // less water than this is drawn, and called, dry (surface.wgsl)

/** "3 ft 2 in", or "8 in" under a foot. */
export function feet(m: number): string {
  const inches = Math.round(m / FT * 12);
  return inches < 12 ? `${inches} in` : `${Math.floor(inches / 12)} ft ${inches % 12} in`;
}

/** The cell holding a point (metres east and north, UTM 17N), or -1 outside the grid. */
export function cellAt(g: GridShape, east: number, north: number): number {
  const i = Math.floor((east - g.x0) / g.dx), j = Math.floor((north - g.y0) / g.dx);
  return i >= 0 && j >= 0 && i < g.nx && j < g.ny ? j * g.nx + i : -1;
}

/** Undo `project` (render/math.ts) for a point known to be at height z: the ground point under
 * a pixel, or null when the pixel shows sky. */
export function unproject(m: Mat4, px: number, py: number, width: number, height: number, z: number): [number, number] | null {
  const nx = (px / width) * 2 - 1, ny = 1 - (py / height) * 2;
  // clip.x = nx * clip.w and clip.y = ny * clip.w, two equations in x and y
  const a = m[0] - nx * m[3], b = m[4] - nx * m[7], c = nx * (m[11] * z + m[15]) - (m[8] * z + m[12]);
  const d = m[1] - ny * m[3], e = m[5] - ny * m[7], f = ny * (m[11] * z + m[15]) - (m[9] * z + m[13]);
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-12) return null;
  const x = (c * e - b * f) / det, y = (a * f - c * d) / det;
  return m[3] * x + m[7] * y + m[11] * z + m[15] > 0 ? [x, y] : null;
}

/** The ground point under a pixel where the ground has relief: heightAt gives the drawn height
 * at a point. Florida is flat, so a few rounds settle to well under a cell. */
export function pick(m: Mat4, px: number, py: number, width: number, height: number, heightAt: (x: number, y: number) => number): [number, number] | null {
  let z = 0;
  let p: [number, number] | null = null;
  for (let k = 0; k < 6; k++) {
    p = unproject(m, px, py, width, height, z);
    if (!p) return null;
    z = heightAt(p[0], p[1]);
  }
  return p;
}

/** "27.811, -82.604" (also with degree signs or N and W) as [latitude, longitude], or null. */
export function parsePlace(text: string): [number, number] | null {
  const m = text.trim().match(/^([+\-−]?\d+(?:\.\d+)?)\s*°?\s*([NS]?)\s*[,\s]\s*([+\-−]?\d+(?:\.\d+)?)\s*°?\s*([EW]?)$/i);
  if (!m) return null;
  const num = (s: string) => Number(s.replace('−', '-'));
  const lat = num(m[1]) * (/s/i.test(m[2]) ? -1 : 1), lon = num(m[3]) * (/w/i.test(m[4]) ? -1 : 1);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
}

/** Water depth over dry ground, or the level above normal in open water, for one reading. */
export function reading(ground: number, eta: number): { land: boolean; value: number } {
  const land = ground >= 0;
  return { land, value: land ? Math.max(0, eta - ground) : eta };
}

/** A reading in words: "dry", "1 ft 4 in (0.41 m)", or "+3 ft 4 in (+1.02 m)" in open water. */
export function say(land: boolean, value: number): string {
  if (land) return value < WET_M ? 'dry' : `${feet(value)} (${value.toFixed(2)} m)`;
  const sign = value < 0 ? '−' : '+';
  return `${sign}${feet(Math.abs(value))} (${sign}${Math.abs(value).toFixed(2)} m)`;
}
