/// <reference types="@webgpu/types" />
// ?street=<place>: stand in a street while the storm's water comes in. The Gulf and bay grids
// run as on the map, and a 5 m street grid nested in the bay computes the water down every
// street and around every house, live on this device. The street grid starts at a set hour
// from the bay's state (engine/src/street.ts), as the validated street runs do; the page
// normally resumes from a saved state of all three grids a little before the water arrives.
import { type StormAsset } from '../../../engine/src/storm';
import { type Grid, loadCheckpoint, loadGrid, loadJSON } from '../data';
import { multiply, perspective } from '../render/math';
import { gpu, Run, STORMS } from '../run';
import { dateText } from '../ui/hud';
import { StreetCamera } from './camera';
import { StreetScene, type StreetFeatures } from './scene';

interface Spot { name: string; x: number; y: number; yaw: number }
interface Place { title: string; storm: string; from: number; saved: number; lat: number; lon: number; spots: Spot[] }

// Standpoints: road points still dry when the page opens (hour 49) where the validated street
// run floods them within the half hour after, 0.93-1.31 m deep at the peak
// (validate/out/street_helene-2024_shore-acres.json, first wet times and highest water), on four
// different streets; each looks along its street.
const PLACES: Record<string, Place> = {
  'shore-acres': {
    title: 'Shore Acres, St. Petersburg', storm: 'helene-2024', from: 44, saved: 49, lat: 27.811, lon: -82.6045,
    spots: [
      { name: 'Huntington Street NE', x: 961, y: 1363, yaw: 0.32 },
      { name: 'Venetian Place NE', x: 1438, y: 1254, yaw: -1.01 },
      { name: 'Venetian Boulevard NE', x: 727, y: 1841, yaw: 1.46 },
      { name: 'Shore Acres Boulevard NE', x: 568, y: 1039, yaw: 3.07 },
    ],
  },
};

const FT = 0.3048;

/** The sun's height above the horizon (degrees) at a place and moment (NOAA's simplified
 * solar position, good to a fraction of a degree). */
export function sunElevation(epochSeconds: number, lat: number, lon: number): number {
  const rad = Math.PI / 180;
  const n = epochSeconds / 86400 + 2440587.5 - 2451545.0;   // days since J2000.0
  const L = (280.460 + 0.9856474 * n) % 360;
  const g = (357.528 + 0.9856003 * n) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 4e-7 * n) * rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const ha = (gmst * 15 + lon) * rad - ra;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
}
const feet = (m: number) => {
  const inches = Math.round(m / FT * 12);
  return inches < 12 ? `${inches} in` : `${Math.floor(inches / 12)} ft ${inches % 12} in`;
};

