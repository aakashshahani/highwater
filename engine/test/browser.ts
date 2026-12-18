// Runs engine code inside headless Chrome's WebGPU, driven from Node.
//
// On this laptop headless Chrome picks the integrated AMD GPU unless told
// otherwise, and that driver has frozen the machine under load before: always
// force the NVIDIA GPU, and never run more than one browser at a time.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { createServer, type ViteDevServer } from 'vite';

const CHROME_PATHS = [
  process.env.CHROME_PATH ?? '',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
];

export interface Harness {
  page: Page;
  close: () => Promise<void>;
}

export async function openHarness(): Promise<Harness> {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const server: ViteDevServer = await createServer({
    // the project root is allowed so pages can fetch large inputs (forcing files) from data/out
    root, logLevel: 'error', server: { port: 0, strictPort: false, fs: { allow: [join(root, '..')] } }, clearScreen: false,
  });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === 'object' && address ? address.port : 5173;
  const executablePath = CHROME_PATHS.find((p) => p && existsSync(p));
  if (!executablePath) throw new Error('Chrome not found; set CHROME_PATH');
  const browser: Browser = await puppeteer.launch({
    executablePath,
    headless: true,
    // a 78-hour storm on two grids takes ~3 minutes in one page call; puppeteer's
    // default 180 s limit cut Milton and Ian off once
    protocolTimeout: 60 * 60 * 1000,
    args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--no-first-run'],
  });
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || process.env.PAGE_LOG) console.error('[page]', m.text()); });
  page.on('pageerror', (e) => console.error('[page error]', e));
  await page.goto(`http://localhost:${port}/test/harness.html`);
  await page.waitForFunction('window.harnessReady === true', { timeout: 60_000 });
  const adapter = await page.evaluate('window.adapterInfo');
  if (!String(adapter).toLowerCase().includes('nvidia') && !process.env.ALLOW_ANY_GPU) {
    await browser.close();
    await server.close();
    throw new Error(`refusing to run on ${adapter}: expected the NVIDIA GPU`);
  }
  return {
    page,
    close: async () => { await browser.close(); await server.close(); },
  };
}
