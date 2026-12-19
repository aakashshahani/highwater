// A street at night, drawn from the street grid's buffers: the ground (lidar, 5 m), roads and
// houses (OpenStreetMap), and the model's water over them, live. Coordinates are metres from
// the grid's south-west corner (x east, y north, z up, NAVD88).

struct View {
  view_proj: mat4x4f,
  inv_view_proj: mat4x4f,
  eye: vec4f,       // camera position; w: time (s, for ripples and rain)
  dims: vec4u,      // nx, ny, -, -
  misc: vec4f,      // dx, exposure, rain (0..1), water shown (0..1)
  fog: vec4f,       // colour, density
  stand: vec4f,     // standpoint x, y, ground, scale-figure shown
  clip: vec4f,      // reflection pass: plane height, 1 when drawing the reflection; target size (px)
  light: vec4f,     // daylight (0 night .. 1 overcast day, from the sun's height then), street lamps on (0..1)
};

@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> S: array<vec4f>;    // z (buildings as blocks), manning, f, -
@group(0) @binding(2) var<storage, read> U: array<vec4f>;    // eta, hu, hv, -
@group(0) @binding(3) var<storage, read> G: array<f32>;      // bare ground
@group(0) @binding(4) var<storage, read> LM: array<f32>;     // street-lamp light on the ground, per cell
// the water's own group: the scene mirrored in its surface (drawn first, at half size)
@group(1) @binding(0) var REFL: texture_2d<f32>;
@group(1) @binding(1) var SAMP: sampler;

// in the reflection pass, nothing under the water's surface is drawn (it is under water)
fn below_mirror(z: f32) -> bool { return V.clip.y > 0.5 && z < V.clip.x - 0.02; }

const MOON_DIR = vec3f(-0.36, 0.62, 0.70);
const LAMP = vec3f(1.0, 0.72, 0.42);
const NIGHT = vec3f(0.030, 0.036, 0.050);
const DAY = vec3f(0.30, 0.32, 0.35);   // under storm cloud: grey, from everywhere
fn amb() -> vec3f { return mix(NIGHT, DAY, V.light.x); }

fn idx(i: i32, j: i32) -> u32 {
  let ii = clamp(i, 0, i32(V.dims.x) - 1);
  let jj = clamp(j, 0, i32(V.dims.y) - 1);
  return u32(jj) * V.dims.x + u32(ii);
}
fn cell_xy(k: u32) -> vec2f {
  return (vec2f(f32(k % V.dims.x), f32(k / V.dims.x)) + 0.5) * V.misc.x;
}
fn hash21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn hash11(x: f32) -> f32 { return fract(sin(x * 91.3458) * 47453.5453); }

// street-lamp light at a point (bilinear over cells)
fn lamp_light(p: vec2f) -> f32 {
  let f = p / V.misc.x - 0.5;
  let i = i32(floor(f.x));
  let j = i32(floor(f.y));
  let t = f - floor(f);
  let a = mix(LM[idx(i, j)], LM[idx(i + 1, j)], t.x);
  let b = mix(LM[idx(i, j + 1)], LM[idx(i + 1, j + 1)], t.x);
  return mix(a, b, t.y) * V.light.y;   // lamps switch on at dusk
}

// a soft tone curve: night colours pass almost unchanged, daylight is compressed toward white
fn tone(c: vec3f) -> vec3f { return c * (1.0 + c / 4.0) / (1.0 + c); }

fn fogged(c: vec3f, p: vec3f) -> vec3f {
  let d = distance(p, V.eye.xyz);
  return tone(mix(V.fog.rgb, c, exp(-d * V.fog.w)));
}

// smooth value noise (for ground texture without a checkerboard)
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2f(1, 0)), u.x), mix(hash21(i + vec2f(0, 1)), hash21(i + vec2f(1, 1)), u.x), u.y);
}

// The water level to draw at a cell: its own where it is wet; under a building block or a dry
// cell beside water, the mean of its wet neighbours (so the sheet runs on under walls instead
// of tearing at the 5 m blocks); elsewhere below the ground (not drawn).
fn water_level(i: i32, j: i32) -> f32 {
  let k = idx(i, j);
  let u = U[k];
  if (u.x - S[k].x > 0.01) { return u.x; }
  var sum = 0.0;
  var n = 0.0;
  for (var d = 0; d < 4; d++) {
    let o = select(select(select(vec2i(0, -1), vec2i(0, 1), d == 2), vec2i(-1, 0), d == 1), vec2i(1, 0), d == 0);
    let kk = idx(i + o.x, j + o.y);
    let uu = U[kk];
    if (uu.x - S[kk].x > 0.01) { sum += uu.x; n += 1.0; }
  }
  if (n > 0.0 && sum / n > G[k]) { return sum / n; }
  return G[k] - 0.5;
}

