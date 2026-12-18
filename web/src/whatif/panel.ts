// The what-if card: the moved storm's highest and lowest water at each Tampa Bay gauge, as
// the model computes it, beside the validated run of the real track (both are this model).
import type { StoryGauge } from '../story/story';

export interface WhatIfGauge extends StoryGauge { model_peak: number; model_low: number }

const fmt = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '–' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`);
const SHIFTS = [-75, -50, -25, 25, 50, 75];

export class WhatIfPanel {
  private el: HTMLElement;
  private hi = new Map<string, number>();
  private lo = new Map<string, number>();

  constructor(root: HTMLElement, private storm: string, private name: string, private north: number,
    readonly gauges: WhatIfGauge[]) {
    this.el = document.createElement('div');
    this.el.className = 'card whatif';
    root.appendChild(this.el);
  }

  /** Every gauge cell's level now and highest so far (same order as the gauges). The GPU
   * keeps the highest after every step; the lowest is the least of these readings. */
  record(levels: Float32Array, highest: Float32Array) {
    this.gauges.forEach((g, i) => {
      if (Number.isFinite(highest[i]) && highest[i] > -1e29) this.hi.set(g.id, highest[i]);
      if (Number.isFinite(levels[i])) this.lo.set(g.id, Math.min(this.lo.get(g.id) ?? Infinity, levels[i]));
    });
  }

  show(done: boolean, progress: number) {
    const dir = this.north > 0 ? 'north' : 'south';
    const km = Math.abs(this.north);
    const rows = this.gauges.map((g) => `<tr><td>${g.name}${g.unresolved ? ' <span class="faint">(not resolved)</span>' : ''}</td>
      <td class="num">${fmt(g.model_peak)} / ${fmt(g.model_low)}</td><td class="num">${fmt(this.hi.get(g.id))} / ${fmt(this.lo.get(g.id))}</td></tr>`).join('');
    const moves = SHIFTS.map((s) => `<a class="${s === this.north ? 'on' : ''}" href="?whatif=${this.storm}&north=${s}">${s > 0 ? '+' : '−'}${Math.abs(s)} km</a>`).join('');
    this.el.innerHTML = `
      <h2>What if ${this.name} had tracked ${km} km further ${dir}?</h2>
      <p>The same storm, moved: every position on the Hurricane Center's track shifted ${km} km ${dir}, with its
        strength, size and speed unchanged. ${done ? 'Done: the map shows the highest water over the whole storm.'
          : `Computing on your device from the start of the storm: ${Math.round(progress * 100)}%.`}</p>
      <table class="gauges"><thead><tr><td></td><td>real track</td><td>moved</td></tr></thead><tbody>${rows}</tbody></table>
      <p class="fine">Highest / lowest water above the tide, metres. Both columns are this model: the real track's
        validated run, and the moved storm as computed here (highest after every step; lowest read every few
        simulated minutes). Not a forecast.</p>
      <p class="moves">Move it: ${moves} <a href="?storm=${this.storm}">real track</a></p>`;
  }
}
