// Copy what the app needs from the data pipeline's output into public/data.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'data', 'out');
const dst = join(here, '..', 'public', 'data');
const copy = (from, to, keep) => {
  mkdirSync(join(dst, to), { recursive: true });
  for (const f of readdirSync(join(src, from)).filter(keep)) copyFileSync(join(src, from, f), join(dst, to, f));
};
copy('web', 'grids', (f) => /^(shelf|bay|street_[a-z0-9-]+)\.(bin|json)$/.test(f));
// street grids' buildings and roads (OpenStreetMap), for drawing
if (existsSync(join(src, 'street'))) copy('street', 'street', (f) => f.endsWith('_buildings.json'));
copy('storms', 'storms', (f) => f.endsWith('.json'));
// the app only places and names the gauges; their measured series (2 MB a storm) stay behind
mkdirSync(join(dst, 'gauges'), { recursive: true });
for (const f of readdirSync(join(src, 'gauges')).filter((f) => f.endsWith('.json') && f !== 'stations.json')) {
  const g = JSON.parse(readFileSync(join(src, 'gauges', f), 'utf8'));
  const stations = g.stations.map(({ id, name, lat, lon }) => ({ id, name, lat, lon }));
  writeFileSync(join(dst, 'gauges', f), JSON.stringify({ storm: g.storm, datum: g.datum, stations }));
}
if (existsSync(join(src, 'proof'))) copy('proof', 'proof', (f) => f === 'proof.json');
if (existsSync(join(src, 'story'))) copy('story', 'story', (f) => f.endsWith('.json') || f.endsWith('_bay_etamax.bin'));
if (existsSync(join(src, 'checkpoints'))) copy('checkpoints', 'checkpoints', (f) => /\.(bin|json)$/.test(f));
console.log('data copied to public/data');
