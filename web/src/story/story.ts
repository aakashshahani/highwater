// Story mode: scrolling moves the camera and asks the model for a later hour of the storm.
// Time only runs forward (the water is computed, not replayed), so scrolling back moves
// the camera but not the sea. Every number shown comes from the live model (gauge probe
// cells, the same ones the validation scores) or from cited data (NHC best track, NOAA
// gauges), and says which.
import type { CameraState } from '../render/camera';

export interface StoryGauge {
  id: string; name: string; lat: number; lon: number; grid: string; cell: number; probe_km: number;
  unresolved: string | null;
  measured: [number, number][];   // seconds since the storm window's start, surge (m)
}

export interface StoryData { storm: string; start: string; run_commit: string; gauges: StoryGauge[] }

/** What the page knows this frame, for the live numbers. */
export interface StoryNow {
  t: number;                                  // where the model is, s since the window's start
  model: Map<string, number>;                 // gauge id -> modelled surge (m), latest read
  track: { lat: number; lon: number; vmax: number; pc: number } | null;   // NHC best track at t
}

interface Chapter {
  id: string;
  storm: string;                              // which storm's run this chapter shows
  hours: [number, number];                    // the model hour asked for at the start and end
  camera: (u: number) => CameraState;         // u: 0..1 through the chapter
  html: (now: StoryNow) => string;            // the card, with live numbers
  depthLines?: (u: number) => number;         // 50 m / 100 m lines on the sea, 0..1
}

