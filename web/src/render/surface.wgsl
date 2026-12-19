// Terrain and water drawn straight from a simulation grid's GPU buffers.
// One vertex per cell centre; the index buffer makes two triangles per 2x2 block.
//
// Look: cartographic night. Dark land with hill shading and 1 m contours (Florida
// is low, and the contours show how low); the sea shaded by depth; the surge
// glowing from cyan to white as it rises; land under water coloured by how deep the
// water on it is, in the bands flood maps use (blue, yellow, orange, red).
//
// City lights come from NASA's Black Marble 2016 map. Where the model has put water
// on the ground they fade out over a few minutes and stay out: a picture of where
// the water reached, not a forecast of power outages.

struct View {
  view_proj: mat4x4f,
  origin: vec4f,      // grid's cell (0,0) corner relative to the world centre (x, y), dx, vertical scale
  dims: vec4u,        // nx, ny, draw kind (0 terrain, 1 water), mode (0 now, 1 max, 2 max against REF)
  hole: vec4f,        // world rect covered by a finer grid (x0, y0, x1, y1); skip it
  light: vec4f,       // direction to the light (xyz), ambient
  style: vec4f,       // time, surge reference level, exposure, context dimming (outer grid when zoomed in)
  eye: vec4f,         // camera position (world, heights stretched as drawn); w: depth lines (0..1)
  moon: vec4f,        // direction to the moon (east, north, up), lit fraction of its disc
  parent: vec4f,      // grid this one is nested in: its cell (0,0) corner (world x, y), dx, 1 if there is one
  pdims: vec4u,       // that grid's nx, ny
};

@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> S: array<vec4f>;      // z, manning, f, -
@group(0) @binding(2) var<storage, read> U: array<vec4f>;      // eta, hu, hv, -
@group(0) @binding(3) var<storage, read> STATS: array<vec4f>;  // max eta, t of max, first wet, max speed
@group(0) @binding(4) var<storage, read> LIGHT: array<f32>;     // night-lights brightness 0..1
@group(0) @binding(5) var<storage, read> F: array<vec4f>;       // pressure, wind stress x, y, 10 m wind speed
@group(0) @binding(6) var<storage, read> PU: array<vec4f>;      // parent grid's state (or this grid's)
@group(0) @binding(7) var<storage, read> PS: array<vec4f>;      // parent grid's bed (or this grid's)
@group(0) @binding(8) var<storage, read> REF: array<f32>;       // another run's highest water (mode 2), else unused

struct Out {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) depth: f32,     // water depth (m)
  @location(3) ground: f32,    // bed elevation (m)
  @location(4) surface: f32,   // water surface (m)
  @location(5) edge: f32,      // 0 at the grid's border, 1 a few dozen cells in
  @location(6) rim: f32,       // the same for the inner grid: 0 at its border, 1 thirty cells in
  @location(7) lit: f32,       // city-light brightness still on (0 once the cell has flooded)
  @location(8) wind: vec3f,    // 10 m wind speed (m/s), wind stress direction (x, y)
  @location(9) ref_eta: f32,   // mode 2: the other run's highest water (below the bed where it stayed dry)
};

fn cell_index(i: i32, j: i32) -> u32 {
  let ii = clamp(i, 0, i32(V.dims.x) - 1);
  let jj = clamp(j, 0, i32(V.dims.y) - 1);
  return u32(jj) * V.dims.x + u32(ii);
}

fn eta_at(k: u32) -> f32 {
  if (V.dims.w >= 1u) { return max(STATS[k].x, S[k].x); }
  return U[k].x;
}

// What height a vertex sits at: the ground, or the water surface (sunk under the
// ground where the cell is dry, so dry water never shows).
fn height(kind: u32, k: u32) -> f32 {
  let z = S[k].x;
  let eta = eta_at(k);
  if (kind == 0u) {
    // the sea floor is pressed flat (depth is shown by colour, not relief)
    return select(-2.0 - 2.0 * log(1.0 - z), z, z > -2.0);
  }
  return select(z - 1.0, eta, eta - z > 0.02);
}

