// Shallow-water engine. Mirrors ref/swe.py (float64) in float32; see that file for
// the scheme. Cells are indexed (i, j) = (x, y), row-major with j = 0 at the south.
//
// One step (SSP-RK2) is a sequence of dispatches, all on the GPU:
//   speed -> clock -> [forcing] -> flux_x, flux_y -> update1 ->
//   [forcing at t+dt] -> flux_x, flux_y (on stage) -> update2 -> stats -> advance
// Time lives in `ctl`, so a batch of steps needs no CPU round trip.

const G: f32 = 9.81;
const RHO_WATER: f32 = 1025.0;
const H_DRY: f32 = 1e-6;
const H_WIND: f32 = 0.05;

// boundary kinds
const WALL: u32 = 0u;
const OPEN: u32 = 1u;
const ETA: u32 = 2u;
const PERIODIC: u32 = 3u;
const RADIATE: u32 = 4u;  // outgoing waves leave, the outside level comes in (characteristic)

struct Params {
  nx: u32, ny: u32, order: u32, friction: u32,
  dx: f32, dy: f32, cfl: f32, dt_max: f32,
  bc_west: u32, bc_east: u32, bc_south: u32, bc_north: u32,
  t_end: f32, wind: u32, pressure: u32, coriolis: u32,
  stage: u32, wet_depth: f32, nested: u32, _pad2: u32,  // nested 1: "eta" edges get two ghost layers of eta, u, v
  skip: u32, _pad3: u32, _pad4: u32, _pad5: u32,        // skip 1: held steps and idle dry tiles cost nothing (see clock, idle)
};

// Simulation clock. Times are seconds since the run's start; t is carried as a
// compensated (Kahan) sum so 40,000 steps don't drift.
struct Control {
  t: f32, t_comp: f32, dt: f32, t_stage: f32,
  speed_bits: atomic<u32>, steps: u32,
  bad: atomic<u32>,      // cells found non-finite, below the bed, or racing (see `stats`)
  first_bad: atomic<u32>, // lowest such cell index + 1 (0xffffffff = none; the host resets it)
  held: u32,             // 1: this step is held and skipped (see clock); other modules read it too
  _c1: u32, _c2: u32, _c3: u32,
};

const RUNAWAY: f32 = 20.0;  // m/s; real surge currents are a few m/s

// Non-finite by bit pattern: compilers may assume NaN never happens and drop x != x.
fn finite(x: f32) -> bool { return (bitcast<u32>(x) & 0x7f800000u) != 0x7f800000u; }

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> ctl: Control;
@group(0) @binding(2) var<storage, read_write> U0: array<vec4f>;   // eta, hu, hv, -
@group(0) @binding(3) var<storage, read_write> U1: array<vec4f>;   // stage state
@group(0) @binding(4) var<storage, read> S: array<vec4f>;          // z, manning n, coriolis f, -
@group(0) @binding(5) var<storage, read> F: array<vec4f>;          // pressure, tau_x, tau_y, -
@group(0) @binding(6) var<storage, read_write> FX: array<vec4f>;   // x faces: mass, mom - hydrostatic(left), mom - hydrostatic(right), tangential
@group(0) @binding(7) var<storage, read_write> FY: array<vec4f>;   // y faces
// Prescribed edge state, in blocks of n_edge = 2(nx+ny) values ordered west[ny], east[ny],
// south[nx], north[nx]. Plain "eta" edges: one block of eta, used for both ghost layers.
// Nested edges: six blocks, (field f, ghost layer l) at block 2f + l, f = eta, u, v and
// l = 0 for the ghost next to the edge, 1 for the one beyond it.
@group(0) @binding(8) var<storage, read> BND: array<f32>;
@group(0) @binding(9) var<storage, read_write> STATS: array<vec4f>; // max eta, time of max, first wet time, max speed
// times this grid may not step past, set on the GPU by nests (+3e38 when free): [0] as a
// child, its parent's latest sample; [1] as a parent, a set lead beyond its child's. A middle
// grid (Gulf -> bay -> street) has both
@group(0) @binding(10) var<storage, read> LIM: array<f32>;
// per 16x16 tile, where in it the water is (see stats and idle); all bits set until measured
@group(0) @binding(13) var<storage, read_write> ACT: array<u32>;

// ------------------------------------------------------------------ cells and ghosts

struct Cell { eta: f32, h: f32, u: f32, v: f32, z: f32 };

fn idx(i: u32, j: u32) -> u32 { return j * P.nx + i; }

fn vel(h: f32, q: f32) -> f32 { return select(0.0, q / h, h > H_DRY); }

