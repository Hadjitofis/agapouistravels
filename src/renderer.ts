import { Map as MapLibreMap, type GeoJSONSource, type StyleSpecification } from 'maplibre-gl';
import { easeInOut } from './geo';
import { badgeImage, glyphImage, planeImage } from './icons';
import { MAP_STYLES } from './state';
import type { Frame, Timeline } from './timeline';
import type { LngLat, Project } from './types';

/** Noto Sans: the map's own label font (OpenFreeMap styles), used for the whole site. */
export const FONT = '"Noto Sans Variable", "Noto Sans", sans-serif';

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function rasterStyle(): StyleSpecification {
  const tiles = ['a', 'b', 'c', 'd'].map((s) => `https://${s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png`);
  return {
    version: 8,
    sources: {
      carto: {
        type: 'raster',
        tiles,
        tileSize: 256,
        maxzoom: 19,
        attribution: '© <a href="https://carto.com/attributions">CARTO</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
    },
    layers: [{ id: 'carto', type: 'raster', source: 'carto' }],
  };
}

export function styleFor(id: string): string | StyleSpecification {
  const s = MAP_STYLES.find((m) => m.id === id) ?? MAP_STYLES[0];
  return s.url === 'raster:voyager' ? rasterStyle() : s.url;
}

export function attributionText(id: string): string {
  return id.startsWith('carto')
    ? '© CARTO © OpenStreetMap contributors'
    : '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors';
}

type LineFeature = GeoJSON.Feature<GeoJSON.LineString, { color: string; width: number; dashed: boolean; fade?: number }>;

function lineFeature(coords: LngLat[], color: string, width: number, dashed: boolean): LineFeature {
  return {
    type: 'Feature',
    properties: { color, width, dashed },
    geometry: { type: 'LineString', coordinates: coords.length > 1 ? coords : [coords[0], coords[0]] },
  };
}

/**
 * The whole route cut into short pieces whose opacity falls with distance
 * along the trip: the first leg is clearly visible, the final destination
 * barely there.
 */
const FADE_NEAR = 0.5;
const FADE_FAR = 0.05;
function fadedRoute(timeline: Timeline): LineFeature[] {
  const legs = timeline.segments.filter((s) => s.seg.mode !== 'jump');
  const total = legs.reduce((n, s) => n + s.path.length, 0);
  if (total <= 0) return [];
  const out: LineFeature[] = [];
  let before = 0;
  for (const s of legs) {
    const len = s.path.length;
    const pieces = Math.max(4, Math.ceil((60 * len) / total));
    for (let k = 0; k < pieces; k++) {
      const a = k / pieces;
      const b = (k + 1) / pieces;
      const f = (before + len * (a + b) * 0.5) / total;
      const feat = lineFeature(s.path.between(a, b), s.seg.color, s.seg.width, false);
      feat.properties.fade = +(FADE_NEAR + (FADE_FAR - FADE_NEAR) * f).toFixed(3);
      out.push(feat);
    }
    before += len;
  }
  return out;
}

const easeOutBack = (t: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

export class Renderer {
  readonly map: MapLibreMap;
  readonly overlay: HTMLCanvasElement;
  private octx: CanvasRenderingContext2D;
  private project!: Project;
  private timeline!: Timeline;
  private styleId = '';
  private globe = false;
  private staticKey = '';
  private lastFrame: Frame | null = null;
  private targetWidth = 1920;
  private styleReady = false;
  private lineAlpha = 1;
  private staticVis: 'visible' | 'none' = 'visible';
  private overlayLines: { pts: LngLat[]; color: string; width: number; dashed: boolean }[] = [];
  /** Called after style (re)load so the app can redraw. */
  onStyleReady: () => void = () => {};

  constructor(private container: HTMLElement, styleId: string) {
    this.styleId = styleId;
    this.map = new MapLibreMap({
      container,
      style: styleFor(styleId),
      center: [0, 30],
      zoom: 1.5,
      attributionControl: { compact: true },
      canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
      fadeDuration: 0,
      maxTileCacheSize: 1500,
      // Allow the camera to sit on continuous (unwrapped) longitudes.
      renderWorldCopies: true,
    });
    this.map.on('style.load', () => {
      this.installLayers();
      setTimeout(() => this.collapseAttribution(), 0);
    });
    this.map.once('load', () => this.collapseAttribution());
    this.map.on('error', (e) => console.warn('[map]', e.error?.message ?? e));

    this.overlay = document.createElement('canvas');
    this.overlay.className = 'overlay-canvas';
    container.appendChild(this.overlay);
    this.octx = this.overlay.getContext('2d')!;

    // Redraw overlay whenever the map moves (free camera in edit mode).
    this.map.on('render', () => this.drawOverlay(this.lastFrame));
    new ResizeObserver(() => this.resize()).observe(container);
  }

  get cssSize() {
    return { width: this.container.clientWidth || 1, height: this.container.clientHeight || 1 };
  }

  /** Render so that canvas pixels equal export pixels (WYSIWYG preview). */
  setTargetWidth(w: number) {
    this.targetWidth = w;
    this.resize();
  }

  resize() {
    const { width, height } = this.cssSize;
    const pr = this.targetWidth / width;
    if (Math.abs(this.map.getPixelRatio() - pr) > 1e-3) this.map.setPixelRatio(pr);
    this.map.resize();
    this.overlay.width = Math.round(width * pr);
    this.overlay.height = Math.round(height * pr);
    this.drawOverlay(this.lastFrame);
  }

  setStyle(id: string) {
    if (id === this.styleId) return;
    this.styleId = id;
    this.styleReady = false;
    this.map.setStyle(styleFor(id));
  }

  /** MapLibre opens the compact credits on load; keep them behind the (i) button. */
  private collapseAttribution() {
    const el = this.map.getContainer().querySelector('.maplibregl-ctrl-attrib');
    el?.classList.remove('maplibregl-compact-show');
    el?.removeAttribute('open');
  }

  setGlobe(on: boolean) {
    this.globe = on;
    if (this.styleReady) this.map.setProjection({ type: on ? 'globe' : 'mercator' });
  }

  private installLayers() {
    const m = this.map;
    m.setProjection({ type: this.globe ? 'globe' : 'mercator' });
    for (const id of ['trip-future', 'trip-static', 'trip-active']) {
      if (!m.getSource(id)) m.addSource(id, { type: 'geojson', data: EMPTY, tolerance: 0.2 });
    }
    m.addLayer({
      id: 'trip-future',
      type: 'line',
      source: 'trip-future',
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': ['get', 'fade'] },
    });
    for (const src of ['trip-static', 'trip-active']) {
      m.addLayer({
        id: `${src}-casing`,
        type: 'line',
        source: src,
        filter: ['==', ['get', 'dashed'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': ['+', ['get', 'width'], 2], 'line-opacity': 0.85 },
      });
      m.addLayer({
        id: `${src}-solid`,
        type: 'line',
        source: src,
        filter: ['==', ['get', 'dashed'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] },
      });
      m.addLayer({
        id: `${src}-dashed`,
        type: 'line',
        source: src,
        filter: ['==', ['get', 'dashed'], true],
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-dasharray': [2, 1.6] },
      });
    }
    this.staticKey = '';
    this.staticVis = 'visible';
    this.styleReady = true;
    this.onStyleReady();
  }

  setData(project: Project, timeline: Timeline) {
    this.project = project;
    this.timeline = timeline;
    this.staticKey = '';
    if (this.styleReady) {
      // With "reveal at the end" nothing is drawn ahead of time either.
      const future = project.settings.showFuturePath && !project.settings.routeAtEnd ? fadedRoute(timeline) : [];
      (this.map.getSource('trip-future') as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: future,
      });
    }
  }

  /** Draw a frame. `null` = editor view: whole route drawn, free camera. */
  render(frame: Frame | null, driveCamera = true) {
    this.lastFrame = frame;
    if (!this.timeline) return;
    const segs = this.timeline.segments;

    if (this.styleReady) {
      const done: number[] = [];
      let active = -1;
      // "Reveal at the end": no lines while travelling; the whole route fades
      // in as the camera pulls back to the overview.
      const atEnd = !!frame && !!this.project?.settings.routeAtEnd;
      const reveal = atEnd ? easeInOut(Math.max(0, Math.min(1, (frame!.t - this.timeline.tripEnd) / this.timeline.pullBack))) : 1;
      segs.forEach((s, i) => {
        if (s.seg.mode === 'jump') return;
        const p = atEnd ? (reveal > 0 ? 1 : 0) : frame ? frame.progress[i] : 1;
        if (p >= 1) done.push(i);
        else if (p > 0) active = i;
      });
      // While playing or exporting, every route line is drawn on the overlay:
      // it changes from frame to frame, and the overlay draws instantly,
      // whereas updating a map source costs a worker round trip. The editor
      // (no frame) shows the whole route with the map's own layers.
      if (this.staticKey !== 'all') {
        this.staticKey = 'all';
        const all = segs.map((sg, i) => (sg.seg.mode === 'jump' ? -1 : i)).filter((i) => i >= 0);
        (this.map.getSource('trip-static') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection',
          features: all.map((i) => lineFeature(segs[i].path.pts, segs[i].seg.color, segs[i].seg.width, segs[i].seg.dashed)),
        });
      }
      // Hiding a layer is instant (no worker round trip), unlike new data.
      const vis = frame ? 'none' : 'visible';
      if (vis !== this.staticVis) {
        this.staticVis = vis;
        for (const id of ['trip-static-casing', 'trip-static-solid', 'trip-static-dashed']) this.map.setLayoutProperty(id, 'visibility', vis);
      }
      this.lineAlpha = reveal;
      this.overlayLines = frame
        ? [
            ...done.map((i) => ({ pts: segs[i].path.pts, color: segs[i].seg.color, width: segs[i].seg.width, dashed: segs[i].seg.dashed })),
            ...(active >= 0
              ? [{ pts: segs[active].path.slice(frame.progress[active]), color: segs[active].seg.color, width: segs[active].seg.width, dashed: segs[active].seg.dashed }]
              : []),
          ]
        : [];
    }

    if (frame && driveCamera) {
      const c = frame.camera;
      this.map.jumpTo({ center: c.center, zoom: c.zoom, bearing: c.bearing, pitch: c.pitch });
    }
    this.drawOverlay(frame);
  }

  private visible(p: LngLat): boolean {
    if (!this.globe) return true;
    // Hide points on the far side of the globe.
    const c = this.map.getCenter();
    const toRad = Math.PI / 180;
    const cosD =
      Math.sin(c.lat * toRad) * Math.sin(p[1] * toRad) +
      Math.cos(c.lat * toRad) * Math.cos(p[1] * toRad) * Math.cos((p[0] - c.lng) * toRad);
    return cosD > 0.05;
  }

  drawOverlay(frame: Frame | null) {
    const ctx = this.octx;
    const { width: cw, height: ch } = this.cssSize;
    const scale = this.overlay.width / cw;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    if (!this.timeline || !this.project) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const s = this.project.settings;
    const u = Math.min(cw, ch) / 100; // responsive unit
    const dark = s.labelTheme === 'dark';
    const ink = dark ? '#ffffff' : '#1b1f2a';
    const card = dark ? 'rgba(22,24,31,0.92)' : 'rgba(255,255,255,0.96)';

    // --- route lines while playing (same look as the map's route layers) ---
    if (frame && this.overlayLines.length && this.lineAlpha > 0) {
      ctx.save();
      ctx.globalAlpha = this.lineAlpha;
      ctx.lineJoin = 'round';
      const paths = this.overlayLines.map((ln) => {
        const path = new Path2D();
        let last: { x: number; y: number } | null = null;
        ln.pts.forEach((p, i) => {
          const q = this.map.project(p as [number, number]);
          // Skip points closer than half a pixel to the last one drawn.
          if (last && i < ln.pts.length - 1 && Math.abs(q.x - last.x) + Math.abs(q.y - last.y) < 0.5) return;
          if (last) path.lineTo(q.x, q.y);
          else path.moveTo(q.x, q.y);
          last = q;
        });
        return path;
      });
      // Casings first (like the map's casing layer), then the coloured lines.
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      this.overlayLines.forEach((ln, i) => {
        if (ln.dashed || ln.pts.length < 2) return;
        ctx.lineWidth = ln.width + 2;
        ctx.stroke(paths[i]);
      });
      this.overlayLines.forEach((ln, i) => {
        if (ln.pts.length < 2) return;
        ctx.lineCap = ln.dashed ? 'butt' : 'round';
        ctx.setLineDash(ln.dashed ? [2 * ln.width, 1.6 * ln.width] : []);
        ctx.strokeStyle = ln.color;
        ctx.lineWidth = ln.width;
        ctx.stroke(paths[i]);
      });
      ctx.restore();
    }

    // --- stops & labels ---
    this.timeline.stops.forEach((st, i) => {
      const lab = frame ? frame.labels[i] : { alpha: 1, pop: 1 };
      if (lab.alpha <= 0 || !this.visible(st.pos)) return;
      const pt = this.map.project(st.pos as [number, number]);
      const color = this.timeline.segments[Math.min(i, this.timeline.segments.length - 1)]?.seg.color ?? '#540b0e';
      ctx.globalAlpha = lab.alpha;
      const r = u * 0.95 * (0.4 + 0.6 * easeOutBack(lab.pop));
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + u * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      if (s.showLabels && st.wp.label) {
        // Plain map-style tag: square corners, thin border, short leader line to the dot.
        const k = easeOutBack(lab.pop);
        const fs = u * 2.8;
        ctx.save();
        ctx.translate(pt.x, pt.y - r - u * 0.6);
        ctx.scale(0.7 + 0.3 * k, 0.7 + 0.3 * k);
        ctx.font = `600 ${fs}px ${FONT}`;
        const tw = ctx.measureText(st.wp.label).width;
        const padX = fs * 0.5;
        const h = fs * 1.55;
        const w = tw + padX * 2;
        const lift = u * 1.4;
        ctx.strokeStyle = dark ? 'rgba(255,255,255,0.35)' : 'rgba(31,35,38,0.35)';
        ctx.lineWidth = Math.max(1, u * 0.15);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -lift);
        ctx.stroke();
        ctx.fillStyle = card;
        ctx.fillRect(-w / 2, -lift - h, w, h);
        ctx.strokeRect(-w / 2, -lift - h, w, h);
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.fillStyle = ink;
        ctx.fillText(st.wp.label, 0, -lift - h / 2 + fs * 0.05);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    });

    if (!frame) return;

    // --- moving vehicle ---
    if (frame.head && this.visible(frame.head.pos)) {
      const hd = frame.head;
      const p = this.map.project(hd.pos as [number, number]);
      const q = this.map.project([hd.pos[0] + hd.dir[0], hd.pos[1] + hd.dir[1]]);
      const ang = Math.atan2(q.y - p.y, q.x - p.x);
      ctx.save();
      ctx.translate(p.x, p.y);
      if (hd.mode === 'air') {
        // Climb, cruise, descend: the plane grows and its shadow drifts away from it.
        const alt = Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, hd.progress))), 0.6);
        const size = u * (12 + 5 * alt);
        const img = planeImage(hd.color);
        if (img.complete && img.naturalWidth) {
          ctx.rotate(ang);
          ctx.shadowColor = `rgba(15,23,42,${0.38 - 0.16 * alt})`;
          ctx.shadowBlur = (u * 0.5 + u * 1.6 * alt) * scale;
          ctx.shadowOffsetX = (u * 0.5 + u * 2.6 * alt) * scale;
          ctx.shadowOffsetY = (u * 0.7 + u * 3.4 * alt) * scale;
          ctx.drawImage(img, -size / 2, -size / 2, size, size);
        }
      } else {
        const size = u * 6;
        const img = badgeImage(hd.icon, hd.color);
        if (img.complete && img.naturalWidth) {
          ctx.shadowColor = 'rgba(15,23,42,0.3)';
          ctx.shadowBlur = u * 1.2 * scale;
          ctx.shadowOffsetY = u * 0.4 * scale;
          ctx.drawImage(img, -size / 2, -size / 2, size, size);
        }
      }
      ctx.restore();
    }

    // --- title card ---
    if (frame.titleAlpha > 0.01 && (s.title || s.subtitle)) {
      ctx.save();
      ctx.globalAlpha = frame.titleAlpha;
      const fs = u * 6.2;
      const sfs = fs * 0.42;
      ctx.font = `800 ${fs}px ${FONT}`;
      const tw = s.title ? ctx.measureText(s.title).width : 0;
      ctx.font = `500 ${sfs}px ${FONT}`;
      const sw = s.subtitle ? ctx.measureText(s.subtitle).width : 0;
      const w = Math.min(cw - u * 8, Math.max(tw, sw) + fs * 1.3);
      const h = (s.title ? fs * 1.45 : fs * 0.5) + (s.subtitle ? sfs * 1.7 : fs * 0.1);
      const y = u * 6 + (1 - frame.titleAlpha) * -u * 3;
      ctx.fillStyle = card;
      ctx.fillRect(cw / 2 - w / 2, y, w, h);
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.3)' : 'rgba(31,35,38,0.3)';
      ctx.lineWidth = Math.max(1, u * 0.15);
      ctx.strokeRect(cw / 2 - w / 2, y, w, h);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      let ty = y + fs * 0.3;
      if (s.title) {
        ctx.fillStyle = ink;
        ctx.font = `800 ${fs}px ${FONT}`;
        ctx.fillText(s.title, cw / 2, ty, w - fs * 0.8);
        ty += fs * 1.15;
      }
      if (s.subtitle) {
        ctx.font = `500 ${sfs}px ${FONT}`;
        ctx.fillStyle = dark ? 'rgba(255,255,255,0.72)' : 'rgba(27,31,42,0.62)';
        ctx.fillText(s.subtitle, cw / 2, ty, w - fs * 0.8);
      }
      ctx.restore();
    }

    // --- distance counter ---
    if (s.showStats && frame.t > this.timeline.intro * 0.5) {
      const km = frame.distance / 1000;
      const txt = `${km < 100 ? km.toFixed(1) : Math.round(km).toLocaleString('en-US')} km`;
      const fs = u * 3.1;
      ctx.font = `700 ${fs}px ${FONT}`;
      const tw = ctx.measureText(txt).width;
      const iconSize = fs * 1.15;
      const h = fs * 2;
      const w = tw + iconSize + fs * 1.7;
      const x = u * 3;
      const y = ch - u * 3 - h - u * 2.5;
      ctx.fillStyle = card;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.3)' : 'rgba(31,35,38,0.3)';
      ctx.lineWidth = Math.max(1, u * 0.15);
      ctx.strokeRect(x, y, w, h);
      const glyph = glyphImage(frame.head ? frame.head.icon : 'Route', frame.head?.color ?? ink);
      if (glyph.complete && glyph.naturalWidth) ctx.drawImage(glyph, x + fs * 0.6, y + (h - iconSize) / 2, iconSize, iconSize);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = ink;
      ctx.fillText(txt, x + fs * 0.6 + iconSize + fs * 0.45, y + h / 2 + fs * 0.04);
    }
  }

  /** Burn the map, overlay and attribution into an export canvas. */
  composite(ctx: CanvasRenderingContext2D, width: number, height: number) {
    ctx.drawImage(this.map.getCanvas(), 0, 0, width, height);
    ctx.drawImage(this.overlay, 0, 0, width, height);
    const fs = Math.max(10, Math.round(height / 90));
    ctx.font = `500 ${fs}px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    const text = attributionText(this.styleId);
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillRect(width - tw - fs, height - fs * 1.6, tw + fs, fs * 1.6);
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillText(text, width - fs * 0.5, height - fs * 0.3);
    ctx.textAlign = 'left';
  }

  /** Resolve once tiles for the current camera are loaded (or after `timeout` ms). */
  /**
   * Draw one export frame. When every tile it needs is already loaded this is
   * fully synchronous; only frames that reveal new map areas wait for tiles.
   */
  async prepareFrame(frame: Frame, timeout = 2500): Promise<void> {
    this.render(frame);
    this.map.redraw();
    if (this.map.areTilesLoaded()) return;
    // Some map tiles for this view are still loading: wait for just those.
    const until = performance.now() + timeout;
    while (!this.map.areTilesLoaded() && performance.now() < until) {
      await new Promise((r) => setTimeout(r, 20));
    }
    this.map.redraw();
    this.drawOverlay(frame);
  }

  async settle(timeout = 3000): Promise<void> {
    const m = this.map;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        m.off('idle', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeout);
      m.on('idle', finish);
      m.triggerRepaint();
    });
    // Make sure the latest state has been painted to the canvas.
    await new Promise<void>((r) => {
      m.once('render', () => r());
      m.triggerRepaint();
      setTimeout(r, 200);
    });
  }
}
