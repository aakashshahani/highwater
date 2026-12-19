// Hurricane forcing on the GPU. Mirrors ref/storm.py `fields`: Holland (1980)
// pressure, the per-quadrant wind table built from NHC's radii, inflow angle,
// forward-motion asymmetry and a capped Garratt drag law.
//
//   storm_state  (1 thread)  : interpolate the track at the stage time
//   storm_fields (per cell)  : pressure and wind stress into F
//   boundary_ib  (per edge)  : open edges follow the inverse barometer

const RHO_AIR: f32 = 1.15;
const RHO_WATER: f32 = 1025.0;
const G: f32 = 9.81;
const OMEGA: f32 = 7.2921e-5;
const R_EARTH: f32 = 6371000.0;
const E: f32 = 2.718281828;
const PI: f32 = 3.14159265358979;

struct StormParams {
  nx: u32, ny: u32, n_fix: u32, profile_n: u32,
  quant: f32, quant_offset: f32, p_ambient: f32, wind_model: u32,  // wind_model 1 = radii table
  bl_factor: f32, avg_factor: f32, inflow: f32, trans_factor: f32,
  trans_rotation: f32, cd_cap: f32, b_min: f32, b_max: f32,
  profile_lr0: f32, profile_dlr: f32, ramp: f32, drag_law: u32,  // ramp: fade-in seconds; drag_law 1 = Zijlema 2012
};

struct Control { t: f32, t_comp: f32, dt: f32, t_stage: f32, speed_bits: u32, steps: u32, _a: u32, _b: u32, held: u32, _c1: u32, _c2: u32, _c3: u32 };

// Storm at the current stage time, written by storm_state for storm_fields.
struct State {
  lat: f32, lon: f32, vt_e: f32, vt_n: f32,
  vmax: f32, pc: f32, pn: f32, rmw: f32,
  k: u32, w: f32, _a: f32, _b: f32,
  last_tq: f32, changed: u32, _c: f32, _d: f32,  // fields are recomputed only when tq moves
};

@group(0) @binding(0) var<uniform> SP: StormParams;
@group(0) @binding(1) var<storage, read> ctl: Control;
@group(0) @binding(2) var<storage, read> TRACK: array<f32>;     // per fix: t, lat, lon, dlat, dlon, vmax, pc, pn, rmw
@group(0) @binding(3) var<storage, read> PROF: array<f32>;      // per fix: 4 quadrants x profile_n speeds
@group(0) @binding(4) var<storage, read_write> ST: State;
@group(0) @binding(5) var<storage, read> GEO: array<vec2f>;     // lat, lon per cell
@group(0) @binding(6) var<storage, read_write> F: array<vec4f>; // pressure, tau_x, tau_y, -
@group(0) @binding(7) var<storage, read_write> BND: array<f32>;

const STRIDE: u32 = 9u;
fn tr(k: u32, f: u32) -> f32 { return TRACK[k * STRIDE + f]; }

