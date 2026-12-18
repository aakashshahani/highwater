// The storm's eye, drawn from the very state the GPU used for this frame's wind, so the
// marker and the wind field can never disagree. The storm state holds lat/lon; they are
// projected to UTM 17N here with the same series as src/geo.ts (Snyder 1987).

struct Params {
  view_proj: mat4x4f,
  centre: vec4f,     // world centre in UTM (x, y), viewport width, height (pixels)
  style: vec4f,      // ring radius (px), line width (px), opacity, -
};

@group(0) @binding(0) var<uniform> E: Params;
@group(0) @binding(1) var<storage, read> ST: array<f32>;  // lat, lon, ... (engine/src/storm.wgsl State)

const A: f32 = 6378137.0;
const F_: f32 = 1.0 / 298.257222101;
const K0: f32 = 0.9996;
const LON0: f32 = -81.0;

fn utm17(lat_deg: f32, lon_deg: f32) -> vec2f {
  let e2 = F_ * (2.0 - F_);
  let ep2 = e2 / (1.0 - e2);
  let phi = radians(lat_deg);
  let s = sin(phi);
  let c = cos(phi);
  let t = tan(phi);
  let N = A / sqrt(1.0 - e2 * s * s);
  let T = t * t;
  let C = ep2 * c * c;
  let a = c * radians(lon_deg - LON0);
  let e4 = e2 * e2;
  let e6 = e4 * e2;
  let M = A * ((1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0) * phi
    - (3.0 * e2 / 8.0 + 3.0 * e4 / 32.0 + 45.0 * e6 / 1024.0) * sin(2.0 * phi)
    + (15.0 * e4 / 256.0 + 45.0 * e6 / 1024.0) * sin(4.0 * phi)
    - (35.0 * e6 / 3072.0) * sin(6.0 * phi));
  // powers by multiplication: WGSL's pow() is undefined for a negative base (west of 81 W)
  let a2 = a * a;
  let a3 = a2 * a;
  let a4 = a2 * a2;
  let a5 = a4 * a;
  let a6 = a3 * a3;
  let x = K0 * N * (a + (1.0 - T + C) * a3 / 6.0
    + (5.0 - 18.0 * T + T * T + 72.0 * C - 58.0 * ep2) * a5 / 120.0) + 500000.0;
  let y = K0 * (M + N * t * (a2 / 2.0 + (5.0 - T + 9.0 * C + 4.0 * C * C) * a4 / 24.0
    + (61.0 - 58.0 * T + T * T + 600.0 * C - 330.0 * ep2) * a6 / 720.0));
  return vec2f(x, y);
}

struct VOut { @builtin(position) clip: vec4f, @location(0) px: vec2f };

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  // UTM differences are taken before the world shift so float32 keeps metre precision
  let p = utm17(ST[0], ST[1]) - E.centre.xy;
  let c = E.view_proj * vec4f(p, 300.0, 1.0);
  let r = E.style.x + E.style.y;
  let corner = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[vi];
  var o: VOut;
  // a square r pixels across around the projected centre, in clip space
  o.clip = c + vec4f(corner * r * 2.0 / E.centre.zw * c.w, 0.0, 0.0);
  o.px = corner * r;
  return o;
}

@fragment
fn fs(o: VOut) -> @location(0) vec4f {
  let d = length(o.px);
  let ring = 1.0 - smoothstep(0.0, 1.0, abs(d - E.style.x) - E.style.y * 0.5);
  let dot = 1.0 - smoothstep(1.2, 2.2, d);
  let a = max(ring, dot) * E.style.z;
  return vec4f(vec3f(1.0) * a, a);
}
