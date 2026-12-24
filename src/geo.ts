import type { LngLat } from './types';

const R = 6371008.8; // mean earth radius (m)
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * D2R;
  const dLng = (b[0] - a[0]) * D2R;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * D2R) * Math.cos(b[1] * D2R) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function toVec([lng, lat]: LngLat): [number, number, number] {
  const la = lat * D2R;
  const lo = lng * D2R;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
}

function fromVec([x, y, z]: [number, number, number]): LngLat {
  return [Math.atan2(y, x) * R2D, Math.atan2(z, Math.hypot(x, y)) * R2D];
}

/** Great-circle arc via spherical linear interpolation. Longitudes are unwrapped (may exceed ±180). */
export function greatCircle(a: LngLat, b: LngLat, steps?: number): LngLat[] {
  const va = toVec(a);
  const vb = toVec(b);
  const dot = Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-9) return [a, b];
  const n = steps ?? Math.max(16, Math.min(256, Math.ceil(omega * R2D * 2)));
  const sinO = Math.sin(omega);
  const pts: LngLat[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const k1 = Math.sin((1 - t) * omega) / sinO;
    const k2 = Math.sin(t * omega) / sinO;
    pts.push(fromVec([k1 * va[0] + k2 * vb[0], k1 * va[1] + k2 * vb[1], k1 * va[2] + k2 * vb[2]]));
  }
  pts[0] = a;
  pts[n] = b;
  return unwrap(pts);
}

/** Make a line continuous across the antimeridian by allowing longitudes outside [-180, 180]. */
export function unwrap(pts: LngLat[], startLng?: number): LngLat[] {
  if (!pts.length) return pts;
  const out: LngLat[] = [];
  let offset = 0;
  if (startLng !== undefined) {
    offset = Math.round((startLng - pts[0][0]) / 360) * 360;
  }
  let prev = pts[0][0] + offset;
  out.push([prev, pts[0][1]]);
  for (let i = 1; i < pts.length; i++) {
    let lng = pts[i][0] + offset;
    while (lng - prev > 180) {
      lng -= 360;
      offset -= 360;
    }
    while (lng - prev < -180) {
      lng += 360;
      offset += 360;
    }
    out.push([lng, pts[i][1]]);
    prev = lng;
  }
  return out;
}

