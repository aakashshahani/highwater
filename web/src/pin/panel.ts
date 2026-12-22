// The pin: click the map (or type a latitude and longitude) and see how deep the water gets
// in that cell of the bay grid, as this device computes it. The highest water comes from the
// model's own record, kept after every step since the storm began, so it is right even for a
// pin placed late; the line on the chart starts when the pin was placed.
import { dateText } from '../ui/hud';
import { parsePlace, reading, say } from './place';

export interface Pin { cell: number; lat: number; lon: number; ground: number }
interface Sample { t: number; v: number }

const W = 268, H = 74;

export class PinPanel {
  /** A typed place; returns why it can't be used, or null when the pin moved there. */
  onPlace = (_lat: number, _lon: number): string | null => null;
  onClear = () => {};
  /** The address that opens this pin again. */
  link = () => location.href;

  private pin: Pin | null = null;
  private samples: Sample[] = [];
  private epoch0 = 0;
  private els: Record<string, HTMLElement> = {};
  private hover: number | null = null;
  private real: number | undefined;

  constructor(private root: HTMLElement) {
    root.innerHTML = `
      <div class="pin-hint" data-el="hint">Click or tap the map to see how deep the water gets there.</div>
      <div class="pin-card" data-el="card" hidden>
        <div class="pin-top"><span data-el="where"></span><button data-el="close" aria-label="Remove the pin">Remove</button></div>
        <div class="pin-now" data-el="now"></div>
        <div class="pin-sub" data-el="kind"></div>
        <svg viewBox="0 0 ${W} ${H}" data-el="chart" role="img"></svg>
        <div class="pin-axis" data-el="axis"></div>
        <div class="pin-peak" data-el="peak"></div>
        <div class="pin-fine">One value for a 150 m square, not for a single house or street. The model leaves out the tide and the
          sea's height before the storm, so real water can stand higher or lower. Not a forecast.</div>
        <button data-el="copy">Copy link to this pin</button>
      </div>
      <form class="pin-form" data-el="form"><input data-el="input" type="text" autocomplete="off" aria-label="Latitude and longitude"
        placeholder="or type: 27.811, -82.604"><button type="submit">Go</button></form>
      <div class="pin-error" data-el="error" role="alert"></div>`;
    root.querySelectorAll<HTMLElement>('[data-el]').forEach((e) => { this.els[e.dataset.el!] = e; });
    this.els.close.addEventListener('click', () => { this.clear(); this.onClear(); });
    this.els.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = this.els.input as HTMLInputElement;
      const place = parsePlace(input.value);
      const problem = place ? this.onPlace(...place) : 'Type a latitude and a longitude, such as 27.811, -82.604.';
      this.error(problem ?? '');
      if (!problem) input.value = '';
    });
    this.els.copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(this.link());
        this.els.copy.textContent = 'Copied';
      } catch {
        this.els.copy.textContent = "Couldn't copy: use the address bar";
      }
      setTimeout(() => { this.els.copy.textContent = 'Copy link to this pin'; }, 2500);
    });
    const chart = this.els.chart;
    chart.addEventListener('pointermove', (e) => {
      const r = chart.getBoundingClientRect();
      this.hover = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      this.draw();
    });
    chart.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
  }

  get cell(): number { return this.pin?.cell ?? -1; }

  error(text: string) { this.els.error.textContent = text; }

  /** real: in a what-if, the highest level the unmoved storm reached here. */
  set(pin: Pin, epoch0: number, real?: number) {
    this.pin = pin;
    this.real = real;
    this.restart(epoch0);
    this.error('');
    this.els.hint.hidden = true;
    this.els.card.hidden = false;
    this.root.classList.add('open');
    this.els.where.textContent = `${pin.lat.toFixed(4)}, ${pin.lon.toFixed(4)}`;
    this.els.now.textContent = '…';
    this.els.kind.textContent = '';
    this.els.peak.textContent = '';
  }

  /** The same pin under another run: its line starts again. */
  restart(epoch0: number) {
    this.epoch0 = epoch0;
    this.samples = [];
    this.draw();
  }

  clear() {
    this.pin = null;
    this.els.hint.hidden = false;
    this.els.card.hidden = true;
    this.root.classList.remove('open');
    this.error('');
  }

  /** The level now, and the model's record for the cell: [highest level, when, …]. */
  record(t: number, eta: number, stats: ArrayLike<number>, over: boolean) {
    const p = this.pin;
    if (!p) return;
    const { land, value } = reading(p.ground, eta);
    const last = this.samples[this.samples.length - 1];
    if (!last || t > last.t) this.samples.push({ t, v: value });
    if (this.samples.length > 1500) this.samples = this.samples.filter((_, k) => k % 2 === 0 || k === this.samples.length - 1);
    const before = this.samples.find((s) => s.t >= t - 1200);
    const change = before && t - before.t >= 600 ? value - before.v : 0;
    const moving = change > 0.02 ? ', rising' : change < -0.02 ? ', falling' : '';
    const words = say(land, value);
    this.els.now.textContent = words[0].toUpperCase() + words.slice(1);
    this.els.kind.textContent = land
      ? `${value < 0.02 ? 'now' : `of water on the ground now${moving}`} · ground ${p.ground.toFixed(1)} m above sea level`
      : `against normal now${moving} · open water`;
    // before its first step a run has recorded nothing
    const highest = stats[0] > -1e29 ? reading(p.ground, stats[0]).value : undefined;
    const real = this.real === undefined ? '' : ` On the real track: ${say(land, reading(p.ground, this.real).value)}.`;
    if (highest === undefined) this.els.peak.textContent = '';
    else if (land && highest < 0.02) this.els.peak.textContent = `${over ? 'Stayed dry through the storm.' : 'Dry so far in this storm.'}${real}`;
    else this.els.peak.textContent = `${land ? 'Deepest' : 'Highest'}${over ? '' : ' so far'}: ${say(land, highest)}, ${dateText(this.epoch0 + stats[1])}.${real}`;
    this.draw();
  }

  private draw() {
    const s = this.samples, svg = this.els.chart, land = (this.pin?.ground ?? 0) >= 0;
    if (s.length < 2) {
      svg.innerHTML = '';
      this.els.axis.textContent = s.length ? 'The line starts here.' : '';
      return;
    }
    const t0 = s[0].t, t1 = s[s.length - 1].t;
    // at least half a metre of scale, so a dry or calm cell does not look dramatic
    const hi = Math.max(land ? 0.5 : 0.25, ...s.map((p) => p.v)), lo = land ? 0 : Math.min(-0.25, ...s.map((p) => p.v));
    const x = (t: number) => 2 + (W - 4) * (t - t0) / (t1 - t0), y = (v: number) => 4 + (H - 8) * (hi - v) / (hi - lo);
    const line = s.map((p, k) => `${k ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    const at = this.hover === null ? null : s.reduce((a, b) => (Math.abs(x(b.t) - this.hover! * W) < Math.abs(x(a.t) - this.hover! * W) ? b : a));
    svg.innerHTML = `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="rgba(232,238,246,0.25)"/>
      ${land ? `<path d="${line}L${x(t1)},${y(0)}L${x(t0)},${y(0)}Z" fill="rgba(90,215,255,0.16)"/>` : ''}
      <path d="${line}" fill="none" stroke="#5ad7ff" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      ${at ? `<line x1="${x(at.t)}" x2="${x(at.t)}" y1="0" y2="${H}" stroke="rgba(232,238,246,0.45)"/><circle cx="${x(at.t)}" cy="${y(at.v)}" r="4" fill="#5ad7ff" stroke="#03040a" stroke-width="2"/>` : ''}`;
    svg.setAttribute('aria-label', `Water here from ${dateText(this.epoch0 + t0)} to ${dateText(this.epoch0 + t1)}: highest ${say(land, Math.max(...s.map((p) => p.v)))}`);
    this.els.axis.textContent = at ? `${dateText(this.epoch0 + at.t, false)}: ${say(land, at.v)}`
      : `${dateText(this.epoch0 + t0, false)} to ${dateText(this.epoch0 + t1, false)}, up to ${say(land, Math.max(...s.map((p) => p.v)))}`;
  }
}