@compute @workgroup_size(1)
fn storm_state() {
  // a held step (swe.wgsl clock) needs no forcing: F stays, and the next real stage's tick check
  // still compares against the last tick computed
  if (ctl.held == 1u) { ST.changed = 0u; return; }
  // forcing is refreshed on a fixed clock (every `quant` s of absolute time), like the reference
  // GPU compilers divide by multiplying with the reciprocal, so 108000 / 300 can land just
  // under 360; the small nudge keeps exact boundaries on the right side, as in float64
  var t = floor((ctl.t_stage + SP.quant_offset) / SP.quant + 1e-4) * SP.quant - SP.quant_offset;
  // the storm only changes when the forcing clock ticks; until then F already holds it
  ST.changed = select(0u, 1u, t != ST.last_tq);
  ST.last_tq = t;
  let n = SP.n_fix;
  t = clamp(t, tr(0u, 0u), tr(n - 1u, 0u));
  var k = 0u;
  loop {
    if (k + 2u >= n || tr(k + 1u, 0u) >= t) { break; }
    k = k + 1u;
  }
  let t0 = tr(k, 0u);
  let t1 = tr(k + 1u, 0u);
  let h = t1 - t0;
  let s = clamp((t - t0) / h, 0.0, 1.0);
  // cubic Hermite with the reference's PCHIP slopes: identical curve
  let h00 = (1.0 + 2.0 * s) * (1.0 - s) * (1.0 - s);
  let h10 = s * (1.0 - s) * (1.0 - s);
  let h01 = s * s * (3.0 - 2.0 * s);
  let h11 = s * s * (s - 1.0);
  let lat = h00 * tr(k, 1u) + h10 * h * tr(k, 3u) + h01 * tr(k + 1u, 1u) + h11 * h * tr(k + 1u, 3u);
  let lon = h00 * tr(k, 2u) + h10 * h * tr(k, 4u) + h01 * tr(k + 1u, 2u) + h11 * h * tr(k + 1u, 4u);
  // derivatives of the Hermite basis, per second
  let d00 = 6.0 * s * s - 6.0 * s;
  let d10 = 3.0 * s * s - 4.0 * s + 1.0;
  let d01 = -6.0 * s * s + 6.0 * s;
  let d11 = 3.0 * s * s - 2.0 * s;
  let dlat = (d00 * tr(k, 1u) + d01 * tr(k + 1u, 1u)) / h + d10 * tr(k, 3u) + d11 * tr(k + 1u, 3u);
  let dlon = (d00 * tr(k, 2u) + d01 * tr(k + 1u, 2u)) / h + d10 * tr(k, 4u) + d11 * tr(k + 1u, 4u);
  ST.lat = lat;
  ST.lon = lon;
  ST.vt_n = radians(dlat) * R_EARTH;
  ST.vt_e = radians(dlon) * R_EARTH * cos(radians(lat));
  ST.vmax = mix(tr(k, 5u), tr(k + 1u, 5u), s);
  ST.pc = mix(tr(k, 6u), tr(k + 1u, 6u), s);
  ST.pn = mix(tr(k, 7u), tr(k + 1u, 7u), s);
  ST.rmw = mix(tr(k, 8u), tr(k + 1u, 8u), s);
  ST.k = k;
  ST.w = s;
  // fade the storm in from rest so the sea doesn't ring at the start (raised cosine)
  ST._a = 1.0;
  if (SP.ramp > 0.0) {
    let tq = floor((ctl.t_stage + SP.quant_offset) / SP.quant + 1e-4) * SP.quant - SP.quant_offset;
    let x = clamp(tq / SP.ramp, 0.0, 1.0);
    ST._a = 0.5 * (1.0 - cos(PI * x));
  }
}

fn prof(k: u32, q: u32, j: u32) -> f32 {
  return PROF[(k * 4u + q) * SP.profile_n + j];
}

// Vortex speed from the quadrant tables, blended in time, log radius and bearing.
fn table_speed(r: f32, bearing: f32) -> f32 {
  let lr_max = SP.profile_lr0 + SP.profile_dlr * f32(SP.profile_n - 1u);
  let lr = clamp(log(r), SP.profile_lr0, lr_max);
  let x = (lr - SP.profile_lr0) / SP.profile_dlr;
  let j = min(u32(floor(x)), SP.profile_n - 2u);
  let wr = x - f32(j);
  var pos = (bearing - PI / 4.0) / (PI / 2.0);
  pos = pos - 4.0 * floor(pos / 4.0);  // 0 at NE, 1 at SE, 2 at SW, 3 at NW
  let i0 = u32(floor(pos)) % 4u;
  let i1 = (i0 + 1u) % 4u;
  let wb = pos - floor(pos);
  var v = 0.0;
  for (var e = 0u; e < 2u; e = e + 1u) {
    let k = ST.k + e;
    let wt = select(1.0 - ST.w, ST.w, e == 1u);
    let a = (1.0 - wr) * prof(k, i0, j) + wr * prof(k, i0, j + 1u);
    let b = (1.0 - wr) * prof(k, i1, j) + wr * prof(k, i1, j + 1u);
    v = v + wt * ((1.0 - wb) * a + wb * b);
  }
  return v;
}