const fmt = (v: number | undefined, d = 2) => (v === undefined || !Number.isFinite(v) ? '–' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`);
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const ease = (u: number) => u * u * (3 - 2 * u);
const mix = (a: CameraState, b: CameraState, u: number): CameraState => ({
  x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), distance: Math.exp(lerp(Math.log(a.distance), Math.log(b.distance), u)),
  pitch: lerp(a.pitch, b.pitch, u), yaw: lerp(a.yaw, b.yaw, u),
});

/** Great-circle distance in km. */
function km(la1: number, lo1: number, la2: number, lo2: number) {
  const r = Math.PI / 180;
  const a = Math.sin(((la2 - la1) * r) / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(((lo2 - lo1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** Measured surge at t (linear between the 6-minute readings; none across a gap of over 30 min). */
export function measuredAt(g: StoryGauge, t: number): number | undefined {
  const m = g.measured;
  if (!m.length || t < m[0][0] || t > m[m.length - 1][0]) return undefined;
  let lo = 0, hi = m.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (m[mid][0] <= t) lo = mid; else hi = mid; }
  const [t0, v0] = m[lo], [t1, v1] = m[hi];
  if (t1 - t0 > 1800) return undefined;
  return t1 === t0 ? v0 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
}

export function chapters(data: StoryData, milton: StoryData, at: (lat: number, lon: number) => [number, number]): Chapter[] {
  const byId = new Map(data.gauges.map((g) => [g.id, g]));
  const stpete = byId.get('8726520');
  if (!stpete) throw new Error('story: no St. Petersburg gauge');
  const [sx, sy] = at(stpete.lat, stpete.lon);
  const gaugeLine = (g: StoryGauge, now: StoryNow) => `
    <tr><td>${g.name}${g.unresolved ? ' <span class="faint">(not resolved by the grid)</span>' : ''}</td>
      <td class="num">${fmt(now.model.get(g.id))}</td><td class="num">${fmt(measuredAt(g, now.t))}</td></tr>`;
  const table = (gs: StoryGauge[], now: StoryNow) => `
    <table class="gauges"><thead><tr><td></td><td>model</td><td>measured</td></tr></thead>
      <tbody>${gs.map((g) => gaugeLine(g, now)).join('')}</tbody></table>
    <p class="fine">Metres of water above NOAA's predicted tide. Model: this simulation, now. Measured: NOAA tide gauges.</p>`;
  return [
    {
      id: 'open', storm: 'helene-2024', hours: [36, 40],
      camera: (u) => mix({ x: sx, y: sy - 9000, distance: 26000, pitch: 0.95, yaw: 0.25 },
        { x: sx - 20000, y: sy - 30000, distance: 160000, pitch: 0.7, yaw: 0.1 }, ease(u)),
      html: (now) => `
        <h2>St. Petersburg, Thursday morning</h2>
        <p>Hurricane Helene is in the Gulf of Mexico${now.track ? `, ${Math.round(km(stpete.lat, stpete.lon, now.track.lat, now.track.lon))} km from here` : ''}.</p>
        ${table([stpete], now)}
        <p class="fine">This is computed on your device as you read, starting from the model's own state at 8 a.m.
          Scroll to move through the storm. Time only runs forward: the sea is computed, not replayed.
          If your device falls behind, it skips ahead to the next chapter from the model's own saved
          state at that hour and computes on from there.</p>`,
    },
    {
      id: 'storm', storm: 'helene-2024', hours: [40, 47],
      camera: (u) => mix({ x: -60000, y: -120000, distance: 900000, pitch: 0.45, yaw: 0 },
        { x: -150000, y: -60000, distance: 650000, pitch: 0.6, yaw: -0.15 }, ease(u)),
      html: (now) => `
        <h2>The storm</h2>
        ${now.track ? `<p class="big"><span class="num">${Math.round(now.track.vmax * 3.6)}</span> km/h sustained wind,
          <span class="num">${Math.round(now.track.pc / 100)}</span> hPa at the centre</p>
          <p class="fine">National Hurricane Center best track, at this hour.</p>` : ''}
        <p>The streaks are the model's wind near the sea, built from the Hurricane Center's track and its
          measured wind radii. The wind drags the sea toward the coast, and the low pressure under the
          storm lets the sea rise about a centimetre for every hectopascal.</p>`,
    },
    {
      id: 'shelf', storm: 'helene-2024', hours: [47, 49],
      depthLines: (u) => Math.min(1, u / 0.15) * Math.min(1, (1 - u) / 0.15),
      camera: (u) => mix({ x: -120000, y: -60000, distance: 420000, pitch: 1.0, yaw: 0.7 },
        { x: -60000, y: -20000, distance: 300000, pitch: 1.05, yaw: 0.45 }, ease(u)),
      html: () => `
        <h2>Why this coast floods</h2>
        <p>West of Tampa Bay the sea is only 50 m deep 115 km out, and 100 m deep 170 km out.
          The lines on the sea mark those two depths.</p>
        <p>How high wind can pile water against a coast grows with the distance it blows over and
          shrinks with the depth. This coast has a great deal of the first and little of the second.</p>
        <p class="fine">Distances measured on the model's sea floor (NOAA ETOPO 2022, 2.5 km cells), due west of the bay's mouth.</p>`,
    },
    {
      id: 'bay', storm: 'helene-2024', hours: [49, 54],
      camera: (u) => mix({ x: 8000, y: -6000, distance: 130000, pitch: 0.75, yaw: 0.1 },
        { x: 6000, y: 6000, distance: 80000, pitch: 0.85, yaw: 0.2 }, ease(u)),
      html: (now) => `
        <h2>The bay</h2>
        <p>The surge enters Tampa Bay and is funnelled toward its upper end. Where the water reaches
          ground that is normally dry, the city lights go out.</p>
        ${table(data.gauges, now)}
        <p class="fine">City lights: NASA Black Marble 2016. Going dark shows where the model puts water on
          the ground, not where power failed.</p>
        <p><a href="?street=shore-acres">Stand in Shore Acres as the water comes in</a></p>`,
    },
    {
      id: 'milton', storm: 'milton-2024', hours: [57, 62.5],
      camera: (u) => mix({ x: 2000, y: -14000, distance: 150000, pitch: 0.7, yaw: -0.2 },
        { x: 6000, y: 4000, distance: 90000, pitch: 0.85, yaw: 0.05 }, ease(u)),
      html: (now) => `
        <h2>The other side: Milton</h2>
        <p>Thirteen days later Hurricane Milton came ashore at Siesta Key, south of the bay. North of its
          eye the wind blew off the land and pushed the bay out to sea: the water fell below the tide
          instead of rising.</p>
        ${table(milton.gauges, now)}
        <p class="fine">Here the model empties the bay at the right hour but not as far as it really emptied. Its wind is built from the
          Hurricane Center's track and wind radii, and near Tampa Bay in Milton that wind ran 15-40% below
          what buoys measured. Driven instead by NOAA's analysed HRRR winds, the same model's lowest levels
          in the bay are within 0.11 m on average.</p>
        <p><a href="?whatif=milton-2024&north=50">What if Milton had tracked 50 km further north?</a></p>`,
    },
  ];
}

