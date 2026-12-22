// The controls and labels over the map. Plain DOM; the map underneath is WebGPU.
export class Hud {
  onPlay = () => {};
  onSpeed = (_s: number) => {};
  onStorm = (_id: string) => {};
  onRestart = (_fromStart: boolean) => {};
  private fromStart = false;
  private els: Record<string, HTMLElement> = {};

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <header class="brand">
        <h1 class="name">highwater</h1>
        <div class="sub">A hurricane's storm surge, computed live on your device</div>
        <nav class="links" aria-label="Pages"><a href="?story">The story</a><a href="?street=shore-acres">Street level</a><a href="?whatif=milton-2024&north=50">What if</a><a href="proof.html">How well it works</a></nav>
      </header>
      <div class="clock"><div class="storm" data-el="storm"></div><div class="when" data-el="when"></div>
        <div class="bar"><div data-el="progress"></div></div><div class="pace" data-el="pace"></div></div>
      <div class="status" data-el="status" role="status">Starting</div>
      <div class="controls" role="group" aria-label="Playback">
        <div class="storms" data-el="storms" role="group" aria-label="Storm"></div>
        <div class="transport">
          <button data-el="play">Pause</button>
          <div class="speeds" data-el="speeds" role="group" aria-label="Speed, storm time per second"></div>
          <button class="restart" data-el="restart">From the start</button>
        </div>
      </div>
      <div class="legend" data-el="legend"><div class="lt">Water on normally dry ground</div>
        <div class="sw"><span><i style="background:#4f9efa"></i>&lt;1 ft</span><span><i style="background:#fadb4c"></i>1–3 ft</span><span><i style="background:#ff8c29"></i>3–6 ft</span><span><i style="background:#ed3833"></i>&gt;6 ft</span></div>
        <div class="lt2">The bay brightens as the sea stands higher, and turns violet when the wind pushes it out. Gauge labels: the model's water level above normal.</div></div>
      <footer class="note">Not a forecast. For hurricane decisions, follow the National Hurricane Center and your county's evacuation orders.<br>
        <span class="lights">City lights: NASA Black Marble 2016. They go dark where the model puts water on the ground, a picture of the flood, not of power outages.</span></footer>`;
    root.querySelectorAll<HTMLElement>('[data-el]').forEach((e) => { this.els[e.dataset.el!] = e; });
    this.els.play.addEventListener('click', () => this.onPlay());
    this.els.restart.addEventListener('click', () => this.onRestart(!this.fromStart));
    const speeds: [string, number][] = [['30 min/s', 1800], ['1 h/s', 3600], ['3 h/s', 10800]];
    for (const [label, s] of speeds) {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = s === 3600 ? 'on' : '';
      b.addEventListener('click', () => {
        this.els.speeds.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        this.onSpeed(s);
      });
      this.els.speeds.appendChild(b);
    }
  }

  ready(storms: { id: string; name: string }[], current: string) {
    this.els.storms.innerHTML = '';
    for (const s of storms) {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.className = s.id === current ? 'on' : '';
      b.addEventListener('click', () => {
        this.els.storms.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        this.onStorm(s.id);
      });
      this.els.storms.appendChild(b);
    }
  }

  /** Mark the speed button that is in use. */
  setSpeed(s: number) {
    this.els.speeds.querySelectorAll('button').forEach((b, k) => b.classList.toggle('on', [1800, 3600, 10800][k] === s));
  }

  /** Whether the run started at the storm's beginning; the button offers the other. */
  setFromStart(on: boolean) {
    this.fromStart = on;
    this.els.restart.textContent = on ? 'To the surge' : 'From the start';
  }

  setPlaying(on: boolean) {
    this.els.play.textContent = on ? 'Pause' : 'Play';
  }

  time(epochSeconds: number, fraction: number, storm: string) {
    this.els.storm.textContent = storm;
    this.els.when.textContent = `${dateText(epochSeconds)} EDT`;
    this.els.progress.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 10}%`;
  }

  status(text: string) {
    this.els.status.textContent = text;
    this.els.status.style.opacity = text ? '1' : '0';
  }

  /** A short line under the clock, e.g. that this device computes slower than the speed chosen. */
  pace(text: string) {
    this.els.pace.textContent = text;
  }

  /** Shows what went wrong; the proof page needs no GPU, so it is always offered. */
  error(text: string) {
    this.els.status.textContent = text;
    const a = document.createElement('a');
    a.href = 'proof.html';
    a.textContent = 'See how well the model works (no GPU needed)';
    a.style.cssText = 'display:block;margin-top:8px;color:inherit;pointer-events:auto';
    this.els.status.appendChild(a);
    this.els.status.classList.add('error');
    this.els.status.style.opacity = '1';
  }
}

// "Tue, Sep 24, 10:12 PM" in Florida's time, built from parts: browsers word the whole
// differently (Safari writes "Tue, Sep 24 at 10:12 PM")
const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
export function dateText(epochSeconds: number, withDate = true): string {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(epochSeconds * 1000)).map((x) => [x.type, x.value]));
  const time = `${p.hour}:${p.minute} ${p.dayPeriod}`;
  return withDate ? `${p.weekday}, ${p.month} ${p.day}, ${time}` : `${p.weekday} ${time}`;
}
