// The street page must show the validated street run: replay it in the real page from the
// street grid's start (?street=<place>&start) to the end of the storm window, and compare the
// street grid's highest water in every cell with the committed street hindcast
// (engine/scripts/hindcast.ts STREET=, validate/out/street_<storm>_<place>.json).
//   node scripts/street-parity.mjs shore-acres helene-2024
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const place = process.argv[2] ?? 'shore-acres';
const storm = process.argv[3] ?? 'helene-2024';
const ref = JSON.parse(readFileSync(join(root, '..', 'validate', 'out', `street_${storm}_${place}.json`), 'utf8'));
const refMax = new Float32Array(Buffer.from(ref.etaMax, 'base64').buffer.slice(0));
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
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
await page.goto(`http://localhost:${server.httpServer.address().port}/?street=${place.replace(/-10m$/, '')}&start&speed=21600${place.endsWith('-10m') ? '&lite' : '&fine'}${process.env.EXTRA ? `&${process.env.EXTRA}` : ''}`);
await page.waitForFunction(() => window.__hw?.run?.street, { timeout: 600_000, polling: 500 });
const end = await page.evaluate(() => window.__hw.run.duration / 3600);
await page.waitForFunction((x) => (window.simHours ?? 0) >= x - 1e-3, { timeout: 3_000_000, polling: 1000 }, end);
const got = await page.evaluate(async () => {
  const st = window.__hw.run.street.sim;
  const [s, c] = await Promise.all([st.readStats(), st.readControl()]);
  const n = s.length / 4, m = new Array(n);
  for (let k = 0; k < n; k++) m[k] = s[4 * k];
  return { etaMax: m, t: c.t, steps: c.steps, bad: c.bad };
});
await browser.close();
await server.close();
let worst = 0, worstK = -1, over1mm = 0;
for (let k = 0; k < refMax.length; k++) {
  const d = Math.abs(refMax[k] - got.etaMax[k]);
  if (!(d <= worst)) { worst = d; worstK = k; }
  if (!(d <= 1e-3)) over1mm++;
}
const report = { place, storm, minutes: +((Date.now() - t0) / 60000).toFixed(1), t: got.t, steps: [got.steps, ref.steps], bad: got.bad,
  compared: refMax.length, worstDiffM: worst, worstCell: worstK, cellsOver1mm: over1mm, pageErrors: errors };
writeFileSync(join(root, '..', 'validate', 'out', 'debug', `street_parity_${storm}_${place}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
process.exit(errors.length || report.bad || !(worst === 0) ? 1 : 0);