// ------------------------------------------------------------------ ground and water grids

struct GridOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) depth: f32,
  @location(3) flow: vec2f,
};

@vertex
fn vs_ground(@builtin(vertex_index) v: u32) -> GridOut {
  let i = i32(v % V.dims.x);
  let j = i32(v / V.dims.x);
  let k = idx(i, j);
  let p = vec3f(cell_xy(k), G[k]);
  let gx = (G[idx(i + 1, j)] - G[idx(i - 1, j)]) / (2.0 * V.misc.x);
  let gy = (G[idx(i, j + 1)] - G[idx(i, j - 1)]) / (2.0 * V.misc.x);
  var o: GridOut;
  o.pos = V.view_proj * vec4f(p, 1.0);
  o.world = p;
  o.normal = normalize(vec3f(-gx, -gy, 1.0));
  o.depth = 0.0;
  o.flow = vec2f(0.0);
  return o;
}

@fragment
fn fs_ground(o: GridOut) -> @location(0) vec4f {
  if (below_mirror(o.world.z)) { discard; }
  // lawns dark green-grey; low ground (marsh, sand) paler; below the normal sea: wet mud
  let z = o.world.z;
  var base = mix(vec3f(0.050, 0.062, 0.042), vec3f(0.075, 0.072, 0.060), smoothstep(0.3, -0.2, z));
  base *= 0.8 + 0.25 * vnoise(o.world.xy * 0.35) + 0.15 * vnoise(o.world.xy * 1.7);
  let lit = amb() + 0.16 * max(dot(o.normal, MOON_DIR), 0.0) * vec3f(0.6, 0.68, 0.85) + LAMP * 1.6 * lamp_light(o.world.xy);
  return vec4f(fogged(base * lit * 4.0 * V.misc.y, o.world), 1.0);
}

@vertex
fn vs_water(@builtin(vertex_index) v: u32) -> GridOut {
  let i = i32(v % V.dims.x);
  let j = i32(v / V.dims.x);
  let k = idx(i, j);
  let e = water_level(i, j);
  let u = U[k];
  let h = max(u.x - S[k].x, 0.0);
  var o: GridOut;
  let p = vec3f(cell_xy(k), e);
  o.pos = V.view_proj * vec4f(p, 1.0);
  o.world = p;
  o.normal = vec3f(0.0, 0.0, 1.0);
  o.depth = e - G[k];
  o.flow = select(vec2f(0.0), u.yz / h, h > 0.05);
  return o;
}

// rain on the water: expanding rings in a hashed grid of drop sites
fn ripples(p: vec2f, t: f32) -> vec2f {
  var n = vec2f(0.0);
  for (var layer = 0; layer < 2; layer++) {
    let s = select(0.9, 1.7, layer == 1);
    let q = p * s + f32(layer) * 17.3;
    let c = floor(q);
    let f = q - c;
    let r = hash21(c + f32(layer) * 3.1);
    let phase = fract(t * 0.9 + r);
    let center = vec2f(hash21(c + 1.7), hash21(c + 9.2));
    let d = f - center;
    let dist = length(d);
    let ring = sin((dist - phase * 0.5) * 40.0) * exp(-abs(dist - phase * 0.5) * 18.0) * (1.0 - phase);
    n += select(vec2f(0.0), d / max(dist, 1e-3) * ring, dist > 1e-3);
  }
  return n * 0.35 * V.misc.z;
}