/** Centripetal-ish Catmull-Rom spline through the given points (planar lng/lat). */
export function catmullRom(points: LngLat[], samplesPerSpan = 32): LngLat[] {
  if (points.length < 3) {
    if (points.length === 2) return linear(points[0], points[1], samplesPerSpan);
    return points.slice();
  }
  const p = [points[0], ...points, points[points.length - 1]];
  const out: LngLat[] = [];
  for (let i = 1; i < p.length - 2; i++) {
    const [p0, p1, p2, p3] = [p[i - 1], p[i], p[i + 1], p[i + 2]];
    for (let s = 0; s < samplesPerSpan; s++) {
      const t = s / samplesPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (k: 0 | 1) =>
        0.5 *
        (2 * p1[k] +
          (-p0[k] + p2[k]) * t +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 +
          (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push([f(0), f(1)]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

export function linear(a: LngLat, b: LngLat, n = 32): LngLat[] {
  const out: LngLat[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/** Default control point for a sea route: perpendicular offset from the midpoint. */
export function defaultVia(a: LngLat, b: LngLat, bend = 0.2): LngLat {
  const bb = unwrap([a, b]);
  const mx = (bb[0][0] + bb[1][0]) / 2;
  const my = (bb[0][1] + bb[1][1]) / 2;
  const dx = bb[1][0] - bb[0][0];
  const dy = bb[1][1] - bb[0][1];
  return [mx - dy * bend, Math.max(-85, Math.min(85, my + dx * bend))];
}

/** A polyline with cumulative distances, for fast sampling by fraction of length. */
export class Path {
  readonly pts: LngLat[];
  readonly cum: number[];
  readonly length: number;

  constructor(pts: LngLat[]) {
    this.pts = pts.length ? pts : [[0, 0]];
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) {
      this.cum.push(this.cum[i - 1] + haversine(this.pts[i - 1], this.pts[i]));
    }
    this.length = this.cum[this.cum.length - 1];
  }

  private locate(f: number): { i: number; t: number } {
    const target = Math.max(0, Math.min(1, f)) * this.length;
    let lo = 0;
    let hi = this.cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= target) lo = mid;
      else hi = mid;
    }
    const span = this.cum[hi] - this.cum[lo];
    return { i: lo, t: span > 0 ? (target - this.cum[lo]) / span : 0 };
  }

  at(f: number): LngLat {
    if (this.pts.length === 1 || this.length === 0) return this.pts[0];
    const { i, t } = this.locate(f);
    const a = this.pts[i];
    const b = this.pts[Math.min(i + 1, this.pts.length - 1)];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** Line from the start up to fraction f. */
  slice(f: number): LngLat[] {
    if (f <= 0) return [this.pts[0]];
    if (f >= 1) return this.pts;
    const { i } = this.locate(f);
    return [...this.pts.slice(0, i + 1), this.at(f)];
  }

  /** Line from fraction f to the end. */
  rest(f: number): LngLat[] {
    if (f <= 0) return this.pts;
    if (f >= 1) return [this.pts[this.pts.length - 1]];
    const { i } = this.locate(f);
    return [this.at(f), ...this.pts.slice(i + 1)];
  }

  /** Line between fractions a and b (a < b). */
  between(a: number, b: number): LngLat[] {
    if (this.pts.length === 1 || this.length === 0) return [this.pts[0], this.pts[0]];
    const lo = Math.max(0, a) * this.length;
    const hi = Math.min(1, b) * this.length;
    const out: LngLat[] = [this.at(a)];
    for (let i = 0; i < this.pts.length; i++) if (this.cum[i] > lo && this.cum[i] < hi) out.push(this.pts[i]);
    out.push(this.at(b));
    return out;
  }

  bounds(): [LngLat, LngLat] {
    return boundsOf(this.pts);
  }
}

export function boundsOf(pts: LngLat[]): [LngLat, LngLat] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}

/** Compass bearing in degrees from a to b. */
export function bearing(a: LngLat, b: LngLat): number {
  const la1 = a[1] * D2R;
  const la2 = b[1] * D2R;
  const dl = (b[0] - a[0]) * D2R;
  const y = Math.sin(dl) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dl);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

// --- Web Mercator helpers for smooth camera interpolation ---
export function mercX(lng: number): number {
  return (lng + 180) / 360;
}
export function mercY(lat: number): number {
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
export function unmercX(x: number): number {
  return x * 360 - 180;
}
export function unmercY(y: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * R2D);
}

/** Zoom level that fits the bounds into a viewport of w×h CSS pixels with padding. */
export function fitZoom(b: [LngLat, LngLat], w: number, h: number, pad = 0.18, maxZoom = 14): number {
  const dx = Math.abs(mercX(b[1][0]) - mercX(b[0][0]));
  const dy = Math.abs(mercY(b[0][1]) - mercY(b[1][1]));
  const usableW = w * (1 - 2 * pad);
  const usableH = h * (1 - 2 * pad);
  const zx = dx > 0 ? Math.log2(usableW / (512 * dx)) : maxZoom;
  const zy = dy > 0 ? Math.log2(usableH / (512 * dy)) : maxZoom;
  return Math.max(0.3, Math.min(maxZoom, zx, zy));
}

export function boundsCenter(b: [LngLat, LngLat]): LngLat {
  const x = (mercX(b[0][0]) + mercX(b[1][0])) / 2;
  const y = (mercY(b[0][1]) + mercY(b[1][1])) / 2;
  return [unmercX(x), unmercY(y)];
}

export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  if (m < 100_000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000).toLocaleString()} km`;
}

/** Parse "lat, lng" (or "lat lng") — returns null when it isn't a coordinate pair. */
export function parseCoords(q: string): LngLat | null {
  const m = q
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*°?\s*([NS])?\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*°?\s*([EW])?$/i);
  if (!m) return null;
  let lat = parseFloat(m[1]);
  let lng = parseFloat(m[3]);
  if (m[2]?.toUpperCase() === 'S') lat = -Math.abs(lat);
  if (m[4]?.toUpperCase() === 'W') lng = -Math.abs(lng);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return [lng, lat];
}

export const easeInOut = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export const easeInOutSine = (t: number): number => -(Math.cos(Math.PI * t) - 1) / 2;
export const clamp01 = (t: number): number => Math.max(0, Math.min(1, t));
