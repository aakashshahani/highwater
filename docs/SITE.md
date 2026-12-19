# highwater: the site

The bar: a storm-surge model that is also the best piece of interactive storytelling on
the web. Benchmarks to beat: NYT and Bloomberg graphics (story), earth.nullschool (live
fields), Apple product pages (pacing and polish), Bruno Simon's portfolio (play). What
none of them do: every frame here is being computed, live, on the visitor's own device.

Every claim on the site is sourced or measured, and the copy is plain.

---

## 1. The idea in one screen

Night over the Gulf. A hurricane turns: thousands of fine wind streaks spiralling into
an eye. Under it the sea glows where it is being lifted. Tampa Bay's city lights sit
on the coast. As the surge arrives the water creeps into the streets and the lights it
reaches go dark. A small line in the corner: "computed live on your GPU: 58,000 steps".

No loading screen of a video: the first thing you see is the simulation running.

---

## 2. Structure

1. **The story** (scroll-driven; scroll moves time and the camera together)
   1. Cold open: date and time, St. Petersburg's tide gauge reading ticking up in a
      monospace figure. Then pull back to the whole Gulf.
   2. *The storm*: wind streaks, the eye, central pressure; the radius of hurricane
      winds drawn from NHC's own measurements.
   3. *The shelf*: why this coast floods. The West Florida Shelf in depth colour: a
      shallow, wide shelf lets wind pile water up. One sentence, one picture.
   4. *The bay*: the surge funnels in and grows toward Old Tampa Bay and Hillsborough
      Bay. The real gauges light up; each draws measured and modelled curves side by side.
   5. *Your street*: type an address. The camera dives from 1,000 km to 50 m in one
      continuous move; buildings rise; water fills the street hour by hour; depth at
      your door, arrival time, the nearest USGS high-water mark.
   6. *The other side*: Ian and Milton. The bay emptied; people walked on the bay floor.
      The sea drains in violet. A still-water model cannot do this; physics can.
   7. *What if*: grab Milton's track and move it 30 miles north. The answer is computed
      in front of you, side by side with what happened.
   8. *Proof*: every gauge, every storm, in-sample and held-out apart, misses included.
2. **Explore** (free play): the full instrument. Any storm, any time, any place on the
   grids, drag the track, change strength and size, time scrubber, layers (now / max
   depth / arrival time / speed), share link.
3. **Proof**: the validation page (tables, plots, method, what is not modelled).
4. **How it works**: interactive explainers built on the same engine: a wave tank you
   can poke (shallow-water equations), a dam break against its exact solution, the
   storm's wind profile through NHC's radii, nesting, the GPU clock.
5. **About**: who built it and why, plain.

---

## 3. Visual system

- **Look**: cartographic night. Near-black land with hill shading and 1 m contours
  (Florida is low; contours show it), the sea in depth tones, surge glowing cyan to
  white, flooded land in teal, the drained sea in violet.
- **City lights**: NASA Black Marble night-lights (public domain) as the land's
  emissive layer. Lights dim where the model floods, labelled as a visual effect, not
  outage data.
- **Water**: HDR, depth absorption, Fresnel sky, moonlight specular, flow-advected
  detail so the surface visibly moves with the current, foam where it runs fast.
- **Wind**: hundreds of thousands of GPU particles advected by the storm's wind field,
  streaks with motion fade (the earth.nullschool idea, in 3D, at 60 fps).
- **Street level**: OpenStreetMap buildings extruded with lit windows; water around
  them with caustics.
- **Camera**: one continuous zoom across three grids (2.5 km, 150 m, 5 m cells);
  eased, cinematic moves in story mode, free in Explore.
- **Type**: an editorial serif for headlines, Inter for interface, IBM Plex Mono for
  every number. Units always shown.
- **Sound** (off by default): wind and rain synthesised with Web Audio, loudness from
  the wind speed under the camera.
- **Post**: bloom on the surge and the lights, ACES tone mapping, subtle grain.

## 4. Craft

- 60 fps on a laptop, 30 fps on an iPhone 16; adaptive resolution and particle counts.
- First picture in under 2 s; data streams in after.
- Works on phones first: thumb-reachable controls, pinch and twist, haptics on the
  storm's landfall.
- Reduced-motion mode, full keyboard control, text for every visual number.
- No WebGPU: a short recorded film of the same simulation, plus the proof pages.
- Share: per-address and what-if links; a share card drawn on the device; a 10-second
  clip of your street flooding (MediaRecorder), ready for a phone's share sheet.
- A "lab" strip for engineers: GPU name, steps per second, time step, mass error.

## 4b. Story mode: how it works

- **It starts mid-storm.** A phone cannot compute 36 hours of storm before the first
  chapter, so the story starts from a checkpoint: both grids' full state and statistics
  at hour 36 of Helene, saved by the same app (`web/scripts/checkpoint.mjs`, stamped with
  the commit). A run resumed from it gives the validated hindcast's highest water in every
  bay cell (`web/scripts/parity.mjs helene-2024 36`). From there every frame is computed on
  the visitor's device. The page says so.
- **A slow device skips ahead.** An iPhone 16 computed about 0.08 storm hours a second
  (before the engine skipped held steps and dry tiles, about 20% faster), so the story keeps
  saved states at the start of later chapters (hours 40, 47, 49) too. A reader who stays in a
  chapter the model is over an hour short of gets the run restarted from that chapter's saved
  state, with a line saying so; slow devices fetch the next one ahead. Each is the same model
  saved, checked like the first (parity from each hour), and packed without loss to about
  4 MB (`web/src/pack.ts`).
- **Time only runs forward.** Scrolling moves the camera and asks for a later hour; the
  model gets there as fast as the device allows (a small "computing" figure shows when it
  is behind). Scrolling back moves the camera back but not the water: nothing is replayed
  from a recording. The page says that too.
- **Chapters (Helene, hours 36-54)**: 1 cold open on St. Petersburg's gauge (model and
  measured, ticking), 2 the storm (eye, pressure from NHC's track, hurricane-wind radius
  from NHC's radii), 3 the shelf (depth: why this coast floods), 4 the bay (gauges light
  up, measured and modelled curves). Chapter 6 (Milton's blowout) needs a second
  checkpoint and a storm switch; after chapters 1-4 work.
- **Numbers on screen** come from the live model (probe cells, the same as the hindcast's
  gauges) or from cited data (NHC track and radii, NOAA gauges), labelled which is which.

## 5. Order of work

| Step | What | Done when |
|---|---|---|
| F1 | Rendering core: terrain, water, overlay, controls | runs live, screenshots reviewed |
| F2 | Visual pass: HDR, water shading, wind particles, night lights | stills look like the description above |
| F3 | Story mode: scroll engine, chapters 1-4 and 6 | the story plays end to end (done: `?story`, Helene and Milton from checkpoints) |
| F4 | Street level: 5 m grid around an address, buildings, address search | dive works for any Tampa Bay address |
| F5 | What if: storm editing in the browser, side-by-side runs | Milton moved north computes in under a minute (first version done: `?whatif=`, the real storm moved north or south, beside the real track's validated run; 2.3 min headless, so the one-minute target needs about twice the engine speed; strength and size edits need the wind-profile builder ported from `ref/storm.py`) |
| F6 | Proof and How it works pages | every number links to its source |
| F7 | Phones, fallback film, share cards and clips, performance budget | iPhone test passes (needs Aakash) |
| F8 | Polish: screenshot reviews of every state, copy pass | no rough edges left on the list |

Deploy only when Aakash says yes.
