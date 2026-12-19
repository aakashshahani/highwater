/// <reference types="@webgpu/types" />
// highwater: a hurricane's storm surge, computed live on your GPU.
import { Simulation } from '../../engine/src/engine';
import { Nest } from '../../engine/src/nest';
import { StormForcing, type StormAsset } from '../../engine/src/storm';
import { Camera } from './render/camera';
import { multiply, perspective } from './render/math';
import { Renderer } from './render/renderer';
import { WindStreaks } from './render/wind';
import { EyeMarker } from './render/eye';
import { type Checkpoint, type Grid, loadCheckpoint, loadGrid, loadJSON } from './data';
import { Hud } from './ui/hud';
import { type GaugeMark, Overlay, type TrackPoint } from './ui/overlay';
import { toUTM17 } from './geo';
import { chapters, Story, type StoryData } from './story/story';
import { WhatIfPanel, type WhatIfGauge } from './whatif/panel';
import { shiftStorm } from './whatif/shift';
import { Lab } from './ui/lab';
import { clockText, trackAt } from './story/track';

const STORMS: Record<string, { name: string; start: string; end: string }> = {
  'helene-2024': { name: 'Helene', start: '2024-09-25T00:00:00Z', end: '2024-09-27T18:00:00Z' },
  'milton-2024': { name: 'Milton', start: '2024-10-07T12:00:00Z', end: '2024-10-10T18:00:00Z' },
  'ian-2022': { name: 'Ian', start: '2022-09-26T12:00:00Z', end: '2022-09-29T18:00:00Z' },
  'idalia-2023': { name: 'Idalia', start: '2023-08-28T18:00:00Z', end: '2023-08-31T00:00:00Z' },
};
const MANNING = 0.022;
const RAMP_S = 12 * 3600;
// The scene is a styled night at every hour of the storm, so its moon is a fixed one (low in
// the north-northwest, ahead of the usual views; three-quarters lit), not the real moon, which is often up by day.
const MOON = (() => {
  const alt = (24 * Math.PI) / 180, az = (330 * Math.PI) / 180;
  return { direction: [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)] as [number, number, number], illuminated: 0.75 };
})();
// the story's storms and the checkpoint hour each starts from (web/scripts/checkpoint.mjs)
const STORY_FROM: Record<string, number> = { 'helene-2024': 36, 'milton-2024': 56 };
// where each storm opens: a couple of hours before its climax in Tampa Bay (Helene's surge,
// Idalia's surge, Milton's and Ian's blowout), from the model's own saved state there, so the
// first seconds show what the model is for; "From the start" runs the whole storm
const STORM_MOMENT: Record<string, number> = { 'helene-2024': 49, 'milton-2024': 58, 'ian-2022': 53, 'idalia-2023': 38 };
// chapter starts a device that falls behind skips ahead to, from the model's own saved state
// at that hour (same checkpoints), so a slow phone waits within a chapter, not for the story
const STORY_JUMPS: Record<string, number[]> = { 'helene-2024': [40, 47, 49] };
const NEST_LEAD_S = 120;     // = the nesting sample interval of the validated runs (engine/scripts/hindcast.ts CHUNK)

async function gpu(): Promise<{ device: GPUDevice; name: string }> {
  if (!navigator.gpu) throw new Error('This browser has no WebGPU. Chrome, Edge or Safari 26 and later have it.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No GPU adapter available.');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (e) => console.error('WebGPU:', (e as GPUUncapturedErrorEvent).error.message));
  const i = adapter.info;
  // vendor, family and model, each once (Safari reports "apple" for all three)
  const words = [i?.vendor, i?.architecture, i?.description].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
  return { device, name: [...new Set(words)].join(' ') || 'GPU' };
}

class Run {
  shelf!: Simulation;
  bay!: Simulation;
  stormShelf!: StormForcing;
  stormBay!: StormForcing;
  nest!: Nest;
  epoch0 = 0;
  duration = 0;
  t = 0;              // simulated seconds since epoch0
  // A frame runs rounds of: shelf steps, edge sample, bay steps, as many as its GPU-time
  // budget allows (see encode). A round moves both at most one sample interval
  // (NEST_LEAD_S), so the step counts per round come from the grids' time steps.
  stepsShelf = 12;
  stepsBay = 40;
  dtShelf = 0;    // last time step each grid took (a grid held at a limit reports 0)
  dtBay = 0;

