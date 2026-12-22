// A map camera: drag to pan, wheel or pinch to zoom, right-drag or two-finger twist
// to tilt and turn. Moves ease toward their target so the view never jumps.
import { lookAt, type Mat4 } from './math';

export interface CameraState { x: number; y: number; distance: number; pitch: number; yaw: number }

export class Camera {
  private target: CameraState;
  private now: CameraState;
  private canvas: HTMLCanvasElement;
  private pointers = new Map<number, { x: number; y: number }>();
  private mode: 'pan' | 'orbit' = 'pan';
  private press: { x: number; y: number; at: number } | null = null;
  /** A click or tap that was not a drag, in page pixels. */
  onClick = (_x: number, _y: number) => {};

  constructor(canvas: HTMLCanvasElement, start: CameraState) {
    this.canvas = canvas;
    this.target = { ...start };
    this.now = { ...start };
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    const up = (e: PointerEvent) => { this.pointers.delete(e.pointerId); this.press = null; };
    canvas.addEventListener('pointerup', (e) => {
      const p = this.press;
      up(e);
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6 && e.timeStamp - p.at < 500) this.onClick(e.clientX, e.clientY);
    });
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(Math.exp(e.deltaY * 0.0012));
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Fly to a view; the camera eases there over the next second or so. */
  flyTo(s: Partial<CameraState>) {
    Object.assign(this.target, s);
  }

  get state(): CameraState {
    return { ...this.now };
  }

  private zoom(f: number) {
    this.target.distance = Math.min(2.5e6, Math.max(800, this.target.distance * f));
  }

  private down(e: PointerEvent) {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // a second finger, or another button, is a pinch or a turn, not a click
    this.press = this.pointers.size === 1 && e.button === 0 && !e.shiftKey ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
    this.mode = e.button === 2 || e.shiftKey ? 'orbit' : 'pan';
  }

  private move(e: PointerEvent) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (this.pointers.size === 2) {
      // pinch: scale by the change in finger spacing, twist turns the map
      const [a, b] = [...this.pointers.entries()];
      const other = a[0] === e.pointerId ? b[1] : a[1];
      const before = Math.hypot(p.x - other.x, p.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (before > 0 && after > 0) this.zoom(before / after);
      const angBefore = Math.atan2(p.y - other.y, p.x - other.x);
      const angAfter = Math.atan2(e.clientY - other.y, e.clientX - other.x);
      this.target.yaw += angAfter - angBefore;
    } else if (this.mode === 'orbit') {
      this.target.yaw -= dx * 0.005;
      this.target.pitch = Math.min(1.25, Math.max(0, this.target.pitch + dy * 0.004));
    } else {
      // pan in the ground plane, scaled so the map follows the finger
      const scale = (this.now.distance / this.canvas.clientHeight) * 0.9;
      const c = Math.cos(this.now.yaw), s = Math.sin(this.now.yaw);
      this.target.x -= (dx * c + dy * s) * scale;
      this.target.y += (dy * c - dx * s) * scale;
    }
    p.x = e.clientX;
    p.y = e.clientY;
  }

  /** Ease toward the target; returns the view matrix and how much to stretch heights. */
  update(dt: number): { matrix: Mat4; distance: number; verticalScale: number; eye: [number, number, number] } {
    const k = 1 - Math.exp(-dt * 6);
    const n = this.now, t = this.target;
    n.x += (t.x - n.x) * k;
    n.y += (t.y - n.y) * k;
    n.distance *= Math.exp(Math.log(t.distance / n.distance) * k);
    n.pitch += (t.pitch - n.pitch) * k;
    n.yaw += (t.yaw - n.yaw) * k;
    const horiz = Math.sin(n.pitch) * n.distance;
    const eye: [number, number, number] = [n.x + Math.sin(n.yaw) * -horiz, n.y - Math.cos(n.yaw) * horiz, Math.cos(n.pitch) * n.distance];
    const up = [Math.sin(n.yaw), Math.cos(n.yaw), 0];
    // Florida is flat: stretch heights more the farther out the view is
    const verticalScale = Math.min(300, 6 + n.distance / 5000);
    return { matrix: lookAt(eye, [n.x, n.y, 0], up), distance: n.distance, verticalScale, eye };
  }
}
