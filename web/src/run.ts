/// <reference types="@webgpu/types" />
// The model as the site runs it: the Gulf and bay grids (and a street grid where one is
// shown), nested, forced by the storm, stepped within a per-frame GPU budget. Same engine,
// settings and sampling marks as the validated runs (engine/scripts/hindcast.ts).
import { Simulation } from '../../engine/src/engine';
import { Nest } from '../../engine/src/nest';
import { StormForcing, type StormAsset } from '../../engine/src/storm';
import { startFromParent } from '../../engine/src/street';
import { type Checkpoint, type Grid } from './data';

export const STORMS: Record<string, { name: string; start: string; end: string }> = {
  'helene-2024': { name: 'Helene', start: '2024-09-25T00:00:00Z', end: '2024-09-27T18:00:00Z' },
  'milton-2024': { name: 'Milton', start: '2024-10-07T12:00:00Z', end: '2024-10-10T18:00:00Z' },
  'ian-2022': { name: 'Ian', start: '2022-09-26T12:00:00Z', end: '2022-09-29T18:00:00Z' },
  'idalia-2023': { name: 'Idalia', start: '2023-08-28T18:00:00Z', end: '2023-08-31T00:00:00Z' },
};
export const MANNING = 0.022;
export const RAMP_S = 12 * 3600;
export const NEST_LEAD_S = 120;     // = the nesting sample interval of the validated runs (engine/scripts/hindcast.ts CHUNK)

/** onLost: told when the browser takes the GPU away (a driver reset, sleep, too much memory),
 *  after which nothing on the page can compute or draw. */
export async function gpu(onLost: (message: string) => void): Promise<{ device: GPUDevice; name: string }> {
  if (!navigator.gpu) throw new Error('This browser has no WebGPU. Chrome, Edge or Safari 26 and later have it.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No GPU adapter available.');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (e) => console.error('WebGPU:', (e as GPUUncapturedErrorEvent).error.message));
  device.lost.then((info) => {
    if (info.reason === 'destroyed') return;   // our own doing
    console.error('WebGPU device lost:', info.message);
    onLost('The browser reset the GPU, so the model has stopped. Reload the page to start again.');
  });
  const i = adapter.info;
  // vendor, family and model, each once (Safari reports "apple" for all three)
  const words = [i?.vendor, i?.architecture, i?.description].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
  return { device, name: [...new Set(words)].join(' ') || 'GPU' };
}

export class Run {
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
  // a street grid nested in the bay (data/street.py): started at `from` s from the bay's state
  // then, exactly as the validated street runs are (engine/scripts/hindcast.ts STREET)
  street?: { sim: Simulation; storm: StormForcing; nest: Nest; grid: Grid };
  streetPlan?: { grid: Grid; from: number };
  stepsStreet = 60;
  dtStreet = 0;
  private device!: GPUDevice;
  private asset!: StormAsset;
  private grids!: { shelf: Grid; bay: Grid };
  private make!: (g: Grid, bc: Record<string, 'eta' | 'wall' | 'radiate'>, nested?: boolean) => Promise<Simulation>;

  static async start(device: GPUDevice, shelf: Grid, bay: Grid, storm: StormAsset, id: string, from?: Checkpoint,
    opts: { street?: { grid: Grid; from: number } } = {}) {
    const r = new Run();
    r.device = device;
    r.asset = storm;
    r.grids = { shelf, bay };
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
    r.make = make;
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
    if (opts.street) {
      if (opts.street.from % NEST_LEAD_S !== 0) throw new Error(`a street grid must start on a sample mark (${NEST_LEAD_S} s)`);
      r.streetPlan = opts.street;
      const saved = from?.street;
      if (saved) {
        if (from!.t < opts.street.from) throw new Error('a saved street state from before the street starts');
        await r.attachStreet(saved.eta, from!.t, saved);
      } else if (from && from.t > opts.street.from) {
        throw new Error(`the run resumes at ${from.t} s, after the street grid's start (${opts.street.from} s), with no street state saved`);
      }
    }
    return r;
  }

  /** Whether the street grid is due: both grids stand at its start and it does not exist yet. */
  get streetDue(): boolean {
    return !!this.streetPlan && !this.street;
  }

  /** Start the street grid from the bay's state now (both grids must be held at its start). */
  async startStreet() {
    const plan = this.streetPlan!;
    const [a, b] = await Promise.all([this.shelf.readControl(), this.bay.readControl()]);
    if (a.t !== plan.from || b.t !== plan.from) throw new Error(`the grids are at ${a.t} and ${b.t} s, not the street's start ${plan.from} s`);
    const bs = await this.bay.readState();
    const g = this.grids.bay;
    const eta0 = startFromParent({ nx: g.nx, ny: g.ny, x0: g.x0, y0: g.y0, dx: g.dx, eta: bs.eta, z: g.z },
      { nx: plan.grid.nx, ny: plan.grid.ny, x0: plan.grid.x0, y0: plan.grid.y0, dx: plan.grid.dx, z: plan.grid.z });
    await this.attachStreet(eta0, plan.from);
  }