fn load(stage: bool, i: u32, j: u32) -> Cell {
  let k = idx(i, j);
  var s = U0[k];
  if (stage) { s = U1[k]; }
  let z = S[k].x;
  let h = max(s.x - z, 0.0);
  // the stored surface, not h + z: recomputing it rounds, and a lake at rest then drifts
  return Cell(max(s.x, z), h, vel(h, s.y), vel(h, s.z), z);
}

// Any cell index in [-2, n+1] on either axis, ghosts filled by the edge's rule.
// Only one axis is ever out of range at a time (faces never need corners).
fn cell(stage: bool, i: i32, j: i32) -> Cell {
  let nx = i32(P.nx);
  let ny = i32(P.ny);
  var ii = i;
  var jj = j;
  var flip_u = false;
  var flip_v = false;
  var eta_bc = false;
  var edge = 0u;
  var layer = 0u;
  var radiate = false;
  var outward = 1.0;
  var normal_x = true;
  if (i < 0 || i >= nx) {
    let west = i < 0;
    let kind = select(P.bc_east, P.bc_west, west);
    if (kind == WALL) {
      ii = select(2 * nx - 1 - i, -1 - i, west);
      flip_u = true;
    } else if (kind == PERIODIC) {
      ii = select(i - nx, i + nx, west);
    } else {
      ii = select(nx - 1, 0, west);
      if (kind == ETA || kind == RADIATE) {
        eta_bc = true;
        edge = select(u32(P.ny) + u32(j), u32(j), west);
        layer = select(u32(i - nx), u32(-1 - i), west);
        radiate = kind == RADIATE;
        outward = select(1.0, -1.0, west);
        normal_x = true;
      }
    }
  }
  if (j < 0 || j >= ny) {
    let south = j < 0;
    let kind = select(P.bc_north, P.bc_south, south);
    if (kind == WALL) {
      jj = select(2 * ny - 1 - j, -1 - j, south);
      flip_v = true;
    } else if (kind == PERIODIC) {
      jj = select(j - ny, j + ny, south);
    } else {
      jj = select(ny - 1, 0, south);
      if (kind == ETA || kind == RADIATE) {
        eta_bc = true;
        edge = 2u * P.ny + select(P.nx + u32(i), u32(i), south);
        layer = select(u32(j - ny), u32(-1 - j), south);
        radiate = kind == RADIATE;
        outward = select(1.0, -1.0, south);
        normal_x = false;
      }
    }
  }
  var c = load(stage, u32(ii), u32(jj));
  if (flip_u) { c.u = -c.u; }
  if (flip_v) { c.v = -c.v; }
  if (eta_bc) {
    let n_edge = 2u * (P.nx + P.ny);
    if (P.nested == 1u) {
      let pe = BND[layer * n_edge + edge];
      if (pe < -9.0e3) {
        // the parent has no water here (nest.wgsl's -1e4): the edge is land, so it holds the
        // child's water like a wall. A dry ghost at the edge cell's bed would drain a pond
        // against it, every stage, for good (engine/test/nest.test.ts)
        var mi = ii;
        var mj = jj;
        if (normal_x) { mi = select(2 * nx - 1 - i, -1 - i, i < 0); } else { mj = select(2 * ny - 1 - j, -1 - j, j < 0); }
        c = load(stage, u32(mi), u32(mj));
        if (normal_x) { c.u = -c.u; } else { c.v = -c.v; }
      } else {
        // a nested grid's ghosts are the parent's water, two cells deep, current included,
        // so the scheme stays second order at the edge and waves pass in undamped
        c.eta = max(pe, c.z);
        c.h = c.eta - c.z;
        let wet = c.h > H_DRY;
        c.u = select(0.0, BND[(2u + layer) * n_edge + edge], wet);
        c.v = select(0.0, BND[(4u + layer) * n_edge + edge], wet);
      }
    } else if (radiate) {
      // characteristic boundary (mirrors ref/swe.py): the outgoing invariant u_n + 2c from
      // the edge cell, the incoming -2c from the outside sea at rest at BND
      let outside = BND[edge];
      let un_in = outward * select(c.v, c.u, normal_x);
      let c_in = sqrt(G * c.h);
      let h_ext = max(outside - c.z, 0.0);
      let c_ext = sqrt(G * h_ext);
      let r_out = un_in + 2.0 * c_in;
      let r_in = -2.0 * c_ext;
      var un_g = 0.5 * (r_out + r_in);
      let cg = max(0.25 * (r_out - r_in), 0.0);
      var h_g = cg * cg / G;
      if (c.h <= H_DRY) { h_g = h_ext; un_g = 0.0; }
      c.h = h_g;
      c.eta = h_g + c.z;
      if (normal_x) { c.u = outward * un_g; } else { c.v = outward * un_g; }
    } else {
      c.eta = max(BND[edge], c.z);
      c.h = c.eta - c.z;
    }
  }
  return c;
}

