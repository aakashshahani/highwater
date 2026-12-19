// The site must show the validated model: replay a storm in the real app (live playback,
// step caps, rendering and all), then compare the bay's highest water in every cell with
// the validated hindcast (engine/scripts/hindcast.ts, committed in validate/out).
//   node scripts/parity.mjs helene-2024 [from-hour]   (from-hour: resume from a saved checkpoint)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const storm = process.argv[2] ?? 'helene-2024';
const from = `&from=${Number(process.argv[3] ?? 0)}`;   // 0: from the storm's start (the page opens at its moment otherwise)
const ref = JSON.parse(readFileSync(join(root, '..', 'validate', 'out', `hindcast_gpu_${storm}_bay.json`), 'utf8'));
const refMax = new Float32Array(Buffer.from(ref.etaMax, 'base64').buffer.slice(0));
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 3_600_000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 500 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const t0 = Date.now();
// EXTRA='budget=2000000&lite' adds URL settings (e.g. a slow device's per-frame budget)
await page.goto(`http://localhost:${port}/?storm=${storm}&view=gulf&speed=21600${from}${process.env.EXTRA ? `&${process.env.EXTRA}` : ''}`);
await page.waitForFunction(() => window.__hw?.run && window.simHours > 0, { timeout: 300_000, polling: 500 });
const end = await page.evaluate(() => window.__hw.run.duration / 3600);
await page.waitForFunction((x) => (window.simHours ?? 0) >= x - 1e-3, { timeout: 3_000_000, polling: 1000 }, end);
const got = await page.evaluate(async () => {
  const { run } = window.__hw;
  const [s, cb, cs] = await Promise.all([run.bay.readStats(), run.bay.readControl(), run.shelf.readControl()]);
  const n = s.length / 4;
  const m = new Array(n);
  for (let k = 0; k < n; k++) m[k] = s[4 * k];
  return { etaMax: m, bay: cb, shelf: cs };
});
await browser.close();
await server.close();
const minutes = (Date.now() - t0) / 60000;
let worst = 0, worstK = -1, over1mm = 0, compared = 0;
for (let k = 0; k < refMax.length; k++) {
  const a = refMax[k], b = got.etaMax[k];
  if (!(a > -1e29) && !(b > -1e29)) continue;   // never wet in either
  compared++;
  const d = Math.abs(a - b);
  if (!(d <= worst)) { worst = d; worstK = k; }
  if (!(d <= 1e-3)) over1mm++;
}
writeFileSync(join(root, '..', 'validate', 'out', 'debug', `parity_${storm}_etamax.bin`), Buffer.from(Float32Array.from(got.etaMax).buffer));
const report = { worstRef: refMax[worstK], worstGot: got.etaMax[worstK], storm, from: process.argv[3] ? Number(process.argv[3]) : 0, minutes: +minutes.toFixed(1), bayT: got.bay.t, shelfT: got.shelf.t, bad: got.bay.bad + got.shelf.bad,
  compared, worstDiffM: worst, worstCell: worstK, cellsOver1mm: over1mm, pageErrors: errors };
writeFileSync(join(root, '..', 'validate', 'out', 'debug', `parity_${storm}${Number(process.argv[3] ?? 0) ? `_from${process.argv[3]}` : ''}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
process.exit(errors.length || report.bad || !(worst < 0.005) ? 1 : 0);
