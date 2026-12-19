// One-way nesting: a coarse parent grid sets the sea level on a finer child's edges.
//
//   nest_decide, nest_sample, nest_commit (after the parent's steps): if the child has
//     caught up with the newest sample and the parent has moved on, record the parent's
//     water at each child edge point into the older slot, stamped with the parent's own
//     clock (not a time the host asked for: in a live view the parent may not have got
//     there yet). The child may then step up to that time and no further, and the parent
//     at most max_lead beyond it. Both limits are set here, on the GPU (LIM in swe.wgsl:
//     the child's slot 0, the parent's slot 1, so a grid can be both, as the bay is).
//     With max_lead set, a sample waits until the parent has gone the whole interval, so a
//     live view samples at exactly the times a lockstep run does (and its last sample is at
//     the end only if the run's length is a whole number of intervals).
//   nest_apply (on the child, before each RK stage): the edge level, linear in time
//     between the older and the newer sample, into the child's BND buffer. A stage time
//     outside the two samples would mean the edge came from the wrong time: it is counted
//     as unhealthy, so the run stops instead of drifting silently.

const H_WET: f32 = 1e-3;
// Clocks are float32: near 3e5 s (a 78 h storm) one unit in the last place is 0.03 s, and a
// grid stopped at a limit lands on it to within about one. "Caught up" allows a few of those
// (5e-7 t); an error needs four times more. Anything looser lets a child that is still short
// of the newest sample have it overwritten.
fn tol(t: f32) -> f32 { return max(1e-3, abs(t) * 5e-7); }

struct NestParams {
  n_points: u32, force: u32, n_edge: u32, _b: u32,  // n_points = 2 ghost layers x n_edge; force: sample now (priming)
  max_lead: f32, _c: f32, _d: f32, _e: f32,          // how far the parent may run past the newest sample, s
};

struct Slots { t0: f32, t1: f32, newest: u32, take: u32 };

struct Control { t: f32, t_comp: f32, dt: f32, t_stage: f32, speed_bits: u32, steps: u32, bad: u32, first_bad: u32, held: u32, _c1: u32, _c2: u32, _c3: u32 };
struct ControlRW {
  t: f32, t_comp: f32, dt: f32, t_stage: f32,
  speed_bits: atomic<u32>, steps: u32, bad: atomic<u32>, first_bad: atomic<u32>,
  held: u32, _c1: u32, _c2: u32, _c3: u32,
};

@group(0) @binding(0) var<uniform> NP: NestParams;
@group(0) @binding(1) var<storage, read> PU: array<vec4f>;       // parent state (eta, hu, hv, -)
@group(0) @binding(2) var<storage, read> PS: array<vec4f>;       // parent statics (z, ...)
@group(0) @binding(3) var<storage, read> PTS: array<vec4u>;      // per point: 4 parent cell indices
@group(0) @binding(4) var<storage, read> WTS: array<vec4f>;      // per point: 4 bilinear weights
@group(0) @binding(5) var<storage, read_write> SERIES: array<f32>; // 2 slots x 3 (eta, u, v) x n_points
@group(0) @binding(6) var<storage, read_write> ctl: ControlRW;  // child clock (and its health counter)
@group(0) @binding(7) var<storage, read_write> BND: array<f32>;   // child edge levels
@group(0) @binding(8) var<storage, read> pctl: Control;           // parent clock
@group(0) @binding(9) var<storage, read_write> SL: Slots;         // the two samples' times
@group(0) @binding(10) var<storage, read_write> PLIM: array<f32>; // parent's time limit
@group(0) @binding(11) var<storage, read_write> CLIM: array<f32>; // child's time limit

fn newest_time() -> f32 { return select(SL.t0, SL.t1, SL.newest == 1u); }

@compute @workgroup_size(1)
fn nest_decide() {
  let tn = newest_time();
  // Each grid must have finished stepping to its limit (its clock reads dt = 0): a step that
  // ends at a limit can land a rounding short of it, and the tiny step that closes the gap
  // must come before the sample whether or not a batch of steps happened to end in between,
  // or how steps fall into frames would change the result (found by engine/test/skip.test.ts
  // and LIVE hindcasts: one bay step in 58,697 went missing in some frame patterns)
  let caught_up = ctl.t >= tn - tol(tn) && ctl.dt == 0.0;
  // with a lead set, only once the parent has gone the whole interval: samples then fall on
  // the same marks (every max_lead from the start) as in a lockstep run with that chunk
  let full = NP.max_lead > 1.0e30 || pctl.t >= tn + NP.max_lead - tol(tn + NP.max_lead);
  let moved = pctl.t > tn + tol(tn) && full && pctl.dt == 0.0;
  SL.take = select(0u, 1u, NP.force == 1u || (caught_up && moved));
}

@compute @workgroup_size(64)
fn nest_sample(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  if (e >= NP.n_points || SL.take == 0u) { return; }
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
  // into the older slot, which nest_commit then makes the newest
  let base = (1u - SL.newest) * 3u * NP.n_points;
  // no wet parent cell around: a marker the child reads as land, a wall (swe.wgsl)
  SERIES[base + e] = select(-1.0e4, sum / max(wsum, 1e-12), wsum > 0.0);
  // velocity = interpolated discharge / interpolated depth (keeps the flux)
  SERIES[base + NP.n_points + e] = select(0.0, qx / max(hsum, 1e-6), hsum > 1e-6);
  SERIES[base + 2u * NP.n_points + e] = select(0.0, qy / max(hsum, 1e-6), hsum > 1e-6);
}

@compute @workgroup_size(1)
fn nest_commit() {
  if (SL.take == 0u) { return; }
  let slot = 1u - SL.newest;
  if (slot == 0u) { SL.t0 = pctl.t; } else { SL.t1 = pctl.t; }
  SL.newest = slot;
  SL.take = 0u;
  CLIM[0] = pctl.t;
  PLIM[1] = pctl.t + NP.max_lead;
}

@compute @workgroup_size(64)
fn nest_apply(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  if (e >= NP.n_points) { return; }
  let n = NP.n_points;
  let newer = SL.newest;
  let older = 1u - newer;
  let t_new = newest_time();
  let t_old = select(SL.t0, SL.t1, older == 1u);
  let span = t_new - t_old;
  var w = 1.0;
  if (span > 1e-6) { w = clamp((ctl.t_stage - t_old) / span, 0.0, 1.0); }
  if (e == 0u && (ctl.t_stage < t_old - 4.0 * tol(t_old) || ctl.t_stage > t_new + 4.0 * tol(t_new))) {
    atomicAdd(&ctl.bad, 1u);
  }
  let layer = e / NP.n_edge;
  let edge = e % NP.n_edge;
  for (var f = 0u; f < 3u; f = f + 1u) {
    BND[(2u * f + layer) * NP.n_edge + edge] = mix(SERIES[older * 3u * n + f * n + e], SERIES[newer * 3u * n + f * n + e], w);
  }
}
