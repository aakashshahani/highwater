/// <reference types="@webgpu/types" />
// Draws each simulation grid's terrain and water from its GPU buffers.
import SURFACE_WGSL from './surface.wgsl?raw';
import { type Mat4 } from './math';

const UNIFORM_BYTES = 208;   // surface.wgsl View

export interface DrawGrid {
  nx: number;
  ny: number;
  dx: number;
  originX: number;   // cell (0,0) corner relative to the world centre, metres
  originY: number;
  S: GPUBuffer;
  U0: GPUBuffer;
  STATS: GPUBuffer;
  hole?: [number, number, number, number]; // world rect drawn by a finer grid
  light?: Float32Array;   // night-lights brightness per cell (absent: no lights)
  F: GPUBuffer;           // the grid's forcing: pressure, wind stress x, y, 10 m wind speed
  /** the coarser grid this one is nested in: near its border the shown surface blends into it */
  parent?: { U0: GPUBuffer; S: GPUBuffer; originX: number; originY: number; dx: number; nx: number; ny: number };
  /** another run's highest water per cell, to draw this run's against (mode 'diff') */
  reference?: Float32Array;
}

interface GridDraw {
  grid: DrawGrid;
  index: GPUBuffer;
  indexCount: number;
  uniforms: [GPUBuffer, GPUBuffer];   // terrain, water
  light: GPUBuffer;
  reference: GPUBuffer;
  groups: [GPUBindGroup, GPUBindGroup];
}

export interface FrameStyle {
  viewProj: Mat4;
  verticalScale: number;
  surgeReference: number;
  exposure: number;
  time: number;
  showMax: boolean;
  /** with showMax: colour each grid that has a reference by the difference from it */
  showDiff?: boolean;
  /** how much the outer grid fades when zoomed in (0 = not at all) */
  contextDim?: number;
  /** camera position, world metres (heights stretched as drawn) */
  eye: [number, number, number];
  /** direction to the moon (east, north, up) and its lit fraction; below the horizon: no moonlight */
  moon: { direction: [number, number, number]; illuminated: number };
  /** strength of the 50 m and 100 m depth lines on the sea (0 = none) */
  depthLines?: number;
}

export class Renderer {
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly format: GPUTextureFormat;
  private canvas: HTMLCanvasElement;
  private terrainPipe!: GPURenderPipeline;
  private waterPipe!: GPURenderPipeline;
  private draws: GridDraw[] = [];
  private depth?: GPUTexture;
  private msaa?: GPUTexture;
  /** anti-aliasing samples (1 = none) and the highest device-pixel ratio drawn at: phones get
   * less of both, since their GPUs also run the model */
  readonly sampleCount: number;
  readonly maxDpr: number;
  /** extra draws after the water (wind streaks), in the same render pass */
  extras: ((pass: GPURenderPassEncoder) => void)[] = [];

