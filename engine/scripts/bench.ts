// Milliseconds per time step against grid size: tells whether the engine is limited by
// arithmetic (cost grows with cells) or by launching kernels (cost flat).
import { openHarness } from '../test/browser';

const h = await openHarness();
for (const n of [64, 256, 512, 1024]) {
  const ms = (await h.page.evaluate((a) => window.benchSteps(a[0], a[1]), [n, 1000] as never)) as number;
  console.log(`${String(n).padStart(4)}^2 = ${(n * n / 1e3).toFixed(0).padStart(5)}k cells: ${ms.toFixed(3)} ms/step, ${(n * n / ms / 1e3).toFixed(1)} M cell-steps/s`);
}
await h.close();
process.exit(0);
