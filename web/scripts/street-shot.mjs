// Screenshots of a street page at given storm hours: wait until the model gets there, then
// capture. One headless Chrome (NVIDIA GPU).
//   node scripts/street-shot.mjs shore-acres 50,52 [extra=url&params]   VIEWPORT=390x844 for a phone
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '..', 'validate', 'out', 'shots');
mkdirSync(out, { recursive: true });
const place = process.argv[2] ?? 'shore-acres';
const hours = (process.argv[3] ?? '52').split(',').map(Number);
const extra = process.argv[4] ? `&${process.argv[4]}` : '';
const [vw, vh] = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number);
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 3_600_000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
await page.setViewport({ width: vw, height: vh, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.error('[page error]', e.message); });
page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.error('[page]', m.text().slice(0, 300)); } });
await page.goto(`http://localhost:${server.httpServer.address().port}/?street=${place}${extra}`);
const t0 = Date.now();
for (const h of hours) {
  await page.waitForFunction((x) => (window.simHours ?? 0) >= x, { timeout: 3_000_000, polling: 500 }, h);
  await page.evaluate(() => document.querySelector('[data-el="play"]')?.click());   // hold still for the picture
  await new Promise((r) => setTimeout(r, 2500));
  const file = join(out, `street_${place}${process.env.VIEWPORT ? `_${vw}` : ''}_h${h}.png`);
  await page.screenshot({ path: file });
  const readout = await page.evaluate(() => document.querySelector('.readout')?.textContent?.replace(/\s+/g, ' ').trim());
  console.log(file, `${((Date.now() - t0) / 1000).toFixed(0)} s`, readout);
  await page.evaluate(() => document.querySelector('[data-el="play"]')?.click());
}
await browser.close();
await server.close();
process.exit(errors.length ? 1 : 0);