@compute @workgroup_size(256)
fn storm_fields(@builtin(global_invocation_id) gid: vec3u) {
  let c = gid.x;
  if (c >= SP.nx * SP.ny || ST.changed == 0u) { return; }
  let g = GEO[c];
  let lat = g.x;
  let lon = g.y;
  let dx = radians(lon - ST.lon) * R_EARTH * cos(radians(0.5 * (lat + ST.lat)));
  let dy = radians(lat - ST.lat) * R_EARTH;
  let r = max(sqrt(dx * dx + dy * dy), 1.0);
  let f = 2.0 * OMEGA * sin(radians(lat));

  let dp = ST.pn - ST.pc;
  let vt = sqrt(ST.vt_e * ST.vt_e + ST.vt_n * ST.vt_n);
  let v_sym_max = max(ST.vmax - SP.trans_factor * vt, 0.5 * ST.vmax);
  let vgm = v_sym_max / SP.bl_factor;
  var b = SP.b_min;
  if (dp > 0.0) { b = clamp(RHO_AIR * E * vgm * vgm / dp, SP.b_min, SP.b_max); }

  let x = pow(ST.rmw / r, b);
  let p = ST.pc + dp * exp(-x);
  var vg = sqrt(b * dp / RHO_AIR * x * exp(-x) + (0.5 * r * f) * (0.5 * r * f)) - 0.5 * r * abs(f);
  var speed: f32;
  if (SP.wind_model == 1u) {
    speed = table_speed(r, atan2(dx, dy));
    vg = speed / SP.bl_factor;
  } else {
    speed = SP.bl_factor * vg;
  }

  let ex = dx / r;
  let ey = dy / r;
  let a = radians(SP.inflow);
  var u = speed * (-ey * cos(a) - ex * sin(a));
  var v = speed * (ex * cos(a) - ey * sin(a));

  let rot = radians(-SP.trans_rotation);
  let mx = ST.vt_e * cos(rot) - ST.vt_n * sin(rot);
  let my = ST.vt_e * sin(rot) + ST.vt_n * cos(rot);
  let f0 = 2.0 * OMEGA * sin(radians(ST.lat));
  let vg_rmw = sqrt(b * dp / (RHO_AIR * E) + (0.5 * ST.rmw * f0) * (0.5 * ST.rmw * f0)) - 0.5 * ST.rmw * abs(f0);
  let fade = clamp(vg / max(vg_rmw, 1e-6), 0.0, 1.0);
  u = u + SP.trans_factor * mx * fade;
  v = v + SP.trans_factor * my * fade;

  let u10 = SP.avg_factor * u;
  let v10 = SP.avg_factor * v;
  let w = sqrt(u10 * u10 + v10 * v10);
  var cd = min((0.75 + 0.067 * w) * 1e-3, SP.cd_cap);
  if (SP.drag_law == 1u) {
    let x = w / 31.5;
    cd = max((0.55 + 2.97 * x - 1.49 * x * x) * 1e-3, 1.0e-3);
  }
  let ramp = ST._a;
  // F.w carries the 10 m wind speed for the wind streaks drawn over the map
  F[c] = vec4f(SP.p_ambient + ramp * (p - SP.p_ambient), ramp * RHO_AIR * cd * w * u10, ramp * RHO_AIR * cd * w * v10, ramp * w);
}

// Open edges: the sea surface at the edge stands at the inverse barometer.
@compute @workgroup_size(256)
fn boundary_ib(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  let nx = SP.nx;
  let ny = SP.ny;
  if (e >= 2u * (nx + ny) || ST.changed == 0u) { return; }
  var cell: u32;
  if (e < ny) { cell = e * nx; }                                      // west, row e
  else if (e < 2u * ny) { cell = (e - ny) * nx + nx - 1u; }           // east
  else if (e < 2u * ny + nx) { cell = e - 2u * ny; }                   // south, column
  else { cell = (ny - 1u) * nx + (e - 2u * ny - nx); }                 // north
  BND[e] = (SP.p_ambient - F[cell].x) / (RHO_WATER * G);
}
