// A slow device in the story: with a small pinned budget (a phone's), scroll into later
// chapters and check the run skips ahead to each chapter's saved state, says so, and keeps
// computing from there with no page errors. One headless Chrome (NVIDIA GPU).
//   node scripts/story-jump.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '..', 'validate', 'out', 'shots');
mkdirSync(out, { recursive: true });
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 3_600_000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`http://localhost:${port}/?story&lite&budget=300000`);
await page.waitForFunction(() => document.querySelector('#story .chapter') && (window.simHours ?? 0) > 0, { timeout: 300_000, polling: 250 });
const results = [];
// chapter index and the saved hour it starts at
for (const [k, hour] of [[1, 40], [2, 47], [3, 49]]) {
  const before = await page.evaluate(() => { window.__note = ''; return window.simHours; });
  await page.evaluate((k) => {
    const el = document.getElementById('story');
    const s = el.querySelectorAll('.chapter')[k];
    el.scrollTop = s.offsetTop + 0.05 * s.offsetHeight - el.clientHeight * 0.5;
  }, k);
  let note = '';
  const t0 = Date.now();
  // the note appears while the saved state loads; then the model is at (or past) that hour
  await page.waitForFunction((h) => {
    const t = document.querySelector('.computing')?.textContent ?? '';
    if (t.startsWith('skipp')) window.__note = t;
    return (window.simHours ?? 0) >= h - 1e-6;
  }, { timeout: 120_000, polling: 100 }, hour);
  note = await page.evaluate(() => window.__note ?? '');
  if (hour === 47) {
    // the note's layout over the story, as it shows while a saved state loads
    await page.evaluate((t) => { const c = document.querySelector('.computing'); c.textContent = t; c.classList.add('on'); }, note);
    await new Promise((r) => setTimeout(r, 600));
    await page.screenshot({ path: join(out, 'story-jump-note.png') });
  }
  const after = await page.evaluate(() => window.simHours);
  await page.screenshot({ path: join(out, `story-jump-${hour}.png`) });
  results.push({ chapter: k, hour, modelBefore: +before.toFixed(2), modelAfter: +after.toFixed(2), seconds: (Date.now() - t0) / 1000, note });
}
// it keeps computing from the saved state
const a = await page.evaluate(() => window.simHours);
await new Promise((r) => setTimeout(r, 8000));
const b = await page.evaluate(() => window.simHours);
await browser.close();
await server.close();
console.log(JSON.stringify({ results, computingOn: +(b - a).toFixed(3), errors }, null, 1));
process.exit(errors.length || results.some((r) => !r.note || r.modelBefore >= r.hour - 1) || !(b > a) ? 1 : 0);
