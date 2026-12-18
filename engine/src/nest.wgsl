// One-way nesting: a coarse parent grid sets the sea level on a finer child's edges.
//
//   nest_sample (on the parent, after it reaches a sample time): water level at each
//     child edge point, interpolated from the parent's wet cells, into slot `slot`
//   nest_apply  (on the child, before each RK stage): that edge level, linear in time
//     between the two most recent samples, into the child's BND buffer

const H_WET: f32 = 1e-3;

struct NestParams {
  n_points: u32, slot: u32, n_edge: u32, _b: u32,  // n_points = 2 ghost layers x n_edge
  t_slot0: f32, t_slot1: f32, _c: f32, _d: f32,   // sample time held in each slot
};

struct Control { t: f32, t_comp: f32, dt: f32, t_stage: f32, speed_bits: u32, steps: u32, _a: u32, _b: u32 };

@group(0) @binding(0) var<uniform> NP: NestParams;
@group(0) @binding(1) var<storage, read> PU: array<vec4f>;       // parent state (eta, hu, hv, -)
@group(0) @binding(2) var<storage, read> PS: array<vec4f>;       // parent statics (z, ...)
@group(0) @binding(3) var<storage, read> PTS: array<vec4u>;      // per point: 4 parent cell indices
@group(0) @binding(4) var<storage, read> WTS: array<vec4f>;      // per point: 4 bilinear weights
@group(0) @binding(5) var<storage, read_write> SERIES: array<f32>; // 2 slots x 3 (eta, u, v) x n_points
@group(0) @binding(6) var<storage, read> ctl: Control;           // child clock
@group(0) @binding(7) var<storage, read_write> BND: array<f32>;   // child edge levels

@compute @workgroup_size(64)
fn nest_sample(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  if (e >= NP.n_points) { return; }
  let idx = PTS[e];
  let w = WTS[e];
  var sum = 0.0;
  var wsum = 0.0;
  var qx = 0.0;
  var qy = 0.0;
  var hsum = 0.0;
  for (var c = 0u; c < 4u; c = c + 1u) {
    let k = idx[c];
    let s = PU[k];
    let z = PS[k].x;
    // only wet parent cells: a dry cell's "surface" is the land, not the sea
    if (s.x - z > H_WET && w[c] > 0.0) {
      sum = sum + w[c] * s.x;
      wsum = wsum + w[c];
      qx = qx + w[c] * s.y;
      qy = qy + w[c] * s.z;
      hsum = hsum + w[c] * (s.x - z);
    }
  }
  let base = NP.slot * 3u * NP.n_points;
  // no wet parent cell around: leave the child's edge dry (far below any ground)
  SERIES[base + e] = select(-1.0e4, sum / max(wsum, 1e-12), wsum > 0.0);
  // velocity = interpolated discharge / interpolated depth (keeps the flux)
  SERIES[base + NP.n_points + e] = select(0.0, qx / max(hsum, 1e-6), hsum > 1e-6);
  SERIES[base + 2u * NP.n_points + e] = select(0.0, qy / max(hsum, 1e-6), hsum > 1e-6);
}

@compute @workgroup_size(64)
fn nest_apply(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  if (e >= NP.n_points) { return; }
  let span = NP.t_slot1 - NP.t_slot0;
  var w = 0.0;
  if (abs(span) > 1e-6) { w = clamp((ctl.t_stage - NP.t_slot0) / span, 0.0, 1.0); }
  let n = NP.n_points;
  let layer = e / NP.n_edge;
  let edge = e % NP.n_edge;
  for (var f = 0u; f < 3u; f = f + 1u) {
    BND[(2u * f + layer) * NP.n_edge + edge] = mix(SERIES[f * n + e], SERIES[3u * n + f * n + e], w);
  }
}
