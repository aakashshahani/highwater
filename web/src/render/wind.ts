/// <reference types="@webgpu/types" />
// Wind streaks over the map (see wind.wgsl). Particles live on the GPU; each frame a
// compute pass moves them with the storm's wind and a render pass draws them.
import WIND_WGSL from './wind.wgsl?raw';
import type { Mat4 } from './math';

export interface WindSource {
  F: GPUBuffer;      // the outer grid's forcing buffer (pressure, tau_x, tau_y, wind speed)
  nx: number;
  ny: number;
  dx: number;
  originX: number;   // cell (0,0) corner relative to the world centre, metres
  originY: number;
}

export class WindStreaks {
  private device: GPUDevice;
  private count: number;
  private uniform: GPUBuffer;
  private particles: GPUBuffer;
  private advectPipe: GPUComputePipeline;
  private drawPipe: GPURenderPipeline;
  private computeGroup: GPUBindGroup;
  private drawGroup: GPUBindGroup;
  private frame = 0;
  private src: WindSource;

  constructor(device: GPUDevice, format: GPUTextureFormat, src: WindSource, count: number, sampleCount: number) {
    this.device = device;
    this.count = count;
    this.src = src;
    this.uniform = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.particles = device.createBuffer({ size: count * 32, usage: GPUBufferUsage.STORAGE });  // zero life = respawn
    const module = device.createShaderModule({ code: WIND_WGSL });
    this.advectPipe = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'advect' } });
    this.drawPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module, entryPoint: 'fs',
        targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: sampleCount },
    });
    const entries = (pipe: GPUComputePipeline | GPURenderPipeline, withF: boolean) => device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        ...(withF ? [{ binding: 1, resource: { buffer: src.F } }, { binding: 2, resource: { buffer: this.particles } }]
          : [{ binding: 3, resource: { buffer: this.particles } }]),
      ],
    });
    this.computeGroup = entries(this.advectPipe, true);
    this.drawGroup = entries(this.drawPipe, false);
  }

  /** Move the particles (compute) for this frame. */
  update(encoder: GPUCommandEncoder, viewProj: Mat4, secondsOfWind: number, width: number) {
    const b = new ArrayBuffer(128);
    const f = new Float32Array(b);
    const u = new Uint32Array(b);
    f.set(viewProj, 0);
    f.set([this.src.originX, this.src.originY, this.src.dx, 0], 16);
    u.set([this.src.nx, this.src.ny, this.count, this.frame++], 20);
    f.set([secondsOfWind, secondsOfWind * 3, width, 0], 24);
    this.device.queue.writeBuffer(this.uniform, 0, b);
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.advectPipe);
    pass.setBindGroup(0, this.computeGroup);
    pass.dispatchWorkgroups(Math.ceil(this.count / 256));
    pass.end();
  }

  /** Draw the streaks into an open render pass (after the water). */
  draw(pass: GPURenderPassEncoder) {
    pass.setPipeline(this.drawPipe);
    pass.setBindGroup(0, this.drawGroup);
    pass.draw(6, this.count);
  }
}
