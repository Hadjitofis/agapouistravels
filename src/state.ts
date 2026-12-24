import { defaultVia } from './geo';
import type { IconName } from './icons';
import type { Project, Segment, TransportMode, VideoSettings, Waypoint } from './types';

export const MODE_INFO: Record<TransportMode, { label: string; verb: string; icon: IconName; color: string; dashed: boolean }> = {
  air: { label: 'Flight', verb: 'Fly', icon: 'Plane', color: '#540b0e', dashed: false },
  car: { label: 'Drive', verb: 'Drive', icon: 'Car', color: '#335c67', dashed: false },
  bus: { label: 'Bus', verb: 'Ride', icon: 'BusFront', color: '#9e2a2b', dashed: false },
  train: { label: 'Train', verb: 'Train', icon: 'TrainFront', color: '#e09f3e', dashed: false },
  sea: { label: 'Boat', verb: 'Sail', icon: 'Ship', color: '#9e2a2b', dashed: false },
  walk: { label: 'Walk / Bike', verb: 'Walk', icon: 'Bike', color: '#335c67', dashed: false },
  jump: { label: 'Skip ahead', verb: 'Skip', icon: 'Sparkles', color: '#9ca3af', dashed: false },
};

/** Brand palette: Night Bordeaux, Brown Red, Honey Bronze, Dark Slate Grey, Vanilla Custard. */
export const PALETTE = {
  nightBordeaux: '#540b0e',
  brownRed: '#9e2a2b',
  honeyBronze: '#e09f3e',
  darkSlateGrey: '#335c67',
  vanillaCustard: '#fff3b0',
};

/** Route colour presets offered in the editor. */
export const COLOR_PRESETS = ['#540b0e', '#9e2a2b', '#e09f3e', '#335c67', '#fff3b0', '#1b1f2a'];

/** Default colours used before the palette change, so old trips can be migrated. */
const LEGACY_DEFAULT_COLORS = new Set(['#ef4b5c', '#e8505b', '#2f7cf6', '#2f80ed', '#8b5cf6', '#9b51e0', '#0ea5b7', '#00a3c4', '#22a35a', '#27ae60', '#999999']);

export const SPEED_PRESETS = [0.5, 1, 1.5, 2];
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;

/**
 * Travel time from distance. Strongly compressed (logarithmic) so that long hops
 * don't drag: 100 km ≈ 1.4 s, 400 km ≈ 1.6 s, 2,000 km ≈ 2.0 s, 10,000 km ≈ 2.5 s.
 */
export function autoTravelSeconds(meters: number): number {
  const km = Math.max(0, meters / 1000);
  const s = 1.2 + 0.7 * Math.log10(1 + km / 150);
  return Math.max(0.8, Math.min(4, s));
}

