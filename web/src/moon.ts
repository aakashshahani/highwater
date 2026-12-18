// Where the moon was, and how much of it was lit, for a time and place: the low-precision
// series (Meeus, Astronomical Algorithms, ch. 47 leading terms; about 1 degree), enough to
// light the water from the right side of the sky on the night of each storm.

const RAD = Math.PI / 180;
const OBLIQUITY = 23.4397 * RAD;

export interface Moon {
  altitude: number;      // radians above the horizon
  azimuth: number;       // radians clockwise from north
  illuminated: number;   // lit fraction of the disc, 0 (new) .. 1 (full)
  /** unit vector toward the moon in east, north, up */
  direction: [number, number, number];
}

/** days since J2000.0 (2000-01-01 12:00 UT) */
function days(unixSeconds: number) {
  return unixSeconds / 86400 - 10957.5;
}

function moonEcliptic(d: number) {
  const L = (218.316 + 13.176396 * d) * RAD;   // mean longitude
  const M = (134.963 + 13.064993 * d) * RAD;   // mean anomaly
  const F = (93.272 + 13.22935 * d) * RAD;     // argument of latitude
  return { lon: L + 6.289 * RAD * Math.sin(M), lat: 5.128 * RAD * Math.sin(F) };
}

function sunLongitude(d: number) {
  const M = (357.5291 + 0.98560028 * d) * RAD;
  const C = (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) * RAD;
  return M + C + Math.PI + 102.9372 * RAD;
}

export function moonAt(unixSeconds: number, latDeg: number, lonDeg: number): Moon {
  const d = days(unixSeconds);
  const { lon, lat } = moonEcliptic(d);
  // ecliptic -> equatorial
  const ra = Math.atan2(Math.sin(lon) * Math.cos(OBLIQUITY) - Math.tan(lat) * Math.sin(OBLIQUITY), Math.cos(lon));
  const dec = Math.asin(Math.sin(lat) * Math.cos(OBLIQUITY) + Math.cos(lat) * Math.sin(OBLIQUITY) * Math.sin(lon));
  // hour angle from local sidereal time
  const sidereal = (280.16 + 360.9856235 * d) * RAD + lonDeg * RAD;
  const H = sidereal - ra;
  const phi = latDeg * RAD;
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  // azimuth measured from south toward west, then turned to clockwise from north
  const fromSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  const azimuth = (fromSouth + Math.PI) % (2 * Math.PI);
  // lit fraction from the moon-sun elongation
  const elongation = Math.acos(Math.cos(lat) * Math.cos(lon - sunLongitude(d)));
  const illuminated = (1 - Math.cos(elongation)) / 2;
  const c = Math.cos(altitude);
  return { altitude, azimuth, illuminated, direction: [Math.sin(azimuth) * c, Math.cos(azimuth) * c, Math.sin(altitude)] };
}