fn neighbour(kind: u32, k: u32, own: f32) -> f32 {
  if (kind == 1u && eta_at(k) - S[k].x <= 0.02) { return own; }
  return height(kind, k);
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> Out {
  let nx = V.dims.x;
  let i = i32(vi % nx);
  let j = i32(vi / nx);
  let k = vi;
  let kind = V.dims.z;
  let dx = V.origin.z;
  let zs = V.origin.w;
  let hgt = height(kind, k);
  // normal from neighbouring heights; for water a dry neighbour counts as level with
  // this cell, or every shoreline would shade as a cliff
  let hl = neighbour(kind, cell_index(i - 1, j), hgt);
  let hr = neighbour(kind, cell_index(i + 1, j), hgt);
  let hd = neighbour(kind, cell_index(i, j - 1), hgt);
  let hu = neighbour(kind, cell_index(i, j + 1), hgt);
  let n = normalize(vec3f(-(hr - hl) * zs / (2.0 * dx), -(hu - hd) * zs / (2.0 * dx), 1.0));
  let world = vec3f(V.origin.x + (f32(i) + 0.5) * dx, V.origin.y + (f32(j) + 0.5) * dx, hgt * zs);
  var o: Out;
  o.clip = V.view_proj * vec4f(world, 1.0);
  o.world = world;
  o.normal = n;
  let z = S[k].x;
  let eta = eta_at(k);
  o.depth = max(eta - z, 0.0);
  o.ground = z;
  o.surface = eta;
  let border = f32(min(min(i, j), min(i32(V.dims.x) - 1 - i, i32(V.dims.y) - 1 - j)));
  // a nested grid's surface, as shown, blends into its parent's over its outer 30 cells: the
  // two models differ there by a few cm (different resolution), and the surge colour is
  // steep enough to show that as a seam. Only the colour blends; depth and shape do not.
  if (V.parent.w > 0.5) {
    let pe = parent_eta(world.xy);
    if (pe.y > 0.0) { o.surface = mix(pe.x, eta, smoothstep(0.0, 30.0, border)); }
  }
  let f = F[k];
  o.wind = vec3f(f.w, f.y, f.z);
  o.edge = select(1.0, smoothstep(0.0, 40.0, border), V.hole.x < 1e11);  // only the outer grid (the one with a hole) fades
  o.rim = select(smoothstep(0.0, 30.0, border), 1.0, V.hole.x < 1e11);
  // lights go out over ten minutes from when the cell first got wet (-1: never yet)
  let wet_at = STATS[k].z;
  let out = select(0.0, smoothstep(0.0, 600.0, V.style.x - wet_at), wet_at >= 0.0);
  o.lit = LIGHT[k] * (1.0 - out);
  o.ref_eta = select(-1.0e4, REF[k], V.dims.w == 2u);
  return o;
}

// The parent grid's water level at a world point: bilinear over its wet cells (y = weight).
fn parent_eta(p: vec2f) -> vec2f {
  let fi = (p.x - V.parent.x) / V.parent.z - 0.5;
  let fj = (p.y - V.parent.y) / V.parent.z - 0.5;
  let i0 = i32(floor(fi));
  let j0 = i32(floor(fj));
  let a = fi - floor(fi);
  let b = fj - floor(fj);
  var sum = 0.0;
  var wsum = 0.0;
  for (var c = 0; c < 4; c = c + 1) {
    let i = clamp(i0 + (c & 1), 0, i32(V.pdims.x) - 1);
    let j = clamp(j0 + (c >> 1u), 0, i32(V.pdims.y) - 1);
    let k = u32(j) * V.pdims.x + u32(i);
    let w = select(1.0 - a, a, (c & 1) == 1) * select(1.0 - b, b, (c >> 1u) == 1);
    if (PU[k].x - PS[k].x > 0.02 && w > 0.0) {
      sum = sum + w * PU[k].x;
      wsum = wsum + w;
    }
  }
  return vec2f(sum / max(wsum, 1e-6), wsum);
}

fn hash1(c: vec2f) -> f32 { return fract(sin(dot(c, vec2f(127.1, 311.7))) * 43758.5453); }

fn value_noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash1(i), hash1(i + vec2f(1.0, 0.0)), u.x), mix(hash1(i + vec2f(0.0, 1.0)), hash1(i + vec2f(1.0, 1.0)), u.x), u.y);
}

