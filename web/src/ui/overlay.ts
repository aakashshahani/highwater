// Lines and labels drawn over the map in 2D: the storm's track, its eye now, and
// the tide gauges with the water level the model gives them.
import { project, type Mat4 } from '../render/math';

export interface TrackPoint { t: number; x: number; y: number }       // world metres, seconds since start
export interface GaugeMark { id: string; name: string; x: number; y: number; level?: number }

export class Overlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  /** drawEye false: the GPU draws the eye (render/eye.ts), in step with the wind field. */
  draw(viewProj: Mat4, track: TrackPoint[], t: number, gauges: GaugeMark[], distance: number, drawEye = true) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.floor(w * dpr)) { this.canvas.width = Math.floor(w * dpr); this.canvas.height = Math.floor(h * dpr); }
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const at = (x: number, y: number) => project(viewProj, [x, y, 0], w, h);

    // the track: travelled part solid, the rest faint
    const drawPath = (pts: TrackPoint[], style: string, width: number, dash: number[]) => {
      c.beginPath();
      let started = false;
      for (const p of pts) {
        const s = at(p.x, p.y);
        if (!s) { started = false; continue; }
        if (started) c.lineTo(s[0], s[1]); else { c.moveTo(s[0], s[1]); started = true; }
      }
      c.strokeStyle = style;
      c.lineWidth = width;
      c.setLineDash(dash);
      c.stroke();
    };
    const eye = interpolate(track, t);
    const past = track.filter((p) => p.t <= t);
    const future = track.filter((p) => p.t >= t);
    if (eye) { past.push(eye); future.unshift(eye); }
    drawPath(future, 'rgba(232,238,246,0.22)', 1, [3, 5]);
    drawPath(past, 'rgba(232,238,246,0.75)', 1.25, []);
    c.setLineDash([]);
    if (eye && drawEye) {
      const s = at(eye.x, eye.y);
      if (s) {
        c.beginPath();
        c.arc(s[0], s[1], 7, 0, Math.PI * 2);
        c.strokeStyle = 'rgba(255,255,255,0.95)';
        c.lineWidth = 1.5;
        c.stroke();
        c.beginPath();
        c.arc(s[0], s[1], 1.8, 0, Math.PI * 2);
        c.fillStyle = '#fff';
        c.fill();
      }
    }

    // gauges: a dot always; the name and level once the bay fills the view
    const labels = distance < 260_000;
    c.font = '11px Inter, system-ui, sans-serif';
    for (const g of gauges) {
      const s = at(g.x, g.y);
      if (!s || s[0] < -20 || s[0] > w + 20 || s[1] < -20 || s[1] > h + 20) continue;
      c.beginPath();
      c.arc(s[0], s[1], 3, 0, Math.PI * 2);
      c.fillStyle = '#5ad7ff';
      c.fill();
      if (labels) {
        const text = g.level === undefined ? g.name : `${g.name}  ${g.level >= 0 ? '+' : ''}${g.level.toFixed(2)} m`;
        c.fillStyle = 'rgba(232,238,246,0.85)';
        c.fillText(text, s[0] + 7, s[1] + 4);
      }
    }
  }
}

function interpolate(track: TrackPoint[], t: number): TrackPoint | null {
  if (!track.length || t < track[0].t || t > track[track.length - 1].t) return null;
  for (let k = 1; k < track.length; k++) {
    if (t <= track[k].t) {
      const a = track[k - 1], b = track[k];
      const w = (t - a.t) / (b.t - a.t);
      return { t, x: a.x + w * (b.x - a.x), y: a.y + w * (b.y - a.y) };
    }
  }
  return null;
}