// Pressure at any cell, ghosts mirrored at walls and copied elsewhere (like ref's kind "s").
fn pressure_at(i: i32, j: i32) -> f32 {
  let nx = i32(P.nx);
  let ny = i32(P.ny);
  var ii = i;
  var jj = j;
  if (i < 0) { ii = select(0, -1 - i, P.bc_west == WALL); if (P.bc_west == PERIODIC) { ii = i + nx; } }
  if (i >= nx) { ii = select(nx - 1, 2 * nx - 1 - i, P.bc_east == WALL); if (P.bc_east == PERIODIC) { ii = i - nx; } }
  if (j < 0) { jj = select(0, -1 - j, P.bc_south == WALL); if (P.bc_south == PERIODIC) { jj = j + ny; } }
  if (j >= ny) { jj = select(ny - 1, 2 * ny - 1 - j, P.bc_north == WALL); if (P.bc_north == PERIODIC) { jj = j - ny; } }
  return F[idx(u32(ii), u32(jj))].x;
}

fn minmod(a: f32, b: f32) -> f32 {
  return select(0.0, sign(a) * min(abs(a), abs(b)), a * b > 0.0);
}

// ------------------------------------------------------------------ HLLC flux

struct Flux { m: f32, n: f32, t: f32 };

fn hllc(hL: f32, uL: f32, vL: f32, hR: f32, uR: f32, vR: f32) -> Flux {
  let dryL = hL <= H_DRY;
  let dryR = hR <= H_DRY;
  if (dryL && dryR) { return Flux(0.0, 0.0, 0.0); }
  if (hL == hR && uL == uR) {
    // the physical flux, exactly: HLL's average would round it
    let m = hL * uL;
    return Flux(m, m * uL + 0.5 * G * hL * hL, m * select(vR, vL, uL >= 0.0));
  }
  let cL = sqrt(G * hL);
  let cR = sqrt(G * hR);
  let a = 0.5 * (cL + cR) + 0.25 * (uL - uR);
  let h_star = a * a / G;
  let u_star = 0.5 * (uL + uR) + cL - cR;
  let c_star = sqrt(G * h_star);
  var sL = min(uL - cL, u_star - c_star);
  var sR = max(uR + cR, u_star + c_star);
  if (dryL) { sL = uR - 2.0 * cR; sR = uR + cR; }
  else if (dryR) { sL = uL - cL; sR = uL + 2.0 * cL; }

  let fLm = hL * uL;
  let fLn = hL * uL * uL + 0.5 * G * hL * hL;
  let fRm = hR * uR;
  let fRn = hR * uR * uR + 0.5 * G * hR * hR;
  var fm: f32;
  var fn_: f32;
  if (sL >= 0.0) { fm = fLm; fn_ = fLn; }
  else if (sR <= 0.0) { fm = fRm; fn_ = fRn; }
  else {
    let w = sR - sL;
    let safe = select(1.0, w, abs(w) > 1e-14);
    fm = (sR * fLm - sL * fRm + sL * sR * (hR - hL)) / safe;
    fn_ = (sR * fLn - sL * fRn + sL * sR * (hR * uR - hL * uL)) / safe;
  }
  let num = sL * hR * (uR - sR) - sR * hL * (uL - sL);
  let den = hR * (uR - sR) - hL * (uL - sL);
  let s_star = select(0.0, num / den, abs(den) > 1e-14);
  return Flux(fm, fn_, fm * select(vR, vL, s_star >= 0.0));
}

