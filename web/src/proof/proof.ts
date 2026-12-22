// The proof page: every number here comes from data/proof/proof.json, which
// validate/proof_data.py gathers from the committed validation outputs. Nothing is
// recomputed in the browser except where each point sits on a plot.

interface GaugeRow {
  id: string; name: string; grid: string; tampa_bay: boolean;
  peak_obs: number; peak_model: number; peak_err: number; peak_time_err_h: number;
  low_obs: number; low_model: number; rmse: number; probe_km: number;
  series: { model: [number, number][]; measured: [number, number][] };
}
interface Errors { mean_abs_peak_err: number; tampa_bay_abs_peak_err: number; tampa_bay_abs_low_err: number; mean_rmse: number }
/** no_surge: the same errors for a forecast of zero everywhere (absent in data packed before it was added) */
interface Averages extends Errors { gauges: number; no_surge?: Errors }
interface Summary {
  commit: string; settings: Record<string, unknown>;
  excluded: Record<string, string>; unresolved: Record<string, string>;
  storms: Record<string, { role: string; gauges: GaugeRow[]; averages: Averages }>;
}
interface Parity { storm: string; from: number; compared: number; worstDiffM: number; cellsOver1mm: number; bad: number }
interface Proof { start: Record<string, string>; forcings: { parametric: Summary; hrrr: Summary }; convergence: string | null; convergence_note: string | null; parity: Parity[] }

const NAMES: Record<string, string> = { 'helene-2024': 'Helene, 2024', 'milton-2024': 'Milton, 2024', 'ian-2022': 'Ian, 2022', 'idalia-2023': 'Idalia, 2023' };
// fixed decimals without a minus sign on zero (-0.004 shows as 0.00, not -0.00)
const fx = (v: number, d = 2) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toFixed(d);
const m = (v: number, d = 2) => `${fx(v, d)} m`;
const ROLE: Record<string, string> = { 'in-sample': 'tuned on' };
const role = (r: string) => ROLE[r] ?? r;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const scroll = (label: string, table: string) => `<div class="scroll" tabindex="0" role="region" aria-label="${esc(label)}">${table}</div>`;
const AVG = { tampa_bay_abs_peak_err: 'Tampa Bay, peak', tampa_bay_abs_low_err: 'Tampa Bay, lowest level', mean_abs_peak_err: 'All gauges, peak', mean_rmse: 'All gauges, RMSE' } as const;
const AVG_KEYS = Object.keys(AVG) as (keyof typeof AVG)[];

