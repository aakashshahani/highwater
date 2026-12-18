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
  private maxLead: number;

  private constructor(device: GPUDevice, parent: Simulation, child: Simulation, maxLead: number) {
    this.device = device;
    this.parent = parent;
    this.child = child;
    this.maxLead = maxLead;
    this.uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Link a child grid to its parent. The child's edges must all be of kind "eta", and the
   * child must be created with nested: true (two ghost layers of the parent's water).
   * maxLead: how far (s) the parent may run past the newest sample before the child has
   * caught up; a live view sets it so samples stay as close together as in a lockstep run. */
  static async link(device: GPUDevice, parent: Simulation, pg: GridGeometry, child: Simulation, cg: GridGeometry,
    opts: { maxLead?: number } = {}) {
    const lead = opts.maxLead ?? Infinity;
    if (!(lead > 0)) throw new Error(`maxLead must be positive (got ${lead})`);
    const n = new Nest(device, parent, child, lead);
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
    // sample times (none yet: far in the past), newest = slot 0, nothing pending
    const none = new Uint32Array(new Float32Array([-3.0e38]).buffer)[0];
    const slots = storage(new Uint32Array([none, none, 0, 0]));

    const module = this.device.createShaderModule({ code: NEST_WGSL });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
    const P = this.parent.buffers;
    const C = this.child.buffers;
    const layout: Record<string, [number, GPUBuffer][]> = {
      nest_decide: [[0, this.uniform], [6, C.ctl], [8, P.ctl], [9, slots]],
      nest_sample: [[0, this.uniform], [1, P.U0], [2, P.S], [3, ptsBuf], [4, wtsBuf], [5, series], [9, slots]],
      nest_commit: [[0, this.uniform], [8, P.ctl], [9, slots], [10, this.parent.LIM], [11, this.child.LIM]],
      nest_apply: [[0, this.uniform], [5, series], [6, C.ctl], [7, C.BND], [9, slots]],
    };
    for (const [entryPoint, entries] of Object.entries(layout)) {
      const pipe = await this.device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
      this.pipes[entryPoint] = pipe;
      this.groups[entryPoint] = this.device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
      });
    }
    this.writeUniform(false);
  }

  // queue writes land before the next submit, so priming (force on) and everything after
  // it (force off) each see their own value
  private writeUniform(force: boolean) {
    const b = new ArrayBuffer(32);
    const u = new Uint32Array(b);
    const f = new Float32Array(b);
    u[0] = this.nPoints; u[1] = force ? 1 : 0; u[2] = this.nEdge;
    f[4] = Number.isFinite(this.maxLead) ? this.maxLead : 3.0e38;
    this.device.queue.writeBuffer(this.uniform, 0, b);
  }

  /** Sample the parent's edge levels where the parent is now, if the child has caught up
   * with the last sample (otherwise nothing changes, and the parent waits; see maxLead). */
  sample() {
    const enc = this.device.createCommandEncoder();
    this.encodeSample(enc);
    this.device.queue.submit([enc.finish()]);
  }

  /** As sample(), recorded into an encoder (the parent's steps come before it). */
  encodeSample(enc: GPUCommandEncoder) {
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipes.nest_decide);
    pass.setBindGroup(0, this.groups.nest_decide);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(this.pipes.nest_sample);
    pass.setBindGroup(0, this.groups.nest_sample);
    pass.dispatchWorkgroups(Math.ceil(this.nPoints / 64));
    pass.setPipeline(this.pipes.nest_commit);
    pass.setBindGroup(0, this.groups.nest_commit);
    pass.dispatchWorkgroups(1);
    pass.end();
  }

  /** Fill both slots with the parent's levels where it is now (at the start of a run). */
  prime() {
    this.writeUniform(true);
    this.sample();
    this.sample();
    this.writeUniform(false);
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
