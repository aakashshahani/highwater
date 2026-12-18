/// <reference types="@webgpu/types" />
// Drives a Simulation with gridded hourly fields (HRRR analyses), the way StormForcing
// drives it with the parametric storm. Mirrors ref/gridded.py.
import GRIDDED_WGSL from './gridded.wgsl?raw';
import type { Simulation } from './engine';

export interface ForcingMeta {
  x0: number; y0: number; dx: number; nx: number; ny: number; hours: number;
  start: string;   // ISO time of the first hour
}

export interface GriddedOptions {
  /** epoch seconds at the simulation's t = 0 */
  epoch0: number;
  /** the simulation grid's cell (0,0) south-west corner and spacing, UTM 17N metres */
  cellX0: number;
  cellY0: number;
  cellDx: number;
  dragLaw?: 'garratt_cap' | 'zijlema2012';
  cdCap?: number;
  ramp?: number;
  pAmbient?: number;
  openBoundary?: boolean;
}

export class GriddedForcing {
  private device: GPUDevice;
  private sim: Simulation;
  private buffers: GPUBuffer[] = [];
  private pipes: Record<string, GPUComputePipeline> = {};
  private groups: Record<string, GPUBindGroup> = {};
  private openBoundary = true;

  private constructor(device: GPUDevice, sim: Simulation) {
    this.device = device;
    this.sim = sim;
  }

  static async attach(device: GPUDevice, sim: Simulation, meta: ForcingMeta, data: Float32Array, opts: GriddedOptions) {
    if (data.length !== meta.hours * 3 * meta.nx * meta.ny) {
      throw new Error(`forcing data holds ${data.length} values, expected ${meta.hours * 3 * meta.nx * meta.ny}`);
    }
    if (!data.every(Number.isFinite)) throw new Error('forcing data contains non-finite values');
    const g = new GriddedForcing(device, sim);
    g.openBoundary = opts.openBoundary ?? true;
    await g.build(meta, data, opts);
    sim.setForcingFlags({ wind: true, pressure: true });
    sim.preStage.push((pass) => g.encode(pass));
    return g;
  }

  private async build(meta: ForcingMeta, data: Float32Array, opts: GriddedOptions) {
    const params = new ArrayBuffer(80);
    const u = new Uint32Array(params);
    const f = new Float32Array(params);
    u.set([this.sim.nx, this.sim.ny, meta.nx, meta.ny, meta.hours, opts.dragLaw === 'zijlema2012' ? 1 : 0, 0, 0]);
    f.set([opts.cellX0, opts.cellY0, opts.cellDx, opts.cdCap ?? 0.002], 8);
    const tStart = Date.parse(meta.start.endsWith('Z') || meta.start.includes('+') ? meta.start : `${meta.start}Z`) / 1000;
    f.set([meta.x0, meta.y0, meta.dx, opts.epoch0 - tStart], 12);
    f.set([opts.pAmbient ?? 101300, opts.ramp ?? 0, 0, 0], 16);
    const uniform = this.device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(uniform, 0, params);
    const fd = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(fd, 0, data);
    this.buffers.push(uniform, fd);
    const module = this.device.createShaderModule({ code: GRIDDED_WGSL });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
    const sb = this.sim.buffers;
    const all: Record<number, GPUBuffer> = { 0: uniform, 1: sb.ctl, 2: fd, 3: sb.F, 4: sb.BND };
    const uses: Record<string, number[]> = { grid_fields: [0, 1, 2, 3], grid_boundary: [0, 3, 4] };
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
    pass.setPipeline(this.pipes.grid_fields);
    pass.setBindGroup(0, this.groups.grid_fields);
    pass.dispatchWorkgroups(Math.ceil(cells / 256));
    if (this.openBoundary) {
      pass.setPipeline(this.pipes.grid_boundary);
      pass.setBindGroup(0, this.groups.grid_boundary);
      pass.dispatchWorkgroups(Math.ceil(edges / 256));
    }
  }

  destroy() {
    for (const b of this.buffers) b.destroy();
  }
}