@fragment
fn fs_water(o: GridOut) -> @location(0) vec4f {
  if (o.depth < 0.015 || V.misc.w < 0.5) { discard; }
  let t = V.eye.w;
  // the surface: rain rings, and a chop carried along the flow
  let speed = length(o.flow);
  let along = select(vec2f(1.0, 0.0), o.flow / speed, speed > 0.02);
  let flowp = vec2f(dot(o.world.xy, along), dot(o.world.xy, vec2f(-along.y, along.x)));
  let streak = sin(flowp.x * 1.3 - t * speed * 2.6 + sin(flowp.y * 0.7) * 2.0) * min(speed, 1.5) * 0.12;
  var n = vec3f(ripples(o.world.xy, t) + along * streak, 1.0);
  n = normalize(n);
  let vdir = normalize(V.eye.xyz - o.world);
  let fres = 0.03 + 0.97 * pow(1.0 - max(dot(n, vdir), 0.0), 5.0);
  // storm water: brown-green, darker where deep
  let body = mix(vec3f(0.060, 0.058, 0.040), vec3f(0.020, 0.026, 0.024), smoothstep(0.2, 2.0, o.depth));
  // what it reflects: the street above it (the mirrored scene), shaken by rain and current
  let r = reflect(-vdir, n);
  let suv = o.pos.xy / V.clip.zw + n.xy * vec2f(0.035, -0.035);
  let mirror = textureSampleLevel(REFL, SAMP, clamp(suv, vec2f(0.001), vec2f(0.999)), 0.0).rgb;
  let spec = pow(max(dot(r, MOON_DIR), 0.0), 120.0) * 0.4;
  var c = body * (amb() * 5.0 + LAMP * lamp_light(o.world.xy) * 0.8) + mirror * (0.30 + 0.65 * fres) + spec * vec3f(0.7, 0.75, 0.85);
  // churned where it runs fast or meets the edge of the dry ground
  let foam = smoothstep(0.9, 2.2, speed) * 0.25 + smoothstep(0.08, 0.0, o.depth) * 0.3;
  c = mix(c, vec3f(0.22, 0.21, 0.18) * (0.3 + LAMP * lamp_light(o.world.xy)), foam);
  let alpha = clamp(0.55 + o.depth * 1.4, 0.55, 0.96);
  return vec4f(fogged(c * V.misc.y, o.world), alpha);
}

// ------------------------------------------------------------------ roads

struct RoadOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) uv: vec2f,   // metres along, across (-1..1)
};

@vertex
fn vs_road(@location(0) p: vec3f, @location(1) uv: vec2f) -> RoadOut {
  var o: RoadOut;
  o.pos = V.view_proj * vec4f(p, 1.0);
  o.world = p;
  o.uv = uv;
  return o;
}

@fragment
fn fs_road(o: RoadOut) -> @location(0) vec4f {
  if (below_mirror(o.world.z)) { discard; }
  var c = vec3f(0.055, 0.056, 0.060) * (0.88 + 0.24 * vnoise(o.world.xy * 3.0));
  // a worn centre line on wider roads, and pale kerbs
  let kerb = smoothstep(0.88, 0.97, abs(o.uv.y));
  c = mix(c, vec3f(0.16, 0.16, 0.15), kerb * 0.7);
  let lit = amb() * 4.0 + LAMP * 2.6 * lamp_light(o.world.xy);
  return vec4f(fogged(c * lit * 4.0 * V.misc.y, o.world), 1.0);
}

// ------------------------------------------------------------------ houses

struct HouseOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,                     // wall: metres along, metres above the ground floor
  @location(3) @interpolate(flat) info: vec4f, // hash, roof (1) or wall (0), flooded (1), floors
};

@vertex
fn vs_house(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) attr: vec4f) -> HouseOut {
  // attr: hash, roof flag, the house's centre cell (as a float), floors
  let k = u32(attr.z);
  let u = U[k];
  // water inside: the sheet stands 0.3 m above the ground there (a typical floor height)
  let flooded = select(0.0, 1.0, water_level(i32(k % V.dims.x), i32(k / V.dims.x)) - G[k] > 0.3);
  var o: HouseOut;
  o.pos = V.view_proj * vec4f(p, 1.0);
  o.world = p;
  o.normal = n;
  o.uv = uv;
  o.info = vec4f(attr.x, attr.y, flooded, attr.w);
  return o;
}

