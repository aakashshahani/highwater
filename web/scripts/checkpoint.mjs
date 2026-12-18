// Save the full model state of both grids at one hour of a storm, from the real app (the
// code path that matches the validated hindcast; web/scripts/parity.mjs), so a story can
// start there: data/out/checkpoints/<storm>_h<hour>.{bin,json}, stamped with the commit.
//   node scripts/checkpoint.mjs helene-2024 40
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const storm = process.argv[2];
const hour = Number(process.argv[3]);
if (!storm || !Number.isInteger(hour) || hour <= 0) throw new Error('usage: checkpoint.mjs <storm> <whole hour>');
const git = (c) => execSync(`git ${c}`, { cwd: root }).toString().trim();
const dirty = git('status --porcelain -- ../engine/src src ../data/out/web').length > 0;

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
await page.goto(`http://localhost:${port}/?storm=${storm}&view=gulf&speed=21600`);
await page.waitForFunction(() => window.__hw?.run, { timeout: 300_000, polling: 250 });
const t = hour * 3600;
await page.evaluate((x) => window.__hw.stopAt(x), t);
// both grids exactly at t (the bay reaches it once the shelf's sample at t is taken)
await page.waitForFunction(async (x) => {
  const { run } = window.__hw;
  const [a, b] = await Promise.all([run.shelf.readControl(), run.bay.readControl()]);
  return a.t === x && b.t === x;
}, { timeout: 3_000_000, polling: 1000 }, t);
const got = await page.evaluate(async () => {
  const { run } = window.__hw;
  const grab = async (sim) => {
    const [s, st, c] = await Promise.all([sim.readState(), sim.readStats(), sim.readControl()]);
    return { eta: Array.from(s.eta), hu: Array.from(s.hu), hv: Array.from(s.hv), stats: Array.from(st), t: c.t, tComp: c.tComp, bad: c.bad };
  };
  return { shelf: await grab(run.shelf), bay: await grab(run.bay), nx: [window.__hw.shelf.nx, window.__hw.bay.nx], ny: [window.__hw.shelf.ny, window.__hw.bay.ny] };
});
await browser.close();
await server.close();
if (errors.length || got.shelf.bad || got.bay.bad || got.shelf.t !== t || got.bay.t !== t) {
  throw new Error(`not saved: ${JSON.stringify({ errors, bad: [got.shelf.bad, got.bay.bad], t: [got.shelf.t, got.bay.t] })}`);
}
const parts = [];
for (const g of [got.shelf, got.bay]) for (const k of ['eta', 'hu', 'hv', 'stats']) parts.push(Float32Array.from(g[k]));
const blob = Buffer.concat(parts.map((a) => Buffer.from(a.buffer)));
const out = join(root, '..', 'data', 'out', 'checkpoints');
mkdirSync(out, { recursive: true });
const name = `${storm}_h${hour}`;
writeFileSync(join(out, `${name}.bin`), blob);
writeFileSync(join(out, `${name}.json`), JSON.stringify({
  storm, hour, t, shelf: { nx: got.nx[0], ny: got.ny[0], tComp: got.shelf.tComp }, bay: { nx: got.nx[1], ny: got.ny[1], tComp: got.bay.tComp },
  layout: ['shelf eta', 'shelf hu', 'shelf hv', 'shelf stats x4', 'bay eta', 'bay hu', 'bay hv', 'bay stats x4'],
  commit: git('rev-parse --short HEAD'), dirty, sha256: createHash('sha256').update(blob).digest('hex').slice(0, 16),
  made: new Date().toISOString(),
}, null, 1));
console.log(`${name}: ${(blob.length / 1e6).toFixed(1)} MB${dirty ? ' (DIRTY tree: do not ship)' : ''}`);
