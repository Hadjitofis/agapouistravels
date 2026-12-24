import citiesRaw from './data/cities.json';
import { parseCoords } from './geo';
import type { GeoResult } from './types';

type CityTuple = [string, string, string, number, number, number];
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

export function flagEmoji(cc: string): string {
  if (!/^[a-z]{2}$/i.test(cc)) return '';
  return String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const index = cities.map((c) => ({ c, key: fold(c[0]), alt: c[1] ? fold(c[1]) : '' }));

export function searchOffline(q: string, limit = 8): GeoResult[] {
  const f = fold(q.trim());
  if (!f) return [];
  const scored: { s: number; c: CityTuple }[] = [];
  for (const { c, key, alt } of index) {
    let s = -1;
    if (key === f || alt === f) s = 3;
    else if (key.startsWith(f) || alt.startsWith(f)) s = 2;
    else if (f.length >= 3 && (key.includes(f) || alt.includes(f))) s = 1;
    if (s >= 0) scored.push({ s, c });
  }
  scored.sort((a, b) => b.s - a.s || b.c[5] - a.c[5]);
  return scored.slice(0, limit).map(({ c }) => ({
    name: c[0],
    detail: countryName(c[2]),
    lng: c[4],
    lat: c[3],
    cc: c[2],
    source: 'offline' as const,
  }));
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

/** Nearest bundled city to a point (used to name imported / dropped points). */
export function nearestCity(lng: number, lat: number, maxKm = 40): GeoResult | null {
  let best: CityTuple | null = null;
  let bestD = Infinity;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  for (const c of cities) {
    const dx = (c[4] - lng) * cosLat;
    const dy = c[3] - lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (!best || Math.sqrt(bestD) * 111 > maxKm) return null;
  return { name: best[0], detail: countryName(best[2]), lng: best[4], lat: best[3], cc: best[2], source: 'offline' };
}