  static async start(device: GPUDevice, shelf: Grid, bay: Grid, storm: StormAsset, id: string, from?: Checkpoint) {
    const r = new Run();
    const info = STORMS[id];
    r.epoch0 = Date.parse(info.start) / 1000;
    r.duration = Date.parse(info.end) / 1000 - r.epoch0;
    // the nest samples every NEST_LEAD_S from the start; the bay's last sample must be the end
    if (!(r.duration > 0) || r.duration % NEST_LEAD_S !== 0) throw new Error(`${id}: run length ${r.duration} s is not a whole number of ${NEST_LEAD_S} s`);
    const make = (g: Grid, bc: Record<string, 'eta' | 'wall' | 'radiate'>, nested = false) => Simulation.create(device, {
      nx: g.nx, ny: g.ny, dx: g.dx, dy: g.dx, z: g.z, manning: MANNING,
      coriolis: g.lat.map((la) => 2 * 7.2921e-5 * Math.sin((la * Math.PI) / 180)), bc, nested,
      skip: !new URLSearchParams(location.search).has('noskip'),   // ?noskip: the engine does every held step and dry tile (same results; for checks)
    });
    r.shelf = await make(shelf, { west: 'radiate', east: 'radiate', south: 'radiate', north: 'wall' });
    r.bay = await make(bay, { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, true);
    if (from) {
      // resume where the saved run was; the nest's samples fall on the same marks after it
      if (from.storm !== id || from.t % NEST_LEAD_S !== 0) throw new Error(`checkpoint for ${from.storm} at ${from.t} s cannot start ${id}`);
      for (const [sim, s] of [[r.shelf, from.shelf], [r.bay, from.bay]] as const) {
        sim.setState(s.eta, s.hu, s.hv, from.t, s.tComp);
        sim.setStats(s.stats);
      }
    } else {
      r.shelf.setState(shelf.z.map((z) => Math.max(0, z)));
      r.bay.setState(bay.z.map((z) => Math.max(0, z)));
    }
    r.stormShelf = await StormForcing.attach(device, r.shelf, storm, shelf.lat, shelf.lon, { epoch0: r.epoch0, ramp: RAMP_S });
    r.stormBay = await StormForcing.attach(device, r.bay, storm, bay.lat, bay.lon, { epoch0: r.epoch0, ramp: RAMP_S, openBoundary: false });
    // the shelf may run at most one sample interval past what the bay has caught up to, so
    // samples are as close together as in the validated runs (validate: CHUNK, 120 s)
    r.nest = await Nest.link(device, r.shelf, shelf, r.bay, bay, { maxLead: NEST_LEAD_S });
    r.nest.prime();
    return r;
  }

  /** Advance both grids toward time t inside one command buffer. Neither may get there this
   * frame; the nest keeps the bay on the shelf's real clock whatever happens. */
  /** At most `budget` cell-steps toward time t: whole rounds (shelf, edge sample, bay) when
   * the budget allows, else part of one (the rest follows next frame; the nest waits). How the
   * steps fall into frames does not change them. Returns the cell-steps encoded. */
  encode(enc: GPUCommandEncoder, t: number, budget: number): number {
    // stop only on a sample mark, as the validated runs do (their chunks end there): a stop
    // anywhere else cuts a time step short and the run drifts from them by millimetres
    const tEnd = Math.min(this.duration, Math.ceil(t / NEST_LEAD_S - 1e-9) * NEST_LEAD_S);
    const ns = this.shelf.nx * this.shelf.ny, nb = this.bay.nx * this.bay.ny;
    const round = this.stepsShelf * ns + this.stepsBay * nb;
    let rounds = Math.max(1, Math.min(12, Math.floor(budget / round)));
    let ss = this.stepsShelf, sb = this.stepsBay;
    if (budget < round) {
      rounds = 1;
      ss = Math.max(1, Math.floor((ss * budget) / round));
      sb = Math.max(1, Math.floor((sb * budget) / round));
    }
    for (let c = 0; c < rounds; c++) {
      this.shelf.encodeUntil(enc, tEnd, ss);
      this.nest.encodeSample(enc);
      this.bay.encodeUntil(enc, tEnd, sb);
    }
    this.t = t;
    return rounds * (ss * ns + sb * nb);
  }

  /** Check, without stalling the frame, how far the GPU got, and size the next batches. */
  async adapt() {
    const [a, b] = await Promise.all([this.shelf.readControl(), this.bay.readControl()]);
    this.shelf.check(a);  // throws on any impossible state; the loop stops and says so
    this.bay.check(b);
    // each grid's free time step: dt itself reads 0 while a grid waits at its limit, which the
    // bay does at the end of nearly every frame
    if (a.freeDt > 0) this.dtShelf = a.freeDt;
    if (b.freeDt > 0) this.dtBay = b.freeDt;
    // enough steps for each grid to cover one sample interval per round (a few spare: the
    // time step changes); steps beyond a limit do nothing but still cost a pass
    if (this.dtShelf > 0) this.stepsShelf = Math.min(200, Math.ceil(NEST_LEAD_S / this.dtShelf * 1.1) + 1);
    if (this.dtBay > 0) this.stepsBay = Math.min(400, Math.ceil(NEST_LEAD_S / this.dtBay * 1.1) + 1);
    return { shelf: a, bay: b };
  }

  destroy() {
    for (const x of [this.stormShelf, this.stormBay, this.nest, this.shelf, this.bay]) x.destroy();
  }
}

async function main() {
  const hud = new Hud(document.getElementById('hud')!);
  try {
    const { device, name: gpuName } = await gpu();
    hud.status('Loading the Gulf and Tampa Bay');
    const [shelf, bay] = await Promise.all([loadGrid('shelf'), loadGrid('bay')]);
    const canvas = document.getElementById('view') as HTMLCanvasElement;
    // phones (or ?lite): no anti-aliasing and a lower resolution, as their GPUs also run the model
    const lite = new URLSearchParams(location.search).has('lite')
      || /iPhone|iPad|Android/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
    const renderer = new Renderer(device, canvas, lite ? { sampleCount: 1, maxDpr: 1.5 } : {});
    // the world's centre is the middle of the bay grid, so float32 positions stay precise
    const cx = bay.x0 + (bay.nx * bay.dx) / 2;
    const cy = bay.y0 + (bay.ny * bay.dx) / 2;
    // starting views: the whole eastern Gulf, or Tampa Bay
    const VIEWS: Record<string, { x: number; y: number; distance: number; pitch: number; yaw: number }> = {
      gulf: { x: 40_000, y: -150_000, distance: 1_150_000, pitch: 0.5, yaw: 0 },
      bay: { x: 8_000, y: 4_000, distance: 95_000, pitch: 0.8, yaw: 0.15 },
    };
    const params = new URLSearchParams(location.search);
    // the plain map opens at the storm's moment, over the bay (?from=0 runs from the start)
    const atMoment = !params.has('story') && !params.has('whatif') && !params.has('from');
    // ?cam=x,y,distance,pitch,yaw (metres from the bay's centre, radians) for an exact view
    const cam = (params.get('cam') ?? '').split(',').map(Number);
    // a tall, narrow screen: pull back to keep the width in view, look more from above, and
    // centre on the model's grids (a landscape framing left half a phone screen empty)
    const portrait = (v: typeof VIEWS.gulf) => {
      const a = renderer.aspect;
      if (a >= 0.9) return v;
      const gulf = v === VIEWS.gulf;
      return { ...v, distance: v.distance * Math.min(2.2, 0.8 / a), pitch: v.pitch * (gulf ? 0.45 : 0.8),
        y: gulf ? -20_000 : v.y - 25_000, x: gulf ? -40_000 : v.x };
    };
    const start = cam.length === 5 && cam.every(Number.isFinite)
      ? { x: cam[0], y: cam[1], distance: cam[2], pitch: cam[3], yaw: cam[4] }
      : portrait(VIEWS[params.get('view') ?? (atMoment ? 'bay' : 'gulf')] ?? VIEWS.gulf);
    const camera = new Camera(canvas, start);

    // ?story: the scrolling story (Helene, from the hour-36 checkpoint)
    const storyMode = params.has('story');
    // ?whatif=<storm>&north=<km>: the real storm moved north (or south, negative), run from its start
    const whatIf = params.get('whatif');
    const north = Number(params.get('north') ?? 50);
    if (whatIf && (!STORMS[whatIf] || !Number.isFinite(north) || Math.abs(north) > 300)) throw new Error('what if: unknown storm or shift');
    let id = storyMode ? 'helene-2024' : whatIf ?? params.get('storm') ?? 'helene-2024';
    if (!STORMS[id]) id = 'helene-2024';
    // ?from=<hour>: start from the saved model state at that hour of the storm (story mode)
    const fromHour = storyMode ? STORY_FROM[id] : params.has('from') ? Number(params.get('from')) : atMoment ? STORM_MOMENT[id] : NaN;
    // saved states, each loaded once however many ask for it
    const saved = new Map<string, Promise<Checkpoint>>();
    const loadSaved = (sid: string, hour: number) => {
      const key = `${sid}@${hour}`;
      let p = saved.get(key);
      if (!p) { p = loadCheckpoint(sid, hour, shelf, bay); saved.set(key, p); p.catch(() => saved.delete(key)); }
      return p;
    };
    const checkpoint = Number.isFinite(fromHour) && fromHour > 0 ? await loadSaved(id, fromHour) : undefined;
    const real = await loadJSON<StormAsset>(`storms/${id}.json`);
    // what-if: the real track's validated highest water in every bay cell, to draw the moved storm's against
    let realMax: Float32Array | undefined;
    if (whatIf) {
      const r = await fetch(`${import.meta.env.BASE_URL}data/story/${id}_bay_etamax.bin`);
      if (!r.ok) throw new Error(`what if: no highest-water field for ${id} (${r.status})`);
      realMax = new Float32Array(await r.arrayBuffer());
      if (realMax.length !== bay.nx * bay.ny) throw new Error(`what if: highest-water field has ${realMax.length} cells, the bay grid ${bay.nx * bay.ny}`);
    }
    let run = await Run.start(device, shelf, bay, whatIf ? shiftStorm(real, north, 0) : real, id, checkpoint);
    let wind: WindStreaks | null = null;
    let eye: EyeMarker | null = null;
    const particles = /iPhone|iPad|Android/.test(navigator.userAgent) ? 16_384 : 65_536;
    const attach = () => {
      renderer.clearGrids();
      wind = new WindStreaks(device, renderer.format, {
        F: run.shelf.buffers.F, nx: shelf.nx, ny: shelf.ny, dx: shelf.dx, originX: shelf.x0 - cx, originY: shelf.y0 - cy,
      }, particles, renderer.sampleCount);
      eye = new EyeMarker(device, renderer.format, run.stormShelf.stateBuffer, [cx, cy], renderer.sampleCount);
      renderer.extras = [(pass) => wind?.draw(pass), (pass) => eye?.draw(pass)];
      // the bay mesh spans its outer cell centres, half a cell inside its edge. The outer grid draws
      // up to 0.7 of a cell inside, past that line, so the two overlap slightly: opaque ground just
      // depth-tests, and the bay's rim water is opaque and drawn last. (Meeting edge to edge
      // left hairline gaps where the dark background showed through.)
      const inset = bay.dx * 0.7;
      const hole: [number, number, number, number] = [bay.x0 - cx + inset, bay.y0 - cy + inset,
        bay.x0 + bay.nx * bay.dx - cx - inset, bay.y0 + bay.ny * bay.dx - cy - inset];
      for (const [g, sim, h] of [[shelf, run.shelf, hole], [bay, run.bay, undefined]] as const) {
        const b = sim.buffers;
        const parent = g === bay ? { U0: run.shelf.buffers.U0, S: run.shelf.buffers.S, originX: shelf.x0 - cx, originY: shelf.y0 - cy,
          dx: shelf.dx, nx: shelf.nx, ny: shelf.ny } : undefined;
        renderer.addGrid({ nx: g.nx, ny: g.ny, dx: g.dx, originX: g.x0 - cx, originY: g.y0 - cy, S: b.S, U0: b.U0, STATS: b.STATS,
          F: b.F, hole: h, light: g.light, parent, reference: g === bay ? realMax : undefined });
      }
    };
    attach();
    let stopAt = Infinity; // dev scripts: hold playback at this time (s); declared before the hook that sets it
    // dev builds only: the live run, for inspection scripts (scripts/*.mjs)
    if (import.meta.env.DEV) {
      Object.assign(window, { __hw: { get run() { return run; }, shelf, bay, pause: () => { playing = false; }, stopAt: (t: number) => { stopAt = t; } } });
    }
    const overlay = new Overlay(document.getElementById('overlay') as HTMLCanvasElement);
    let track: TrackPoint[] = [];
    let gauges: GaugeMark[] = [];
    const describe = async (storm: StormAsset) => {
      track = storm.t.map((t, k) => {
        const [x, y] = toUTM17(storm.lat[k], storm.lon[k]);
        return { t: t - run.epoch0, x: x - cx, y: y - cy };
      });
      const g = await loadJSON<{ stations: { id: string; name: string; lat: number; lon: number }[] }>(`gauges/${id}.json`);
      gauges = g.stations.filter((s) => s.id >= '8724580').map((s) => {
        const [x, y] = toUTM17(s.lat, s.lon);
        return { id: s.id, name: s.name, x: x - cx, y: y - cy };
      });
      // the Tampa Bay gauges' probe cells on the bay grid (the cells the validation scores),
      // read live for their labels
      const sg = await loadJSON<{ gauges: { id: string; grid: string; cell: number; unresolved: string | null }[] }>(`story/${id}.json`);
      probes = sg.gauges.filter((p) => p.grid === 'bay' && gauges.some((m) => m.id === p.id));
      for (const p of probes) if (p.unresolved) gauges.find((m) => m.id === p.id)!.note = 'not resolved by the grid';
      levelHistory = [];
    };
    let probes: { id: string; cell: number; unresolved: string | null }[] = [];
    let levelHistory: { t: number; v: number[] }[] = [];
    let levelReading = false;
    let levelsAt = 0;
    let storm = whatIf ? shiftStorm(real, north, 0) : real;
    await describe(storm);
    hud.ready(Object.entries(STORMS).map(([k, v]) => ({ id: k, name: v.name })), id);

    let playing = true;
    // opening at the moment: half an hour a second, so the surge takes a few seconds to come in
    let speed = Number(params.get('speed') ?? (checkpoint && !storyMode ? 1800 : 3600));  // simulated seconds per real second
    hud.setSpeed(speed);
    hud.setFromStart(!checkpoint);
    let target = checkpoint?.t ?? 0;
    let simT = target;     // where the GPU actually is (read back every few frames)
    let last = performance.now();
    let frame = 0;
    let adapting = false;
    // The model's work per frame is held to a GPU-time budget, so the page stays smooth on any
    // device: at most two chunks in flight (one running, one queued, so the GPU never idles),
    // each timed from when the one before it finished, sizing the next (in cell-steps).
    // ?budget=<cell-steps> pins it (to try a slow device on a fast one).
    const pinned = Number(params.get('budget'));
    // the model's share of a frame: 12 ms, or 60% of the frame when frames are longer (a 30 fps
    // device, e.g. an iPhone in Low Power Mode, would otherwise get half the model per second),
    // at most 30 ms; drawing always keeps the other 40%, so a busy GPU settles rather than spirals
    let frameEma = 16.7;
    const modelMs = () => Math.min(30, Math.max(12, 0.6 * frameEma));
    let budget = pinned > 0 ? pinned : 1.0e6;
    let inFlight = 0;
    let lastDone = 0;
    hud.onPlay = () => { playing = !playing; hud.setPlaying(playing); };
    hud.onSpeed = (s) => { speed = s; };
    // a storm at its moment (from its saved state, over the bay) or from its start (the Gulf)
    const begin = async (next: string, fromStart: boolean) => {
      playing = false;
      hud.status(`Loading ${STORMS[next].name}`);
      const old = run;
      id = next;
      storm = await loadJSON<StormAsset>(`storms/${id}.json`);
      const cp = fromStart ? undefined : await loadSaved(id, STORM_MOMENT[id]);
      run = await Run.start(device, shelf, bay, storm, id, cp);
      attach();
      await describe(storm);
      target = cp?.t ?? 0;
      simT = target;
      speed = fromStart ? 10800 : 1800;
      hud.setSpeed(speed);
      hud.setFromStart(fromStart);
      camera.flyTo(portrait(fromStart ? VIEWS.gulf : VIEWS.bay));
      playing = true;
      hud.setPlaying(true);
      hud.status('');
      history.replaceState(null, '', `?storm=${id}${fromStart ? '&from=0' : ''}`);
      await device.queue.onSubmittedWorkDone();
      old.destroy();
    };
    hud.onStorm = (next) => { if (next !== id) begin(next, false).catch((e) => hud.error(`Could not load ${STORMS[next].name}: ${e}`)); };
    hud.onRestart = (fromStart) => { begin(id, fromStart).catch((e) => hud.error(`Could not restart: ${e}`)); };
    hud.setPlaying(true);
    hud.status('');

    // Story mode keeps one run per storm it shows, each resumed from its checkpoint and each
    // with its own clock; the one in view is `run`. Reads are tagged with the run they came
    // from, so a late answer from the other storm cannot land here.
    let story: Story | null = null;
    const storyData = new Map<string, StoryData>();
    const models = new Map<string, Map<string, number>>();
    const live = new Map<string, { run: Run; storm: StormAsset; target: number; simT: number }>();
    const loading = new Map<string, Promise<void>>();   // one load per storm, shared by all who ask
    let switching = false;
    let jumping = false;
    let chapter = { k: -1, since: 0 };
    let reading = false;
    let lastShow = 0;
    let depthLines = 0;
    const prepare = (sid: string): Promise<void> => {
      if (live.has(sid)) return Promise.resolve();
      let p = loading.get(sid);
      if (!p) {
        p = (async () => {
          const st = await loadJSON<StormAsset>(`storms/${sid}.json`);
          const cp = await loadSaved(sid, STORY_FROM[sid]);
          live.set(sid, { run: await Run.start(device, shelf, bay, st, sid, cp), storm: st, target: cp.t, simT: cp.t });
        })().finally(() => loading.delete(sid));
        loading.set(sid, p);
      }
      return p;
    };
    const switchTo = async (sid: string) => {
      switching = true;
      try {
        await prepare(sid);
        const here = live.get(id)!;
        here.target = target;
        here.simT = simT;
        const next = live.get(sid)!;
        run = next.run; storm = next.storm; id = sid; target = next.target; simT = next.simT;
        attach();
        await describe(storm);
      } finally { switching = false; }
    };
    if (storyMode) {
      document.body.classList.add('story-mode');
      live.set(id, { run, storm, target, simT });
      for (const sid of Object.keys(STORY_FROM)) {
        storyData.set(sid, await loadJSON<StoryData>(`story/${sid}.json`));
        models.set(sid, new Map());
      }
      const at = (la: number, lo: number): [number, number] => { const [x, y] = toUTM17(la, lo); return [x - cx, y - cy]; };
      story = new Story(document.getElementById('story')!, chapters(storyData.get('helene-2024')!, storyData.get('milton-2024')!, at), `
        <h2>That was Helene and Milton, computed on your device</h2>
        <p>Every frame came from the model running here: the same code and settings that were checked
          against tide gauges in four hurricanes.</p>
        <p><a class="button" href="?storm=helene-2024">Explore the storms</a> &nbsp; <a href="?whatif=milton-2024&north=50">Move Milton</a>
          &nbsp; <a href="proof.html">How well it works</a></p>`);
      speed = 21600;   // in the story the scroll sets the pace; the model runs as fast as it can
    }
    // the reader is in a chapter the model is over an hour short of: start the run again from the
    // saved state at the chapter's start (the same model, saved by web/scripts/checkpoint.mjs)
    const jumpTo = async (hour: number) => {
      jumping = true;
      const sid = id;
      const when = clockText(run.epoch0 + hour * 3600);
      story!.note(`skipping ahead to ${when} (the model's saved state)`);
      let done = false;
      try {
        const st = storm;
        const cp = await loadSaved(sid, hour);
        const next = await Run.start(device, shelf, bay, st, sid, cp);
        if (id !== sid || simT >= cp.t) { next.destroy(); return; }   // moved on, or caught up, meanwhile
        const old = run;
        run = next; target = cp.t; simT = cp.t;
        live.set(sid, { run: next, storm: st, target, simT });
        attach();
        done = true;
        await device.queue.onSubmittedWorkDone();
        old.destroy();
      } finally {
        jumping = false;
        // a jump that came from a prefetched state can finish between two refreshes of the
        // line: say it happened for a few seconds, so it is never silent
        const text = done ? `skipped ahead to ${when} (the model's saved state)` : null;
        story?.note(text);
        if (text) setTimeout(() => story?.noted(text) && story.note(null), 4000);
      }
    };
    const nowFor = (sid: string) => {
      const L = sid === id ? { run, storm, simT } : live.get(sid);
      if (!L) return undefined;
      return { t: L.simT, model: models.get(sid) ?? new Map<string, number>(), track: trackAt(L.storm, L.run.epoch0 + L.simT) };
    };

    let panel: WhatIfPanel | null = null;
    let whatIfDone = false;
    let whatIfReading = false;
    let whatIfShown = 0;
    if (whatIf) {
      document.body.classList.add('whatif-mode');
      const data = await loadJSON<{ gauges: WhatIfGauge[] }>(`story/${id}.json`);
      const gs = data.gauges.filter((g) => g.grid === 'bay');
      panel = new WhatIfPanel(document.getElementById('story')!, id, STORMS[id].name, north, gs);
      // as fast as the device allows, but at most 300 simulated seconds a frame: the gauges are
      // read every frame or two, so every few simulated minutes (the validated series: every 10)
      speed = 36000;
      // a tall, narrow screen pulls back to keep the bay's width in view, the bay in the upper half
      camera.flyTo(portrait(VIEWS.bay));
    }

    const lab = new Lab(gpuName, params.has('lab'));
    const loop = (now: number) => {
      const dtReal = Math.min((now - last) / 1000, 0.1);
      lab.frame((now - last) / 1000);
      if (now - last < 200) frameEma += (now - last - frameEma) * 0.05;   // not across a hidden tab
      last = now;
      if (panel) {
        const gs = panel.gauges;
        if (!whatIfReading && !whatIfDone) {
          whatIfReading = true;
          const r = run;
          const cells = gs.map((g) => g.cell);
          Promise.all([r.bay.readCells(cells), r.bay.readCells(cells, 'max')]).then(([v, hi]) => { if (r === run) panel!.record(v, hi); })
            .catch((e) => console.error(e)).finally(() => { whatIfReading = false; });
        }
        if (!whatIfDone && simT >= run.duration - 1) whatIfDone = true;
        if (now - whatIfShown > 300) { whatIfShown = now; panel.show(whatIfDone, simT / run.duration); }
      }
      if (story) {
        const f = story.frame(renderer.aspect);
        depthLines = f.depthLines;
        camera.flyTo(f.camera);
        if (f.storm !== id) { if (!switching && !jumping) switchTo(f.storm).catch((e) => hud.error(`Could not load the next storm: ${e}`)); }
        else target = Math.min(run.duration, Math.max(target, f.hour * 3600));
        if (f.k !== chapter.k) chapter = { k: f.k, since: now };
        const jumps = f.storm === id ? STORY_JUMPS[id] ?? [] : [];
        // a reader who stays (not one scrolling past) in a chapter the model is over an hour short of
        if (jumps.includes(f.start) && !jumping && !switching && now - chapter.since > 1500 && simT < (f.start - 1) * 3600) {
          jumpTo(f.start).catch((e) => hud.error(`Could not skip ahead: ${e}`));
        }
        // on a slow device, fetch the next chapter's saved state ahead of need
        const ahead = jumps.find((h) => h > f.start);
        if (ahead !== undefined && lab.rate > 0 && lab.rate < 900) loadSaved(id, ahead).catch((e) => console.error(e));
        if (now - lastShow > 250) {
          lastShow = now;
          for (const sid of story.upcoming()) prepare(sid).catch((e) => console.error(e));
          const probes = storyData.get(id)?.gauges.filter((g) => g.grid === 'bay') ?? [];
          if (!reading && probes.length) {
            reading = true;
            const sid = id;
            run.bay.readCells(probes.map((g) => g.cell))
              .then((v) => probes.forEach((g, i) => models.get(sid)!.set(g.id, v[i])))
              .catch((e) => console.error(e))
              .finally(() => { reading = false; });
          }
          story.show(nowFor, (sid, t) => clockText((live.get(sid)?.run ?? run).epoch0 + t));
        }
      } else if (playing) target = Math.min(run.duration, stopAt, target + Math.min(speed * dtReal, whatIf ? 300 : Infinity));
      // the gauges' live water levels on the map, their highest so far, and which way they move
      if (!story && !panel && probes.length && !levelReading && now - levelsAt > 300) {
        levelReading = true;
        levelsAt = now;
        const r = run, t = simT, ps = probes, cells = ps.map((p) => p.cell);
        Promise.all([r.bay.readCells(cells), r.bay.readCells(cells, 'max')]).then(([v, hi]) => {
          if (r !== run || ps !== probes) return;
          levelHistory.push({ t, v: Array.from(v) });
          while (levelHistory.length > 2 && levelHistory[1].t <= t - 900) levelHistory.shift();
          const then = levelHistory[0];
          ps.forEach((p, i) => {
            const g = gauges.find((m) => m.id === p.id);
            if (!g) return;
            g.level = v[i];
            g.peak = hi[i] > -1e29 ? hi[i] : undefined;
            const d = then && t - then.t >= 600 ? v[i] - then.v[i] : 0;
            g.trend = d > 0.03 ? 1 : d < -0.03 ? -1 : 0;
          });
        }).catch((e) => console.error(e)).finally(() => { levelReading = false; });
      }
      // never ask for more than the GPU can deliver: keep within half a second of play
      target = Math.min(target, simT + speed * 0.5);
      const enc = device.createCommandEncoder();
      let encoded = 0;
      if (inFlight < 2 && simT < target - 1e-3) encoded = run.encode(enc, target, budget);
      const view = camera.update(dtReal);
      const proj = perspective(0.75, renderer.aspect, view.distance * 0.02, view.distance * 30);
      const viewProj = multiply(proj, view.matrix);
      overlay.draw(viewProj, track, target, gauges, view.distance, false);
      eye?.update(viewProj, canvas.clientWidth * Math.min(window.devicePixelRatio || 1, renderer.maxDpr), canvas.clientHeight * Math.min(window.devicePixelRatio || 1, renderer.maxDpr));
      wind?.update(enc, viewProj, view.distance / 5000, view.distance * 0.0005);
      renderer.render({
        viewProj, verticalScale: view.verticalScale,
        surgeReference: 0, exposure: 1, time: target, showMax: whatIfDone, showDiff: panel?.view === 'diff', eye: view.eye, depthLines,
        moon: MOON,
        // zoomed in on the bay, the coarse Gulf grid around it dims to context
        contextDim: 0.45 * Math.min(1, Math.max(0, (400_000 - view.distance) / 250_000)),
      }, enc);
      device.queue.submit([enc.finish()]);
      if (encoded > 0) {
        inFlight++;
        const t0 = performance.now(), r = run;
        device.queue.onSubmittedWorkDone().then(() => {
          const now = performance.now();
          const ms = Math.max(now - Math.max(t0, lastDone), 0.5);   // this chunk's own time
          lastDone = now;
          // move a fifth of the way toward what fits the target at the rate just measured
          if (!(pinned > 0) && r === run) budget = Math.min(2e8, Math.max(2e5, 0.8 * budget + 0.2 * (encoded / ms) * modelMs()));
        }).finally(() => { inFlight--; });
      }
      if (++frame % 8 === 0 && !adapting) {
        adapting = true;
        const r = run;
        r.adapt().then((c) => {
          if (r !== run) return;   // the story switched storms while this was in flight
          simT = Math.min(c.bay.t, c.shelf.t);
          lab.sample(simT, r.dtShelf, r.dtBay, c.bay.steps);
          // say so when this device computes slower than the speed chosen (not in the story or
          // what-if, which show their own progress)
          const slow = !story && !panel && playing && target - simT > speed * 0.4 && lab.rate > 0 && lab.rate < speed * 0.7;
          hud.pace(slow ? `computing at ${(lab.rate / 3600).toFixed(2)} h/s on this device` : '');
          hud.time(run.epoch0 + simT, run.duration > 0 ? simT / run.duration : 0, STORMS[id].name);
        }).catch((e) => {
          if (r !== run) return;   // a run replaced (story) while its read was in flight
          playing = false;
          hud.error(`The simulation stopped: ${e instanceof Error ? e.message : e}`);
          console.error(e);
        }).finally(() => { adapting = false; });
      }
      (window as unknown as { simHours: number }).simHours = simT / 3600;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } catch (e) {
    hud.error(e instanceof Error ? e.message : String(e));
    throw e;
  }
}

main();