// One face between cells a (low side) and b (high side), given the two neighbours
// beyond them for the slopes. `normal_x` picks which velocity is normal.
fn face(c0: Cell, a: Cell, b: Cell, c3: Cell, normal_x: bool) -> vec4f {
  var sa = vec4f(0.0);  // slopes of eta, h, un, ut in a and b
  var sb = vec4f(0.0);
  let un0 = select(c0.v, c0.u, normal_x);
  let una = select(a.v, a.u, normal_x);
  let unb = select(b.v, b.u, normal_x);
  let un3 = select(c3.v, c3.u, normal_x);
  let ut0 = select(c0.u, c0.v, normal_x);
  let uta = select(a.u, a.v, normal_x);
  let utb = select(b.u, b.v, normal_x);
  let ut3 = select(c3.u, c3.v, normal_x);
  if (P.order == 2u) {
    sa = vec4f(minmod(a.eta - c0.eta, b.eta - a.eta), minmod(a.h - c0.h, b.h - a.h),
               minmod(una - un0, unb - una), minmod(uta - ut0, utb - uta));
    sb = vec4f(minmod(b.eta - a.eta, c3.eta - b.eta), minmod(b.h - a.h, c3.h - b.h),
               minmod(unb - una, un3 - unb), minmod(utb - uta, ut3 - utb));
  }
  let eL = a.eta + 0.5 * sa.x;
  let hL = a.h + 0.5 * sa.y;
  let uL = una + 0.5 * sa.z;
  let tL = uta + 0.5 * sa.w;
  let eR = b.eta - 0.5 * sb.x;
  let hR = b.h - 0.5 * sb.y;
  let uR = unb - 0.5 * sb.z;
  let tR = utb - 0.5 * sb.w;
  let zL = eL - hL;
  let zR = eR - hR;
  let zf = max(zL, zR);
  let hLs = max(0.0, eL - zf);
  let hRs = max(0.0, eR - zf);
  let f = hllc(hLs, uL, tL, hRs, uR, tR);
  // Momentum flux minus the hydrostatic push of each side's star depth. The cell adds
  // its own hydrostatic term from its surface slope (see rhs), which is the same
  // scheme rearranged so that a lake at rest cancels exactly in float32.
  return vec4f(f.m, f.n - 0.5 * G * hLs * hLs, f.n - 0.5 * G * hRs * hRs, f.t);
}

@compute @workgroup_size(16, 16)
fn flux_x(@builtin(global_invocation_id) id: vec3u) {
  // face i sits between cells i-1 and i; there are nx+1 faces per row
  if (id.x > P.nx || id.y >= P.ny) { return; }
  let st = P.stage == 1u;
  let i = i32(id.x);
  let j = i32(id.y);
  FX[id.y * (P.nx + 1u) + id.x] = face(cell(st, i - 2, j), cell(st, i - 1, j), cell(st, i, j), cell(st, i + 1, j), true);
}

@compute @workgroup_size(16, 16)
fn flux_y(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.nx || id.y > P.ny) { return; }
  let st = P.stage == 1u;
  let i = i32(id.x);
  let j = i32(id.y);
  FY[id.y * P.nx + id.x] = face(cell(st, i, j - 2), cell(st, i, j - 1), cell(st, i, j), cell(st, i, j + 1), false);
}

// ------------------------------------------------------------------ update

// Time derivative of (eta, hu, hv) at one cell, from the stored face fluxes.
fn rhs(st: bool, i: u32, j: u32) -> vec3f {
  let fxl = FX[j * (P.nx + 1u) + i];
  let fxh = FX[j * (P.nx + 1u) + i + 1u];
  let fyl = FY[j * P.nx + i];
  let fyh = FY[(j + 1u) * P.nx + i];
  var d_eta = -(fxh.x - fxl.x) / P.dx - (fyh.x - fyl.x) / P.dy;
  var d_hu = -(fxh.y - fxl.z) / P.dx - (fyh.w - fyl.w) / P.dy;
  var d_hv = -(fyh.y - fyl.z) / P.dy - (fxh.w - fxl.w) / P.dx;

  let c = cell(st, i32(i), i32(j));
  if (P.order == 2u) {
    // hydrostatic push across the cell: -g * mean depth * (surface at high side - low side)
    let w = cell(st, i32(i) - 1, i32(j));
    let e = cell(st, i32(i) + 1, i32(j));
    let s = cell(st, i32(i), i32(j) - 1);
    let n = cell(st, i32(i), i32(j) + 1);
    let shx = minmod(c.h - w.h, e.h - c.h);
    let sex = minmod(c.eta - w.eta, e.eta - c.eta);
    d_hu -= G * 0.5 * ((c.h - 0.5 * shx) + (c.h + 0.5 * shx)) * sex / P.dx;
    let shy = minmod(c.h - s.h, n.h - c.h);
    let sey = minmod(c.eta - s.eta, n.eta - c.eta);
    d_hv -= G * 0.5 * ((c.h - 0.5 * shy) + (c.h + 0.5 * shy)) * sey / P.dy;
  }

  return sources(st, c, i, j, vec3f(d_eta, d_hu, d_hv));
}

