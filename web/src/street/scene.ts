/// <reference types="@webgpu/types" />
// The street scene: ground, roads, houses, lamps, a person and a depth post for scale, rain,
// and the model's water, drawn from the street grid's GPU buffers each frame.
import earcut from 'earcut';
import { type Mat4, multiply } from '../render/math';
import STREET_WGSL from './street.wgsl?raw';

export interface StreetFeatures {
  origin: [number, number];
  attribution: string;
  buildings: { ring: [number, number][]; h: number; est: boolean }[];
  roads: { line: [number, number][]; w: number; name: string }[];
}

export interface StreetGrid { nx: number; ny: number; dx: number; ground: Float32Array; S: GPUBuffer; U0: GPUBuffer }

const UNIFORM_BYTES = 240;   // street.wgsl View
const LAMP_SPACING = 38;   // m along a road between street lamps

export class StreetScene {
  private pipes: Record<string, GPURenderPipeline> = {};
  private group!: GPUBindGroup;
  private uniform: GPUBuffer;
  private gridIndex: GPUBuffer;
  private gridCount: number;
  private road!: { buf: GPUBuffer; count: number };
  private house!: { buf: GPUBuffer; count: number };
  private lamps!: { buf: GPUBuffer; count: number };
  private depth: GPUTexture | null = null;
  private msaa: GPUTexture | null = null;
  private buffers: GPUBuffer[] = [];
  /** street names, for a standpoint's label */
  readonly roadNames: { name: string; line: [number, number][] }[];

  private constructor(private device: GPUDevice, private context: GPUCanvasContext, private format: GPUTextureFormat,
    private grid: StreetGrid, features: StreetFeatures, readonly sampleCount: number) {
    this.uniform = device.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.uniformRefl = device.createBuffer({ size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const { nx, ny } = grid;
    const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    let n = 0;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx.set([a, b, d, a, d, c], n);
      n += 6;
    }
    this.gridIndex = this.upload(idx, GPUBufferUsage.INDEX);
    this.gridCount = idx.length;
    this.roadNames = features.roads.filter((r) => r.name).map((r) => ({ name: r.name, line: r.line }));
    this.build(features);
  }

  static async create(device: GPUDevice, canvas: HTMLCanvasElement, grid: StreetGrid, features: StreetFeatures, sampleCount = 4) {
    const context = canvas.getContext('webgpu') as GPUCanvasContext;
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const s = new StreetScene(device, context, format, grid, features, sampleCount);
    await s.pipelines();
    return s;
  }

  private upload(data: ArrayBufferView, usage: number) {
    const b = this.device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength);
    this.buffers.push(b);
    return b;
  }

  /** bare ground at a point (bilinear over cell centres) */
  groundAt(x: number, y: number) {
    const { nx, ny, dx, ground } = this.grid;
    const fx = Math.min(nx - 1.001, Math.max(0, x / dx - 0.5)), fy = Math.min(ny - 1.001, Math.max(0, y / dx - 0.5));
    const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
    const g = (a: number, b: number) => ground[b * nx + a];
    return (g(i, j) * (1 - tx) + g(i + 1, j) * tx) * (1 - ty) + (g(i, j + 1) * (1 - tx) + g(i + 1, j + 1) * tx) * ty;
  }

