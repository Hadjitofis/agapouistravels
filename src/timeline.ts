import {
  Path,
  bearing,
  boundsCenter,
  boundsOf,
  clamp01,
  easeInOut,
  easeInOutSine,
  fitZoom,
  mercX,
  mercY,
  unmercX,
  unmercY,
} from './geo';
import { MODE_INFO, autoTravelSeconds } from './state';
import type { IconName } from './icons';
import type { LngLat, Project, Segment, TransportMode, Waypoint } from './types';

export interface BuiltSegment {
  seg: Segment;
  from: Waypoint;
  to: Waypoint;
  path: Path;
  /** Seconds on the timeline. */
  start: number;
  end: number;
  /** Fit zoom for the segment. */
  zoom: number;
  center: LngLat;
  bearing: number;
}

export interface BuiltStop {
  wp: Waypoint;
  pos: LngLat;
  /** When the traveller arrives at / leaves this stop. */
  arrive: number;
  leave: number;
}

export interface Camera {
  center: LngLat;
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface Frame {
  t: number;
  camera: Camera;
  /** Progress 0..1 of each segment (index-aligned with timeline.segments). */
  progress: number[];
  head: { pos: LngLat; mode: TransportMode; icon: IconName; color: string; dir: LngLat; progress: number } | null;
  /** Label visibility 0..1 and "pop" animation 0..1 for each stop. */
  labels: { alpha: number; pop: number }[];
  titleAlpha: number;
  distance: number;
  activeIndex: number;
}

export interface Timeline {
  stops: BuiltStop[];
  segments: BuiltSegment[];
  duration: number;
  /** Intro length after the speed setting is applied. */
  intro: number;
  overview: Camera;
  /** When the last stop is reached and the camera starts pulling back. */
  tripEnd: number;
  /** How long the camera takes to pull back to the overview. */
  pullBack: number;
  totalDistance: number;
  frameAt(t: number): Frame;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function mixCenter(a: LngLat, b: LngLat, t: number): LngLat {
  return [unmercX(lerp(mercX(a[0]), mercX(b[0]), t)), unmercY(lerp(mercY(a[1]), mercY(b[1]), t))];
}

function mixBearing(a: number, b: number, t: number): number {
  let d = ((b - a + 540) % 360) - 180;
  return a + d * t;
}

function mixCam(a: Camera, b: Camera, t: number): Camera {
  // Zooming out while panning feels better when the zoom leads: ease zoom with a bump.
  return {
    center: mixCenter(a.center, b.center, t),
    zoom: lerp(a.zoom, b.zoom, t),
    bearing: mixBearing(a.bearing, b.bearing, t),
    pitch: lerp(a.pitch, b.pitch, t),
  };
}

export function buildTimeline(
  project: Project,
  geometry: (seg: Segment, from: Waypoint, to: Waypoint) => LngLat[],
  viewport: { width: number; height: number },
): Timeline {
  const { waypoints, settings: s } = project;
  const { width: vw, height: vh } = viewport;
  const stops: BuiltStop[] = [];
  const segments: BuiltSegment[] = [];

  // Keep longitudes continuous along the whole trip so the camera never spins around the globe.
  // Speed scales every part of the video: intro, stays, travel and ending.
  const speed = Math.max(0.25, Math.min(4, s.speed || 1));
  const intro = s.intro / speed;
  const outro = s.outro / speed;
  let t = intro;
  let lngOffset = 0;
  let totalDistance = 0;
  const allPts: LngLat[] = [];

  waypoints.forEach((wp, i) => {
    const pos: LngLat = [wp.lng + lngOffset, wp.lat];
    const arrive = t;
    t += Math.max(0, wp.dwell) / speed;
    stops.push({ wp, pos, arrive, leave: t });
    allPts.push(pos);
    const next = waypoints[i + 1];
    if (!next) return;
    const seg = project.segments[wp.id];
    let pts = geometry(seg, wp, next).map((p) => [p[0] + lngOffset, p[1]] as LngLat);
    // Re-align the path start with the (possibly offset) stop position.
    const shift = Math.round((pos[0] - pts[0][0]) / 360) * 360;
    if (shift) pts = pts.map((p) => [p[0] + shift, p[1]] as LngLat);
    const endLng = pts[pts.length - 1][0];
    lngOffset = Math.round((endLng - next.lng) / 360) * 360;
    const path = new Path(pts);
    const b = path.bounds();
    const dur = (seg.autoDuration ? autoTravelSeconds(path.length) : Math.max(0.2, seg.duration)) / speed;
    segments.push({
      seg,
      from: wp,
      to: next,
      path,
      start: t,
      end: t + dur,
      zoom: fitZoom(b, vw, vh, 0.15, s.stopZoom),
      center: boundsCenter(b),
      bearing: bearing(pts[0], pts[pts.length - 1]),
    });
    if (seg.mode !== 'jump') totalDistance += path.length;
    allPts.push(...pts);
    t += dur;
  });

  const tripEnd = t;
  const duration = tripEnd + outro;
  const pullBack = Math.max(0.01, Math.min(2 / speed, outro * 0.6));

  const allBounds = allPts.length ? boundsOf(allPts) : ([[-30, -30], [30, 50]] as [LngLat, LngLat]);
  const overview: Camera = {
    center: allPts.length ? boundsCenter(allBounds) : [10, 25],
    // No stops yet: show the whole world.
    zoom: allPts.length > 1 ? fitZoom(allBounds, vw, vh, 0.14, s.stopZoom) : allPts.length ? Math.min(s.stopZoom, 4) : Math.max(0.3, Math.log2(vw / 512)),
    bearing: 0,
    pitch: s.camera === 'cinematic' ? Math.min(s.pitch, 30) : s.pitch * 0.5,
  };

  const cinematic = s.camera === 'cinematic';
  const stopCam = (i: number): Camera => {
    const st = stops[i];
    const seg = segments[Math.min(i, segments.length - 1)];
    const prevSeg = segments[i - 1];
    // Don't zoom tighter at a stop than the shortest adjacent hop allows.
    const hopZoom = Math.min(seg?.zoom ?? s.stopZoom, prevSeg?.zoom ?? s.stopZoom) + 1.5;
    return {
      center: st.pos,
      zoom: Math.min(s.stopZoom, hopZoom),
      bearing: cinematic ? (i < segments.length ? segments[i].bearing : prevSeg?.bearing ?? 0) : 0,
      pitch: s.pitch,
    };
  };
  const stopCams = stops.map((_, i) => stopCam(i));

  function cameraAt(time: number, segIndex: number, p: number): Camera {
    if (s.camera === 'overview' || !stops.length) return overview;
    // The video opens on the first stop (a little wider, gently pushing in)
    // rather than on the overview, so the trip isn't given away up front;
    // the whole route is only seen when the camera pulls back at the end.
    if (time < intro) {
      const first = stopCams[0];
      const wide: Camera = { ...first, zoom: Math.max(0, first.zoom - 0.6) };
      return mixCam(wide, first, easeInOut(clamp01(time / intro)));
    }
    if (time >= tripEnd) {
      const k = clamp01((time - tripEnd) / pullBack);
      return mixCam(stopCams[stopCams.length - 1], overview, easeInOut(k));
    }
    if (segIndex >= 0) {
      const sg = segments[segIndex];
      const a = stopCams[segIndex];
      const b = stopCams[segIndex + 1];
      const head = sg.path.at(p);
      // w: 0 at both ends, 1 in the middle — camera pulls back to frame the whole hop.
      const w = Math.sin(Math.PI * clamp01(p)) ** 0.7;
      const zMid = Math.min(sg.zoom, a.zoom, b.zoom);
      const baseZoom = lerp(a.zoom, b.zoom, p);
      const center = mixCenter(head, sg.center, w * 0.6);
      return {
        center,
        zoom: lerp(baseZoom, zMid, w),
        bearing: mixBearing(a.bearing, b.bearing, easeInOutSine(p)),
        pitch: lerp(a.pitch, b.pitch, p),
      };
    }
    // dwelling
    const si = stops.findIndex((st) => time >= st.arrive && time < st.leave);
    return stopCams[Math.max(0, si)];
  }

  function frameAt(time: number): Frame {
    const progress = segments.map((sg) => {
      const raw = clamp01((time - sg.start) / (sg.end - sg.start));
      return easeInOutSine(raw);
    });
    let segIndex = segments.findIndex((sg) => time >= sg.start && time < sg.end);
    const p = segIndex >= 0 ? progress[segIndex] : 0;

    let head: Frame['head'] = null;
    if (segIndex >= 0 && segments[segIndex].seg.mode !== 'jump') {
      const sg = segments[segIndex];
      const pos = sg.path.at(p);
      const ahead = sg.path.at(Math.min(1, p + 0.01));
      const behind = sg.path.at(Math.max(0, p - 0.01));
      head = {
        pos,
        mode: sg.seg.mode,
        icon: MODE_INFO[sg.seg.mode].icon,
        color: sg.seg.color,
        dir: [ahead[0] - behind[0], ahead[1] - behind[1]],
        progress: (time - sg.start) / (sg.end - sg.start),
      };
    }

    const labels = stops.map((st) => {
      if (time < st.arrive) return { alpha: 0, pop: 0 };
      const k = clamp01((time - st.arrive) / 0.45);
      return { alpha: k, pop: k };
    });

    let distance = 0;
    segments.forEach((sg, i) => {
      if (sg.seg.mode !== 'jump') distance += sg.path.length * progress[i];
    });

    const titleIn = clamp01(time / 0.6);
    const titleOut = 1 - clamp01((time - intro * 0.55) / (0.6 / speed));
    const titleOutro = clamp01((time - tripEnd - 0.4) / 0.8);
    const titleAlpha = Math.max(Math.min(titleIn, titleOut), titleOutro);

    let activeIndex = segIndex;
    if (segIndex < 0) {
      const si = stops.findIndex((st) => time >= st.arrive && time < st.leave);
      activeIndex = si;
    }

    return {
      t: time,
      camera: cameraAt(time, segIndex, p),
      progress,
      head,
      labels,
      titleAlpha,
      distance,
      activeIndex,
    };
  }

  return { stops, segments, duration, intro, overview, tripEnd, pullBack, totalDistance, frameAt };
}