export const MAP_STYLES: { id: string; label: string; url: string; swatch: [land: string, water: string, road: string] }[] = [
  { id: 'ofm-liberty', label: 'Classic', url: 'https://tiles.openfreemap.org/styles/liberty', swatch: ['#f3efe6', '#9cc3ec', '#e9ac77'] },
  { id: 'carto-voyager', label: 'Voyager', url: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json', swatch: ['#f5f3ef', '#aad3df', '#f6cf80'] },
  { id: 'ofm-bright', label: 'Bright', url: 'https://tiles.openfreemap.org/styles/bright', swatch: ['#f8f4f0', '#8fd0ec', '#ffcc88'] },
  { id: 'ofm-positron', label: 'Soft light', url: 'https://tiles.openfreemap.org/styles/positron', swatch: ['#f2f3f0', '#c4cdd2', '#ffffff'] },
  { id: 'carto-positron', label: 'Paper', url: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json', swatch: ['#fafaf8', '#d4dadc', '#e4e4e4'] },
  { id: 'ofm-fiord', label: 'Blue night', url: 'https://tiles.openfreemap.org/styles/fiord', swatch: ['#45516e', '#2f3a52', '#6a7896'] },
  { id: 'ofm-dark', label: 'Dark', url: 'https://tiles.openfreemap.org/styles/dark', swatch: ['#2a2b2f', '#141518', '#4a4d55'] },
  { id: 'carto-dark', label: 'Midnight', url: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json', swatch: ['#262626', '#0d0d0d', '#3d3d3d'] },
  { id: 'carto-raster', label: 'Simple', url: 'raster:voyager', swatch: ['#f4f1ea', '#b4d6e3', '#f3d39a'] },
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
  intro: 2,
  outro: 2.5,
  showLabels: true,
  showFuturePath: false,
  routeAtEnd: false,
  modeColors: {},
  showStats: true,
  labelTheme: 'light',
  bitrateMbps: 12,
  speed: 1,
};

export function makeWaypoint(p: Partial<Waypoint> & { lng: number; lat: number; name: string }): Waypoint {
  return {
    id: uid(),
    label: p.name,
    dwell: 0.5,
    ...p,
  };
}

/** The project's chosen colour per way of travel (kept in sync by normalize). */
let modeColorOverrides: Partial<Record<TransportMode, string>> = {};

/** Line colour for a new leg of this type: the trip's choice, else the default. */
export function modeColor(mode: TransportMode): string {
  return modeColorOverrides[mode] ?? MODE_INFO[mode].color;
}

/** Colour every leg of one type, and remember it for new legs of that type. */
export function setModeColor(mode: TransportMode, color: string) {
  store.update(
    (p) => {
      p.settings.modeColors = { ...p.settings.modeColors, [mode]: color };
      for (const sg of Object.values(p.segments)) if (sg.mode === mode) sg.color = color;
    },
    { structural: true },
  );
}

/** Default route line thickness, in video pixels at 1080p. */
export const DEFAULT_WIDTH = 1.75;

export function makeSegment(from: Waypoint, to: Waypoint | undefined, mode: TransportMode = 'air'): Segment {
  const info = MODE_INFO[mode];
  return {
    fromId: from.id,
    mode,
    color: modeColor(mode),
    width: DEFAULT_WIDTH,
    dashed: info.dashed,
    duration: 2,
    autoDuration: true,
    pathSource: 'auto',
    via: mode === 'sea' && to ? [defaultVia([from.lng, from.lat], [to.lng, to.lat])] : [],
  };
}

function demoProject(): Project {
  const w = [
    makeWaypoint({ name: 'Lisbon', lng: -9.1333, lat: 38.7167 }),
    makeWaypoint({ name: 'Madrid', lng: -3.7026, lat: 40.4165 }),
    makeWaypoint({ name: 'Paris', lng: 2.3488, lat: 48.8534 }),
    makeWaypoint({ name: 'New York', lng: -74.006, lat: 40.7143 }),
  ];
  const segs: Record<string, Segment> = {};
  segs[w[0].id] = makeSegment(w[0], w[1], 'car');
  segs[w[1].id] = makeSegment(w[1], w[2], 'train');
  segs[w[2].id] = makeSegment(w[2], w[3], 'air');
  return { version: 5, waypoints: w, segments: segs, settings: { ...DEFAULT_SETTINGS, title: 'Europe → America' } };
}

/** Make any partial / older project well-formed. */
export function normalize(p: Partial<Project>): Project {
  const chosen = (p.settings as Partial<VideoSettings> | undefined)?.modeColors ?? {};
  modeColorOverrides = Object.fromEntries(
    Object.entries(chosen).filter(([m, c]) => m in MODE_INFO && typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)),
  );
  const waypoints = (p.waypoints ?? [])
    .filter((w) => Number.isFinite(w?.lng) && Number.isFinite(w?.lat))
    // v3 halved the stay at each stop; older saved trips are halved too.
    .map(({ id, name, label, lng, lat, dwell, cc }) => ({
      id,
      name,
      label: label ?? name,
      lng,
      lat,
      dwell: (p.version ?? 1) < 3 ? (dwell ?? 1) / 2 : dwell ?? 0.5,
      ...(cc ? { cc } : {}),
    }));
  const legacy = (p.version ?? 1) < 2;
  const segments: Record<string, Segment> = {};
  waypoints.forEach((w, i) => {
    const next = waypoints[i + 1];
    const existing = p.segments?.[w.id] as (Segment & { icon?: string }) | undefined;
    if (existing) {
      const { icon: _legacyIcon, ...rest } = existing;
      segments[w.id] = {
        ...makeSegment(w, next, existing.mode),
        ...rest,
        // Projects saved before automatic timing existed switch to it.
        autoDuration: existing.autoDuration ?? true,
        fromId: w.id,
      };
      if (legacy) {
        // v1 → v2: palette colours and solid lines by default.
        const sg = segments[w.id];
        if (LEGACY_DEFAULT_COLORS.has(sg.color.toLowerCase())) sg.color = MODE_INFO[sg.mode].color;
        sg.dashed = false;
      }
      // v4/v5: thinner lines; earlier defaults (4px, then 1.5px) become the current one.
      const oldDefaults = (p.version ?? 1) < 4 ? [4] : (p.version ?? 1) < 5 ? [1.5] : [];
      if (oldDefaults.includes(segments[w.id].width)) segments[w.id].width = DEFAULT_WIDTH;
      if (!MODE_INFO[segments[w.id].mode]) segments[w.id].mode = 'air';
    } else segments[w.id] = makeSegment(w, next);
  });
  const { pace, ...settings } = { ...DEFAULT_SETTINGS, ...(p.settings ?? {}) } as VideoSettings & { pace?: number };
  // The old "pace" setting becomes the overall speed.
  if (p.settings && (p.settings as { speed?: number }).speed === undefined && pace) settings.speed = pace;
  settings.speed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, +settings.speed || 1));
  // v5: lines are drawn while travelling again by default.
  if ((p.version ?? 1) < 5) settings.routeAtEnd = false;
  settings.modeColors = { ...modeColorOverrides };
  return { version: 5, waypoints, segments, settings };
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
    this.project = loaded ?? { version: 5, waypoints: [], segments: {}, settings: { ...DEFAULT_SETTINGS } };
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