  private async attachStreet(eta: Float32Array, t: number, saved?: { hu: Float32Array; hv: Float32Array; stats: Float32Array; tComp: number }) {
    const grid = this.streetPlan!.grid;
    const sim = await this.make(grid, { west: 'eta', east: 'eta', south: 'eta', north: 'eta' }, true);
    sim.setState(eta, saved?.hu, saved?.hv, t, saved?.tComp ?? 0);
    if (saved) sim.setStats(saved.stats);
    const storm = await StormForcing.attach(this.device, sim, this.asset, grid.lat, grid.lon, { epoch0: this.epoch0, ramp: RAMP_S, openBoundary: false });
    const nest = await Nest.link(this.device, this.bay, this.grids.bay, sim, grid, { maxLead: NEST_LEAD_S });
    nest.prime();
    this.street = { sim, storm, nest, grid };
  }

  /** Advance both grids toward time t inside one command buffer. Neither may get there this
   * frame; the nest keeps the bay on the shelf's real clock whatever happens. */
  /** At most `budget` cell-steps toward time t: whole rounds (shelf, edge sample, bay) when
   * the budget allows, else part of one (the rest follows next frame; the nest waits). How the
   * steps fall into frames does not change them. Returns the cell-steps encoded. */
  encode(enc: GPUCommandEncoder, t: number, budget: number): number {
    // stop only on a sample mark, as the validated runs do (their chunks end there): a stop
    // anywhere else cuts a time step short and the run drifts from them by millimetres
    let tEnd = Math.min(this.duration, Math.ceil(t / NEST_LEAD_S - 1e-9) * NEST_LEAD_S);
    // a street grid still to start holds both grids at its start until it exists
    if (this.streetDue) tEnd = Math.min(tEnd, this.streetPlan!.from);
    const st = this.street;
    const ns = this.shelf.nx * this.shelf.ny, nb = this.bay.nx * this.bay.ny, nst = st ? st.sim.nx * st.sim.ny : 0;
    const round = this.stepsShelf * ns + this.stepsBay * nb + (st ? this.stepsStreet * nst : 0);
    let rounds = Math.max(1, Math.min(12, Math.floor(budget / round)));
    let ss = this.stepsShelf, sb = this.stepsBay, sst = this.stepsStreet;
    if (budget < round) {
      rounds = 1;
      ss = Math.max(1, Math.floor((ss * budget) / round));
      sb = Math.max(1, Math.floor((sb * budget) / round));
      sst = Math.max(1, Math.floor((sst * budget) / round));
    }
    for (let c = 0; c < rounds; c++) {
      this.shelf.encodeUntil(enc, tEnd, ss);
      this.nest.encodeSample(enc);
      this.bay.encodeUntil(enc, tEnd, sb);
      if (st) {
        st.nest.encodeSample(enc);
        st.sim.encodeUntil(enc, tEnd, sst);
      }
    }
    this.t = t;
    return rounds * (ss * ns + sb * nb + (st ? sst * nst : 0));
  }

  /** Check, without stalling the frame, how far the GPU got, and size the next batches. */
  async adapt() {
    const st = this.street;
    const [a, b, c] = await Promise.all([this.shelf.readControl(), this.bay.readControl(), st?.sim.readControl()]);
    this.shelf.check(a);  // throws on any impossible state; the loop stops and says so
    this.bay.check(b);
    if (st && c) {
      st.sim.check(c);
      if (c.freeDt > 0) this.dtStreet = c.freeDt;
      if (this.dtStreet > 0) this.stepsStreet = Math.min(3000, Math.ceil(NEST_LEAD_S / this.dtStreet * 1.1) + 1);
    }
    // each grid's free time step: dt itself reads 0 while a grid waits at its limit, which the
    // bay does at the end of nearly every frame
    if (a.freeDt > 0) this.dtShelf = a.freeDt;
    if (b.freeDt > 0) this.dtBay = b.freeDt;
    // enough steps for each grid to cover one sample interval per round (a few spare: the
    // time step changes); steps beyond a limit do nothing but still cost a pass
    if (this.dtShelf > 0) this.stepsShelf = Math.min(200, Math.ceil(NEST_LEAD_S / this.dtShelf * 1.1) + 1);
    if (this.dtBay > 0) this.stepsBay = Math.min(400, Math.ceil(NEST_LEAD_S / this.dtBay * 1.1) + 1);
    return { shelf: a, bay: b, street: c };
  }

  destroy() {
    const st = this.street;
    if (st) for (const x of [st.storm, st.nest, st.sim]) x.destroy();
    for (const x of [this.stormShelf, this.stormBay, this.nest, this.shelf, this.bay]) x.destroy();
  }
}
