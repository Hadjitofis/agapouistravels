import { gpx, kml, tcx } from '@tmcw/togeojson';
import { nearestCity, flagEmoji } from './geocode';
import { haversine } from './geo';
import { makeSegment, makeWaypoint } from './state';
import type { LngLat, Project, TransportMode } from './types';

export interface ImportSummary {
  points: number;
  tracks: number;
}

function toCollection(text: string, name: string): GeoJSON.FeatureCollection {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'geojson' || ext === 'json') {
    const data = JSON.parse(text);
    if (data.type === 'FeatureCollection') return data;
    if (data.type === 'Feature') return { type: 'FeatureCollection', features: [data] };
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: data }] };
  }
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('Could not parse the XML file.');
  if (ext === 'gpx') return gpx(doc) as GeoJSON.FeatureCollection;
  if (ext === 'kml') return kml(doc) as GeoJSON.FeatureCollection;
  if (ext === 'tcx') return tcx(doc) as GeoJSON.FeatureCollection;
  throw new Error(`Unsupported file type .${ext}`);
}

function linesOf(g: GeoJSON.Geometry | null): LngLat[][] {
  if (!g) return [];
  switch (g.type) {
    case 'LineString':
      return [g.coordinates.map((c) => [c[0], c[1]] as LngLat)];
    case 'MultiLineString':
      return g.coordinates.map((l) => l.map((c) => [c[0], c[1]] as LngLat));
    case 'Polygon':
      return [g.coordinates[0].map((c) => [c[0], c[1]] as LngLat)];
    case 'GeometryCollection':
      return g.geometries.flatMap(linesOf);
    default:
      return [];
  }
}

function pointsOf(g: GeoJSON.Geometry | null): LngLat[] {
  if (!g) return [];
  if (g.type === 'Point') return [[g.coordinates[0], g.coordinates[1]]];
  if (g.type === 'MultiPoint') return g.coordinates.map((c) => [c[0], c[1]] as LngLat);
  if (g.type === 'GeometryCollection') return g.geometries.flatMap(pointsOf);
  return [];
}

/** Guess a transport mode from average speed when the track has timestamps. */
function guessMode(f: GeoJSON.Feature, pts: LngLat[]): TransportMode {
  const times: string[] | undefined = (f.properties?.coordinateProperties?.times ?? f.properties?.coordTimes) as string[] | undefined;
  const flat = Array.isArray(times?.[0]) ? (times as unknown as string[][]).flat() : times;
  if (flat && flat.length > 1) {
    const dt = (Date.parse(flat[flat.length - 1]) - Date.parse(flat[0])) / 3600_000;
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]);
    const kmh = dt > 0 ? d / 1000 / dt : 0;
    if (kmh > 250) return 'air';
    if (kmh > 0 && kmh < 18) return 'walk';
  }
  return 'car';
}

function nameFor(p: LngLat, fallback: string) {
  const c = nearestCity(p[0], p[1]);
  return c ? { name: c.name, cc: c.cc } : { name: fallback, cc: '' };
}

/** Append the file's contents to the project: points become stops, tracks become custom-path segments. */
export function importIntoProject(project: Project, text: string, filename: string): ImportSummary {
  const fc = toCollection(text, filename);
  const summary: ImportSummary = { points: 0, tracks: 0 };
  const wps = project.waypoints;

  const addStop = (p: LngLat, name: string, cc: string) => {
    const last = wps[wps.length - 1];
    if (last && haversine([last.lng, last.lat], p) < 300) return last;
    const w = makeWaypoint({ name, lng: p[0], lat: p[1], emoji: flagEmoji(cc) }, cc);
    if (last) project.segments[last.id] = makeSegment(last, w, 'car');
    wps.push(w);
    return w;
  };

  for (const f of fc.features) {
    const props = (f.properties ?? {}) as Record<string, unknown>;
    const title = typeof props.name === 'string' ? props.name : '';

    for (const pts of linesOf(f.geometry)) {
      const clean = pts.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (clean.length < 2) continue;
      const a = clean[0];
      const b = clean[clean.length - 1];
      const na = nameFor(a, title || 'Start');
      const nb = nameFor(b, title ? `${title} (end)` : 'End');
      const from = addStop(a, na.name, na.cc);
      const to = makeWaypoint({ name: nb.name, lng: b[0], lat: b[1] }, nb.cc);
      const mode = guessMode(f, clean);
      // Thin very dense tracks.
      const step = Math.max(1, Math.floor(clean.length / 2000));
      const track = clean.filter((_, i) => i % step === 0 || i === clean.length - 1);
      project.segments[from.id] = {
        ...makeSegment(from, to, mode),
        pathSource: 'custom',
        track,
        duration: Math.min(12, Math.max(3, track.length / 300)),
      };
      wps.push(to);
      summary.tracks++;
    }

    for (const p of pointsOf(f.geometry)) {
      const n = title ? { name: title, cc: nearestCity(p[0], p[1])?.cc ?? '' } : nameFor(p, 'Stop');
      addStop(p, n.name, n.cc);
      summary.points++;
    }
  }
  if (!summary.points && !summary.tracks) throw new Error('No points or tracks found in this file.');
  return summary;
}