// Coriolis, wind and pressure, added to the flux and bed-slope terms (both paths).
fn sources(st: bool, c: Cell, i: u32, j: u32, d_in: vec3f) -> vec3f {
  var d_eta = d_in.x;
  var d_hu = d_in.y;
  var d_hv = d_in.z;
  let k = idx(i, j);
  var q = U0[k];
  if (st) { q = U1[k]; }
  if (P.coriolis == 1u) {
    let f = S[k].z;
    d_hu += f * q.z;
    d_hv -= f * q.y;
  }
  if (P.wind == 1u) {
    let ramp = clamp(c.h / H_WIND, 0.0, 1.0);
    d_hu += ramp * F[k].y / RHO_WATER;
    d_hv += ramp * F[k].z / RHO_WATER;
  }
  if (P.pressure == 1u) {
    let ii = i32(i);
    let jj = i32(j);
    let dpdx = (pressure_at(ii + 1, jj) - pressure_at(ii - 1, jj)) / (2.0 * P.dx);
    let dpdy = (pressure_at(ii, jj + 1) - pressure_at(ii, jj - 1)) / (2.0 * P.dy);
    d_hu -= c.h * dpdx / RHO_WATER;
    d_hv -= c.h * dpdy / RHO_WATER;
  }
  return vec3f(d_eta, d_hu, d_hv);
}

fn flag_bad(k: u32) {
  atomicAdd(&ctl.bad, 1u);
  atomicMin(&ctl.first_bad, k + 1u);
}

fn euler(q: vec4f, d: vec3f, z: f32, dt: f32, k: u32) -> vec4f {
  let raw = q.x + dt * d.x;
  var a1 = q.y + dt * d.y;
  var b1 = q.z + dt * d.z;
  // checked before any clamp: GPU max() returns the other operand for NaN, so a
  // non-finite surface would otherwise silently become dry ground
  if (!finite(raw) || !finite(a1) || !finite(b1)) { flag_bad(k); }
  let e1 = max(raw, z);
  if (e1 - z <= H_DRY) { a1 = 0.0; b1 = 0.0; }
  return vec4f(e1, a1, b1, 0.0);
}

@compute @workgroup_size(16, 16)
fn update1(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.nx || id.y >= P.ny) { return; }
  let k = idx(id.x, id.y);
  U1[k] = euler(U0[k], rhs(false, id.x, id.y), S[k].x, ctl.dt, k);
}

@compute @workgroup_size(16, 16)
fn update2(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.nx || id.y >= P.ny) { return; }
  let k = idx(id.x, id.y);
  let z = S[k].x;
  let dt = ctl.dt;
  let q2 = euler(U1[k], rhs(true, id.x, id.y), z, dt, k);
  U0[k] = combine(U0[k], q2, z, S[k].y, dt);
}

// The SSP-RK2 average of the old state and the second stage, then semi-implicit friction.
fn combine(q0: vec4f, q2: vec4f, z: f32, n: f32, dt: f32) -> vec4f {
  let eta = max(0.5 * (q0.x + q2.x), z);
  var hu = 0.5 * (q0.y + q2.y);
  var hv = 0.5 * (q0.z + q2.z);
  if (P.friction == 1u) {
    let h = eta - z;
    if (h > H_DRY) {
      let speed = sqrt(hu * hu + hv * hv) / h;
      let kf = G * n * n * speed / pow(h, 4.0 / 3.0);
      hu = hu / (1.0 + dt * kf);
      hv = hv / (1.0 + dt * kf);
    } else {
      hu = 0.0;
      hv = 0.0;
    }
  }
  return vec4f(eta, hu, hv, 0.0);
}

// ------------------------------------------------------------------ fused stage (the fast path)
//
// One kernel per RK stage. A 16x16 group loads its 20x20 patch (two-cell border, ghosts
// included) into workgroup memory once, then each cell computes the fluxes through its
// four faces and updates itself. A face is computed by both of its cells from the same
// inputs with the same arithmetic, so both see the identical value and mass is conserved
// exactly, as in the unfused path (flux_x/flux_y/update1/update2), which tests compare.

const TW: i32 = 16;
const TN: i32 = 20;   // TW + 2 * 2
var<workgroup> TS: array<vec4f, 400>;  // eta, h, u, v
var<workgroup> TZ: array<f32, 400>;

fn tile(ti: i32, tj: i32) -> Cell {
  let k = u32(tj * TN + ti);
  let a = TS[k];
  return Cell(a.x, a.y, a.z, a.w, TZ[k]);
}

fn load_tile(st: bool, wg: vec3u, li: u32) {
  let nx = i32(P.nx);
  let ny = i32(P.ny);
  for (var k = li; k < 400u; k = k + 256u) {
    let gi = i32(wg.x) * TW + i32(k % 20u) - 2;
    let gj = i32(wg.y) * TW + i32(k / 20u) - 2;
    let out_x = gi < 0 || gi >= nx;
    let out_y = gj < 0 || gj >= ny;
    var c = Cell(0.0, 0.0, 0.0, 0.0, 0.0);
    // faces and slopes only ever look along a row or a column, so corner cells (both
    // axes outside) and cells beyond the two ghost layers are never needed
    if (gi >= -2 && gi <= nx + 1 && gj >= -2 && gj <= ny + 1 && !(out_x && out_y)) {
      c = cell(st, gi, gj);
    }
    TS[k] = vec4f(c.eta, c.h, c.u, c.v);
    TZ[k] = c.z;
  }
}

