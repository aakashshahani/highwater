/// <reference types="@webgpu/types" />
// One-way nesting between two Simulations on the same device (see nest.wgsl).
import NEST_WGSL from './nest.wgsl?raw';
import type { Simulation } from './engine';

/** Where a grid sits: cell (0,0)'s south-west corner in projected metres, and its spacing. */
export interface GridGeometry { x0: number; y0: number; dx: number; nx: number; ny: number }

export class Nest {
  private device: GPUDevice;
  private parent: Simulation;
  private child: Simulation;
  private uniform: GPUBuffer;
  private buffers: GPUBuffer[] = [];
  private pipes: Record<string, GPUComputePipeline> = {};
  private groups: Record<string, GPUBindGroup> = {};
  private nPoints = 0;
  private nEdge = 0;
  private slotTimes: [number, number] = [0, 0];
  private slot = 0;

  private constructor(device: GPUDevice, parent: Simulation, child: Simulation) {
    this.device = device;
    this.parent = parent;
    this.child = child;
    this.uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Link a child grid to its parent. The child's edges must all be of kind "eta", and the
   * child must be created with nested: true (two ghost layers of the parent's water). */
  static async link(device: GPUDevice, parent: Simulation, pg: GridGeometry, child: Simulation, cg: GridGeometry) {
    const n = new Nest(device, parent, child);
    await n.build(pg, cg);
    child.preStage.push((pass) => n.encodeApply(pass));
    return n;
  }

  private async build(pg: GridGeometry, cg: GridGeometry) {
    // the child's ghost-cell centres, two layers deep (layer 0 next to the edge), each in
    // BND order: west[ny], east[ny], south[nx], north[nx]
    const pts: [number, number][] = [];
    const cx = (i: number) => cg.x0 + (i + 0.5) * cg.dx;
    const cy = (j: number) => cg.y0 + (j + 0.5) * cg.dx;
    for (const l of [0, 1]) {
      for (let j = 0; j < cg.ny; j++) pts.push([cx(-1 - l), cy(j)]);
      for (let j = 0; j < cg.ny; j++) pts.push([cx(cg.nx + l), cy(j)]);
      for (let i = 0; i < cg.nx; i++) pts.push([cx(i), cy(-1 - l)]);
      for (let i = 0; i < cg.nx; i++) pts.push([cx(i), cy(cg.ny + l)]);
    }
    this.nPoints = pts.length;
    this.nEdge = pts.length / 2;

    const idx = new Uint32Array(pts.length * 4);
    const wts = new Float32Array(pts.length * 4);
    pts.forEach(([x, y], e) => {
      // bilinear between the four parent cell centres around the point
      const fx = Math.min(Math.max((x - pg.x0) / pg.dx - 0.5, 0), pg.nx - 1.000001);
      const fy = Math.min(Math.max((y - pg.y0) / pg.dx - 0.5, 0), pg.ny - 1.000001);
      const i0 = Math.floor(fx), j0 = Math.floor(fy);
      const i1 = Math.min(i0 + 1, pg.nx - 1), j1 = Math.min(j0 + 1, pg.ny - 1);
      const ax = fx - i0, ay = fy - j0;
      idx.set([j0 * pg.nx + i0, j0 * pg.nx + i1, j1 * pg.nx + i0, j1 * pg.nx + i1], 4 * e);
      wts.set([(1 - ax) * (1 - ay), ax * (1 - ay), (1 - ax) * ay, ax * ay], 4 * e);
    });
    const storage = (data: ArrayBufferView | number) => {
      const size = typeof data === 'number' ? data : data.byteLength;
      const b = this.device.createBuffer({ size: Math.max(16, size), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      if (typeof data !== 'number') this.device.queue.writeBuffer(b, 0, data as BufferSource);
      this.buffers.push(b);
      return b;
    };
    const ptsBuf = storage(idx);
    const wtsBuf = storage(wts);
    const series = storage(2 * 3 * this.nPoints * 4);  // two time slots of eta, u, v

    const module = this.device.createShaderModule({ code: NEST_WGSL });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
    const P = this.parent.buffers;
    const C = this.child.buffers;
    const layout: Record<string, [number, GPUBuffer][]> = {
      nest_sample: [[0, this.uniform], [1, P.U0], [2, P.S], [3, ptsBuf], [4, wtsBuf], [5, series]],
      nest_apply: [[0, this.uniform], [5, series], [6, C.ctl], [7, C.BND]],
    };
    for (const [entryPoint, entries] of Object.entries(layout)) {
      const pipe = await this.device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
      this.pipes[entryPoint] = pipe;
      this.groups[entryPoint] = this.device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
      });
    }
  }

  private writeUniform() {
    const b = new ArrayBuffer(32);
    const u = new Uint32Array(b);
    const f = new Float32Array(b);
    u[0] = this.nPoints; u[1] = this.slot; u[2] = this.nEdge;
    f[4] = this.slotTimes[0]; f[5] = this.slotTimes[1];
    this.device.queue.writeBuffer(this.uniform, 0, b);
  }

  /** Record the parent's edge levels at time t (call after the parent reaches t). */
  sample(t: number) {
    const enc = this.device.createCommandEncoder();
    this.encodeSample(enc, t);
    this.device.queue.submit([enc.finish()]);
  }

  /** As sample(), recorded into an encoder (the parent's steps to t come first in it). */
  encodeSample(enc: GPUCommandEncoder, t: number) {
    this.slot = 1 - this.slot;
    this.slotTimes[this.slot] = t;
    this.writeUniform();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipes.nest_sample);
    pass.setBindGroup(0, this.groups.nest_sample);
    pass.dispatchWorkgroups(Math.ceil(this.nPoints / 64));
    pass.end();
  }

  /** Fill both slots with the parent's current levels (at the start of a run). */
  prime(t: number) {
    this.sample(t);
    this.sample(t);
  }

  private encodeApply(pass: GPUComputePassEncoder) {
    pass.setPipeline(this.pipes.nest_apply);
    pass.setBindGroup(0, this.groups.nest_apply);
    pass.dispatchWorkgroups(Math.ceil(this.nPoints / 64));
  }

  destroy() {
    for (const b of this.buffers) b.destroy();
    this.uniform.destroy();
  }
}
