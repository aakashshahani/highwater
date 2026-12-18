// Run a what-if storm in the app to the end and screenshot it (one headless Chrome).
//   node scripts/whatif-shot.mjs milton-2024 50
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [storm = 'milton-2024', north = '50'] = process.argv.slice(2);
const out = join(root, '..', 'validate', 'out', 'shots');
mkdirSync(out, { recursive: true });
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 3_600_000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
// VIEWPORT=390x844 for a phone
const [vw, vh] = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number);
await page.setViewport({ width: vw, height: vh });
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.error('[page error]', e.message); });
page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.error('[page]', m.text().slice(0, 400)); } });
const t0 = Date.now();
await page.goto(`http://localhost:${server.httpServer.address().port}/?whatif=${storm}&north=${north}`);
// done (the map toggle appears), or stopped with an error on the page (the status line)
await page.waitForFunction(() => document.querySelector('.card.whatif [data-view]') || document.querySelector('.status.error'),
  { timeout: 3_000_000, polling: 1000 });
await new Promise((r) => setTimeout(r, 2500));
const file = join(out, `whatif_${storm}_${north}${process.env.VIEWPORT ? `_${vw}` : ''}.png`);
await page.screenshot({ path: file });
console.log(file, `${((Date.now() - t0) / 1000).toFixed(0)} s`, errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no page errors');
await browser.close();
await server.close();
