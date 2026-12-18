/// <reference types="@webgpu/types" />
// The storm's eye marker, drawn on the GPU from the storm state the wind was computed
// from this frame (see eye.wgsl).
import EYE_WGSL from './eye.wgsl?raw';
import type { Mat4 } from './math';

export class EyeMarker {
  private device: GPUDevice;
  private uniform: GPUBuffer;
  private pipe: GPURenderPipeline;
  private group: GPUBindGroup;
  private centre: [number, number];

  constructor(device: GPUDevice, format: GPUTextureFormat, stormState: GPUBuffer, centreUtm: [number, number], sampleCount: number) {
    this.device = device;
    this.centre = centreUtm;
    this.uniform = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ code: EYE_WGSL });
    this.pipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module, entryPoint: 'fs',
        targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }],
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: sampleCount },
    });
    this.group = device.createBindGroup({
      layout: this.pipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: { buffer: stormState } }],
    });
  }

  update(viewProj: Mat4, width: number, height: number) {
    const b = new Float32Array(24);
    b.set(viewProj, 0);
    b.set([this.centre[0], this.centre[1], width, height], 16);
    b.set([7, 1.5, 0.95, 0], 20);
    this.device.queue.writeBuffer(this.uniform, 0, b);
  }

  draw(pass: GPURenderPassEncoder) {
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.group);
    pass.draw(6);
  }
}