function averagesTable(s: Summary) {
  const rows = Object.entries(s.storms).map(([id, d]) => `
    <tr><td>${NAMES[id] ?? id}</td><td data-h="Set">${esc(role(d.role))}</td><td class="n" data-h="Gauges">${d.averages.gauges}</td>
      ${AVG_KEYS.map((k) =>
        `<td class="n" data-h="${AVG[k]}"><div>${m(d.averages[k])}${d.averages.no_surge ? `<div class="note">no surge: ${m(d.averages.no_surge[k])}</div>` : ''}</div></td>`).join('')}</tr>`).join('');
  return `<div class="scroll stack"><table><thead><tr><th>Storm</th><th>Set</th><th class="n">Gauges</th>${AVG_KEYS.map((k) => `<th class="n">${AVG[k]}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="fine">Mean absolute errors, in metres. "No surge" is the error of a forecast that says nothing happens.</p>
    <details><summary>Settings used for every run</summary><dl class="set"><dt>commit</dt><dd><code>${esc(s.commit)}</code></dd>${
      Object.entries(s.settings).map(([k, v]) => `<dt>${esc(k.replace(/_/g, ' '))}</dt><dd><code>${esc(typeof v === 'string' ? v : JSON.stringify(v))}</code></dd>`).join('')}</dl></details>`;
}

/** Measured (dots) and modelled (line) surge at one gauge. */
function plot(g: GaugeRow) {
  const W = 300, H = 120, pad = 4;
  const all = [...g.series.model, ...g.series.measured];
  const t1 = Math.max(...all.map(([t]) => t));
  const lo = Math.min(-0.2, ...all.map(([, v]) => v)), hi = Math.max(0.2, ...all.map(([, v]) => v));
  const x = (t: number) => pad + (t / t1) * (W - 2 * pad);
  const y = (v: number) => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad);
  const line = g.series.model.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const dots = g.series.measured.filter((_, i) => i % 2 === 0)
    .map(([t, v]) => `<circle cx="${x(t).toFixed(1)}" cy="${y(v).toFixed(1)}" r="0.9"/>`).join('');
  const ticks = [-2, -1, 0, 1, 2, 3, 4].filter((v) => v >= lo && v <= hi)
    .map((v) => `<line x1="${pad}" x2="${W - pad}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0 ? 'rgba(232,238,246,0.28)' : 'rgba(232,238,246,0.08)'}"/>
      <text x="${W - pad}" y="${y(v) - 2}" text-anchor="end" font-size="11" fill="#a3afbe">${v} m</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img"
      aria-label="${esc(g.name)}: measured peak ${fx(g.peak_obs)} m, model ${fx(g.peak_model)} m">
    ${ticks}<g fill="#c9b98f">${dots}</g><path d="${line}" fill="none" stroke="#5ad7ff" stroke-width="1.4"/></svg>`;
}

function gaugeCards(s: Summary, storm: string) {
  const d = s.storms[storm];
  return `<div class="grid">${d.gauges.map((g) => `
    <div class="gauge">
      <div class="head"><span>${esc(g.name)}</span><span class="where">${g.tampa_bay ? 'Tampa Bay' : 'Gulf coast'}, ${g.grid === 'bay' ? '150 m grid' : '2.5 km grid'}</span></div>
      ${plot(g)}
      <div class="vals">
        <span>peak<b>${fx(g.peak_obs)} / ${fx(g.peak_model)}</b></span>
        <span>lowest<b>${fx(g.low_obs)} / ${fx(g.low_model)}</b></span>
        <span>RMSE<b>${fx(g.rmse)}</b></span>
      </div>
      ${s.unresolved[g.id] ? `<div class="note">Not in the averages: ${esc(s.unresolved[g.id])}</div>` : ''}
      <div class="fine">Model read ${g.probe_km.toFixed(1)} km from the gauge; model peak ${Math.abs(g.peak_time_err_h) < 0.05 ? 'on time' : `${Math.abs(g.peak_time_err_h).toFixed(1)} h ${g.peak_time_err_h > 0 ? 'late' : 'early'}`}.</div>
    </div>`).join('')}</div>`;
}

/** The convergence report is markdown: headings, paragraphs and tables. */
function markdown(src: string) {
  const out: string[] = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('# ')) continue;
    if (l.startsWith('## ')) { out.push(`<h3>${esc(NAMES[l.slice(3).trim()] ?? l.slice(3))}</h3>`); continue; }
    if (l.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        const cells = lines[i].split('|').slice(1, -1).map((c) => c.trim());
        if (!cells.every((c) => /^-+$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      const [head, ...body] = rows;
      out.push(scroll(`Grid comparison ${out.length}`, `<table><thead><tr>${head.map((h, k) => `<th class="${k ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${
        body.map((r) => `<tr>${r.map((c, k) => `<td class="${k ? 'n' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`));
      continue;
    }
    if (l.trim()) out.push(`<p>${esc(l)}</p>`);
  }
  return out.join('');
}

