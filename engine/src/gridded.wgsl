// Forcing from gridded hourly fields (HRRR analyses). Mirrors ref/gridded.py.
//
//   grid_fields (per cell): pressure, wind stress and wind speed into F, interpolated
//     linearly in time between hours and bilinearly between forcing nodes
//   grid_boundary (per edge cell): open edges at the inverse barometer

const RHO_AIR: f32 = 1.15;
const RHO_WATER: f32 = 1025.0;
const G: f32 = 9.81;
const PI: f32 = 3.14159265358979;

struct GP {
  nx: u32, ny: u32, fnx: u32, fny: u32,          // simulation grid; forcing nodes
  hours: u32, drag_law: u32, _a: u32, _b: u32,
  cell_x0: f32, cell_y0: f32, cell_dx: f32, cd_cap: f32,    // sim cell (0,0) corner, metres (UTM)
  f_x0: f32, f_y0: f32, f_dx: f32, t_offset: f32,           // forcing node (0,0); run start - forcing start (s)
  p_ambient: f32, ramp: f32, _c: f32, _d: f32,
};

struct Control { t: f32, t_comp: f32, dt: f32, t_stage: f32, speed_bits: u32, steps: u32, _a: u32, _b: u32, held: u32, _c1: u32, _c2: u32, _c3: u32 };

@group(0) @binding(0) var<uniform> GPm: GP;
@group(0) @binding(1) var<storage, read> ctl: Control;
@group(0) @binding(2) var<storage, read> FD: array<f32>;          // [hour][field p,u,v][row][col]
@group(0) @binding(3) var<storage, read_write> F: array<vec4f>;   // pressure, tau_x, tau_y, wind speed
@group(0) @binding(4) var<storage, read_write> BND: array<f32>;

fn node(k: u32, f: u32, i: u32, j: u32) -> f32 {
  return FD[((k * 3u + f) * GPm.fny + j) * GPm.fnx + i];
}

fn drag(w: f32) -> f32 {
  if (GPm.drag_law == 1u) {
    let x = w / 31.5;
    return max((0.55 + 2.97 * x - 1.49 * x * x) * 1e-3, 1.0e-3);
  }
  return min((0.75 + 0.067 * w) * 1e-3, GPm.cd_cap);
}

@compute @workgroup_size(256)
fn grid_fields(@builtin(global_invocation_id) gid: vec3u) {
  let c = gid.x;
  if (c >= GPm.nx * GPm.ny || ctl.held == 1u) { return; }   // a held step needs no forcing (swe.wgsl clock)
  let ci = c % GPm.nx;
  let cj = c / GPm.nx;
  let x = GPm.cell_x0 + (f32(ci) + 0.5) * GPm.cell_dx;
  let y = GPm.cell_y0 + (f32(cj) + 0.5) * GPm.cell_dx;
  let fi = clamp((x - GPm.f_x0) / GPm.f_dx, 0.0, f32(GPm.fnx) - 1.000001);
  let fj = clamp((y - GPm.f_y0) / GPm.f_dx, 0.0, f32(GPm.fny) - 1.000001);
  let i0 = u32(floor(fi));
  let j0 = u32(floor(fj));
  let wi = fi - f32(i0);
  let wj = fj - f32(j0);
  let h = clamp((ctl.t_stage + GPm.t_offset) / 3600.0, 0.0, f32(GPm.hours) - 1.0);
  let k0 = min(u32(floor(h)), GPm.hours - 2u);
  let wt = h - f32(k0);
  var v = vec3f(0.0);
  for (var f = 0u; f < 3u; f = f + 1u) {
    var acc = 0.0;
    for (var e = 0u; e < 2u; e = e + 1u) {
      let k = k0 + e;
      let s = (1.0 - wi) * (1.0 - wj) * node(k, f, i0, j0) + wi * (1.0 - wj) * node(k, f, i0 + 1u, j0)
            + (1.0 - wi) * wj * node(k, f, i0, j0 + 1u) + wi * wj * node(k, f, i0 + 1u, j0 + 1u);
      acc = acc + select(1.0 - wt, wt, e == 1u) * s;
    }
    v[f] = acc;
  }
  let w = sqrt(v.y * v.y + v.z * v.z);
  let cd = drag(w);
  var r = 1.0;
  if (GPm.ramp > 0.0) {
    let x01 = clamp(ctl.t_stage / GPm.ramp, 0.0, 1.0);
    r = 0.5 * (1.0 - cos(PI * x01));
  }
  F[c] = vec4f(GPm.p_ambient + r * (v.x - GPm.p_ambient), r * RHO_AIR * cd * w * v.y, r * RHO_AIR * cd * w * v.z, r * w);
}

@compute @workgroup_size(256)
fn grid_boundary(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  let nx = GPm.nx;
  let ny = GPm.ny;
  if (e >= 2u * (nx + ny)) { return; }
  var cell: u32;
  if (e < ny) { cell = e * nx; }
  else if (e < 2u * ny) { cell = (e - ny) * nx + nx - 1u; }
  else if (e < 2u * ny + nx) { cell = e - 2u * ny; }
  else { cell = (ny - 1u) * nx + (e - 2u * ny - nx); }
  BND[e] = (GPm.p_ambient - F[cell].x) / (RHO_WATER * G);
}