@fragment
fn fs_house(o: HouseOut) -> @location(0) vec4f {
  if (below_mirror(o.world.z)) { discard; }
  let hsh = o.info.x;
  let lamp = lamp_light(o.world.xy + o.normal.xy * 4.0);
  let lit = amb() * 2.2 + 0.08 * max(dot(o.normal, MOON_DIR), 0.0) * vec3f(0.6, 0.68, 0.85) + LAMP * 0.8 * lamp;
  if (o.info.y > 0.5) {
    // roofs: grey shingle, terracotta or white, by house
    let roof = select(select(vec3f(0.20, 0.20, 0.21), vec3f(0.30, 0.17, 0.12), hsh > 0.55), vec3f(0.42, 0.42, 0.40), hsh > 0.85);
    return vec4f(fogged(roof * lit * 3.0 * V.misc.y, o.world), 1.0);
  }
  // walls: Florida stucco, cream, white, pale blue, salmon
  let tint = select(select(select(vec3f(0.80, 0.76, 0.66), vec3f(0.86, 0.86, 0.84), hsh > 0.3), vec3f(0.62, 0.72, 0.80), hsh > 0.6), vec3f(0.84, 0.62, 0.52), hsh > 0.82);
  var c = tint * lit * 2.2;
  // windows: one row a floor, 1.2 m wide every 3.2 m; most lit, until the water gets in
  let floors = max(o.info.w, 1.0);
  let row = floor(o.uv.y / 3.0);
  let vy = o.uv.y - row * 3.0;
  let col = floor(o.uv.x / 3.2);
  let ux = o.uv.x - col * 3.2;
  let pane = ux > 1.0 && ux < 2.2 && vy > 0.9 && vy < 2.1 && row < floors;
  if (pane) {
    // lit, or dark glass with a little sky in it; all dark once water is inside (power off)
    let on = hash21(vec2f(col + hsh * 97.0, row + hsh * 13.0)) < 0.62 && o.info.z < 0.5;
    let warm = vec3f(1.0, 0.70, 0.40) * (0.8 + 0.7 * hash11(col * 3.7 + hsh));
    c = select(vec3f(0.030, 0.036, 0.048) * (1.0 + 6.0 * V.light.x) + c * 0.15, mix(warm * 1.8, c * 0.5 + warm * 0.25, V.light.x), on);
  }
  return vec4f(fogged(c * V.misc.y, o.world), 1.0);
}

// ------------------------------------------------------------------ lamps (glowing billboards)

struct GlowOut {
  @builtin(position) pos: vec4f,
  @location(0) q: vec2f,
  @location(1) world: vec3f,
  @location(2) @interpolate(flat) kind: f32,   // 0 bulb glow, 1 pole
};

@vertex
fn vs_lamp(@builtin(vertex_index) v: u32, @location(0) base: vec3f) -> GlowOut {
  // six vertices: a quad facing the camera; the first instance half draws the pole, the glow
  let corner = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[v % 6u];
  let pole = v >= 6u;
  let toward = normalize(vec3f(V.eye.xy - base.xy, 0.0) + vec3f(1e-4, 0.0, 0.0));
  let right = vec3f(-toward.y, toward.x, 0.0);
  var p: vec3f;
  if (pole) {
    p = base + right * corner.x * 0.09 + vec3f(0.0, 0.0, (corner.y * 0.5 + 0.5) * 6.0);
  } else {
    let top = base + vec3f(0.0, 0.0, 6.1);
    let up = normalize(cross(right, normalize(V.eye.xyz - top)));
    p = top + (right * corner.x + up * corner.y) * 2.4;
  }
  var o: GlowOut;
  o.pos = V.view_proj * vec4f(p, 1.0);
  o.q = corner;
  o.world = p;
  o.kind = select(0.0, 1.0, pole);
  return o;
}

@fragment
fn fs_lamp(o: GlowOut) -> @location(0) vec4f {
  if (below_mirror(o.world.z)) { discard; }
  if (o.kind > 0.5) {
    return vec4f(fogged(vec3f(0.03, 0.03, 0.035), o.world), 1.0);
  }
  let r = length(o.q);
  if (r > 1.0) { discard; }
  let core = smoothstep(0.11, 0.0, r);
  let halo = exp(-r * 4.0) * 0.8 + exp(-r * 1.4) * 0.22;   // a bright bulb in rain haze
  let c = LAMP * (core * 3.0 + halo) * V.misc.y * V.light.y;
  return vec4f(c, (core + halo * 0.5) * V.light.y);
}

// ------------------------------------------------------------------ the scale: a person and a post

struct MarkOut {
  @builtin(position) pos: vec4f,
  @location(0) q: vec2f,       // metres across, metres up from the ground
  @location(1) world: vec3f,
  @location(2) @interpolate(flat) kind: f32,   // 0 person, 1 depth post
};

@vertex
fn vs_mark(@builtin(vertex_index) v: u32) -> MarkOut {
  let corner = array<vec2f, 6>(vec2f(-1, 0), vec2f(1, 0), vec2f(1, 1), vec2f(-1, 0), vec2f(1, 1), vec2f(-1, 1))[v % 6u];
  let post = v >= 6u;
  let base = vec3f(V.stand.xy + select(vec2f(0.0), vec2f(1.6, 0.0), post), V.stand.z);
  let toward = normalize(vec3f(V.eye.xy - base.xy, 0.0) + vec3f(1e-4, 0.0, 0.0));
  let right = vec3f(-toward.y, toward.x, 0.0);
  let w = select(0.34, 0.07, post);
  let h = select(1.75, 2.75, post);
  let p = base + right * corner.x * w + vec3f(0.0, 0.0, corner.y * h);
  var o: MarkOut;
  o.pos = V.view_proj * vec4f(p, 1.0);
  o.q = vec2f(corner.x * w, corner.y * h);
  o.world = p;
  o.kind = select(0.0, 1.0, post);
  return o;
}