function render(p: Proof) {
  const root = document.getElementById('proof')!;
  const par = p.forcings.parametric, hr = p.forcings.hrrr;
  const helene = par.storms['helene-2024'].averages;
  const held = Object.entries(par.storms).filter(([k]) => k !== 'helene-2024').map(([, d]) => d.averages);
  const range = (f: (a: Averages) => number) => `${Math.min(...held.map(f)).toFixed(2)}-${Math.max(...held.map(f)).toFixed(2)} m`;
  const parity = p.parity.map((r) => `<tr><td>${NAMES[r.storm] ?? r.storm}</td><td data-h="Run">${r.from ? `from the hour-${r.from} checkpoint` : 'from the start'}</td>
    <td class="n" data-h="Cells">${r.compared.toLocaleString('en-US')}</td><td class="n" data-h="Largest difference">${(r.worstDiffM * 1000).toFixed(3)} mm</td><td class="n" data-h="Cells over 1 mm">${r.cellsOver1mm}</td></tr>`).join('');
  root.innerHTML = `
    <nav class="top" aria-label="Pages"><a class="name" href="./">highwater</a><a href="./?story">The story</a></nav>
    <h1>How well it works</h1>
    <p class="lede">The model the site runs, checked against NOAA tide gauges in nine storms. Tuned on Helene, it
      matches Tampa Bay's peaks there to ${m(helene.tampa_bay_abs_peak_err)} on average; run once on three storms it was
      not tuned on, to ${range((a) => a.tampa_bay_abs_peak_err)}, and on five more in a final test, to 0.11-0.20 m. Its weak point is how far the bay drains when the wind
      blows the water out: lowest levels off by ${range((a) => a.tampa_bay_abs_low_err)} in those three storms. Every gauge in
      the four storms on this site is below.</p>

    <h2>How it was checked</h2>
    <ul>
      <li>One number was tuned: the ceiling on the sea surface's drag, on Helene alone. It was then frozen.</li>
      <li>Milton, Ian and Idalia were run once with that setting and scored as they came out.</li>
      <li>"Surge" is what each gauge measured minus NOAA's predicted tide, less its median over the first 12 hours.
        The model has no tide, so it is scored against that.</li>
      <li>The final test: five more storms (Irma, Eta, Michael, Hermine, Debby) were set aside, the rules were fixed before
        their data was downloaded, and each was run once. Tampa Bay's peaks were off by 0.11-0.20 m, against 0.54-0.99 m
        for predicting no surge. The biggest miss was at Cedar Key in Irma: the water fell to -2.78 m, the model to -1.78 m.
        <a href="https://github.com/aakashshahani/highwater/blob/master/validate/out/summary_final.md">Every gauge</a>.</li>
    </ul>

    <h2>The model the site runs</h2>
    <p>Wind and pressure built from the National Hurricane Center's best track and its wind radii.</p>
    ${averagesTable(par)}

    <h2>The same model on analysed winds</h2>
    <p>Driven instead by NOAA's HRRR analysed winds (3 km, hourly), the same solver. Its drag ceiling was chosen on
      Helene alone, as above; every storm had been seen before with the track-built winds.</p>
    ${averagesTable(hr)}

    <h2>Every gauge</h2>
    <div class="key"><span><i style="background:#c9b98f"></i>measured</span><span><i style="background:#5ad7ff"></i>model</span>
      <span>peak and lowest: measured / model, metres</span></div>
    <div class="tabs" role="group" aria-label="Winds" id="forcing"></div>
    <div class="tabs" role="group" aria-label="Storm" id="storm"></div>
    <div id="gauges"></div>
    ${Object.keys(par.excluded).length ? `<p class="fine">Left out: ${Object.entries(par.excluded).map(([k, v]) => `${k}, ${esc(v)}`).join('; ')}.</p>` : ''}

    <h2>Does the answer depend on the grid?</h2>
    ${p.convergence ? `<div class="md">${markdown(p.convergence)}</div>` : `<p>${esc(p.convergence_note ?? 'Not yet run on the current code.')}</p>`}

    <h2>Is the site the same model?</h2>
    <p>Each storm replayed in the site itself (live, as a visitor sees it) and compared with the checked run above,
      cell by cell, by its highest water over the whole storm.</p>
    <div class="scroll stack"><table><thead><tr><th>Storm</th><th>Run</th><th class="n">Cells</th><th class="n">Largest difference</th><th class="n">Cells over 1 mm</th></tr></thead>
      <tbody>${parity}</tbody></table></div>

    <h2>What it does not model</h2>
    <ul>
      <li>Tides: the model is surge only, and is scored against surge.</li>
      <li>Waves, rain and river flow.</li>
      <li>Slower wind over land in the track-built storm (the analysed winds include it).</li>
      <li>High-water marks on land: the USGS service that holds them refused access when checked, so flooding on land
        is not scored yet.</li>
    </ul>`;

  const state = { forcing: 'parametric' as 'parametric' | 'hrrr', storm: 'helene-2024' };
  const tabs = (el: HTMLElement, items: [string, string][], key: 'forcing' | 'storm') => {
    el.innerHTML = items.map(([id, label]) => `<button data-id="${id}" aria-pressed="${state[key] === id}" class="${state[key] === id ? 'on' : ''}">${label}</button>`).join('');
    el.onclick = (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      (state as Record<string, string>)[key] = b.dataset.id!;
      draw();
      (el.querySelector(`[data-id="${b.dataset.id}"]`) as HTMLElement).focus();   // draw() replaced the button
    };
  };
  const draw = () => {
    tabs(document.getElementById('forcing')!, [['parametric', 'Track-built winds (the site)'], ['hrrr', 'Analysed winds']], 'forcing');
    const s = p.forcings[state.forcing];
    tabs(document.getElementById('storm')!, Object.keys(s.storms).map((k) => [k, `${NAMES[k] ?? k} (${role(s.storms[k].role)})`]), 'storm');
    document.getElementById('gauges')!.innerHTML = gaugeCards(s, state.storm);
  };
  draw();
}

fetch(`${import.meta.env.BASE_URL}data/proof/proof.json`)
  .then((r) => { if (!r.ok) throw new Error(`proof.json: ${r.status}`); return r.json() as Promise<Proof>; })
  .then(render)
  .catch((e) => { document.getElementById('proof')!.innerHTML = `<p>Could not load the validation record (${esc(String(e))}).</p>`; });
