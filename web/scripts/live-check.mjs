// Check the deployed site in a real browser: the story and the street page compute from their
// saved states without errors, and the proof page has its tables.   node scripts/live-check.mjs [url] [screenshot.png]
import puppeteer from 'puppeteer-core';
const base = process.argv[2] ?? 'https://highwater-brown.vercel.app';
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 600000,
  args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const t0 = Date.now();
await page.goto(`${base}/?story`);
await page.waitForFunction(() => (window.simHours ?? 0) > 36.3 || document.querySelector('.status.error'), { timeout: 300000, polling: 500 });
const s = await page.evaluate(() => ({ h: window.simHours, err: document.querySelector('.status.error')?.textContent ?? '', card: document.querySelector('.card')?.textContent?.slice(0, 120) }));
console.log('story:', JSON.stringify(s), `${((Date.now() - t0) / 1000).toFixed(1)} s to first computed frames`);
if (process.argv[3]) await page.screenshot({ path: process.argv[3] });
// street level: loads its saved state (all three grids) and computes on, with a readout
const t1 = Date.now();
await page.goto(`${base}/?street=shore-acres`);
await page.waitForFunction(() => (window.simHours ?? 0) > 49.05 && /m ·|dry/.test(document.querySelector('[data-el="depth"]')?.textContent ?? ''),
  { timeout: 300000, polling: 500 });
const st = await page.evaluate(() => ({ h: window.simHours, readout: document.querySelector('.readout')?.textContent?.replace(/\s+/g, ' ').trim() }));
console.log('street:', JSON.stringify(st), `${((Date.now() - t1) / 1000).toFixed(1)} s to computing`);
await page.goto(`${base}/proof.html`, { waitUntil: 'networkidle0' });
const p = await page.evaluate(() => ({ tables: document.querySelectorAll('table').length, conv: /All runs from commit [0-9a-f]+, clean/.test(document.body.textContent), pending: document.body.textContent.includes('being re-run') }));
console.log('proof:', JSON.stringify(p));
console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'no page errors');
await browser.close();
