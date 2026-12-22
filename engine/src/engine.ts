/// <reference types="@webgpu/types" />
// The GPU shallow-water engine. Tests and validation run it in headless Chrome
// (test/browser.ts), so they exercise exactly what the site ships. (Dawn's Node
// package was tried first; on this machine it segfaults after a few hundred
// submits even with a one-line kernel.)
import SWE_WGSL from './swe.wgsl?raw';

export type Edge = 'wall' | 'open' | 'eta' | 'radiate' | 'periodic';
const EDGE_CODE: Record<Edge, number> = { wall: 0, open: 1, eta: 2, periodic: 3, radiate: 4 };

export interface GridSpec {
  nx: number;
  ny: number;
  dx: number;
  dy: number;
  z: Float32Array;               // bed elevation, row-major, row 0 south
  manning?: Float32Array | number;
  coriolis?: Float32Array | number;
  bc?: Partial<Record<'west' | 'east' | 'south' | 'north', Edge>>;
  order?: 1 | 2;
  cfl?: number;
  dtMax?: number;
  wetDepth?: number;             // depth that counts as "flooded" for arrival time
  nested?: boolean;              // edges set by a parent grid: two ghost layers of eta, u, v
  fused?: boolean;               // one tiled kernel per RK stage (default); false = the original four kernels
  skip?: boolean;                // fused only: held steps and dry tiles at rest skip their work, same results (default true)
}

export interface StaticForcing {
  pressure?: Float32Array;       // Pa
  tauX?: Float32Array;           // Pa
  tauY?: Float32Array;
}

const PARAMS_BYTES = 96;
const ENTRY_POINTS = ['flux_x', 'flux_y', 'update1', 'update2', 'stage1', 'stage2', 'speed', 'clock', 'stage_time', 'advance', 'stats'];

// Pipelines depend only on the shader, not on grid size: compile once per device.
const PIPELINES = new WeakMap<GPUDevice, Promise<Record<string, GPUComputePipeline>>>();

function pipelinesFor(device: GPUDevice): Promise<Record<string, GPUComputePipeline>> {
  let p = PIPELINES.get(device);
  if (!p) {
    p = (async () => {
      const module = device.createShaderModule({ code: SWE_WGSL });
      const info = await module.getCompilationInfo();
      const errors = info.messages.filter((m) => m.type === 'error');
      if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
      const pipes: Record<string, GPUComputePipeline> = {};
      for (const entryPoint of ENTRY_POINTS) {
        pipes[entryPoint] = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
      }
      return pipes;
    })();
    PIPELINES.set(device, p);
  }
  return p;
}
const CONTROL_BYTES = 48;

export class Simulation {
  readonly nx: number;
  readonly ny: number;
  private device: GPUDevice;
  private spec: Required<Omit<GridSpec, 'z' | 'manning' | 'coriolis' | 'bc'>> & { bc: Record<string, Edge> };
  private params: GPUBuffer;
  private paramsStage: GPUBuffer;
  private ctl: GPUBuffer;
  private U0: GPUBuffer;
  private U1: GPUBuffer;
  private S: GPUBuffer;
  readonly F: GPUBuffer;
  private FX: GPUBuffer;
  private FY: GPUBuffer;
  readonly BND: GPUBuffer;
  private STATS: GPUBuffer;
  /** time limit set on the GPU (see swe.wgsl LIM); +3e38 unless a nest sets it */
  readonly LIM: GPUBuffer;
  private ACT: GPUBuffer;   // per tile, where its water is (swe.wgsl idle)
  private pipes: Record<string, GPUComputePipeline> = {};
  private groups: Record<string, GPUBindGroup> = {};
  private flags = { friction: 0, wind: 0, pressure: 0, coriolis: 0 };
  private tEnd = 0;
  /** extra passes run before each RK stage (storm forcing, nesting), set by add-ons */
  preStage: ((pass: GPUComputePassEncoder) => void)[] = [];

