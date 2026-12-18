// The lab strip (?lab, or the L key): what the device is doing, for anyone who wants to
// know or to report it. Frame rate and model speed are measured here; time steps are the
// GPU's own, read back with the health check.
export class Lab {
  private el: HTMLElement;
  private fps = 0;
  private rateEma = 0;       // simulated seconds per real second
  /** how fast the model is advancing here, simulated seconds per real second */
  get rate() { return this.rateEma; }
  private lastT = NaN;
  private lastAt = 0;
  on: boolean;

  constructor(private gpuName: string, on: boolean) {
    this.on = on;
    this.el = document.createElement('div');
    this.el.className = 'lab';
    document.body.appendChild(this.el);
    window.addEventListener('keydown', (e) => { if (e.key === 'l' || e.key === 'L') this.on = !this.on; });
  }

  frame(dtReal: number) {
    if (dtReal > 0) this.fps += (1 / dtReal - this.fps) * 0.05;
  }

  /** After each readback: where the model is and the grids' current time steps. */
  sample(t: number, dtShelf: number, dtBay: number, steps: number) {
    const now = performance.now();
    if (Number.isFinite(this.lastT) && now > this.lastAt && t >= this.lastT) {
      const r = ((t - this.lastT) * 1000) / (now - this.lastAt);
      this.rateEma += (r - this.rateEma) * 0.2;
    }
    this.lastT = t;
    this.lastAt = now;
    this.el.style.display = this.on ? 'block' : 'none';
    if (!this.on) return;
    this.el.textContent = `${this.gpuName} · ${this.fps.toFixed(0)} fps · model ${(this.rateEma / 3600).toFixed(2)} h/s · `
      + `time step ${dtShelf.toFixed(1)} s (Gulf) ${dtBay.toFixed(2)} s (bay) · ${steps.toLocaleString('en-US')} bay steps`;
  }
}
