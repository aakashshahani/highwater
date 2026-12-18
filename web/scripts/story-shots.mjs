// Screenshots of the story at points through it: scroll there, wait for the model to reach
// the hour that scroll asks for, capture. One headless Chrome (NVIDIA GPU).
//   node scripts/story-shots.mjs            VIEWPORT=390x844 for a phone
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '..', 'validate', 'out', 'shots');
mkdirSync(out, { recursive: true });
const [vw, vh] = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number);
// [chapter index, fraction through it]
const stops = [[0, 0.15], [1, 0.5], [2, 0.5], [3, 0.6], [4, 0.15], [4, 0.6], [4, 0.95], [5, 0.3]];
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 3_600_000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
await page.setViewport({ width: vw, height: vh, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.error('[page error]', e.message));
await page.goto(`http://localhost:${port}/?story`);
await page.waitForFunction(() => document.querySelector('#story .chapter') && (window.simHours ?? 0) > 0, { timeout: 300_000, polling: 250 });
for (const [k, u] of stops) {
  const hour = await page.evaluate((k, u) => {
    const el = document.getElementById('story');
    const s = el.querySelectorAll('.chapter')[k];
    el.scrollTop = s.offsetTop + u * s.offsetHeight - el.clientHeight * 0.5;
    return k;
  }, k, u);
  // let the model reach what the scroll asks for, then let the camera settle
  await page.waitForFunction(() => !document.querySelector('.computing')?.textContent, { timeout: 900_000, polling: 500 });
  await new Promise((r) => setTimeout(r, 2500));
  await page.waitForFunction(() => !document.querySelector('.computing')?.textContent, { timeout: 900_000, polling: 500 });
  const h = await page.evaluate(() => window.simHours);
  const file = join(out, `story${process.env.VIEWPORT ? `_${vw}` : ''}_${k}_${Math.round(u * 100)}.png`);
  await page.screenshot({ path: file });
  console.log(file, `chapter ${hour} at ${(u * 100).toFixed(0)}%, model hour ${h.toFixed(2)}`);
}
await browser.close();
await server.close();