  private build(f: StreetFeatures) {
    const { nx, dx } = this.grid;
    const cellOf = (x: number, y: number) => Math.min(this.grid.ny - 1, Math.max(0, Math.floor(y / dx))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / dx)));
    // houses: walls from each footprint edge, a flat roof from the footprint (earcut)
    const hv: number[] = [];
    const vert = (x: number, y: number, z: number, n: number[], u: number, v: number, attr: number[]) => hv.push(x, y, z, n[0], n[1], n[2], u, v, ...attr);
    for (const [bi, b] of f.buildings.entries()) {
      let ring = b.ring;
      if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring = ring.slice(0, -1);
      if (ring.length < 3) continue;
      let area = 0, cx = 0, cy = 0;
      for (let k = 0; k < ring.length; k++) {
        const [x0, y0] = ring[k], [x1, y1] = ring[(k + 1) % ring.length];
        area += x0 * y1 - x1 * y0;
        cx += x0; cy += y0;
      }
      cx /= ring.length; cy /= ring.length;
      const ccw = area > 0;
      const grounds = ring.map(([x, y]) => this.groundAt(x, y));
      const base = Math.min(...grounds) - 0.15, top = Math.max(...grounds) + b.h;
      const hash = ((Math.sin(bi * 12.9898 + cx * 0.031) * 43758.5453) % 1 + 1) % 1;
      const floors = Math.max(1, Math.round(b.h / 3));
      const cell = cellOf(cx, cy);
      let along = 0;
      for (let k = 0; k < ring.length; k++) {
        const [x0, y0] = ring[k], [x1, y1] = ring[(k + 1) % ring.length];
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (len < 0.05) continue;
        const nrm = ccw ? [(y1 - y0) / len, -(x1 - x0) / len, 0] : [-(y1 - y0) / len, (x1 - x0) / len, 0];
        const attr = [hash, 0, cell, floors];
        const g0 = grounds[k];
        // v counts metres above the ground at the wall's first corner, so window rows sit on the floor
        vert(x0, y0, base, nrm, along, base - g0, attr); vert(x1, y1, base, nrm, along + len, base - g0, attr); vert(x1, y1, top, nrm, along + len, top - g0, attr);
        vert(x0, y0, base, nrm, along, base - g0, attr); vert(x1, y1, top, nrm, along + len, top - g0, attr); vert(x0, y0, top, nrm, along, top - g0, attr);
        along += len;
      }
      const tri = earcut(ring.flat());
      for (const t of tri) vert(ring[t][0], ring[t][1], top, [0, 0, 1], 0, 0, [hash, 1, cell, floors]);
    }
    this.house = { buf: this.upload(new Float32Array(hv), GPUBufferUsage.VERTEX), count: hv.length / 12 };

    // roads: ribbons laid on the ground, split every few metres so they follow it
    const rv: number[] = [];
    const lampAt: [number, number][] = [];
    const taken = new Set<string>();
    for (const r of f.roads) {
      const half = r.w / 2;
      let along = 0, sinceLamp = LAMP_SPACING / 2;
      for (let k = 0; k + 1 < r.line.length; k++) {
        const [x0, y0] = r.line[k], [x1, y1] = r.line[k + 1];
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (len < 0.05) continue;
        const ux = (x1 - x0) / len, uy = (y1 - y0) / len, px = -uy * half, py = ux * half;
        const pieces = Math.max(1, Math.ceil(len / 4));
        for (let p = 0; p < pieces; p++) {
          const a = p / pieces, b = (p + 1) / pieces;
          const ax = x0 + (x1 - x0) * a, ay = y0 + (y1 - y0) * a, bx = x0 + (x1 - x0) * b, by = y0 + (y1 - y0) * b;
          const z = (x: number, y: number) => this.groundAt(x, y) + 0.05;
          const q = [[ax - px, ay - py, along + len * a, -1], [ax + px, ay + py, along + len * a, 1], [bx + px, by + py, along + len * b, 1], [bx - px, by - py, along + len * b, -1]];
          for (const i of [0, 1, 2, 0, 2, 3]) rv.push(q[i][0], q[i][1], z(q[i][0], q[i][1]), q[i][2], q[i][3]);
        }
        // a lamp every LAMP_SPACING m on alternate sides, none within 20 m of another
        sinceLamp += len;
        while (sinceLamp >= LAMP_SPACING) {
          sinceLamp -= LAMP_SPACING;
          const t = Math.max(0, 1 - sinceLamp / len);
          const side = lampAt.length % 2 ? 1 : -1;
          const lx = x0 + (x1 - x0) * t + side * (-uy) * (half + 1.2), ly = y0 + (y1 - y0) * t + side * ux * (half + 1.2);
          const key = `${Math.round(lx / 20)},${Math.round(ly / 20)}`;
          if (!taken.has(key)) { taken.add(key); lampAt.push([lx, ly]); }
        }
        along += len;
      }
    }
    this.road = { buf: this.upload(new Float32Array(rv), GPUBufferUsage.VERTEX), count: rv.length / 5 };
    const lv = new Float32Array(lampAt.length * 3);
    lampAt.forEach(([x, y], i) => lv.set([x, y, this.groundAt(x, y)], 3 * i));
    this.lamps = { buf: this.upload(lv, GPUBufferUsage.VERTEX), count: lampAt.length };
    // lamp light on the ground, per cell: a soft pool about 12 m across each lamp
    const { ny } = this.grid;
    const lm = new Float32Array(nx * ny);
    const R = 22;
    for (const [x, y] of lampAt) {
      const i0 = Math.floor((x - R) / dx), i1 = Math.ceil((x + R) / dx), j0 = Math.floor((y - R) / dx), j1 = Math.ceil((y + R) / dx);
      for (let j = Math.max(0, j0); j <= Math.min(ny - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
        const d2 = ((i + 0.5) * dx - x) ** 2 + ((j + 0.5) * dx - y) ** 2;
        lm[j * nx + i] += Math.exp(-d2 / (2 * 7 * 7));
      }
    }
    for (let k = 0; k < lm.length; k++) lm[k] = Math.min(1.3, lm[k]);
    const lmBuf = this.upload(lm, GPUBufferUsage.STORAGE);
    const groundBuf = this.upload(this.grid.ground, GPUBufferUsage.STORAGE);
    this.groupBuffers = [groundBuf, lmBuf];
  }
  private groupBuffers: GPUBuffer[] = [];

  private async pipelines() {
    const d = this.device;
    const module = d.createShaderModule({ code: STREET_WGSL });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((e) => `street.wgsl ${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
    const vis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const layout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: vis, buffer: { type: 'uniform' } },
      ...[1, 2, 3, 4].map((binding) => ({ binding, visibility: vis, buffer: { type: 'read-only-storage' as const } })),
    ] });
    this.reflLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ] });
    const pl = d.createPipelineLayout({ bindGroupLayouts: [layout] });
    const plWater = d.createPipelineLayout({ bindGroupLayouts: [layout, this.reflLayout] });
    const group = (u: GPUBuffer) => d.createBindGroup({ layout, entries: [
      { binding: 0, resource: { buffer: u } },
      { binding: 1, resource: { buffer: this.grid.S } },
      { binding: 2, resource: { buffer: this.grid.U0 } },
      { binding: 3, resource: { buffer: this.groupBuffers[0] } },
      { binding: 4, resource: { buffer: this.groupBuffers[1] } },
    ] });
    this.group = group(this.uniform);
    this.groupRefl = group(this.uniformRefl);
    const blend: GPUBlendState = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const add: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } };
    const f = (n: number, offset: number, shaderLocation: number): GPUVertexAttribute => ({ format: `float32x${n}` as GPUVertexFormat, offset, shaderLocation });
    const specs: [string, string, string, GPUVertexBufferLayout[], { blend?: GPUBlendState; depthWrite?: boolean; depth?: boolean; water?: boolean }][] = [
      ['sky', 'vs_sky', 'fs_sky', [], { depthWrite: false }],
      ['ground', 'vs_ground', 'fs_ground', [], {}],
      ['water', 'vs_water', 'fs_water', [], { blend, depthWrite: false, water: true }],
      ['road', 'vs_road', 'fs_road', [{ arrayStride: 20, attributes: [f(3, 0, 0), f(2, 12, 1)] }], {}],
      ['house', 'vs_house', 'fs_house', [{ arrayStride: 48, attributes: [f(3, 0, 0), f(3, 12, 1), f(2, 24, 2), f(4, 32, 3)] }], {}],
      ['lamp', 'vs_lamp', 'fs_lamp', [{ arrayStride: 12, stepMode: 'instance', attributes: [f(3, 0, 0)] }], { blend, depthWrite: false }],
      ['mark', 'vs_mark', 'fs_mark', [], {}],
      ['rain', 'vs_rain', 'fs_rain', [], { blend: add, depth: false }],
    ];
    const jobs: Promise<void>[] = [];
    // each pipeline twice: for the screen (anti-aliased) and for the reflection (one sample);
    // the water and rain are not in the reflection
    for (const [name, vs, fs, buffers, o] of specs) {
      for (const refl of [false, true]) {
        if (refl && (o.water || name === 'rain')) continue;
        const count = refl ? 1 : this.sampleCount;
        jobs.push(d.createRenderPipelineAsync({
          layout: o.water ? plWater : pl,
          vertex: { module, entryPoint: vs, buffers },
          fragment: { module, entryPoint: fs, targets: [{ format: this.format, blend: o.blend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          // every pipeline declares the pass's depth buffer; one that ignores depth just always passes
          depthStencil: { format: 'depth24plus', depthWriteEnabled: o.depth === false ? false : o.depthWrite ?? true, depthCompare: o.depth === false ? 'always' : 'less-equal' },
          multisample: { count },
        }).then((p) => { this.pipes[refl ? `${name}:r` : name] = p; }));
      }
    }
    await Promise.all(jobs);
    this.sampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  }
  private reflLayout!: GPUBindGroupLayout;
  private groupRefl!: GPUBindGroup;
  private uniformRefl!: GPUBuffer;
  private sampler!: GPUSampler;
  private refl: { color: GPUTexture; depth: GPUTexture; group: GPUBindGroup } | null = null;

  private targets() {
    const tex = this.context.getCurrentTexture();
    const size = [tex.width, tex.height];
    if (!this.depth || this.depth.width !== size[0] || this.depth.height !== size[1]) {
      this.depth?.destroy();
      this.msaa?.destroy();
      this.refl?.color.destroy();
      this.refl?.depth.destroy();
      this.depth = this.device.createTexture({ size, format: 'depth24plus', sampleCount: this.sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      this.msaa = this.sampleCount > 1 ? this.device.createTexture({ size, format: this.format, sampleCount: this.sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT }) : null;
      // the reflection at half size: rain and ripples blur it anyway
      const rs = [Math.max(1, size[0] >> 1), Math.max(1, size[1] >> 1)];
      const color = this.device.createTexture({ size: rs, format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      const depth = this.device.createTexture({ size: rs, format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const group = this.device.createBindGroup({ layout: this.reflLayout, entries: [{ binding: 0, resource: color.createView() }, { binding: 1, resource: this.sampler }] });
      this.refl = { color, depth, group };
    }
    return tex;
  }

  /** Draw a frame. mirror: the height of the water's surface to reflect the street in (the
   * water near the standpoint; within a street it is level to a few centimetres). */
  render(enc: GPUCommandEncoder, s: { viewProj: Mat4; eye: [number, number, number]; time: number; exposure: number; rain: number;
    stand: [number, number] | null; mirror: number; day: number }) {
    const tex = this.targets();
    const write = (buf: GPUBuffer, vp: Mat4, reflection: boolean) => {
      const u = new ArrayBuffer(UNIFORM_BYTES);
      const fv = new Float32Array(u), uv = new Uint32Array(u);
      fv.set(vp, 0);
      fv.set(invert(vp), 16);
      fv.set([...s.eye, s.time], 32);
      uv.set([this.grid.nx, this.grid.ny, 0, 0], 36);
      fv.set([this.grid.dx, s.exposure, s.rain, 1], 40);
      // rain haze: dark blue-grey at night, grey by day
      const fog = [0.045 + 0.33 * s.day, 0.052 + 0.33 * s.day, 0.066 + 0.33 * s.day];
      fv.set([...fog, 0.0042], 44);
      fv.set(s.stand ? [s.stand[0], s.stand[1], this.groundAt(s.stand[0], s.stand[1]), 1] : [0, 0, 0, 0], 48);
      fv.set([s.mirror, reflection ? 1 : 0, tex.width, tex.height], 52);
      fv.set([s.day, 1 - Math.min(1, s.day / 0.6), 0, 0], 56);   // street lamps on below 60% daylight
      this.device.queue.writeBuffer(buf, 0, u);
    };
    // the reflected view: the world mirrored in the plane z = mirror (z -> 2 mirror - z)
    const h = s.mirror;
    const R = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 2 * h, 1]) as unknown as Mat4;
    write(this.uniform, s.viewProj, false);
    write(this.uniformRefl, multiply(s.viewProj, R), true);

    const opaque = (pass: GPURenderPassEncoder, sfx: string) => {
      pass.setPipeline(this.pipes[`sky${sfx}`]);
      pass.draw(3);
      pass.setPipeline(this.pipes[`ground${sfx}`]);
      pass.setIndexBuffer(this.gridIndex, 'uint32');
      pass.drawIndexed(this.gridCount);
      pass.setPipeline(this.pipes[`road${sfx}`]);
      pass.setVertexBuffer(0, this.road.buf);
      pass.draw(this.road.count);
      pass.setPipeline(this.pipes[`house${sfx}`]);
      pass.setVertexBuffer(0, this.house.buf);
      pass.draw(this.house.count);
      pass.setPipeline(this.pipes[`mark${sfx}`]);
      pass.draw(12);
    };
    const lamps = (pass: GPURenderPassEncoder, sfx: string) => {
      pass.setPipeline(this.pipes[`lamp${sfx}`]);
      pass.setVertexBuffer(0, this.lamps.buf);
      pass.draw(12, this.lamps.count);
    };
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: this.refl!.color.createView(), clearValue: { r: 0.045, g: 0.052, b: 0.066, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.refl!.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    rp.setBindGroup(0, this.groupRefl);
    opaque(rp, ':r');
    lamps(rp, ':r');
    rp.end();

    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: (this.msaa ?? tex).createView(), resolveTarget: this.msaa ? tex.createView() : undefined,
        clearValue: { r: 0.045, g: 0.052, b: 0.066, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth!.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    pass.setBindGroup(0, this.group);
    opaque(pass, '');
    pass.setPipeline(this.pipes.water);
    pass.setBindGroup(1, this.refl!.group);
    pass.setIndexBuffer(this.gridIndex, 'uint32');
    pass.drawIndexed(this.gridCount);
    lamps(pass, '');
    pass.setPipeline(this.pipes.rain);
    pass.draw(3);
    pass.end();
  }

  get aspect() {
    const c = this.context.canvas as HTMLCanvasElement;
    return c.clientWidth / Math.max(1, c.clientHeight);
  }

  destroy() {
    for (const b of this.buffers) b.destroy();
    this.uniform.destroy();
    this.uniformRefl.destroy();
    this.refl?.color.destroy();
    this.refl?.depth.destroy();
    this.depth?.destroy();
    this.msaa?.destroy();
  }
}

/** Inverse of a 4x4 column-major matrix (for the sky's view rays). */
function invert(m: ArrayLike<number>): Float32Array {
  const a = Array.from(m), o = new Float32Array(16);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = a;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const id = det ? 1 / det : 0;
  o.set([
    (a11 * b11 - a12 * b10 + a13 * b09) * id, (a02 * b10 - a01 * b11 - a03 * b09) * id, (a31 * b05 - a32 * b04 + a33 * b03) * id, (a22 * b04 - a21 * b05 - a23 * b03) * id,
    (a12 * b08 - a10 * b11 - a13 * b07) * id, (a00 * b11 - a02 * b08 + a03 * b07) * id, (a32 * b02 - a30 * b05 - a33 * b01) * id, (a20 * b05 - a22 * b02 + a23 * b01) * id,
    (a10 * b10 - a11 * b08 + a13 * b06) * id, (a01 * b08 - a00 * b10 - a03 * b06) * id, (a30 * b04 - a31 * b02 + a33 * b00) * id, (a21 * b02 - a20 * b04 - a23 * b00) * id,
    (a11 * b07 - a10 * b09 - a12 * b06) * id, (a00 * b09 - a01 * b07 + a02 * b06) * id, (a31 * b01 - a30 * b03 - a32 * b00) * id, (a20 * b03 - a21 * b01 + a22 * b00) * id,
  ]);
  return o;
}
