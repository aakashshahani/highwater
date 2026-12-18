// Screenshots of the running app at chosen simulated hours (one headless Chrome, NVIDIA GPU).
//   node scripts/shot.mjs "storm=helene-2024&view=bay&speed=21600" 30,50,54
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const query = process.argv[2] ?? 'storm=helene-2024&view=gulf&speed=21600';
const hours = (process.argv[3] ?? '50').split(',').map(Number);
const out = join(root, '..', 'validate', 'out', 'shots');
mkdirSync(out, { recursive: true });
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
// VIEWPORT=390x844 for a phone-sized page
const [vw, vh] = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number);
await page.setViewport({ width: vw, height: vh, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warn') console.error('[page]', m.text().slice(0, 400)); });
page.on('pageerror', (e) => console.error('[page error]', e.message));
await page.goto(`http://localhost:${port}/?${query}`);
for (const h of hours) {
  await page.waitForFunction((x) => (window.simHours ?? 0) >= x, { timeout: 900_000, polling: 500 }, h);
  const file = join(out, `${query.replace(/[^a-z0-9]+/gi, '_')}${process.env.VIEWPORT ? `_${vw}` : ''}_h${h}.png`);
  await page.screenshot({ path: file });
  console.log(file);
}
await browser.close();
await server.close();