  private constructor(device: GPUDevice, spec: GridSpec) {
    this.device = device;
    this.nx = spec.nx;
    this.ny = spec.ny;
    const bc = { west: 'wall', east: 'wall', south: 'wall', north: 'wall', ...spec.bc } as Record<string, Edge>;
    this.spec = {
      nx: spec.nx, ny: spec.ny, dx: spec.dx, dy: spec.dy, order: spec.order ?? 2,
      cfl: spec.cfl ?? 0.45, dtMax: spec.dtMax ?? Infinity, wetDepth: spec.wetDepth ?? 0.05,
      nested: spec.nested ?? false, fused: spec.fused ?? true, skip: spec.skip ?? true, bc,
    };
    const n = spec.nx * spec.ny;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const buf = (bytes: number, usage = storage) => device.createBuffer({ size: Math.max(bytes, 16), usage });
    this.params = buf(PARAMS_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.paramsStage = buf(PARAMS_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.ctl = buf(CONTROL_BYTES);
    this.U0 = buf(n * 16);
    this.U1 = buf(n * 16);
    this.S = buf(n * 16);
    this.F = buf(n * 16);
    this.FX = buf((spec.nx + 1) * spec.ny * 16);
    this.FY = buf(spec.nx * (spec.ny + 1) * 16);
    this.BND = buf(6 * (2 * spec.ny + 2 * spec.nx) * 4);  // up to eta, u, v x two ghost layers
    this.STATS = buf(n * 16);
    this.LIM = buf(16);
    device.queue.writeBuffer(this.LIM, 0, new Float32Array([3.0e38, 3.0e38, 0, 0]));   // [as a child, as a parent]
    this.ACT = buf(Math.ceil(spec.nx / 16) * Math.ceil(spec.ny / 16) * 4);
    this.resetActivity();

    const s = new Float32Array(n * 4);
    const field = (v: Float32Array | number | undefined, k: number) => (typeof v === 'number' ? v : v ? v[k] : 0);
    for (let k = 0; k < n; k++) {
      s[4 * k] = spec.z[k];
      s[4 * k + 1] = field(spec.manning, k);
      s[4 * k + 2] = field(spec.coriolis, k);
    }
    device.queue.writeBuffer(this.S, 0, s);
    const anyNonZero = (v: Float32Array | number | undefined) =>
      typeof v === 'number' ? v !== 0 : v ? v.some((x) => x !== 0) : false;
    this.flags.friction = anyNonZero(spec.manning) ? 1 : 0;
    this.flags.coriolis = anyNonZero(spec.coriolis) ? 1 : 0;
    this.resetStats();
  }

  static async create(device: GPUDevice, spec: GridSpec): Promise<Simulation> {
    const sim = new Simulation(device, spec);
    await sim.build();
    return sim;
  }

  private async build() {
    this.pipes = await pipelinesFor(this.device);
    const all: [number, GPUBuffer][] = [
      [1, this.ctl], [2, this.U0], [3, this.U1], [4, this.S], [5, this.F],
      [6, this.FX], [7, this.FY], [8, this.BND], [9, this.STATS], [10, this.LIM],
      [13, this.ACT],
    ];
    // which bindings each entry point uses (auto layouts only include those)
    const uses: Record<string, number[]> = {
      flux_x: [2, 3, 4, 8], flux_y: [2, 3, 4, 8],
      update1: [1, 2, 3, 4, 5, 6, 7, 8], update2: [1, 2, 3, 4, 5, 6, 7, 8],
      stage1: [1, 2, 3, 4, 5, 8, 13], stage2: [1, 2, 3, 4, 5, 8, 13],
      speed: [1, 2, 4], clock: [1, 10], stage_time: [1], advance: [1], stats: [1, 2, 4, 9, 13],
    };
    for (const [name, pipe] of Object.entries(this.pipes)) {
      for (const stage of [0, 1]) {
        const params = stage ? this.paramsStage : this.params;
        const used = uses[name];
        const noParams = name === 'stage_time' || name === 'advance';
        const entries: GPUBindGroupEntry[] = noParams ? [] : [{ binding: 0, resource: { buffer: params } }];
        for (const [b, buffer] of all) if (used.includes(b)) entries.push({ binding: b, resource: { buffer } });
        if (name === 'flux_x') entries.push({ binding: 6, resource: { buffer: this.FX } });
        if (name === 'flux_y') entries.push({ binding: 7, resource: { buffer: this.FY } });
        this.groups[`${name}:${stage}`] = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
      }
    }
    this.writeParams();
  }

  /** Forcing that does not change in time (tests, idealised runs). */
  setStaticForcing(f: StaticForcing) {
    const n = this.nx * this.ny;
    const data = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) {
      data[4 * k] = f.pressure ? f.pressure[k] : 0;
      data[4 * k + 1] = f.tauX ? f.tauX[k] : 0;
      data[4 * k + 2] = f.tauY ? f.tauY[k] : 0;
    }
    this.device.queue.writeBuffer(this.F, 0, data);
    this.setForcingFlags({ wind: !!(f.tauX || f.tauY), pressure: !!f.pressure });
  }

  setForcingFlags(on: { wind?: boolean; pressure?: boolean }) {
    if (on.wind !== undefined) this.flags.wind = on.wind ? 1 : 0;
    if (on.pressure !== undefined) this.flags.pressure = on.pressure ? 1 : 0;
    this.writeParams();
  }

  /** Prescribed surface on "eta" edges: west[ny], east[ny], south[nx], north[nx]. */
  setBoundaryEta(values: Float32Array) {
    // a NaN here would be clamped to the ground on the GPU and vanish silently
    if (!values.every(Number.isFinite)) throw new Error('boundary levels must be finite');
    this.device.queue.writeBuffer(this.BND, 0, values);
  }

  /** tComp: the clock's running compensation (Kahan), to resume a saved run exactly. */
  setState(eta: Float32Array, hu?: Float32Array, hv?: Float32Array, t = 0, tComp = 0) {
    if (eta.length !== this.nx * this.ny || (hu && hu.length !== eta.length) || (hv && hv.length !== eta.length)) {
      throw new Error(`state arrays must hold ${this.nx * this.ny} cells`);
    }
    const n = this.nx * this.ny;
    const u = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) {
      u[4 * k] = eta[k];
      u[4 * k + 1] = hu ? hu[k] : 0;
      u[4 * k + 2] = hv ? hv[k] : 0;
    }
    this.device.queue.writeBuffer(this.U0, 0, u);
    const c = new ArrayBuffer(CONTROL_BYTES);
    new Float32Array(c).set([t, tComp, 0, t]);
    new Uint32Array(c).set([0, 0, 0, 0xffffffff], 4);  // speed, steps, bad count, first bad cell (+1); min starts high
    this.device.queue.writeBuffer(this.ctl, 0, c);
    this.resetStats();
    this.resetActivity();
  }

