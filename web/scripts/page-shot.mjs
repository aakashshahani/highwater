// A full-page screenshot of a static page of the site (no simulation), e.g. the proof page.
//   node scripts/page-shot.mjs proof.html        VIEWPORT=390x844 for a phone
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const path = process.argv[2] ?? 'proof.html';
const out = join(root, '..', 'validate', 'out', 'shots');
mkdirSync(out, { recursive: true });
const [vw, vh] = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number);
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-first-run'] });
const page = await browser.newPage();
await page.setViewport({ width: vw, height: vh, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`http://localhost:${server.httpServer.address().port}/${path}`, { waitUntil: 'networkidle0' });
await new Promise((r) => setTimeout(r, 800));
const file = join(out, `page_${path.replace(/\W+/g, '_')}${process.env.VIEWPORT ? `_${vw}` : ''}.png`);
await page.screenshot({ path: file, fullPage: true });
console.log(file, errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no page errors');
await browser.close();
await server.close();
