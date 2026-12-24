// Rebuilds src/data/cities.json from a GeoNames dump (CC BY 4.0, https://www.geonames.org).
// Usage: node scripts/build-cities.mjs /path/to/cities15000.txt [count=1000]
import { readFileSync, writeFileSync } from 'node:fs';

const [, , src, countArg] = process.argv;
if (!src) {
  console.error('Usage: node scripts/build-cities.mjs <cities15000.txt> [count]');
  process.exit(1);
}
const COUNT = Number(countArg) || 1000;

const rows = readFileSync(src, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t'))
  .map((c) => ({
    name: c[1],
    ascii: c[2],
    lat: +(+c[4]).toFixed(4),
    lng: +(+c[5]).toFixed(4),
    code: c[7],
    cc: c[8],
    pop: +c[14] || 0,
  }));

const picked = new Map();
// Every national capital first, then the most populous cities.
for (const r of rows) if (r.code === 'PPLC') picked.set(`${r.name}|${r.cc}`, r);
for (const r of [...rows].sort((a, b) => b.pop - a.pop)) {
  if (picked.size >= COUNT) break;
  const key = `${r.name}|${r.cc}`;
  if (!picked.has(key)) picked.set(key, r);
}

// Compact tuple format: [name, asciiName|"" , countryCode, lat, lng, population]
const out = [...picked.values()]
  .sort((a, b) => b.pop - a.pop)
  .map((r) => [r.name, r.ascii !== r.name ? r.ascii : '', r.cc, r.lat, r.lng, r.pop]);

writeFileSync(new URL('../src/data/cities.json', import.meta.url), JSON.stringify(out));
console.log(`Wrote ${out.length} cities`);
