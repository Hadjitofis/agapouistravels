import citiesRaw from './data/cities.json';
import { parseCoords } from './geo';
import type { GeoResult } from './types';

type CityTuple = [name: string, ascii: string, cc: string, lat: number, lng: number, pop: number, iata: string, capital: 0 | 1];
const cities = citiesRaw as CityTuple[];

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

export function countryName(cc: string): string {
  if (!cc) return '';
  try {
    return regionNames?.of(cc.toUpperCase()) ?? cc;
  } catch {
    return cc;
  }
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const index = cities.map((c) => ({
  c,
  key: fold(c[0]),
  alt: c[1] ? fold(c[1]) : '',
  codes: c[6] ? c[6].toLowerCase().split(' ') : [],
}));

// ---- countries ----
export interface CountryHit {
  cc: string;
  name: string;
  count: number;
}

const ALIASES: Record<string, string> = {
  usa: 'US', us: 'US', america: 'US', 'united states of america': 'US', 'the states': 'US',
  uk: 'GB', britain: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB',
  uae: 'AE', emirates: 'AE', holland: 'NL', 'czech republic': 'CZ', korea: 'KR',
  'south korea': 'KR', 'north korea': 'KP', russia: 'RU', 'ivory coast': 'CI', turkey: 'TR',
  burma: 'MM', persia: 'IR', vatican: 'VA', macedonia: 'MK', swaziland: 'SZ',
};

const countryCities = new Map<string, CityTuple[]>();
for (const c of cities) {
  const list = countryCities.get(c[2]);
  if (list) list.push(c);
  else countryCities.set(c[2], [c]);
}
const countries = [...countryCities.keys()].map((cc) => ({ cc, name: countryName(cc), key: fold(countryName(cc)) }));

export function searchCountries(q: string): CountryHit[] {
  const f = fold(q);
  if (f.length < 2) return [];
  const hits = new Map<string, number>();
  const alias = ALIASES[f];
  if (alias) hits.set(alias, 3);
  for (const c of countries) {
    let s = 0;
    if (c.key === f) s = 3;
    else if (f.length >= 3 && c.key.startsWith(f)) s = 2;
    else if (f.length >= 4 && c.key.split(' ').some((w) => w.startsWith(f))) s = 1;
    if (s) hits.set(c.cc, Math.max(s, hits.get(c.cc) ?? 0));
  }
  return [...hits.entries()]
    .filter(([cc]) => countryCities.has(cc))
    .sort((a, b) => b[1] - a[1] || (countryCities.get(b[0])!.length - countryCities.get(a[0])!.length))
    .slice(0, 3)
    .map(([cc]) => ({ cc, name: countryName(cc), count: countryCities.get(cc)!.length }));
}

/** True when the query names the country exactly (so its cities can be listed straight away). */
export function isExactCountry(q: string, cc: string): boolean {
  const f = fold(q);
  return ALIASES[f] === cc || fold(countryName(cc)) === f;
}

const toResult = (c: CityTuple): GeoResult => ({
  name: c[0],
  detail: [countryName(c[2]), c[6] ? c[6].split(' ').join(' · ') : ''].filter(Boolean).join('  ·  '),
  lng: c[4],
  lat: c[3],
  cc: c[2],
  source: 'offline' as const,
});

/** Every bundled city in a country, biggest first. */
export function citiesInCountry(cc: string): GeoResult[] {
  return (countryCities.get(cc) ?? []).map(toResult);
}

export function searchOffline(q: string, limit = 8): GeoResult[] {
  const f = fold(q);
  if (!f) return [];
  const scored: { s: number; c: CityTuple }[] = [];
  for (const { c, key, alt, codes } of index) {
    let s = -1;
    if (f.length === 3 && codes.includes(f)) s = 4; // airport code, e.g. "lhr"
    else if (key === f || alt === f) s = 3;
    else if (key.startsWith(f) || alt.startsWith(f)) s = 2;
    else if (f.length >= 3 && (key.includes(f) || alt.includes(f))) s = 1;
    if (s >= 0) scored.push({ s, c });
  }
  scored.sort((a, b) => b.s - a.s || b.c[5] - a.c[5]);
  return scored.slice(0, limit).map(({ c }) => toResult(c));
}

// --- Nominatim with strict throttling (≤ 1 request / second) and localStorage cache ---
const CACHE_KEY = 'tmv:nominatim:v1';
const CACHE_MAX = 300;
let cache: Record<string, GeoResult[]> = {};
try {
  cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
} catch {
  cache = {};
}

function saveCache() {
  const keys = Object.keys(cache);
  if (keys.length > CACHE_MAX) for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete cache[k];
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* quota — ignore */
  }
}

