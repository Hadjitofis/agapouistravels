// Rebuilds src/data/cities.json from public datasets:
//   - GeoNames cities15000.txt (CC BY 4.0, https://www.geonames.org)
//   - OurAirports airports.csv (public domain, https://ourairports.com/data/)
// Usage: node scripts/build-cities.mjs <cities15000.txt> <airports.csv> [topCount=1000]
//
// Output keeps every national capital, the most populous cities, and every city
// served by a large/medium airport with scheduled flights (tagged with IATA codes).
import { readFileSync, writeFileSync } from 'node:fs';

const [, , citiesPath, airportsPath, countArg] = process.argv;
if (!citiesPath || !airportsPath) {
  console.error('Usage: node scripts/build-cities.mjs <cities15000.txt> <airports.csv> [topCount]');
  process.exit(1);
}
const TOP = Number(countArg) || 1000;

const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function km(aLat, aLng, bLat, bLng) {
  const r = Math.PI / 180;
  const x = (bLng - aLng) * r * Math.cos(((aLat + bLat) / 2) * r);
  const y = (bLat - aLat) * r;
  return Math.hypot(x, y) * 6371;
}

// ---- GeoNames ----
const cities = readFileSync(citiesPath, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t'))
  .map((c) => ({
    name: c[1],
    ascii: c[2],
    alts: c[3] ? c[3].split(',') : [],
    lat: +(+c[4]).toFixed(4),
    lng: +(+c[5]).toFixed(4),
    code: c[7],
    cc: c[8],
    pop: +c[14] || 0,
    iata: new Set(),
  }));

// (country|foldedName) -> candidate cities
const byName = new Map();
const add = (key, c) => {
  const list = byName.get(key);
  if (list) list.push(c);
  else byName.set(key, [c]);
};
for (const c of cities) {
  const names = new Set([fold(c.name), fold(c.ascii)]);
  for (const n of names) add(`${c.cc}|${n}`, c);
}
const byAlt = new Map();
for (const c of cities) {
  for (const a of c.alts) {
    const key = `${c.cc}|${fold(a)}`;
    if (!byAlt.has(key)) byAlt.set(key, []);
    byAlt.get(key).push(c);
  }
}

// ---- CSV parsing (quoted fields) ----
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') field += ch;
  }
  if (field || row.length) rows.push([...row, field]);
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const airports = parseCsv(readFileSync(airportsPath, 'utf8')).filter(
  (a) => (a.type === 'large_airport' || a.type === 'medium_airport') && a.scheduled_service === 'yes' && a.iata_code && a.municipality,
);

const picked = new Map(); // key -> city
const keyOf = (c) => `${c.cc}|${fold(c.name)}`;
const pick = (c) => {
  const k = keyOf(c);
  const existing = picked.get(k);
  if (!existing) picked.set(k, c);
  else for (const i of c.iata) existing.iata.add(i);
  return picked.get(k);
};

for (const c of cities) if (c.code === 'PPLC') pick(c);
for (const c of [...cities].sort((a, b) => b.pop - a.pop)) {
  if (picked.size >= TOP) break;
  pick(c);
}

let matched = 0;
let synthetic = 0;
for (const a of airports) {
  const lat = +a.latitude_deg;
  const lng = +a.longitude_deg;
  const cc = a.iso_country;
  // Municipality fields sometimes hold "City / District" or "City, Region".
  const muni = a.municipality.split(/[\/,(]/)[0].trim();
  const key = `${cc}|${fold(muni)}`;
  const cands = [...(byName.get(key) ?? []), ...(byAlt.get(key) ?? [])].filter((c) => km(lat, lng, c.lat, c.lng) < 90);
  if (cands.length) {
    const best = cands.sort((x, y) => y.pop - x.pop)[0];
    best.iata.add(a.iata_code);
    pick(best);
    matched++;
  } else {
    // Small towns missing from cities15000: use the airport location itself.
    pick({ name: muni, ascii: muni, cc, lat: +lat.toFixed(4), lng: +lng.toFixed(4), pop: 0, iata: new Set([a.iata_code]) });
    synthetic++;
  }
}

// Compact tuple: [name, asciiName|"", countryCode, lat, lng, population, "IATA IATA"|"", isCapital 1|0]
const out = [...picked.values()]
  .sort((a, b) => b.pop - a.pop)
  .map((c) => [c.name, c.ascii && c.ascii !== c.name ? c.ascii : '', c.cc, c.lat, c.lng, c.pop, [...c.iata].join(' '), c.code === 'PPLC' ? 1 : 0]);

writeFileSync(new URL('../src/data/cities.json', import.meta.url), JSON.stringify(out));
console.log(`Wrote ${out.length} cities (${airports.length} airports: ${matched} matched to cities, ${synthetic} placed at the airport)`);
