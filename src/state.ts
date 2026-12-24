import { flagEmoji } from './geocode';
import { defaultVia } from './geo';
import type { Project, Segment, TransportMode, VideoSettings, Waypoint } from './types';

export const MODE_INFO: Record<TransportMode, { label: string; icon: string; color: string; dashed: boolean; speedKmh: number }> = {
  air: { label: 'Air', icon: '✈️', color: '#e8505b', dashed: true, speedKmh: 0 },
  car: { label: 'Car / Road', icon: '🚗', color: '#2f80ed', dashed: false, speedKmh: 0 },
  train: { label: 'Train', icon: '🚆', color: '#9b51e0', dashed: false, speedKmh: 0 },
  sea: { label: 'Sea / Boat', icon: '⛴️', color: '#00a3c4', dashed: true, speedKmh: 0 },
  walk: { label: 'Walk / Bike', icon: '🚶', color: '#27ae60', dashed: true, speedKmh: 0 },
  jump: { label: 'Jump / Invisible', icon: '', color: '#999999', dashed: false, speedKmh: 0 },
};

export const MAP_STYLES: { id: string; label: string; url: string; dark?: boolean }[] = [
  { id: 'ofm-liberty', label: 'OpenFreeMap · Liberty', url: 'https://tiles.openfreemap.org/styles/liberty' },
  { id: 'ofm-bright', label: 'OpenFreeMap · Bright', url: 'https://tiles.openfreemap.org/styles/bright' },
  { id: 'ofm-positron', label: 'OpenFreeMap · Positron', url: 'https://tiles.openfreemap.org/styles/positron' },
  { id: 'ofm-dark', label: 'OpenFreeMap · Dark', url: 'https://tiles.openfreemap.org/styles/dark', dark: true },
  { id: 'ofm-fiord', label: 'OpenFreeMap · Fiord', url: 'https://tiles.openfreemap.org/styles/fiord', dark: true },
  { id: 'carto-voyager', label: 'CARTO · Voyager', url: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json' },
  { id: 'carto-positron', label: 'CARTO · Positron', url: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json' },
  { id: 'carto-dark', label: 'CARTO · Dark Matter', url: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', dark: true },
  { id: 'carto-raster', label: 'CARTO · Voyager (raster)', url: 'raster:voyager' },
];

export const uid = () => Math.random().toString(36).slice(2, 10);

export const DEFAULT_SETTINGS: VideoSettings = {
  title: 'My Trip',
  subtitle: '',
  aspect: '16:9',
  resolution: 1080,
  fps: 30,
  mapStyle: 'ofm-liberty',
  globe: false,
  camera: 'follow',
  pitch: 0,
  stopZoom: 6,
  intro: 2.5,
  outro: 3,
  showLabels: true,
  showFuturePath: false,
  showStats: true,
  labelTheme: 'light',
  bitrateMbps: 12,
};

export function makeWaypoint(p: Partial<Waypoint> & { lng: number; lat: number; name: string }, cc = ''): Waypoint {
  return {
    id: uid(),
    label: p.name,
    emoji: flagEmoji(cc),
    dwell: 1.5,
    ...p,
  };
}

export function makeSegment(from: Waypoint, to: Waypoint | undefined, mode: TransportMode = 'air'): Segment {
  const info = MODE_INFO[mode];
  return {
    fromId: from.id,
    mode,
    color: info.color,
    width: 4,
    dashed: info.dashed,
    duration: 4,
    icon: '',
    pathSource: 'auto',
    via: mode === 'sea' && to ? [defaultVia([from.lng, from.lat], [to.lng, to.lat])] : [],
  };
}

function demoProject(): Project {
  const w = [
    makeWaypoint({ name: 'Lisbon', lng: -9.1333, lat: 38.7167 }, 'PT'),
    makeWaypoint({ name: 'Madrid', lng: -3.7026, lat: 40.4165 }, 'ES'),
    makeWaypoint({ name: 'Paris', lng: 2.3488, lat: 48.8534 }, 'FR'),
    makeWaypoint({ name: 'New York', lng: -74.006, lat: 40.7143 }, 'US'),
  ];
  const segs: Record<string, Segment> = {};
  segs[w[0].id] = { ...makeSegment(w[0], w[1], 'car'), duration: 4 };
  segs[w[1].id] = { ...makeSegment(w[1], w[2], 'train'), duration: 4 };
  segs[w[2].id] = { ...makeSegment(w[2], w[3], 'air'), duration: 5 };
  return { version: 1, waypoints: w, segments: segs, settings: { ...DEFAULT_SETTINGS, title: 'Europe → America' } };
}

/** Make any partial / older project well-formed. */
export function normalize(p: Partial<Project>): Project {
  const waypoints = (p.waypoints ?? []).filter((w) => Number.isFinite(w?.lng) && Number.isFinite(w?.lat));
  const segments: Record<string, Segment> = {};
  waypoints.forEach((w, i) => {
    const next = waypoints[i + 1];
    const existing = p.segments?.[w.id];
    segments[w.id] = existing ? { ...makeSegment(w, next, existing.mode), ...existing, fromId: w.id } : makeSegment(w, next);
  });
  return { version: 1, waypoints, segments, settings: { ...DEFAULT_SETTINGS, ...(p.settings ?? {}) } };
}

type Listener = (p: Project, opts: { structural: boolean }) => void;

const SAVE_KEY = 'tmv:project:v1';

class Store {
  project: Project;
  private listeners = new Set<Listener>();
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private saveTimer = 0;
  private lastSnapshotAt = 0;

  constructor() {
    let loaded: Project | null = null;
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) loaded = normalize(JSON.parse(raw));
    } catch {
      loaded = null;
    }
    this.project = loaded ?? demoProject();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Mutate the project. `structural` changes (add/remove/reorder/mode) re-render the
   * sidebar; plain field edits do not, so text inputs keep focus.
   */
  update(fn: (p: Project) => void, opts: { structural?: boolean; history?: boolean } = {}) {
    const snap = JSON.stringify(this.project);
    const now = Date.now();
    // Coalesce rapid edits (typing, slider drags) into one undo step.
    if (opts.history !== false && (opts.structural || now - this.lastSnapshotAt > 800)) {
      this.undoStack.push(snap);
      if (this.undoStack.length > 80) this.undoStack.shift();
      this.redoStack = [];
    }
    this.lastSnapshotAt = now;
    fn(this.project);
    this.project = normalize(this.project);
    this.emit(!!opts.structural);
  }

  replace(p: Project) {
    this.undoStack.push(JSON.stringify(this.project));
    this.redoStack = [];
    this.project = normalize(p);
    this.emit(true);
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify(this.project));
    this.project = normalize(JSON.parse(prev));
    this.emit(true);
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.project));
    this.project = normalize(JSON.parse(next));
    this.emit(true);
  }

  private emit(structural: boolean) {
    for (const l of this.listeners) l(this.project, { structural });
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify(this.project));
      } catch {
        /* storage full — ignore */
      }
    }, 300);
  }
}

export const store = new Store();

/** Load the demo route but keep the user's current format / style settings. */
export function resetToDemo() {
  const demo = demoProject();
  demo.settings = { ...store.project.settings, title: demo.settings.title, subtitle: '' };
  store.replace(demo);
}

export function exportDimensions(s: VideoSettings): { width: number; height: number } {
  const [aw, ah] = s.aspect.split(':').map(Number);
  const short = s.resolution;
  const even = (n: number) => Math.round(n / 2) * 2;
  return aw >= ah ? { width: even((short * aw) / ah), height: short } : { width: short, height: even((short * ah) / aw) };
}