// rhs for the cell at tile position (ti, tj) = global (i, j), from the tile
fn rhs_tile(st: bool, ti: i32, tj: i32, i: u32, j: u32) -> vec3f {
  let fxl = face(tile(ti - 2, tj), tile(ti - 1, tj), tile(ti, tj), tile(ti + 1, tj), true);
  let fxh = face(tile(ti - 1, tj), tile(ti, tj), tile(ti + 1, tj), tile(ti + 2, tj), true);
  let fyl = face(tile(ti, tj - 2), tile(ti, tj - 1), tile(ti, tj), tile(ti, tj + 1), false);
  let fyh = face(tile(ti, tj - 1), tile(ti, tj), tile(ti, tj + 1), tile(ti, tj + 2), false);
  var d_eta = -(fxh.x - fxl.x) / P.dx - (fyh.x - fyl.x) / P.dy;
  var d_hu = -(fxh.y - fxl.z) / P.dx - (fyh.w - fyl.w) / P.dy;
  var d_hv = -(fyh.y - fyl.z) / P.dy - (fxh.w - fxl.w) / P.dx;
  let c = tile(ti, tj);
  if (P.order == 2u) {
    let w = tile(ti - 1, tj);
    let e = tile(ti + 1, tj);
    let s = tile(ti, tj - 1);
    let n = tile(ti, tj + 1);
    let shx = minmod(c.h - w.h, e.h - c.h);
    let sex = minmod(c.eta - w.eta, e.eta - c.eta);
    d_hu -= G * 0.5 * ((c.h - 0.5 * shx) + (c.h + 0.5 * shx)) * sex / P.dx;
    let shy = minmod(c.h - s.h, n.h - c.h);
    let sey = minmod(c.eta - s.eta, n.eta - c.eta);
    d_hv -= G * 0.5 * ((c.h - 0.5 * shy) + (c.h + 0.5 * shy)) * sey / P.dy;
  }
  return sources(st, c, i, j, vec3f(d_eta, d_hu, d_hv));
}

// ------------------------------------------------------------------ idle tiles
//
// A cell holding dry ground at rest (its stored surface exactly its bed, no momentum) whose
// neighbours within two cells along its row and column do too has every flux and source a
// signed zero, so both RK stages give it back exactly as it was. A tile whose own cells, and
// every cell within four of it (as far as the two stages reach), are like that can skip the
// step: stage 1 copies it into the stage state, stage 2 leaves it. No ghost cell may be within
// reach (the edge carries outside water). Which tiles hold water where is measured by `stats`
// from the state the step starts from. engine/test checks runs with and without the skip agree
// in every cell.

const A_ANY: u32 = 1u;   // anywhere in the tile
const A_W: u32 = 2u;     // in its four westmost columns
const A_E: u32 = 4u;
const A_S: u32 = 8u;     // in its four southmost rows
const A_N: u32 = 16u;
const A_SW: u32 = 32u;   // in its 4 x 4 south-west corner
const A_SE: u32 = 64u;
const A_NW: u32 = 128u;
const A_NE: u32 = 256u;

fn tiles_x() -> u32 { return (P.nx + 15u) / 16u; }
fn tiles_y() -> u32 { return (P.ny + 15u) / 16u; }

// dry ground at rest, exactly as a step leaves it. A bed of -0 or a subnormal one is left out:
// there "z + 0" and "0.5 * (z + z)" need not give z's bits back
fn quiet(k: u32) -> bool {
  let q = U0[k];
  let z = S[k].x;
  return bitcast<u32>(q.x) == bitcast<u32>(z) && all(bitcast<vec3u>(q.yzw) == vec3u(0u))
    && (abs(z) >= 1.0e-30 || bitcast<u32>(z) == 0u);
}

// which parts of its tile a wet cell marks, from its place in the tile
fn act_bits(lx: u32, ly: u32) -> u32 {
  let w = lx < 4u;
  let e = lx >= 12u;
  let s = ly < 4u;
  let n = ly >= 12u;
  return A_ANY | select(0u, A_W, w) | select(0u, A_E, e) | select(0u, A_S, s) | select(0u, A_N, n)
    | select(0u, A_SW, w && s) | select(0u, A_SE, e && s) | select(0u, A_NW, w && n) | select(0u, A_NE, e && n);
}

fn act(tx: u32, ty: u32) -> u32 { return ACT[ty * tiles_x() + tx]; }