  /** Every tile counts as wet until a step's statistics pass measures it. */
  private resetActivity() {
    this.device.queue.writeBuffer(this.ACT, 0, new Uint32Array(Math.ceil(this.nx / 16) * Math.ceil(this.ny / 16)).fill(511));
  }


  /** Per-cell statistics from an earlier run (resuming from a checkpoint): max eta, time of
   * max, first wet time, max speed, four values per cell. Call after setState. */
  setStats(stats: Float32Array) {
    if (stats.length !== this.nx * this.ny * 4) throw new Error(`statistics must hold 4 values for each of ${this.nx * this.ny} cells`);
    if (!stats.every(Number.isFinite)) throw new Error('statistics must be finite');
    this.device.queue.writeBuffer(this.STATS, 0, stats);
  }

  resetStats() {
    const n = this.nx * this.ny;
    const s = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) { s[4 * k] = -1e30; s[4 * k + 1] = -1; s[4 * k + 2] = -1; s[4 * k + 3] = 0; }
    this.device.queue.writeBuffer(this.STATS, 0, s);
  }

  private writeParams() {
    const sp = this.spec;
    for (const stage of [0, 1]) {
      const b = new ArrayBuffer(PARAMS_BYTES);
      const u = new Uint32Array(b);
      const f = new Float32Array(b);
      u[0] = sp.nx; u[1] = sp.ny; u[2] = sp.order; u[3] = this.flags.friction;
      f[4] = sp.dx; f[5] = sp.dy; f[6] = sp.cfl; f[7] = Math.min(sp.dtMax, 3.0e38);
      u[8] = EDGE_CODE[sp.bc.west]; u[9] = EDGE_CODE[sp.bc.east]; u[10] = EDGE_CODE[sp.bc.south]; u[11] = EDGE_CODE[sp.bc.north];
      f[12] = this.tEnd; u[13] = this.flags.wind; u[14] = this.flags.pressure; u[15] = this.flags.coriolis;
      u[16] = stage; f[17] = sp.wetDepth; u[18] = sp.nested ? 1 : 0;
      u[20] = sp.fused && sp.skip ? 1 : 0;
      this.device.queue.writeBuffer(stage ? this.paramsStage : this.params, 0, b);
    }
  }

  private dispatch(pass: GPUComputePassEncoder, name: string, stage: number, x: number, y = 1) {
    pass.setPipeline(this.pipes[name]);
    pass.setBindGroup(0, this.groups[`${name}:${stage}`]);
    pass.dispatchWorkgroups(x, y);
  }


  /** Record `count` full time steps into one command buffer. */
  encodeSteps(encoder: GPUCommandEncoder, count: number) {
    const gx = Math.ceil((this.nx + 1) / 16);
    const gy = Math.ceil((this.ny + 1) / 16);
    const cells = Math.ceil((this.nx * this.ny) / 256);
    const cx = Math.ceil(this.nx / 16);  // fused stages: one 16x16 group per tile of cells
    const cy = Math.ceil(this.ny / 16);
    const pass = encoder.beginComputePass();
    // the first step's wave speed is measured here; each later one by the stats pass before it
    this.dispatch(pass, 'speed', 0, cells);
    for (let s = 0; s < count; s++) {
      this.dispatch(pass, 'clock', 0, 1);
      for (const pre of this.preStage) pre(pass);
      if (this.spec.fused) {
        this.dispatch(pass, 'stage1', 0, cx, cy);
      } else {
        this.dispatch(pass, 'flux_x', 0, gx, gy);
        this.dispatch(pass, 'flux_y', 0, gx, gy);
        this.dispatch(pass, 'update1', 0, gx, gy);
      }
      this.dispatch(pass, 'stage_time', 0, 1);
      for (const pre of this.preStage) pre(pass);
      if (this.spec.fused) {
        this.dispatch(pass, 'stage2', 1, cx, cy);
      } else {
        this.dispatch(pass, 'flux_x', 1, gx, gy);
        this.dispatch(pass, 'flux_y', 1, gx, gy);
        this.dispatch(pass, 'update2', 1, gx, gy);
      }
      this.dispatch(pass, 'advance', 0, 1);
      this.dispatch(pass, 'stats', 0, gx, gy);
    }
    pass.end();
  }

  /** Bind groups of other modules need these buffers. */
  get buffers() {
    return { params: this.params, ctl: this.ctl, U0: this.U0, S: this.S, F: this.F, BND: this.BND, STATS: this.STATS };
  }

  private last = { t: 0, dt: 0 };

  /** For a live view: record `count` steps toward t_end without waiting on the GPU.
   * Steps past t_end do nothing (dt = 0), so a generous count is safe. */
  encodeUntil(encoder: GPUCommandEncoder, tEnd: number, count: number) {
    if (tEnd !== this.tEnd) {
      this.tEnd = tEnd;
      this.writeParams();
    }
    this.encodeSteps(encoder, count);
  }

  /** Step until t_end (seconds), checking progress every `batch` steps. With batch
   * 'auto', each submit holds about as many steps as the last time step suggests
   * (short chunks, as in nesting, then waste no dispatches on finished steps). */
  async runUntil(tEnd: number, batch: number | 'auto' = 200, onProgress?: (t: number, steps: number) => void) {
    this.tEnd = tEnd;
    this.writeParams();
    for (;;) {
      let count = typeof batch === 'number' ? batch : 8;
      if (batch === 'auto' && this.last.dt > 0) {
        count = Math.min(400, Math.max(2, Math.ceil(((tEnd - this.last.t) / this.last.dt) * 1.15) + 1));
      }
      const enc = this.device.createCommandEncoder();
      this.encodeSteps(enc, count);
      this.device.queue.submit([enc.finish()]);
      const c = await this.readControl();
      this.check(c);
      if (c.dt > 0) this.last = { t: c.t, dt: c.dt };
      else this.last.t = c.t;
      onProgress?.(c.t, c.steps);
      // done only when held at the limit (dt = 0): a grid within a rounding of tEnd may still
      // owe a tiny step, and a run must not end before it on some batch sizes but not others
      if (c.dt === 0) return c;
    }
  }

  async readControl() {
    const raw = await this.read(this.ctl, CONTROL_BYTES);
    const f = new Float32Array(raw);
    const u = new Uint32Array(raw);
    // the step it would take next if nothing held it (dt reads 0 while a grid waits at a limit):
    // CFL over the fastest wave the last statistics pass measured (per metre), capped by dtMax
    const speed = f[4];
    const freeDt = speed > 0 ? Math.min(this.spec.dtMax, this.spec.cfl / speed) : 0;
    return { t: f[0], tComp: f[1], dt: f[2], freeDt, steps: u[5], bad: u[6], firstBad: u[7] === 0xffffffff ? -1 : u[7] - 1 };
  }

  /** Throws if the GPU found any impossible state: a non-finite value, water below the
   * bed, or a current over 20 m/s. Called after every batch, so nothing bad is silent. */
  check(c: { t: number; bad: number; firstBad: number }) {
    if (c.bad > 0) {
      const k = c.firstBad;
      const where = k >= 0 ? `cell (${k % this.nx}, ${Math.floor(k / this.nx)})` : 'unknown cell';
      throw new Error(`simulation unhealthy at t=${c.t.toFixed(1)} s: ${c.bad} bad cell-steps, first at ${where}`);
    }
  }

  async readState() {
    const raw = new Float32Array(await this.read(this.U0, this.nx * this.ny * 16));
    const n = this.nx * this.ny;
    const eta = new Float32Array(n);
    const hu = new Float32Array(n);
    const hv = new Float32Array(n);
    for (let k = 0; k < n; k++) { eta[k] = raw[4 * k]; hu[k] = raw[4 * k + 1]; hv[k] = raw[4 * k + 2]; }
    return { eta, hu, hv };
  }

  async readStats() {
    return new Float32Array(await this.read(this.STATS, this.nx * this.ny * 16));
  }

  /** For tests: each tile's water bits (swe.wgsl ACT) and whether the last step was held and skipped. */
  async readSkip() {
    const tiles = Math.ceil(this.nx / 16) * Math.ceil(this.ny / 16);
    const [act, c] = await Promise.all([this.read(this.ACT, tiles * 4), this.read(this.ctl, CONTROL_BYTES)]);
    return { act: new Uint32Array(act), held: new Uint32Array(c)[8] === 1, tilesX: Math.ceil(this.nx / 16), tilesY: Math.ceil(this.ny / 16) };
  }

  // staging buffers are reused: a free list per read size, so reads in flight at the same
  // time (an inspection read during the app's own) each get their own buffer. Sharing one
  // made the second read fail ("outstanding map pending") and its copy be dropped.
  private staging = new Map<number, GPUBuffer[]>();
  private destroyed = false;

  /** Water level at a few cells, e.g. gauge probes, without reading the grid back: now
   * ('eta'), or the highest so far as the statistics pass recorded it after every step ('max'). */
  async readCells(cells: readonly number[], what: 'eta' | 'max' = 'eta'): Promise<Float32Array> {
    const n = this.nx * this.ny;
    if (!cells.length || cells.some((k) => !Number.isInteger(k) || k < 0 || k >= n)) throw new Error(`cells must be indices in 0..${n - 1}`);
    const src = what === 'max' ? this.STATS : this.U0;
    const raw = new Float32Array(await this.read(src, cells.length * 16, cells.map((k) => k * 16)));
    return Float32Array.from(cells, (_, i) => raw[4 * i]);
  }

  /** One cell's whole record since the run began (4 values: highest level, when, when first
   * wet or -1, fastest current), as the statistics pass keeps it after every step. */
  async readCellStats(cell: number): Promise<Float32Array> {
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.nx * this.ny) throw new Error(`cell ${cell} is not in the grid`);
    return new Float32Array(await this.read(this.STATS, 16, [cell * 16]));
  }

  /** Copy `bytes` from src (or, with `from`, 16 bytes from each of those offsets) and map it. */
  async read(src: GPUBuffer, bytes: number, from?: number[]): Promise<ArrayBuffer> {
    if (this.destroyed) throw new Error('read from a destroyed simulation');
    if (from && from.length * 16 !== bytes) throw new Error('read: one 16-byte part per offset');
    let free = this.staging.get(bytes);
    if (!free) this.staging.set(bytes, (free = []));
    const staging = free.pop() ?? this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const enc = this.device.createCommandEncoder();
      if (from) from.forEach((off, i) => enc.copyBufferToBuffer(src, off, staging, 16 * i, 16));
      else enc.copyBufferToBuffer(src, 0, staging, 0, bytes);
      this.device.queue.submit([enc.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const out = staging.getMappedRange().slice(0);
      staging.unmap();
      if (this.destroyed) staging.destroy(); else free.push(staging);
      return out;
    } catch (e) {
      staging.destroy();
      throw e;
    }
  }

  destroy() {
    this.destroyed = true;
    for (const list of this.staging.values()) for (const b of list) b.destroy();
    for (const b of [this.params, this.paramsStage, this.ctl, this.U0, this.U1, this.S, this.F, this.FX, this.FY, this.BND, this.STATS, this.LIM, this.ACT]) b.destroy();
  }
}