// Whitecaps: the share of sea covered by breaking waves rises steeply with the wind,
// W = 3.84e-6 U^3.41 (Monahan & O'Muircheartaigh 1980; U = 10 m wind, m/s). Up close
// they are streaks drawn along the wind, as many as W says; from far away, their average.
fn whitecaps(wind: vec3f, p: vec2f, footprint: f32, t: f32) -> f32 {
  let u = clamp(wind.x, 0.0, 70.0);
  let cover = clamp(3.84e-6 * pow(max(u, 1e-3), 3.41), 0.0, 1.0);
  if (cover < 1e-3) { return 0.0; }
  let d = select(vec2f(1.0, 0.0), normalize(wind.yz), length(wind.yz) > 1e-9);
  let q = vec2f(dot(p, d) - 0.6 * u * t, dot(p, vec2f(-d.y, d.x)));
  let n = 0.65 * value_noise(q / vec2f(220.0, 45.0)) + 0.35 * value_noise(q / vec2f(70.0, 18.0) + 17.0);
  let streaks = smoothstep(1.0 - cover - 0.04, 1.0 - cover + 0.04, n);
  return mix(streaks, cover, smoothstep(8.0, 30.0, footprint));
}

// Moonlight on the water: a microfacet highlight whose spread is the sea's slope variance,
// which Cox and Munk (1954) measured to grow with the wind: s2 = 0.003 + 0.00512 U. Calm
// water draws a narrow path of light; a storm sea scatters it to nothing. Under the storm's
// gale-force winds the sky is overcast (its cloud shield): no moon there.
fn moon_glitter(n: vec3f, vdir: vec3f, wind: vec3f) -> f32 {
  let l = V.moon.xyz;
  if (l.z <= 0.0 || V.moon.w <= 0.0) { return 0.0; }
  let u = clamp(wind.x, 0.0, 70.0);
  let s2 = 0.003 + 0.00512 * u;
  let h = normalize(l + vdir);
  let c = max(dot(n, h), 1e-3);
  let c2 = c * c;
  let d = exp(-(1.0 - c2) / (c2 * s2)) / (3.14159265 * s2 * c2 * c2);
  let fres = 0.02 + 0.98 * pow(1.0 - max(dot(h, vdir), 0.0), 5.0);
  let spec = d * fres / (4.0 * max(dot(n, vdir), 0.05));
  let clear = 1.0 - smoothstep(12.0, 17.5, u);
  return spec * V.moon.w * clear * smoothstep(0.0, 0.08, l.z);
}

fn in_hole(p: vec2f) -> bool {
  return p.x > V.hole.x && p.x < V.hole.z && p.y > V.hole.y && p.y < V.hole.w;
}