fn idle(wg: vec3u) -> bool {
  let x0 = wg.x * 16u;
  let y0 = wg.y * 16u;
  // the four cells beyond the tile on every side lie inside the grid (no ghosts in reach)
  if (P.skip == 0u || x0 < 4u || y0 < 4u || x0 + 20u > P.nx || y0 + 20u > P.ny) { return false; }
  let tx = wg.x;
  let ty = wg.y;
  return (act(tx, ty) & A_ANY) == 0u
    && (act(tx - 1u, ty) & A_E) == 0u && (act(tx + 1u, ty) & A_W) == 0u
    && (act(tx, ty - 1u) & A_N) == 0u && (act(tx, ty + 1u) & A_S) == 0u
    && (act(tx - 1u, ty - 1u) & A_NE) == 0u && (act(tx + 1u, ty - 1u) & A_NW) == 0u
    && (act(tx - 1u, ty + 1u) & A_SE) == 0u && (act(tx + 1u, ty + 1u) & A_SW) == 0u;
}

// what the full update would flag at an idle cell: its momentum sources are zero times the
// forcing, which is not a number when the forcing is not finite
fn check_forcing(i: u32, j: u32, k: u32) {
  let ii = i32(i);
  let jj = i32(j);
  let wind_bad = P.wind == 1u && !(finite(F[k].y) && finite(F[k].z));
  let pressure_bad = P.pressure == 1u && !(finite(pressure_at(ii + 1, jj)) && finite(pressure_at(ii - 1, jj))
    && finite(pressure_at(ii, jj + 1)) && finite(pressure_at(ii, jj - 1)));
  if (wind_bad || pressure_bad) { flag_bad(k); }
}

var<workgroup> wg_idle: u32;

@compute @workgroup_size(16, 16)
fn stage1(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u,
          @builtin(local_invocation_index) li: u32) {
  // 2: the step is held (nothing to do), 1: the tile is idle
  if (li == 0u) { wg_idle = select(select(0u, 1u, idle(wg)), 2u, ctl.held == 1u); }
  let skip = workgroupUniformLoad(&wg_idle);
  if (skip == 2u) { return; }
  if (skip == 1u) {
    let i = wg.x * 16u + lid.x;
    let j = wg.y * 16u + lid.y;
    let k = idx(i, j);   // an idle tile lies wholly inside the grid
    U1[k] = U0[k];
    check_forcing(i, j, k);
    return;
  }
  load_tile(false, wg, li);
  workgroupBarrier();
  let i = wg.x * 16u + lid.x;
  let j = wg.y * 16u + lid.y;
  if (i >= P.nx || j >= P.ny) { return; }
  let k = idx(i, j);
  U1[k] = euler(U0[k], rhs_tile(false, i32(lid.x) + 2, i32(lid.y) + 2, i, j), S[k].x, ctl.dt, k);
}

@compute @workgroup_size(16, 16)
fn stage2(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u,
          @builtin(local_invocation_index) li: u32) {
  // the same tiles as stage 1 (ACT is not written in between)
  if (li == 0u) { wg_idle = select(select(0u, 1u, idle(wg)), 2u, ctl.held == 1u); }
  let skip = workgroupUniformLoad(&wg_idle);
  if (skip == 2u) { return; }
  if (skip == 1u) {
    let i = wg.x * 16u + lid.x;
    let j = wg.y * 16u + lid.y;
    check_forcing(i, j, idx(i, j));
    return;
  }
  load_tile(true, wg, li);
  workgroupBarrier();
  let i = wg.x * 16u + lid.x;
  let j = wg.y * 16u + lid.y;
  if (i >= P.nx || j >= P.ny) { return; }
  let k = idx(i, j);
  let q2 = euler(U1[k], rhs_tile(true, i32(lid.x) + 2, i32(lid.y) + 2, i, j), S[k].x, ctl.dt, k);
  U0[k] = combine(U0[k], q2, S[k].x, S[k].y, ctl.dt);
}


// ------------------------------------------------------------------ time step

var<workgroup> wg_max: array<f32, 256>;

@compute @workgroup_size(256)
fn speed(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) li: u32) {
  var s = 0.0;
  let n = P.nx * P.ny;
  if (gid.x < n) {
    let q = U0[gid.x];
    let z = S[gid.x].x;
    let h = max(q.x - z, 0.0);
    let c = sqrt(G * h);
    s = max((abs(vel(h, q.y)) + c) / P.dx, (abs(vel(h, q.z)) + c) / P.dy);
  }
  wg_max[li] = s;
  workgroupBarrier();
  var stride = 128u;
  loop {
    if (stride == 0u) { break; }
    if (li < stride) { wg_max[li] = max(wg_max[li], wg_max[li + stride]); }
    workgroupBarrier();
    stride = stride / 2u;
  }
  if (li == 0u) { atomicMax(&ctl.speed_bits, bitcast<u32>(wg_max[0])); }
}

