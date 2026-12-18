/// <reference types="@webgpu/types" />
// Drives a Simulation with a hurricane: computes pressure and wind stress on the GPU
// before every RK stage, from a storm asset written by `python -m ref.storm_asset`.
import STORM_WGSL from './storm.wgsl?raw';
import type { Simulation } from './engine';

export interface StormAsset {
  id: string;
  name: string;
  t: number[];      // epoch seconds per fix
  lat: number[];
  lon: number[];
  dlat: number[];   // degrees per second (PCHIP slope)
  dlon: number[];
  vmax: number[];   // m/s
  pc: number[];     // Pa
  pn: number[];
  rmw: number[];    // m
  profile_r0: number;
  profile_r1: number;
  profile_n: number;
  profiles: string; // base64 float32, (n_fix, 4, profile_n)
  params: {
    p_ambient_hpa: number; bl_factor: number; avg_factor: number; inflow_deg: number;
    trans_factor: number; trans_rotation_deg: number; cd_cap: number; b_min: number; b_max: number;
    wind_model: string;
    drag_law?: string;
  };
}

export interface StormOptions {
  /** epoch seconds at the simulation's t = 0 */
  epoch0: number;
  /** forcing refresh interval in seconds of absolute time (the reference uses 300) */
  quant?: number;
  /** ambient pressure for the open-edge inverse barometer, Pa */
  pAmbient?: number;
  /** seconds over which the storm fades in from rest (raised cosine); 0 = no ramp */
  ramp?: number;
  /** set open ("eta") edges to the inverse barometer; false when a parent grid sets them */
  openBoundary?: boolean;
}

export function decodeF32(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

export class StormForcing {
  private device: GPUDevice;
  private sim: Simulation;
  private buffers: GPUBuffer[] = [];
  private pipes: Record<string, GPUComputePipeline> = {};
  private groups: Record<string, GPUBindGroup> = {};
  private stateBuf!: GPUBuffer;
  private openBoundary = true;

  private constructor(sim: Simulation, device: GPUDevice) {
    this.sim = sim;
    this.device = device;
  }

  /** Attach a storm to a simulation; lat/lon are the cell centres (row-major, row 0 south). */
  static async attach(device: GPUDevice, sim: Simulation, storm: StormAsset, lat: Float64Array | Float32Array,
                      lon: Float64Array | Float32Array, opts: StormOptions): Promise<StormForcing> {
    const s = new StormForcing(sim, device);
    s.openBoundary = opts.openBoundary ?? true;
    await s.build(storm, lat, lon, opts);
    sim.setForcingFlags({ wind: true, pressure: true });
    sim.preStage.push((pass) => s.encode(pass));
    return s;
  }

  private buffer(data: ArrayBufferView | number, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) {
    const size = typeof data === 'number' ? data : data.byteLength;
    const b = this.device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage });
    if (typeof data !== 'number') this.device.queue.writeBuffer(b, 0, data as BufferSource);
    this.buffers.push(b);
    return b;
  }

  private async build(storm: StormAsset, lat: ArrayLike<number>, lon: ArrayLike<number>, opts: StormOptions) {
    const n = storm.t.length;
    const track = new Float32Array(n * 9);
    for (let k = 0; k < n; k++) {
      track.set([storm.t[k] - opts.epoch0, storm.lat[k], storm.lon[k], storm.dlat[k], storm.dlon[k],
                 storm.vmax[k], storm.pc[k], storm.pn[k], storm.rmw[k]], k * 9);
    }
    const quant = opts.quant ?? 300;
    const pr = storm.params;
    const params = new ArrayBuffer(80);
    const u = new Uint32Array(params);
    const f = new Float32Array(params);
    u[0] = this.sim.nx; u[1] = this.sim.ny; u[2] = n; u[3] = storm.profile_n;
    f[4] = quant;
    f[5] = ((opts.epoch0 % quant) + quant) % quant;  // absolute-time phase of the refresh clock
    f[6] = opts.pAmbient ?? 101300;
    u[7] = pr.wind_model === 'radii' ? 1 : 0;
    f[8] = pr.bl_factor; f[9] = pr.avg_factor; f[10] = pr.inflow_deg; f[11] = pr.trans_factor;
    f[12] = pr.trans_rotation_deg; f[13] = pr.cd_cap; f[14] = pr.b_min; f[15] = pr.b_max;
    f[16] = Math.log(storm.profile_r0);
    f[17] = (Math.log(storm.profile_r1) - Math.log(storm.profile_r0)) / (storm.profile_n - 1);
    f[18] = opts.ramp ?? 0;
    u[19] = pr.drag_law === 'zijlema2012' ? 1 : 0;

    const geo = new Float32Array(this.sim.nx * this.sim.ny * 2);
    for (let c = 0; c < this.sim.nx * this.sim.ny; c++) { geo[2 * c] = lat[c]; geo[2 * c + 1] = lon[c]; }

    const uniform = this.buffer(new Uint8Array(params), GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const trackBuf = this.buffer(track);
    const profBuf = this.buffer(decodeF32(storm.profiles));
    const stateBuf = this.buffer(64, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
    // last forcing time far in the past, so the first pass always computes the fields
    this.device.queue.writeBuffer(stateBuf, 48, new Float32Array([-3.0e38, 0, 0, 0]));
    this.stateBuf = stateBuf;
    const geoBuf = this.buffer(geo);

    const module = this.device.createShaderModule({ code: STORM_WGSL });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
    const sb = this.sim.buffers;
    const all: Record<number, GPUBuffer> = { 0: uniform, 1: sb.ctl, 2: trackBuf, 3: profBuf, 4: stateBuf, 5: geoBuf, 6: sb.F, 7: sb.BND };
    const uses: Record<string, number[]> = {
      storm_state: [0, 1, 2, 4], storm_fields: [0, 3, 4, 5, 6], boundary_ib: [0, 4, 6, 7],
    };
    for (const [entryPoint, bindings] of Object.entries(uses)) {
      const pipe = await this.device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
      this.pipes[entryPoint] = pipe;
      this.groups[entryPoint] = this.device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: bindings.map((b) => ({ binding: b, resource: { buffer: all[b] } })),
      });
    }
  }

  encode(pass: GPUComputePassEncoder) {
    const cells = this.sim.nx * this.sim.ny;
    const edges = 2 * (this.sim.nx + this.sim.ny);
    const passes: [string, number][] = [['storm_state', 1], ['storm_fields', Math.ceil(cells / 256)]];
    if (this.openBoundary) passes.push(['boundary_ib', Math.ceil(edges / 256)]);
    for (const [name, groups] of passes) {
      pass.setPipeline(this.pipes[name]);
      pass.setBindGroup(0, this.groups[name]);
      pass.dispatchWorkgroups(groups);
    }
  }

  /** The GPU buffer holding the storm's current state (lat, lon first), for drawing it. */
  get stateBuffer(): GPUBuffer {
    return this.stateBuf;
  }

  /** The storm as of the last forcing pass: centre, motion, intensity, size. */
  async readStormState() {
    const raw = await this.sim.read(this.stateBuf, 48);
    const f = new Float32Array(raw);
    const u = new Uint32Array(raw);
    return { lat: f[0], lon: f[1], vtEast: f[2], vtNorth: f[3], vmax: f[4], pc: f[5], pn: f[6], rmw: f[7], k: u[8], w: f[9] };
  }

  destroy() {
    for (const b of this.buffers) b.destroy();
  }
}
