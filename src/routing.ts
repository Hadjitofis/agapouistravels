import { catmullRom, defaultVia, greatCircle, linear, unwrap } from './geo';
import type { LngLat, Segment, Waypoint } from './types';

/**
 * Keyless public routing servers.
 * - router.project-osrm.org: OSRM demo (car only).
 * - routing.openstreetmap.de: FOSSGIS-hosted OSRM (car / bike / foot).
 */
const ENDPOINTS = {
  car: ['https://router.project-osrm.org/route/v1/driving/', 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'],
  walk: ['https://routing.openstreetmap.de/routed-foot/route/v1/foot/'],
} as const;

const CACHE_KEY = 'tmv:routes:v1';
const CACHE_MAX = 60;
const MAX_POINTS = 1500;

type RouteCache = Record<string, { t: number; pts: LngLat[] }>;
let cache: RouteCache = {};
try {
  cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
} catch {
  cache = {};
}

function persist() {
  const entries = Object.entries(cache).sort((a, b) => b[1].t - a[1].t);
  cache = Object.fromEntries(entries.slice(0, CACHE_MAX));
  for (let n = entries.length; n > 0; n = Math.floor(n * 0.7)) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
      return;
    } catch {
      // Quota exceeded: drop the oldest third and retry.
      cache = Object.fromEntries(Object.entries(cache).slice(0, Math.floor(n * 0.7)));
    }
  }
}

let last = 0;
let chain: Promise<unknown> = Promise.resolve();
function throttle<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(async () => {
    const wait = last + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    return fn();
  });
  chain = p.catch(() => undefined);
  return p;
}

function downsample(pts: LngLat[]): LngLat[] {
  if (pts.length <= MAX_POINTS) return pts;
  const step = pts.length / MAX_POINTS;
  const out: LngLat[] = [];
  for (let i = 0; i < MAX_POINTS - 1; i++) out.push(pts[Math.floor(i * step)]);
  out.push(pts[pts.length - 1]);
  return out;
}

const r5 = (n: number) => n.toFixed(5);
const cacheKey = (profile: string, a: LngLat, b: LngLat) => `${profile}:${r5(a[0])},${r5(a[1])};${r5(b[0])},${r5(b[1])}`;

export function cachedRoute(profile: 'car' | 'walk', a: LngLat, b: LngLat): LngLat[] | null {
  return cache[cacheKey(profile, a, b)]?.pts ?? null;
}

/** Fetch a road route; resolves null on any failure (offline, rate-limited, no route). */
export async function fetchRoute(profile: 'car' | 'walk', a: LngLat, b: LngLat): Promise<LngLat[] | null> {
  const key = cacheKey(profile, a, b);
  if (cache[key]) return cache[key].pts;
  const coords = `${r5(a[0])},${r5(a[1])};${r5(b[0])},${r5(b[1])}`;
  for (const base of ENDPOINTS[profile]) {
    try {
      const pts = await throttle(async () => {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 12000);
        try {
          const res = await fetch(`${base}${coords}?overview=full&geometries=geojson&steps=false`, { signal: ctl.signal });
          if (!res.ok) return null;
          const data = await res.json();
          if (data.code !== 'Ok' || !data.routes?.length) return null;
          return data.routes[0].geometry.coordinates as LngLat[];
        } finally {
          clearTimeout(timer);
        }
      });
      if (pts && pts.length > 1) {
        const clean = downsample(unwrap(pts, a[0]));
        cache[key] = { t: Date.now(), pts: clean };
        persist();
        return clean;
      }
    } catch {
      /* try next endpoint */
    }
  }
  return null;
}

export function routingProfile(seg: Segment): 'car' | 'walk' | null {
  if (seg.pathSource !== 'auto') return null;
  if (seg.mode === 'car' || seg.mode === 'bus') return 'car';
  if (seg.mode === 'walk') return 'walk';
  return null;
}

/**
 * Synchronous geometry for a segment. Road modes use the cached route if present,
 * otherwise fall back to a geodesic line (the caller schedules fetchRoute in the background).
 */
export function segmentGeometry(seg: Segment, from: Waypoint, to: Waypoint): { pts: LngLat[]; pending: boolean } {
  const a: LngLat = [from.lng, from.lat];
  const b: LngLat = [to.lng, to.lat];
  if (seg.pathSource === 'custom' && seg.track && seg.track.length > 1) {
    return { pts: unwrap(seg.track, a[0]), pending: false };
  }
  if (seg.mode === 'sea' || (seg.pathSource === 'custom' && seg.via.length)) {
    const via = seg.via.length ? seg.via : [defaultVia(a, b)];
    const ctrl = unwrap([a, ...via, b]);
    return { pts: catmullRom(ctrl, 48), pending: false };
  }
  if (seg.mode === 'jump') return { pts: unwrap(linear(a, b, 8)), pending: false };
  const profile = routingProfile(seg);
  if (profile) {
    const cached = cachedRoute(profile, a, b);
    if (cached) return { pts: cached, pending: false };
    return { pts: greatCircle(a, b), pending: true };
  }
  return { pts: greatCircle(a, b), pending: false };
}