@compute @workgroup_size(1)
fn clock() {
  let s = bitcast<f32>(atomicLoad(&ctl.speed_bits));
  var dt = P.dt_max;
  if (s > 0.0) { dt = min(dt, P.cfl / s); }
  dt = min(dt, min(P.t_end, min(LIM[0], LIM[1])) - ctl.t);
  ctl.dt = max(dt, 0.0);
  ctl.t_stage = ctl.t;
  // A held step (dt = 0, waiting at a limit) gives every cell back the same values once the
  // state has had one real step with friction on (that step clamps it, and friction clears a
  // dry cell's momentum; a momentum of -0 may come back +0, the same number). Its forcing,
  // stage and statistics passes then return at once, and the wave speed is kept for the next
  // step, which those passes would have measured again from the same state.
  let held = P.skip == 1u && ctl.dt == 0.0 && ctl.steps > 0u && P.friction == 1u;
  if (!held) { atomicStore(&ctl.speed_bits, 0u); }
  ctl.held = select(0u, 1u, held);
}

@compute @workgroup_size(1)
fn stage_time() {
  ctl.t_stage = ctl.t + ctl.dt;  // the second RK stage sees forcing at t + dt
}

@compute @workgroup_size(1)
fn advance() {
  // Kahan sum keeps t accurate over tens of thousands of steps
  let y = ctl.dt - ctl.t_comp;
  let t = ctl.t + y;
  ctl.t_comp = (t - ctl.t) - y;
  ctl.t = t;
  if (ctl.dt > 0.0) { ctl.steps = ctl.steps + 1u; }
}

var<workgroup> st_max: array<f32, 256>;
var<workgroup> st_act: atomic<u32>;   // zero at the start of each workgroup
var<workgroup> st_held: u32;

// Per-cell statistics, health checks, and the fastest wave speed for the next step's
// time step (the state here is the next step's starting state).
@compute @workgroup_size(16, 16)
fn stats(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32,
         @builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wg: vec3u) {
  // a held step changed nothing: the statistics, the tiles' water and the wave speed stand
  if (li == 0u) { st_held = ctl.held; }
  if (workgroupUniformLoad(&st_held) == 1u) { return; }
  let inside = id.x < P.nx && id.y < P.ny;
  var wave = 0.0;
  if (inside) {
    wave = stats_cell(id);
    if (!quiet(idx(id.x, id.y))) { atomicOr(&st_act, act_bits(lid.x, lid.y)); }
  }
  st_max[li] = wave;
  workgroupBarrier();
  var stride = 128u;
  loop {
    if (stride == 0u) { break; }
    if (li < stride) { st_max[li] = max(st_max[li], st_max[li + stride]); }
    workgroupBarrier();
    stride = stride / 2u;
  }
  if (li == 0u) {
    atomicMax(&ctl.speed_bits, bitcast<u32>(st_max[0]));
    // the 16x16 groups here are the stage kernels' tiles
    if (wg.x < tiles_x() && wg.y < tiles_y()) { ACT[wg.y * tiles_x() + wg.x] = atomicLoad(&st_act); }
  }
}

fn stats_cell(id: vec3u) -> f32 {
  let k = idx(id.x, id.y);
  let q = U0[k];
  let z = S[k].x;
  let h = max(q.x - z, 0.0);
  var s = STATS[k];
  // health: anything impossible is counted, and the run is stopped by the host
  let speed = sqrt(vel(h, q.y) * vel(h, q.y) + vel(h, q.z) * vel(h, q.z));
  if (!finite(q.x) || !finite(q.y) || !finite(q.z) || q.x < z - 1e-3 || (h > 0.1 && speed > RUNAWAY)) {
    flag_bad(k);
  }
  // only after a real step: a held grid (dt = 0, waiting at a limit) would otherwise record
  // its starting state, which a run that never waits does not (found by web/scripts/parity.mjs)
  if (ctl.dt > 0.0) {
    if (q.x > s.x) { s.x = q.x; s.y = ctl.t; }
    if (h > P.wet_depth && s.z < 0.0) { s.z = ctl.t; }
    s.w = max(s.w, sqrt(vel(h, q.y) * vel(h, q.y) + vel(h, q.z) * vel(h, q.z)));
    STATS[k] = s;
  }
  let c = sqrt(G * h);
  return max((abs(vel(h, q.y)) + c) / P.dx, (abs(vel(h, q.z)) + c) / P.dy);
}