@fragment
fn fs_terrain(o: Out) -> @location(0) vec4f {
  // derivatives must come before any discard (uniform control flow)
  let zw = max(fwidth(o.ground), 1e-4);
  let footprint = max(fwidth(o.world.x), fwidth(o.world.y));  // metres per pixel
  if (in_hole(o.world.xy)) { discard; }
  // hill shading relative to flat ground, so a coarse grid (smooth, nearly flat normals)
  // and a fine one (rough) share the same base tone and no seam shows between them
  let lambert = max(dot(normalize(o.normal), V.light.xyz), 0.0);
  let shade = clamp(1.0 + 1.4 * (lambert - V.light.z), 0.45, 1.35);
  let z = o.ground;
  // night land: near-black lowlands lifting to slate on the ridges
  var c = mix(vec3f(0.050, 0.060, 0.075), vec3f(0.17, 0.18, 0.20), smoothstep(0.0, 25.0, z));
  // sea floor under the water (seen only through very shallow water)
  if (z < 0.0) { c = vec3f(0.03, 0.05, 0.08); }
  c = c * shade;
  // 1 m contours on low land, fading out above 10 m
  if (z > 0.0 && z < 10.0) {
    let f = abs(fract(z + 0.5) - 0.5) / zw;
    let line = 1.0 - clamp(f, 0.0, 1.0);
    c = mix(c, vec3f(0.30, 0.34, 0.40), 0.28 * line * (1.0 - z / 10.0));
  }
  c = c + city_light(o.lit, o.world.xy, footprint);
  // ground the other run flooded and this one did not: blue, so drier places show too
  if (V.dims.w == 2u && o.ref_eta - o.ground > 0.05 && o.depth <= 0.02) {
    c = mix(c, vec3f(0.18, 0.42, 0.95), 0.7 * smoothstep(0.05, 0.6, o.ref_eta - o.ground));
  }
  return vec4f(mix(vec3f(0.012, 0.016, 0.028), c * dim_at(o.rim), o.edge), 1.0);
}

// City lights as points of sodium orange (whiter where brightest) over a faint sky glow.
// The points sit on a jittered lattice whose spacing follows the pixel size, so at any
// zoom they stay a few pixels apart and about a pixel wide; between two lattice sizes the
// two are cross-faded, so nothing pops as the camera moves. How many lattice sites are
// lit follows the map's brightness. (The pattern is decoration; only its density is data.)
fn hash2(c: vec2f) -> vec2f {
  let a = fract(sin(dot(c, vec2f(12.9898, 78.233))) * 43758.5453);
  let b = fract(sin(dot(c, vec2f(39.3468, 11.135))) * 24634.6345);
  return vec2f(a, b);
}

fn sparkle(p: vec2f, spacing: f32, b: f32, footprint: f32) -> f32 {
  let q = p / spacing;
  let id = floor(q);
  let h = hash2(id);
  let centre = 0.2 + 0.6 * hash2(id + vec2f(17.0, 5.0));
  let d = length(fract(q) - centre) * spacing;
  let r = max(footprint * 0.8, spacing * 0.06);
  let on = step(1.0 - 0.8 * b, h.x);
  return exp(-(d * d) / (r * r)) * on * (0.55 + 0.9 * h.y);
}

fn city_light(lit: f32, p: vec2f, footprint: f32) -> vec3f {
  if (lit <= 0.002) { return vec3f(0.0); }
  let b = pow(lit, 1.8);
  let level = log2(max(footprint * 5.0, 50.0) / 50.0);
  let l0 = floor(level);
  let s0 = 50.0 * exp2(l0);
  let pts = mix(sparkle(p, s0, b, footprint), sparkle(p, 2.0 * s0, b, footprint), level - l0);
  let colour = mix(vec3f(1.0, 0.50, 0.16), vec3f(1.0, 0.82, 0.58), b * pts);
  return colour * (0.75 * pts + 0.05 * b);
}

// The outer grid fades back when the camera is close in, so the finer grid reads as the
// focus; the inner grid feathers into that dimness over its own border.
fn dim_at(rim: f32) -> f32 {
  if (V.hole.x < 1e11) { return 1.0 - V.style.w; }
  return mix(1.0 - V.style.w, 1.0, rim);
}

// Water standing on ground that is normally dry, by its depth, in the National Hurricane
// Center's inundation bands: up to 1 ft (0.3 m) blue, 1-3 ft yellow, 3-6 ft orange, over 6 ft
// (1.8 m) red; each band blends into the next over a few centimetres.
fn flood_colour(h: f32) -> vec3f {
  var c = mix(vec3f(0.31, 0.62, 0.98), vec3f(0.98, 0.86, 0.30), smoothstep(0.27, 0.33, h));
  c = mix(c, vec3f(1.00, 0.55, 0.16), smoothstep(0.88, 0.95, h));
  return mix(c, vec3f(0.93, 0.22, 0.20), smoothstep(1.78, 1.85, h));
}

