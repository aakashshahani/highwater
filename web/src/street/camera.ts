// A camera for standing in a street: drag to look around a point, pinch or wheel to come
// closer or back off (from eye level to a rooftop view), right-drag or two fingers to slide
// the point along the ground. Moves ease, so nothing jumps.
import { lookAt, type Mat4 } from '../render/math';

export interface StreetView { x: number; y: number; z: number; distance: number; yaw: number; pitch: number }

export class StreetCamera {
  private target: StreetView;
  private now: StreetView;
  private pointers = new Map<number, { x: number; y: number }>();
  private mode: 'look' | 'slide' = 'look';

  constructor(private canvas: HTMLCanvasElement, start: StreetView) {
    this.target = { ...start };
    this.now = { ...start };
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.mode = e.button === 2 || e.shiftKey ? 'slide' : 'look';
    });
    canvas.addEventListener('pointermove', (e) => this.move(e));
    const up = (e: PointerEvent) => this.pointers.delete(e.pointerId);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  flyTo(v: Partial<StreetView>) { Object.assign(this.target, v); }
  get state(): StreetView { return { ...this.now }; }

  private zoom(f: number) { this.target.distance = Math.min(700, Math.max(5, this.target.distance * f)); }

  private move(e: PointerEvent) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.entries()];
      const other = a[0] === e.pointerId ? b[1] : a[1];
      const before = Math.hypot(p.x - other.x, p.y - other.y), after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (before > 0 && after > 0) this.zoom(before / after);
      this.slide(dx * 0.5, dy * 0.5);
    } else if (this.mode === 'slide') {
      this.slide(dx, dy);
    } else {
      this.target.yaw -= dx * 0.005;
      this.target.pitch = Math.min(1.45, Math.max(-0.05, this.target.pitch + dy * 0.004));
    }
    p.x = e.clientX;
    p.y = e.clientY;
  }

  private slide(dx: number, dy: number) {
    const scale = (this.now.distance / this.canvas.clientHeight) * 1.2;
    const c = Math.cos(this.now.yaw), s = Math.sin(this.now.yaw);
    this.target.x -= (dx * c + dy * s) * scale;
    this.target.y += (dy * c - dx * s) * scale;
  }

  update(dt: number): { matrix: Mat4; eye: [number, number, number] } {
    const k = 1 - Math.exp(-dt * 5);
    const n = this.now, t = this.target;
    n.x += (t.x - n.x) * k; n.y += (t.y - n.y) * k; n.z += (t.z - n.z) * k;
    n.distance *= Math.exp(Math.log(t.distance / n.distance) * k);
    n.yaw += (t.yaw - n.yaw) * k;
    n.pitch += (t.pitch - n.pitch) * k;
    // pitch: 0 looks level, up to ~83 degrees looks down on the street
    const horiz = Math.cos(n.pitch) * n.distance;
    const eye: [number, number, number] = [n.x - Math.sin(n.yaw) * horiz, n.y - Math.cos(n.yaw) * horiz, n.z + Math.sin(n.pitch) * n.distance];
    return { matrix: lookAt(eye, [n.x, n.y, n.z], [0, 0, 1]), eye };
  }
}
