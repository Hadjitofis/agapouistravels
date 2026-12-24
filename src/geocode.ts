import citiesRaw from './data/cities.json';
import { parseCoords } from './geo';
import type { GeoResult, TransportMode } from './types';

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

/** One entry of a typed or pasted trip list. `mode` is how you travel *to* it. */
export interface PlaceItem {
  name: string;
  mode?: TransportMode;
}

/** Words accepted after a dash, e.g. "Sofia -train" or "Sofia - boat". */
const MODE_WORDS: Record<string, TransportMode> = {
  plane: 'air', flight: 'air', fly: 'air', flying: 'air', air: 'air', airplane: 'air', aeroplane: 'air', aircraft: 'air',
  car: 'car', drive: 'car', driving: 'car', road: 'car', taxi: 'car',
  bus: 'bus', coach: 'bus',
  train: 'train', rail: 'train', railway: 'train', metro: 'train',
  boat: 'sea', ship: 'sea', ferry: 'sea', sea: 'sea', cruise: 'sea', sail: 'sea',
  walk: 'walk', walking: 'walk', foot: 'walk', hike: 'walk', bike: 'walk', bicycle: 'walk', cycle: 'walk', cycling: 'walk',
  skip: 'jump', jump: 'jump',
};
const modeWord = (w: string): TransportMode | undefined => MODE_WORDS[w.toLowerCase()];

/** "Sofia -train" / "Sofia - train" / "Sofia (train)" → name + mode. Hyphenated names stay whole. */
function withMode(part: string): PlaceItem {
  const t = part.replace(/^\s*(?:[*•·]|\d+[.)])\s*/, '').replace(/^\s*-\s+/, '').trim();
  const m = t.match(/^(.*?)\s*(?:[-–—]\s*([a-z]+)|\(\s*([a-z]+)\s*\))\s*$/i);
  const mode = m && modeWord(m[2] ?? m[3]);
  return mode && m[1].trim() ? { name: m[1].trim(), mode } : { name: t };
}

/** Every city and country name we know, folded, for splitting space-separated lists. */
let knownNames: Set<string> | null = null;
function isKnownName(q: string): boolean {
  if (!knownNames) {
    knownNames = new Set<string>();
    for (const { key, alt } of index) {
      knownNames.add(key);
      if (alt) knownNames.add(alt);
    }
    for (const cc of countryCities.keys()) knownNames.add(fold(countryName(cc)));
    for (const k of Object.keys(ALIASES)) knownNames.add(k);
  }
  return knownNames.has(fold(q));
}

/**
 * Split typed or pasted text into trip stops.
 *
 * New lines, semicolons or commas separate places. Text with only spaces
 * (phones turn pasted line breaks into spaces) is split by matching the
 * longest known city or country names, so "North Macedonia Kosovo" is two
 * places. It counts as a list only when at least two names are recognised.
 */
export function parsePlaceList(text: string): PlaceItem[] {
  const t = text.trim();
  if (!t) return [];
  // A single "lat, lng" pair is one place, not two.
  if (!/[\n;]/.test(t) && parseCoords(t)) return [{ name: t }];
  if (/[\n;,]/.test(t)) {
    const parts = /[\n;]/.test(t) ? t.split(/[\n;]+/) : t.split(',');
    return parts.map(withMode).filter((p) => p.name);
  }

  // Space-separated: tokens, with "-train" style markers pulled out.
  type Tok = { word: string } | { mode: TransportMode };
  const toks: Tok[] = [];
  const raw = t.split(/\s+/);
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    const dashOnly = /^[-–—]$/.test(w) && raw[i + 1] && modeWord(raw[i + 1]);
    const lead = w.match(/^[-–—(]([a-z]+)\)?$/i);
    const tail = w.match(/^(.+?)[-–—]([a-z]+)$/i);
    if (dashOnly) {
      toks.push({ mode: modeWord(raw[++i])! });
    } else if (lead && modeWord(lead[1])) {
      toks.push({ mode: modeWord(lead[1])! });
    } else if (tail && modeWord(tail[2])) {
      toks.push({ word: tail[1] }, { mode: modeWord(tail[2])! });
    } else toks.push({ word: w });
  }

  const out: (PlaceItem & { known: boolean })[] = [];
  let i = 0;
  while (i < toks.length) {
    const tk = toks[i];
    if ('mode' in tk) {
      if (out.length) out[out.length - 1].mode = tk.mode;
      i++;
      continue;
    }
    let words: string[] = [];
    for (let j = i; j < toks.length && j < i + 5; j++) {
      const x = toks[j];
      if ('mode' in x) break;
      words.push(x.word);
    }
    let take = 0;
    for (let L = words.length; L >= 1; L--) {
      if (isKnownName(words.slice(0, L).join(' '))) {
        take = L;
        break;
      }
    }
    out.push({ name: words.slice(0, Math.max(1, take)).join(' '), known: take > 0 });
    i += Math.max(1, take);
  }
  const known = out.filter((p) => p.known).length;
  const isList = known >= 2 || (out.length === 1 && out[0].mode);
  return isList ? out.map(({ name, mode }) => (mode ? { name, mode } : { name })) : [{ name: t }];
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

/** Country name for a stop: its stored code, else the country of the nearest known city. */
export function stopCountry(w: { lng: number; lat: number; cc?: string }): string {
  const cc = w.cc || nearestCity(w.lng, w.lat, 80)?.cc;
  return cc ? countryName(cc) : '';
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