@fragment
fn fs_mark(o: MarkOut) -> @location(0) vec4f {
  if (V.stand.w < 0.5 || below_mirror(o.world.z)) { discard; }
  let lit = amb() * 4.0 + LAMP * 2.0 * lamp_light(o.world.xy);
  if (o.kind > 0.5) {
    // a depth post: bands one foot (0.3048 m) tall, white and red, numbered by the HUD
    let band = u32(floor(o.q.y / 0.3048)) % 2u;
    let c = select(vec3f(0.85, 0.85, 0.82), vec3f(0.80, 0.16, 0.12), band == 1u);
    // painted, so it reads by day and by night: lit like a wall, never brighter than its paint
    return vec4f(fogged(c * min(lit * 5.0 * V.misc.y + 0.08, vec3f(0.9)), o.world), 1.0);
  }
  // a person 1.75 m tall, in silhouette with a lit outline (head, shoulders, body, legs)
  let y = o.q.y;
  let x = abs(o.q.x);
  let head = length(vec2f(x, y - 1.62)) < 0.12;
  let body = y > 0.85 && y < 1.48 && x < 0.21 - max(0.0, y - 1.38) * 0.8;
  let legs = y <= 0.85 && x > 0.02 && x < 0.15;
  if (!(head || body || legs)) { discard; }
  // a yellow rain jacket over dark trousers: readable against the water by night and by day
  let cloth = select(vec3f(0.08, 0.09, 0.11), vec3f(0.85, 0.66, 0.10), y > 0.85);
  return vec4f(fogged(cloth * min(0.35 + lit * 5.0 * V.misc.y, vec3f(1.6)), o.world), 1.0);
}

// ------------------------------------------------------------------ sky

struct SkyOut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };

@vertex
fn vs_sky(@builtin(vertex_index) v: u32) -> SkyOut {
  let p = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[v];
  var o: SkyOut;
  o.pos = vec4f(p, 0.9999, 1.0);
  o.ndc = p;
  return o;
}

@fragment
fn fs_sky(o: SkyOut) -> @location(0) vec4f {
  // low storm cloud lit from below by the city: a sodium glow at the horizon, dark above
  let far = V.inv_view_proj * vec4f(o.ndc, 1.0, 1.0);
  let d = normalize(far.xyz / far.w - V.eye.xyz);
  let up = select(d.z, -d.z, V.clip.y > 0.5);
  let glow = exp(-max(up, 0.0) * 6.0);
  var c = mix(vec3f(0.020, 0.022, 0.030), vec3f(0.16, 0.10, 0.060), glow * 0.8);
  c = mix(c, mix(vec3f(0.36, 0.38, 0.41), vec3f(0.48, 0.50, 0.52), glow), V.light.x);   // overcast by day
  c = mix(c, V.fog.rgb, 0.25);
  return vec4f(c * V.misc.y, 1.0);
}

// ------------------------------------------------------------------ rain

struct RainOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex
fn vs_rain(@builtin(vertex_index) v: u32) -> RainOut {
  let p = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[v];
  var o: RainOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = p * 0.5 + 0.5;
  return o;
}

@fragment
fn fs_rain(o: RainOut) -> @location(0) vec4f {
  // streaks falling at a slant, three layers at different speeds and sizes
  var a = 0.0;
  for (var l = 0; l < 3; l++) {
    let s = 60.0 + f32(l) * 45.0;
    var q = o.uv * vec2f(s, s * 0.08) + vec2f(o.uv.y * 6.0, V.eye.w * (2.2 + f32(l)));
    let c = floor(q);
    let f = q - c;
    let r = hash21(c + f32(l) * 7.0);
    let x = abs(f.x - r);
    a += select(0.0, (1.0 - smoothstep(0.0, 0.035, x)) * smoothstep(0.0, 0.5, f.y) * smoothstep(1.0, 0.5, f.y), r > 0.7) * (0.25 - f32(l) * 0.06);
  }
  return vec4f(vec3f(0.55, 0.58, 0.65) * a * V.misc.z, 0.0);
}
