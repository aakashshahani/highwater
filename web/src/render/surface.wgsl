// Terrain and water drawn straight from a simulation grid's GPU buffers.
// One vertex per cell centre; the index buffer makes two triangles per 2x2 block.
//
// Look: cartographic night. Dark land with hill shading and 1 m contours (Florida
// is low, and the contours show how low); the sea shaded by depth; the surge
// glowing from cyan to white as it rises; land under water in teal.
//
// City lights come from NASA's Black Marble 2016 map. Where the model has put water
// on the ground they fade out over a few minutes and stay out: a picture of where
// the water reached, not a forecast of power outages.

struct View {
  view_proj: mat4x4f,
  origin: vec4f,      // grid's cell (0,0) corner relative to the world centre (x, y), dx, vertical scale
  dims: vec4u,        // nx, ny, draw kind (0 terrain, 1 water), mode (0 now, 1 max)
  hole: vec4f,        // world rect covered by a finer grid (x0, y0, x1, y1); skip it
  light: vec4f,       // direction to the light (xyz), ambient
  style: vec4f,       // time, surge reference level, exposure, context dimming (outer grid when zoomed in)
};

@group(0) @binding(0) var<uniform> V: View;
@group(0) @binding(1) var<storage, read> S: array<vec4f>;      // z, manning, f, -
@group(0) @binding(2) var<storage, read> U: array<vec4f>;      // eta, hu, hv, -
@group(0) @binding(3) var<storage, read> STATS: array<vec4f>;  // max eta, t of max, first wet, max speed
@group(0) @binding(4) var<storage, read> LIGHT: array<f32>;     // night-lights brightness 0..1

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
};

fn cell_index(i: i32, j: i32) -> u32 {
  let ii = clamp(i, 0, i32(V.dims.x) - 1);
  let jj = clamp(j, 0, i32(V.dims.y) - 1);
  return u32(jj) * V.dims.x + u32(ii);
}

fn eta_at(k: u32) -> f32 {
  if (V.dims.w == 1u) { return max(STATS[k].x, S[k].x); }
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
  o.edge = select(1.0, smoothstep(0.0, 40.0, border), V.hole.x < 1e11);  // only the outer grid (the one with a hole) fades
  o.rim = select(smoothstep(0.0, 30.0, border), 1.0, V.hole.x < 1e11);
  // lights go out over ten minutes from when the cell first got wet (-1: never yet)
  let wet_at = STATS[k].z;
  let out = select(0.0, smoothstep(0.0, 600.0, V.style.x - wet_at), wet_at >= 0.0);
  o.lit = LIGHT[k] * (1.0 - out);
  return o;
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

@fragment
fn fs_water(o: Out) -> @location(0) vec4f {
  if (in_hole(o.world.xy) || o.depth <= 0.02) { discard; }
  let h = o.depth;
  let surge = o.surface - V.style.y;
  let n = normalize(o.normal);
  // sea by depth: deep Gulf navy to shelf blue
  var c = mix(vec3f(0.035, 0.11, 0.20), vec3f(0.010, 0.028, 0.065), 1.0 - exp(-h / 25.0));
  var alpha = clamp(h / 1.5, 0.55, 0.97);
  // surge: cyan glowing to white as the sea rises above its normal level
  let rise = clamp(surge / 3.0, 0.0, 1.0);
  let glow = mix(vec3f(0.10, 0.55, 0.95), vec3f(0.90, 0.98, 1.0), rise * rise);
  c = mix(c, glow, smoothstep(0.15, 0.9, surge) * (0.35 + 0.65 * rise));
  // the sea pulled away (blowout): a cold violet tint
  c = mix(c, vec3f(0.10, 0.06, 0.22), smoothstep(0.1, 1.5, -surge) * 0.8);
  // ground that is normally dry, now under water: a calm cyan that brightens with depth
  if (o.ground > 0.05) {
    let flood = clamp(h / 2.0, 0.0, 1.0);
    c = mix(vec3f(0.06, 0.32, 0.40), vec3f(0.45, 0.86, 0.92), flood * flood);
    alpha = clamp(0.45 + 0.6 * h, 0.45, 0.92);
  }
  // a little sky in the surface
  let fres = pow(1.0 - max(n.z, 0.0), 3.0);
  c = c + fres * vec3f(0.08, 0.10, 0.14);
  // the inner grid's water is opaque toward its rim, so where the two grids' seas meet no
  // pixel blends two transparent surfaces (that showed as a dotted seam)
  if (V.hole.x > 1e11) { alpha = mix(1.0, alpha, smoothstep(0.0, 6.0, o.rim * 30.0)); }
  // water is not dimmed: the sea runs continuously across both grids
  return vec4f(mix(vec3f(0.012, 0.016, 0.028), c * V.style.z, o.edge), alpha);
}
