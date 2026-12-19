// Water level on both grids along the bay grid's west edge, mid-replay: does the inner grid
// agree with the outer one where they overlap? (Inspection only; dev server.)
//   node scripts/seam.mjs helene-2024 40,50
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const storm = process.argv[2] ?? 'helene-2024';
const hours = (process.argv[3] ?? '50').split(',').map(Number);
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const port = server.httpServer.address().port;
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 3_600_000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 500 });
page.on('pageerror', (e) => console.error('[page error]', e.message));
await page.goto(`http://localhost:${port}/?storm=${storm}&from=0&view=bay&speed=21600`);
const out = [];
for (const h of hours) {
  await page.waitForFunction((x) => (window.simHours ?? 0) >= x, { timeout: 900_000, polling: 250 }, h);
  out.push(await page.evaluate(async () => {
    const { run, shelf, bay } = window.__hw;
    const [s, b, cs, cb] = await Promise.all([run.shelf.readState(), run.bay.readState(), run.shelf.readControl(), run.bay.readControl()]);
    const at = (x, y) => {   // bilinear shelf eta at a point (cell centres)
      const fi = (x - shelf.x0) / shelf.dx - 0.5, fj = (y - shelf.y0) / shelf.dx - 0.5;
      const i = Math.floor(fi), j = Math.floor(fj), a = fi - i, c = fj - j, k = j * shelf.nx + i;
      const e = s.eta;
      return (1 - c) * ((1 - a) * e[k] + a * e[k + 1]) + c * ((1 - a) * e[k + shelf.nx] + a * e[k + shelf.nx + 1]);
    };
    const rows = [];
    for (let j = 20; j < bay.ny; j += 40) {
      for (const i of [0, 2, 10, 30, 60]) {
        const k = j * bay.nx + i;
        if (bay.z[k] > -3) continue;
        const x = bay.x0 + (i + 0.5) * bay.dx, y = bay.y0 + (j + 0.5) * bay.dx;
        rows.push({ i, j, z: bay.z[k], bay: b.eta[k], shelf: at(x, y) });
      }
    }
    return { tShelf: cs.t, tBay: cb.t, rows };
  }));
  console.log(`h${h}: shelf t ${(out.at(-1).tShelf / 3600).toFixed(3)} h, bay t ${(out.at(-1).tBay / 3600).toFixed(3)} h`);
}
writeFileSync(join(root, '..', 'validate', 'out', 'debug', `seam_${storm}.json`), JSON.stringify(out));
await browser.close();
await server.close();