@fragment
fn fs_water(o: Out) -> @location(0) vec4f {
  // derivatives must come before any discard (uniform control flow)
  let footprint = max(fwidth(o.world.x), fwidth(o.world.y));
  let gw = max(fwidth(o.ground), 1e-3);
  if (in_hole(o.world.xy) || o.depth <= 0.02) { discard; }
  let h = o.depth;
  let surge = o.surface - V.style.y;
  let n = normalize(o.normal);
  // sea by depth: deep Gulf navy to shelf blue
  var c = mix(vec3f(0.035, 0.11, 0.20), vec3f(0.010, 0.028, 0.065), 1.0 - exp(-h / 25.0));
  // open water is opaque (no ground shows through 1.5 m of sea), the same on both grids
  var alpha = clamp(h / 1.5, 0.55, 1.0);
  // surge: cyan glowing to white as the sea rises above its normal level
  let rise = clamp(surge / 3.0, 0.0, 1.0);
  let glow = mix(vec3f(0.10, 0.55, 0.95), vec3f(0.90, 0.98, 1.0), rise * rise);
  c = mix(c, glow, smoothstep(0.15, 0.9, surge) * (0.35 + 0.65 * rise));
  // the sea pulled away (blowout): a cold violet tint
  c = mix(c, vec3f(0.10, 0.06, 0.22), smoothstep(0.1, 1.5, -surge) * 0.8);
  // ground that is normally dry, now under water, by the depth of water on it
  if (o.ground > 0.05) {
    c = flood_colour(h);
    alpha = clamp(0.6 + 1.5 * h, 0.6, 0.95);
  }
  // mode 2: this run's highest water against the other's, red where higher, blue where lower
  if (V.dims.w == 2u) {
    let d = o.surface - max(o.ref_eta, o.ground);
    let up = vec3f(0.98, 0.42, 0.22);
    let down = vec3f(0.18, 0.42, 0.95);
    // linear from 2 cm to 2 m, so differences of a metre and of two still look different
    c = mix(vec3f(0.10, 0.16, 0.24), select(down, up, d > 0.0), clamp((abs(d) - 0.02) / 1.98, 0.0, 1.0));
    alpha = 0.95;
  }
  // a little sky in the surface
  let fres = pow(1.0 - max(n.z, 0.0), 3.0);
  c = c + fres * vec3f(0.08, 0.10, 0.14);
  // where the sea floor is 50 m and 100 m deep (the model's own bed), when the story asks
  if (V.eye.w > 0.0 && o.ground < -20.0) {
    let d = -o.ground;
    let line = max(1.0 - clamp(abs(d - 50.0) / (1.3 * gw), 0.0, 1.0), 1.0 - clamp(abs(d - 100.0) / (1.3 * gw), 0.0, 1.0));
    c = mix(c, vec3f(0.95, 0.86, 0.60), 0.85 * V.eye.w * line);
  }
  // whitecaps where the model's wind is strong enough to break waves (open water only)
  let foam = whitecaps(o.wind, o.world.xy, footprint, V.style.x) * smoothstep(0.5, 3.0, h);
  c = mix(c, vec3f(0.62, 0.70, 0.78), 0.55 * foam);
  alpha = max(alpha, 0.55 * foam);
  // moonlight, tone-mapped so the brightest glints stay below white
  let vdir = normalize(V.eye.xyz - o.world);
  let g = moon_glitter(n, vdir, o.wind);
  c = c + vec3f(0.78, 0.84, 0.95) * (g / (1.0 + g));
  alpha = max(alpha, min(0.97, g));
  // the inner grid's water is opaque toward its rim, so where the two grids' seas meet no
  // pixel blends two transparent surfaces (that showed as a dotted seam)
  if (V.hole.x > 1e11) { alpha = mix(1.0, alpha, smoothstep(0.0, 6.0, o.rim * 30.0)); }
  // water is not dimmed: the sea runs continuously across both grids
  return vec4f(mix(vec3f(0.012, 0.016, 0.028), c * V.style.z, o.edge), alpha);
}