let lastRequest = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Serialises requests so at most one is issued per second, regardless of caller. */
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastRequest + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequest = Date.now();
    return fn();
  });
  queue = run.catch(() => undefined);
  return run;
}

export async function searchNominatim(q: string, signal?: AbortSignal): Promise<GeoResult[]> {
  const key = fold(q.trim());
  if (key.length < 3) return [];
  if (cache[key]) return cache[key];
  return throttled(async () => {
    if (signal?.aborted) return [];
    if (cache[key]) return cache[key];
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('q', q.trim());
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '6');
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('accept-language', 'en');
    const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Nominatim ${res.status}`);
    const data = (await res.json()) as {
      name?: string;
      display_name: string;
      lat: string;
      lon: string;
      address?: { country_code?: string };
    }[];
    const out: GeoResult[] = data.map((d) => {
      const parts = d.display_name.split(',').map((s) => s.trim());
      return {
        name: d.name || parts[0],
        detail: parts.slice(1).join(', '),
        lat: +d.lat,
        lng: +d.lon,
        cc: (d.address?.country_code || '').toUpperCase(),
        source: 'nominatim' as const,
      };
    });
    cache[key] = out;
    saveCache();
    return out;
  });
}

/**
 * Country code (e.g. "FR") of the land under a point, via Nominatim reverse
 * geocoding. Null over the sea, offline, or after a 5 s timeout.
 */
export async function reverseCountry(lng: number, lat: number): Promise<string | null> {
  const key = `rev:${lat.toFixed(2)},${lng.toFixed(2)}`;
  if (cache[key]) return cache[key][0]?.cc || null;
  try {
    return await throttled(async () => {
      const url = new URL('https://nominatim.openstreetmap.org/reverse');
      url.searchParams.set('lat', String(lat));
      url.searchParams.set('lon', String(lng));
      url.searchParams.set('zoom', '3');
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('accept-language', 'en');
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Nominatim ${res.status}`);
      const d = (await res.json()) as { address?: { country_code?: string } };
      const cc = (d.address?.country_code || '').toUpperCase();
      cache[key] = [{ name: '', detail: '', lat, lng, cc, source: 'nominatim' }];
      saveCache();
      return cc || null;
    });
  } catch {
    return null;
  }
}

export function coordResult(q: string): GeoResult | null {
  const c = parseCoords(q);
  if (!c) return null;
  return {
    name: `${c[1].toFixed(4)}, ${c[0].toFixed(4)}`,
    detail: 'Coordinates',
    lng: c[0],
    lat: c[1],
    cc: '',
    source: 'coords',
  };
}

/** A country's capital (or its biggest bundled city if no capital is listed). */
export function capitalOf(cc: string): GeoResult | null {
  const list = countryCities.get(cc);
  if (!list?.length) return null;
  return toResult(list.find((c) => c[7]) ?? list[0]);
}

/** Split pasted text into place names: one per line, or separated by commas / semicolons. */
export function splitPlaceList(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  // A single "lat, lng" pair is one place, not two.
  if (!/[\n;]/.test(t) && parseCoords(t)) return [t];
  const parts = /[\n;]/.test(t) ? t.split(/[\n;]+/) : t.split(',');
  return parts
    .map((p) => p.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, '').trim()) // drop bullets / numbering
    .filter(Boolean);
}

/**
 * Resolve one name from a pasted list without the network:
 * coordinates, then a country (placed at its capital), then the best city match.
 */
export function resolvePlaceOffline(q: string): GeoResult | null {
  const c = coordResult(q);
  if (c) return c;
  const exactCountry = searchCountries(q).find((k) => isExactCountry(q, k.cc));
  if (exactCountry) {
    const cap = capitalOf(exactCountry.cc);
    if (cap) return { ...cap, name: cap.name, detail: `Capital of ${exactCountry.name}` };
  }
  const f = fold(q);
  const hit = searchOffline(q, 1)[0];
  // Only accept confident matches (exact name or airport code / clear prefix).
  if (hit && (fold(hit.name) === f || f.length >= 4)) return hit;
  return null;
}

/**
 * Nearest bundled city to a point (used to name imported / dropped points).
 * With `cc`, only cities in that country are considered.
 */
export function nearestCity(lng: number, lat: number, maxKm = 40, cc?: string): GeoResult | null {
  let best: CityTuple | null = null;
  let bestD = Infinity;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  for (const c of cities) {
    if (cc && c[2] !== cc) continue;
    const dx = (c[4] - lng) * cosLat;
    const dy = c[3] - lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (!best || Math.sqrt(bestD) * 111 > maxKm) return null;
  return toResult(best);
}