/** The scrolling page over the map, and the position in it. */
export class Story {
  readonly chapters: Chapter[];
  private root: HTMLElement;
  private cards: HTMLElement[] = [];
  private computing: HTMLElement;
  private asked = new Map<string, number>();   // per storm, the latest hour asked for (never goes back)
  private noteText: string | null = null;

  constructor(root: HTMLElement, chapters: Chapter[], end: string) {
    this.chapters = chapters;
    this.root = root;
    root.classList.add('story');
    root.innerHTML = chapters.map((c) => `<section class="chapter" data-id="${c.id}"><div class="card"></div></section>`).join('')
      + `<section class="chapter end"><div class="card">${end}</div></section>`;
    this.cards = [...root.querySelectorAll<HTMLElement>('.chapter:not(.end) .card')];
    this.computing = document.createElement('div');
    this.computing.className = 'computing';
    document.body.appendChild(this.computing);
  }

  /** Which chapter the reader is in and how far through it (0..1), from the scroll position. */
  where(): { k: number; u: number } {
    const secs = [...this.root.querySelectorAll<HTMLElement>('.chapter')];
    const mid = this.root.scrollTop + this.root.clientHeight * 0.5;
    let k = 0;
    for (let i = 0; i < this.chapters.length; i++) if (secs[i].offsetTop <= mid) k = i;
    const s = secs[k];
    const u = Math.min(1, Math.max(0, (mid - s.offsetTop) / Math.max(1, s.offsetHeight)));
    return { k, u };
  }

  /** The camera and the model hour this scroll position asks for. On a tall, narrow screen
   * the camera pulls back to keep the width in view and the subject sits in the upper half
   * (the card covers the lower). */
  frame(aspect: number): { storm: string; camera: CameraState; hour: number; depthLines: number; k: number; start: number } {
    const { k, u } = this.where();
    const c = this.chapters[k];
    const hour = Math.max(this.asked.get(c.storm) ?? 0, lerp(c.hours[0], c.hours[1], u));
    this.asked.set(c.storm, hour);
    const cam = c.camera(u);
    if (aspect < 0.9) {
      cam.distance *= Math.min(2.2, 0.8 / aspect);
      // shift the look-at point toward the viewer so the subject rises on screen
      cam.x -= Math.sin(cam.yaw) * 0.22 * cam.distance * Math.sin(cam.pitch);
      cam.y -= Math.cos(cam.yaw) * 0.22 * cam.distance * Math.sin(cam.pitch);
    }
    return { storm: c.storm, camera: cam, hour, depthLines: c.depthLines?.(u) ?? 0, k, start: c.hours[0] };
  }

  /** Refresh the cards' live numbers (each from its own storm's run), and say when the
   * model is behind the scroll. */
  show(nowFor: (storm: string) => StoryNow | undefined, clock: (storm: string, t: number) => string) {
    this.chapters.forEach((c, i) => { const now = nowFor(c.storm); if (now) this.cards[i].innerHTML = c.html(now); });
    const c = this.chapters[this.where().k];
    const now = nowFor(c.storm);
    const behind = now ? (this.asked.get(c.storm) ?? 0) * 3600 - now.t : Infinity;
    const on = behind > 900;
    this.computing.textContent = this.noteText ?? (!now ? 'loading' : on ? `computing: ${clock(c.storm, now.t)}` : '');
    this.computing.classList.toggle('on', on || this.noteText !== null);
  }

  /** A message in place of the progress line (skipping ahead), or null to clear it. */
  note(text: string | null) {
    this.noteText = text;
  }

  /** Whether this message is the one showing (so a timer clears only its own). */
  noted(text: string) {
    return this.noteText === text;
  }

  /** The storms the reader is in or about to reach (to load ahead). */
  upcoming(): string[] {
    const { k } = this.where();
    return [...new Set(this.chapters.slice(k, k + 2).map((c) => c.storm))];
  }
}
