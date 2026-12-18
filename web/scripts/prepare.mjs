// Copy what the app needs from the data pipeline's output into public/data.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'data', 'out');
const dst = join(here, '..', 'public', 'data');
const copy = (from, to, keep) => {
  mkdirSync(join(dst, to), { recursive: true });
  for (const f of readdirSync(join(src, from)).filter(keep)) copyFileSync(join(src, from, f), join(dst, to, f));
};
copy('web', 'grids', (f) => /^(shelf|bay)\.(bin|json)$/.test(f));
copy('storms', 'storms', (f) => f.endsWith('.json'));
copy('gauges', 'gauges', (f) => f.endsWith('.json') && f !== 'stations.json');
if (existsSync(join(src, 'proof'))) copy('proof', 'proof', (f) => f === 'proof.json');
if (existsSync(join(src, 'story'))) copy('story', 'story', (f) => f.endsWith('.json'));
if (existsSync(join(src, 'checkpoints'))) copy('checkpoints', 'checkpoints', (f) => /\.(bin|json)$/.test(f));
console.log('data copied to public/data');