export async function streetMain(placeId: string) {
  const root = document.getElementById('hud')!;
  document.body.classList.add('street-mode');
  const place = PLACES[placeId];
  root.innerHTML = `<div class="street-hud">
    <header class="brand"><div class="name">highwater</div><div class="sub" data-el="title"></div>
      <nav class="links"><a href="./">The map</a><a href="?story">The story</a><a href="proof.html">How well it works</a></nav></header>
    <div class="clock"><div class="storm" data-el="storm"></div><div class="when" data-el="when"></div><div class="pace" data-el="pace"></div></div>
    <div class="readout" data-el="readout"><div class="where" data-el="where"></div><div class="depth" data-el="depth">loading</div><div class="sub2" data-el="detail"></div></div>
    <nav class="controls street"><div class="spots" data-el="spots"></div>
      <div class="transport"><button data-el="play">Pause</button><div class="speeds" data-el="speeds"></div></div></nav>
    <footer class="note">Water computed on this device: the Gulf, Tampa Bay and this street grid (<span data-el="cells"></span> cells), nested. Ground: NOAA lidar.
      Buildings: © OpenStreetMap contributors. The model leaves out the tide and the sea's height before the storm, together
      about 0.4 m more at Helene's peak here. Not a forecast.</footer>
    <div class="status" data-el="status">Starting</div></div>`;
  const el = (k: string) => root.querySelector<HTMLElement>(`[data-el="${k}"]`)!;
  const status = (t: string) => { el('status').textContent = t; el('status').style.opacity = t ? '1' : '0'; };
  try {
    if (!place) throw new Error(`no street called ${placeId}`);
    el('title').textContent = place.title;
    el('storm').textContent = STORMS[place.storm].name;
    const params = new URLSearchParams(location.search);
    const lite = params.has('lite') || (!params.has('fine') && /iPhone|iPad|Android/.test(navigator.userAgent));
    // phones run the 10 m street grid (an eighth of the work), computers the 5 m one
    const gridId = `${placeId}${lite ? '-10m' : ''}`;
    el('cells').textContent = lite ? '10 m' : '5 m';
    const { device } = await gpu(status);
    status('Loading the Gulf, Tampa Bay and the street');
    const [shelf, bay, street, features, storm] = await Promise.all([
      loadGrid('shelf'), loadGrid('bay'), loadGrid(`street_${gridId}`),
      loadJSON<StreetFeatures>(`street/${placeId}_buildings.json`), loadJSON<StormAsset>(`storms/${place.storm}.json`),
    ]);
    if (!street.ground) throw new Error('the street grid has no ground layer');
    // ?start: from the bay's saved state where the street grid starts (to make the saved state
    // this page normally resumes from, and to check it); otherwise from that saved state
    const fromStart = params.has('start');
    const cp = fromStart
      ? await loadCheckpoint(place.storm, place.from, shelf, bay)
      : await loadCheckpoint(place.storm, place.saved, shelf, bay, { place: gridId, grid: street });
    const run = await Run.start(device, shelf, bay, storm, place.storm, cp, { street: { grid: street, from: place.from * 3600 } });
    if (import.meta.env.DEV) Object.assign(window, { __hw: { run, shelf, bay, street } });

    const canvas = document.getElementById('view') as HTMLCanvasElement;
    let spot = place.spots[0];
    const view = (s: Spot) => ({ x: s.x, y: s.y, z: 0, distance: 11, yaw: s.yaw, pitch: 0.2 });
    const camera = new StreetCamera(canvas, { ...view(spot), z: street.ground[Math.floor(spot.y / street.dx) * street.nx + Math.floor(spot.x / street.dx)] + 1.2 });
    let scene: StreetScene | null = null;
    const setSpot = (s: Spot) => {
      spot = s;
      const g = scene ? scene.groundAt(s.x, s.y) : 0;
      camera.flyTo({ ...view(s), z: g + 1.0 });
      el('where').textContent = s.name;
      el('spots').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.textContent === s.name));
    };
    for (const s of place.spots) {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.addEventListener('click', () => setSpot(s));
      el('spots').appendChild(b);
    }
    let playing = true;
    let speed = Number(params.get('speed') ?? 600);
    el('play').addEventListener('click', () => { playing = !playing; el('play').textContent = playing ? 'Pause' : 'Play'; });
    for (const [label, s] of [['5 min/s', 300], ['10 min/s', 600], ['30 min/s', 1800]] as [string, number][]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = s === speed ? 'on' : '';
      b.addEventListener('click', () => { speed = s; el('speeds').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
      el('speeds').appendChild(b);
    }

    let target = cp.t, simT = cp.t, last = performance.now(), frame = 0;
    let adapting = false, starting = false, inFlight = 0, lastDone = 0, budget = 1e6;
    let readAt = 0, reading = false;
    const history: { t: number; d: number }[] = [];
    let mirror = 0;   // the water's surface at the standpoint (the plane the street is reflected in)
    let stopAt = Infinity;
    if (import.meta.env.DEV) Object.assign(window, { __hw: { run, shelf, bay, street, stopAt: (t: number) => { stopAt = t; } } });
    status('');
    setSpot(spot);

    const loop = (now: number) => {
      const dtReal = Math.min((now - last) / 1000, 0.1);
      last = now;
      const dpr = Math.min(window.devicePixelRatio || 1, lite ? 1.5 : 2);
      const w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      if (playing) target = Math.min(run.duration, stopAt, target + speed * dtReal);
      target = Math.min(target, simT + speed * 0.5);
      // the street grid starts once both grids stand at its start
      if (run.streetDue && simT >= run.streetPlan!.from && !starting) {
        starting = true;
        status('Starting the street grid from the bay');
        run.startStreet().then(() => status('')).catch((e) => status(`Could not start the street: ${e}`)).finally(() => { starting = false; });
      }
      if (run.street && !scene && !starting) {
        StreetScene.create(device, canvas, { nx: street.nx, ny: street.ny, dx: street.dx, ground: street.ground!, S: run.street.sim.buffers.S, U0: run.street.sim.buffers.U0 },
          features, lite ? 1 : 4).then((s) => { scene = s; setSpot(spot); }).catch((e) => status(`Could not draw the street: ${e}`));
        starting = true;   // until the scene exists (cleared below)
      }
      if (scene && starting && !run.streetDue) starting = false;
      const enc = device.createCommandEncoder();
      let encoded = 0;
      if (inFlight < 2 && simT < target - 1e-3 && !run.streetDue) encoded = run.encode(enc, target, budget);
      const cam = camera.update(dtReal);
      if (scene) {
        const proj = perspective(0.9, scene.aspect, 0.3, 4000);
        scene.render(enc, { viewProj: multiply(proj, cam.matrix), eye: cam.eye, time: now / 1000, exposure: 1.7, rain: 0.8, stand: [spot.x, spot.y], mirror,
          // daylight from the sun's height then (twilight from 6 degrees below the horizon to 6 above)
          day: Math.min(1, Math.max(0, (sunElevation(run.epoch0 + simT, place.lat, place.lon) + 6) / 12)) });
      }
      device.queue.submit([enc.finish()]);
      if (encoded > 0) {
        inFlight++;
        const t0 = performance.now();
        device.queue.onSubmittedWorkDone().then(() => {
          const n = performance.now();
          const ms = Math.max(n - Math.max(t0, lastDone), 0.5);
          lastDone = n;
          budget = Math.min(2e8, Math.max(2e5, 0.8 * budget + 0.2 * (encoded / ms) * 14));
        }).finally(() => { inFlight--; });
      }
      if (++frame % 8 === 0 && !adapting) {
        adapting = true;
        run.adapt().then((c) => {
          simT = Math.min(c.shelf.t, c.bay.t, c.street?.t ?? Infinity);
          el('when').textContent = `${dateText(run.epoch0 + simT)} EDT`;
          el('pace').textContent = target - simT > speed * 0.4 ? 'computing the street' : '';
        }).catch((e) => { playing = false; status(`The simulation stopped: ${e instanceof Error ? e.message : e}`); })
          .finally(() => { adapting = false; });
      }
      // the water at the standpoint, from the street grid's own cell there
      if (run.street && !reading && now - readAt > 300) {
        reading = true;
        readAt = now;
        const k = Math.floor(spot.y / street.dx) * street.nx + Math.floor(spot.x / street.dx);
        const t = simT;
        run.street.sim.readCells([k]).then(([eta]) => {
          const d = eta - street.ground![k];
          mirror = eta;
          history.push({ t, d });
          while (history.length > 2 && history[1].t <= t - 900) history.shift();
          const rise = history.length > 1 && t - history[0].t >= 600 ? d - history[0].d : 0;
          if (d < 0.02) {
            el('depth').textContent = 'dry';
            el('detail').textContent = `ground ${street.ground![k].toFixed(2)} m above sea level`;
          } else {
            el('depth').textContent = `${d.toFixed(2)} m · ${feet(d)}`;
            el('detail').textContent = `of water in the street${rise > 0.03 ? ', rising' : rise < -0.03 ? ', falling' : ''}`;
          }
        }).catch(() => {}).finally(() => { reading = false; });
      }
      (window as unknown as { simHours: number }).simHours = simT / 3600;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } catch (e) {
    status(e instanceof Error ? e.message : String(e));
    throw e;
  }
}
