// Wind streaks: particles carried by the storm's surface wind, drawn as short glowing
// lines. The wind comes straight from the simulation's forcing buffer F on the outer
// grid: F.yz is the wind stress (its direction is the wind's), F.w the 10 m wind speed.

struct Params {
  view_proj: mat4x4f,
  grid: vec4f,       // outer grid's cell (0,0) corner relative to the world centre (x, y), dx, -
  dims: vec4u,       // nx, ny, particle count, frame
  motion: vec4f,     // seconds of wind per frame (visual), streak length (s), streak width (m), -
};

struct Particle { pos: vec2f, prev: vec2f, age: f32, life: f32, speed: f32, seed: f32 };

@group(0) @binding(0) var<uniform> W: Params;
@group(0) @binding(1) var<storage, read> F: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> P: array<Particle>;  // compute: moves them
@group(0) @binding(3) var<storage, read> PR: array<Particle>;        // vertex: draws them (same buffer)

fn hash(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967295.0;
}

// wind (m/s, east and north) at a world point, bilinear over the outer grid's cells
fn wind_at(p: vec2f) -> vec2f {
  let g = (p - W.grid.xy) / W.grid.z - vec2f(0.5);
  let nx = i32(W.dims.x);
  let ny = i32(W.dims.y);
  let i0 = clamp(i32(floor(g.x)), 0, nx - 2);
  let j0 = clamp(i32(floor(g.y)), 0, ny - 2);
  let f = clamp(g - vec2f(f32(i0), f32(j0)), vec2f(0.0), vec2f(1.0));
  var acc = vec2f(0.0);
  for (var c = 0u; c < 4u; c = c + 1u) {
    let di = i32(c & 1u);
    let dj = i32(c >> 1u);
    let k = u32((j0 + dj) * nx + i0 + di);
    let s = F[k];
    let tau = vec2f(s.y, s.z);
    let mag = length(tau);
    let dir = select(vec2f(0.0), tau / mag, mag > 1e-9);
    let w = select(1.0 - f.x, f.x, di == 1) * select(1.0 - f.y, f.y, dj == 1);
    acc = acc + w * dir * s.w;
  }
  return acc;
}

fn respawn(i: u32) -> Particle {
  let seed = i * 9781u + W.dims.w * 6271u;
  let size = vec2f(f32(W.dims.x), f32(W.dims.y)) * W.grid.z;
  let pos = W.grid.xy + vec2f(hash(seed), hash(seed + 1u)) * size;
  var q: Particle;
  q.pos = pos;
  q.prev = pos;
  q.age = 0.0;
  q.life = 60.0 + 120.0 * hash(seed + 2u);
  q.speed = 0.0;
  q.seed = hash(seed + 3u);
  return q;
}

@compute @workgroup_size(256)
fn advect(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= W.dims.z) { return; }
  var q = P[i];
  if (q.life == 0.0 || q.age > q.life) { q = respawn(i); }
  let w = wind_at(q.pos);
  q.prev = q.pos;
  q.pos = q.pos + w * W.motion.x;
  q.speed = length(w);
  q.age = q.age + 1.0;
  let size = vec2f(f32(W.dims.x), f32(W.dims.y)) * W.grid.z;
  let rel = q.pos - W.grid.xy;
  if (rel.x < 0.0 || rel.y < 0.0 || rel.x > size.x || rel.y > size.y) { q.age = q.life + 1.0; }
  P[i] = q;
}

struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) alpha: f32,
  @location(1) along: f32,
};

// six vertices per particle: a thin quad from the tail to the head of its streak
@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  let q = PR[ii];
  let dir = q.pos - q.prev;
  let len = length(dir);
  let d = select(vec2f(1.0, 0.0), dir / len, len > 1e-6);
  let tail = q.pos - d * q.speed * W.motion.y;
  let side = vec2f(-d.y, d.x) * W.motion.z;  // width in metres, scaled with the view
  let corner = array<vec2f, 6>(vec2f(0, -1), vec2f(1, -1), vec2f(1, 1), vec2f(0, -1), vec2f(1, 1), vec2f(0, 1))[vi];
  let p = mix(tail, q.pos, corner.x) + side * corner.y;
  var o: VOut;
  o.clip = W.view_proj * vec4f(p, 200.0, 1.0);
  // invisible in calm air, brightest in hurricane winds; fade in and out over a life
  let strength = smoothstep(8.0, 45.0, q.speed);
  let life = smoothstep(0.0, 12.0, q.age) * (1.0 - smoothstep(q.life - 12.0, q.life, q.age));
  o.alpha = 0.16 * strength * life * (0.35 + 0.65 * q.seed);
  o.along = corner.x;
  return o;
}

@fragment
fn fs(o: VOut) -> @location(0) vec4f {
  let a = o.alpha * o.along * o.along;  // bright head, fading tail
  return vec4f(vec3f(0.80, 0.90, 1.0) * a, a);
}
