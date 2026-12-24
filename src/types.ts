export type LngLat = [number, number];

export type TransportMode = 'air' | 'car' | 'bus' | 'train' | 'sea' | 'walk' | 'jump';

/** How a segment's path is produced. `auto` picks per mode (road routing for car/walk, arcs for air...). */
export type PathSource = 'auto' | 'straight' | 'custom';

export interface Waypoint {
  id: string;
  name: string;
  label: string;
  lng: number;
  lat: number;
  /** Seconds the camera rests at this stop. */
  dwell: number;
  /** ISO country code, when known from search (otherwise looked up from the nearest city). */
  cc?: string;
}

export interface Segment {
  /** Segments are keyed by the id of the waypoint they start from. */
  fromId: string;
  mode: TransportMode;
  color: string;
  width: number;
  dashed: boolean;
  /** Travel time in seconds (used when autoDuration is off). */
  duration: number;
  /** Derive the travel time from the distance. */
  autoDuration: boolean;
  pathSource: PathSource;
  /** Sea / custom curve control points between start and end. */
  via: LngLat[];
  /** Imported GPS track; used when pathSource === 'custom'. */
  track?: LngLat[];
}

export type CameraMode = 'follow' | 'overview' | 'cinematic';

export interface VideoSettings {
  title: string;
  subtitle: string;
  aspect: '16:9' | '9:16' | '1:1' | '4:5';
  resolution: 720 | 1080 | 1440;
  fps: 24 | 30 | 60;
  mapStyle: string;
  globe: boolean;
  camera: CameraMode;
  pitch: number;
  stopZoom: number;
  intro: number;
  outro: number;
  showLabels: boolean;
  showFuturePath: boolean;
  /** Keep the route hidden while travelling and reveal it in the final overview. */
  routeAtEnd: boolean;
  /** Line colour chosen for each way of travel; new legs of that type use it. */
  modeColors: Partial<Record<TransportMode, string>>;
  showStats: boolean;
  labelTheme: 'light' | 'dark';
  bitrateMbps: number;
  /** Playback speed of the whole video (0.5–2): 2 = twice as fast / half as long. */
  speed: number;
}

export interface Project {
  version: 5;
  waypoints: Waypoint[];
  segments: Record<string, Segment>;
  settings: VideoSettings;
}

export interface GeoResult {
  name: string;
  detail: string;
  lng: number;
  lat: number;
  cc: string;
  source: 'offline' | 'nominatim' | 'coords';
}
