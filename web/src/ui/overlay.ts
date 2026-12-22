// Lines and labels drawn over the map in 2D: the storm's track, its eye now, and
// the tide gauges with the water level the model gives them.
import { project, type Mat4 } from '../render/math';

export interface TrackPoint { t: number; x: number; y: number }       // world metres, seconds since start
export interface GaugeMark {
  id: string; name: string; x: number; y: number;
  level?: number;   // the model's water level now (m above normal; the model has no tide)
  peak?: number;    // its highest so far in this run
  trend?: number;   // 1 rising, -1 falling, 0 steady (over the last quarter hour)
  note?: string;    // e.g. that the grid does not resolve this gauge
}

/** The pinned cell: its middle and size, and the height its ground is drawn at. */
export interface PinMark { x: number; y: number; z: number; size: number }

export class Overlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  /** drawEye false: the GPU draws the eye (render/eye.ts), in step with the wind field. */
  draw(viewProj: Mat4, track: TrackPoint[], t: number, gauges: GaugeMark[], distance: number, drawEye = true, pin?: PinMark | null) {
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

    if (pin) {
      const mark = (x: number, y: number) => project(viewProj, [x, y, pin.z], w, h);
      const s = mark(pin.x, pin.y);
      if (s) {
        // close in, the square the numbers stand for
        const r = pin.size / 2;
        const corners = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([a, b]) => mark(pin.x + a, pin.y + b));
        if (corners.every((p) => p) && Math.hypot(corners[0]![0] - corners[2]![0], corners[0]![1] - corners[2]![1]) > 14) {
          c.beginPath();
          corners.forEach((p, k) => (k ? c.lineTo(p![0], p![1]) : c.moveTo(p![0], p![1])));
          c.closePath();
          c.strokeStyle = '#fff';
          c.lineWidth = 1.5;
          c.stroke();
        }
        c.beginPath();
        c.moveTo(s[0], s[1]);
        c.arc(s[0], s[1] - 18, 8, Math.PI * 0.8, Math.PI * 2.2);
        c.closePath();
        c.fillStyle = '#fff';
        c.strokeStyle = '#03040a';
        c.lineWidth = 1.5;
        c.fill();
        c.stroke();
        c.beginPath();
        c.arc(s[0], s[1] - 18, 3, 0, Math.PI * 2);
        c.fillStyle = '#03040a';
        c.fill();
      }
    }

    // gauges: a dot always; the name and level once the bay fills the view. Each card goes
    // right of its dot, else left, below or above, wherever it covers no card already drawn
    const labels = distance < 260_000;
    const taken: [number, number, number, number][] = [];
    const free = (x: number, y: number, bw: number, bh: number) =>
      x >= 2 && x + bw <= w - 2 && y >= 2 && y + bh <= h - 2
      && taken.every(([a, b, cw, ch]) => x + bw < a || x > a + cw || y + bh < b || y > b + ch);
    c.font = '11px Inter, system-ui, sans-serif';
    for (const g of gauges) {
      const s = at(g.x, g.y);
      if (!s || s[0] < -20 || s[0] > w + 20 || s[1] < -20 || s[1] > h + 20) continue;
      c.beginPath();
      c.arc(s[0], s[1], 3, 0, Math.PI * 2);
      c.fillStyle = '#5ad7ff';
      c.fill();
      if (labels) {
        if (g.level === undefined) {
          c.font = '11px Inter, system-ui, sans-serif';
          c.fillStyle = 'rgba(232,238,246,0.85)';
          c.fillText(g.name, s[0] + 7, s[1] + 4);
          continue;
        }
        // a small card: the name, the level now (large) with its direction, the highest so far
        const sign = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} m`;
        const arrow = g.trend === 1 ? ' ↑' : g.trend === -1 ? ' ↓' : '';
        const big = sign(g.level) + arrow;
        const small = [g.peak !== undefined ? `highest ${sign(g.peak)}` : '', g.note ?? ''].filter(Boolean).join(' · ');
        c.font = '600 15px "IBM Plex Mono", monospace';
        const wBig = c.measureText(big).width;
        c.font = '11px Inter, system-ui, sans-serif';
        const wName = c.measureText(g.name).width, wSmall = c.measureText(small).width;
        const bw = Math.max(wBig, wName, wSmall) + 14, bh = small ? 52 : 38;
        const spots: [number, number][] = [[s[0] + 8, s[1] - 12], [s[0] - 8 - bw, s[1] - 12], [s[0] - bw / 2, s[1] + 8], [s[0] - bw / 2, s[1] - 8 - bh]];
        const spot = spots.find(([x, y]) => free(x, y, bw, bh));
        if (!spot) continue;   // no room: the dot alone
        const [x0, y0] = spot;
        taken.push([x0, y0, bw, bh]);
        c.fillStyle = 'rgba(6,10,18,0.72)';
        c.beginPath();
        c.roundRect(x0, y0, bw, bh, 6);
        c.fill();
        c.fillStyle = 'rgba(232,238,246,0.75)';
        c.fillText(g.name, x0 + 7, y0 + 13);
        const hue = g.level > 0.9 ? '#ff8c29' : g.level > 0.3 ? '#fadb4c' : g.level < -0.3 ? '#a99cff' : '#e8eef6';
        c.font = '600 15px "IBM Plex Mono", monospace';
        c.fillStyle = hue;
        c.fillText(big, x0 + 7, y0 + 31);
        if (small) {
          c.font = '11px Inter, system-ui, sans-serif';
          c.fillStyle = 'rgba(232,238,246,0.55)';
          c.fillText(small, x0 + 7, y0 + 45);
        }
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