  constructor(device: GPUDevice, canvas: HTMLCanvasElement, opts: { sampleCount?: number; maxDpr?: number } = {}) {
    this.device = device;
    this.sampleCount = opts.sampleCount ?? 4;
    this.maxDpr = opts.maxDpr ?? 2;
    this.canvas = canvas;
    this.context = canvas.getContext('webgpu')!;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: SURFACE_WGSL });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) if (m.type === 'error') console.error(`surface.wgsl ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    device.pushErrorScope('validation');
    const common = {
      layout: 'auto' as const,
      vertex: { module, entryPoint: 'vs' },
      primitive: { topology: 'triangle-list' as const, cullMode: 'none' as const },
      multisample: { count: this.sampleCount },
    };
    this.terrainPipe = device.createRenderPipeline({
      ...common,
      fragment: { module, entryPoint: 'fs_terrain', targets: [{ format: this.format }] },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.waterPipe = device.createRenderPipeline({
      ...common,
      fragment: {
        module, entryPoint: 'fs_water',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          },
        }],
      },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' },
    });
    device.popErrorScope().then((e) => { if (e) console.error(`render pipelines: ${e.message}`); });
  }

  clearGrids() {
    for (const d of this.draws) {
      d.index.destroy();
      d.light.destroy();
      d.reference.destroy();
      d.uniforms.forEach((u) => u.destroy());
    }
    this.draws = [];
  }

  addGrid(grid: DrawGrid) {
    const { nx, ny } = grid;
    const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    let p = 0;
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        idx[p++] = a; idx[p++] = b; idx[p++] = d;
        idx[p++] = a; idx[p++] = d; idx[p++] = c;
      }
    }
    const index = this.device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(index, 0, idx);
    const n = nx * ny;
    if (grid.light && grid.light.length !== n) throw new Error(`lights: ${grid.light.length} values for ${n} cells`);
    const light = this.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(light, 0, grid.light ?? new Float32Array(n));
    if (grid.reference && grid.reference.length !== n) throw new Error(`reference: ${grid.reference.length} values for ${n} cells`);
    const reference = this.device.createBuffer({ size: grid.reference ? n * 4 : 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    if (grid.reference) this.device.queue.writeBuffer(reference, 0, grid.reference);
    const uniforms = [0, 1].map(() => this.device.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })) as [GPUBuffer, GPUBuffer];
    const groups = [this.terrainPipe, this.waterPipe].map((pipe, k) => this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniforms[k] } },
        { binding: 1, resource: { buffer: grid.S } },
        { binding: 2, resource: { buffer: grid.U0 } },
        { binding: 3, resource: { buffer: grid.STATS } },
        { binding: 4, resource: { buffer: light } },
        { binding: 5, resource: { buffer: grid.F } },
        { binding: 6, resource: { buffer: grid.parent?.U0 ?? grid.U0 } },
        { binding: 7, resource: { buffer: grid.parent?.S ?? grid.S } },
        { binding: 8, resource: { buffer: reference } },
      ],
    })) as [GPUBindGroup, GPUBindGroup];
    this.draws.push({ grid, index, indexCount: idx.length, uniforms, light, reference, groups });
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h || !this.depth) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.depth?.destroy();
      this.msaa?.destroy();
      this.depth = this.device.createTexture({ size: [w, h], format: 'depth24plus', sampleCount: this.sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      this.msaa = this.sampleCount > 1
        ? this.device.createTexture({ size: [w, h], format: this.format, sampleCount: this.sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT })
        : undefined;
    }
  }

  get aspect() {
    return this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
  }

  render(style: FrameStyle, encoder: GPUCommandEncoder) {
    this.resize();
    const light = normalize([-0.5, 0.6, 0.62]);
    for (const d of this.draws) {
      for (const kind of [0, 1]) {
        const b = new ArrayBuffer(UNIFORM_BYTES);
        const f = new Float32Array(b);
        const u = new Uint32Array(b);
        f.set(style.viewProj, 0);
        f.set([d.grid.originX, d.grid.originY, d.grid.dx, style.verticalScale], 16);
        const mode = style.showMax ? (style.showDiff && d.grid.reference ? 2 : 1) : 0;
        u.set([d.grid.nx, d.grid.ny, kind, mode], 20);
        f.set(d.grid.hole ?? [1e12, 1e12, -1e12, -1e12], 24);
        f.set([light[0], light[1], light[2], 0.38], 28);
        f.set([style.time, style.surgeReference, style.exposure, style.contextDim ?? 0], 32);
        f.set([...style.eye, style.depthLines ?? 0], 36);
        f.set([...style.moon.direction, style.moon.illuminated], 40);
        const p = d.grid.parent;
        f.set(p ? [p.originX, p.originY, p.dx, 1] : [0, 0, 1, 0], 44);
        u.set(p ? [p.nx, p.ny, 0, 0] : [1, 1, 0, 0], 48);
        this.device.queue.writeBuffer(d.uniforms[kind], 0, b);
      }
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        ...(this.msaa
          ? { view: this.msaa.createView(), resolveTarget: this.context.getCurrentTexture().createView(), storeOp: 'discard' as const }
          : { view: this.context.getCurrentTexture().createView(), storeOp: 'store' as const }),
        clearValue: { r: 0.012, g: 0.016, b: 0.028, a: 1 }, loadOp: 'clear',
      }],
      depthStencilAttachment: { view: this.depth!.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    for (const [pipe, kind] of [[this.terrainPipe, 0], [this.waterPipe, 1]] as const) {
      pass.setPipeline(pipe);
      for (const d of this.draws) {
        pass.setBindGroup(0, d.groups[kind]);
        pass.setIndexBuffer(d.index, 'uint32');
        pass.drawIndexed(d.indexCount);
      }
    }
    for (const draw of this.extras) draw(pass);
    pass.end();
  }
}

function normalize(v: number[]) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / l);
}
