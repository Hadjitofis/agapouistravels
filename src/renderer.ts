import { Map as MapLibreMap, type GeoJSONSource, type StyleSpecification } from 'maplibre-gl';
import { MAP_STYLES } from './state';
import type { Frame, Timeline } from './timeline';
import type { LngLat, Project } from './types';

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

type LineFeature = GeoJSON.Feature<GeoJSON.LineString, { color: string; width: number; dashed: boolean }>;

function lineFeature(coords: LngLat[], color: string, width: number, dashed: boolean): LineFeature {
  return {
    type: 'Feature',
    properties: { color, width, dashed },
    geometry: { type: 'LineString', coordinates: coords.length > 1 ? coords : [coords[0], coords[0]] },
  };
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
    this.map.on('style.load', () => this.installLayers());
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
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': 0.28 },
    });
    for (const src of ['trip-static', 'trip-active']) {
      m.addLayer({
        id: `${src}-casing`,
        type: 'line',
        source: src,
        filter: ['==', ['get', 'dashed'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': ['+', ['get', 'width'], 3], 'line-opacity': 0.85 },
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
    this.styleReady = true;
    this.onStyleReady();
  }

  setData(project: Project, timeline: Timeline) {
    this.project = project;
    this.timeline = timeline;
    this.staticKey = '';
    if (this.styleReady) {
      const future = timeline.segments
        .filter((s) => s.seg.mode !== 'jump')
        .map((s) => lineFeature(s.path.pts, s.seg.color, s.seg.width, false));
      (this.map.getSource('trip-future') as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: project.settings.showFuturePath ? future : [],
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
      segs.forEach((s, i) => {
        if (s.seg.mode === 'jump') return;
        const p = frame ? frame.progress[i] : 1;
        if (p >= 1) done.push(i);
        else if (p > 0) active = i;
      });
      const key = done.join(',');
      if (key !== this.staticKey) {
        this.staticKey = key;
        (this.map.getSource('trip-static') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection',
          features: done.map((i) => lineFeature(segs[i].path.pts, segs[i].seg.color, segs[i].seg.width, segs[i].seg.dashed)),
        });
      }
      (this.map.getSource('trip-active') as GeoJSONSource | undefined)?.setData(
        active >= 0 && frame
          ? {
              type: 'FeatureCollection',
              features: [
                lineFeature(segs[active].path.slice(frame.progress[active]), segs[active].seg.color, segs[active].seg.width, segs[active].seg.dashed),
              ],
            }
          : EMPTY,
      );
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
    const font = '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    const emojiFont = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

    // --- stops & labels ---
    this.timeline.stops.forEach((st, i) => {
      const lab = frame ? frame.labels[i] : { alpha: 1, pop: 1 };
      if (lab.alpha <= 0 || !this.visible(st.pos)) return;
      const pt = this.map.project(st.pos as [number, number]);
      const color = this.timeline.segments[Math.min(i, this.timeline.segments.length - 1)]?.seg.color ?? '#e8505b';
      ctx.globalAlpha = lab.alpha;
      // dot
      const r = u * 1.0 * (0.4 + 0.6 * easeOutBack(lab.pop));
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r + u * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      if (s.showLabels && (st.wp.label || st.wp.emoji)) {
        const k = easeOutBack(lab.pop);
        const fs = u * 3.1;
        ctx.save();
        ctx.translate(pt.x, pt.y - r - u * 1.6);
        ctx.scale(0.6 + 0.4 * k, 0.6 + 0.4 * k);
        ctx.font = `600 ${fs}px ${font}`;
        const text = st.wp.label;
        const tw = text ? ctx.measureText(text).width : 0;
        ctx.font = `${fs}px ${emojiFont}`;
        const ew = st.wp.emoji ? ctx.measureText(st.wp.emoji).width + (text ? fs * 0.35 : 0) : 0;
        const padX = fs * 0.6;
        const h = fs * 1.75;
        const w = tw + ew + padX * 2;
        ctx.shadowColor = 'rgba(0,0,0,0.25)';
        ctx.shadowBlur = u * 1.2;
        ctx.shadowOffsetY = u * 0.3;
        ctx.fillStyle = dark ? 'rgba(20,22,28,0.92)' : 'rgba(255,255,255,0.96)';
        roundRect(ctx, -w / 2, -h, w, h, h / 2);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        // pointer
        ctx.beginPath();
        ctx.moveTo(-u * 0.8, -1);
        ctx.lineTo(0, u * 0.9);
        ctx.lineTo(u * 0.8, -1);
        ctx.fill();
        ctx.textBaseline = 'middle';
        let x = -w / 2 + padX;
        if (st.wp.emoji) {
          ctx.font = `${fs}px ${emojiFont}`;
          ctx.fillText(st.wp.emoji, x, -h / 2 + fs * 0.05);
          x += ew;
        }
        if (text) {
          ctx.font = `600 ${fs}px ${font}`;
          ctx.fillStyle = dark ? '#ffffff' : '#1d2129';
          ctx.fillText(text, x, -h / 2 + fs * 0.05);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    });

    if (!frame) return;

    // --- moving icon ---
    if (frame.head && this.visible(frame.head.pos)) {
      const h = frame.head;
      const p = this.map.project(h.pos as [number, number]);
      const q = this.map.project([h.pos[0] + h.dir[0], h.pos[1] + h.dir[1]]);
      const ang = Math.atan2(q.y - p.y, q.x - p.x);
      const size = u * 5;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (h.mode === 'air') {
        const custom = h.icon && h.icon !== '✈️';
        if (custom) drawBadge(ctx, h.icon, size, h.color, emojiFont);
        else {
          ctx.rotate(ang);
          drawPlane(ctx, size * 1.15, h.color);
        }
      } else if (h.icon) {
        drawBadge(ctx, h.icon, size, h.color, emojiFont);
      }
      ctx.restore();
    }

    // --- title card ---
    if (frame.titleAlpha > 0.01 && (s.title || s.subtitle)) {
      ctx.save();
      ctx.globalAlpha = frame.titleAlpha;
      const fs = u * 6.5;
      ctx.font = `800 ${fs}px ${font}`;
      const tw = ctx.measureText(s.title).width;
      ctx.font = `500 ${fs * 0.45}px ${font}`;
      const sw = s.subtitle ? ctx.measureText(s.subtitle).width : 0;
      const w = Math.max(tw, sw) + fs * 1.2;
      const h = fs * (s.subtitle ? 2.05 : 1.55);
      const y = u * 6 + (1 - frame.titleAlpha) * -u * 3;
      ctx.shadowColor = 'rgba(0,0,0,0.25)';
      ctx.shadowBlur = u * 2;
      ctx.fillStyle = dark ? 'rgba(20,22,28,0.9)' : 'rgba(255,255,255,0.94)';
      roundRect(ctx, cw / 2 - w / 2, y, w, h, u * 2);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = dark ? '#fff' : '#1d2129';
      ctx.font = `800 ${fs}px ${font}`;
      ctx.fillText(s.title, cw / 2, y + fs * 0.28);
      if (s.subtitle) {
        ctx.font = `500 ${fs * 0.45}px ${font}`;
        ctx.fillStyle = dark ? 'rgba(255,255,255,0.75)' : 'rgba(29,33,41,0.7)';
        ctx.fillText(s.subtitle, cw / 2, y + fs * 1.36);
      }
      ctx.restore();
    }

    // --- stats ---
    if (s.showStats && frame.t > s.intro * 0.5) {
      const km = frame.distance / 1000;
      const txt = `${km < 100 ? km.toFixed(1) : Math.round(km).toLocaleString('en-US')} km`;
      const active = frame.head ? frame.head.icon : '📍';
      const fs = u * 3.2;
      ctx.font = `700 ${fs}px ${font}`;
      const tw = ctx.measureText(txt).width;
      const w = tw + fs * 2.9;
      const h = fs * 1.9;
      const x = u * 3;
      const y = ch - u * 3 - h - u * 2.5;
      ctx.fillStyle = dark ? 'rgba(20,22,28,0.85)' : 'rgba(255,255,255,0.9)';
      roundRect(ctx, x, y, w, h, h / 2);
      ctx.fill();
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.font = `${fs}px ${emojiFont}`;
      ctx.fillText(active || '🧭', x + fs * 0.55, y + h / 2 + fs * 0.05);
      ctx.font = `700 ${fs}px ${font}`;
      ctx.fillStyle = dark ? '#fff' : '#1d2129';
      ctx.fillText(txt, x + fs * 2.2, y + h / 2 + fs * 0.05);
    }
  }

  /** Burn the map, overlay and attribution into an export canvas. */
  composite(ctx: CanvasRenderingContext2D, width: number, height: number) {
    ctx.drawImage(this.map.getCanvas(), 0, 0, width, height);
    ctx.drawImage(this.overlay, 0, 0, width, height);
    const fs = Math.max(10, Math.round(height / 90));
    ctx.font = `${fs}px system-ui, sans-serif`;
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

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
}

function drawBadge(ctx: CanvasRenderingContext2D, icon: string, size: number, color: string, emojiFont: string) {
  const r = size * 0.62;
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = size * 0.25;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = size * 0.1;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.font = `${size * 0.66}px ${emojiFont}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(icon, 0, size * 0.04);
  ctx.textAlign = 'left';
}

/** Vector airplane pointing along +x. */
function drawPlane(ctx: CanvasRenderingContext2D, size: number, color: string) {
  const s = size / 24;
  ctx.save();
  ctx.scale(s, s);
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  const path = new Path2D(
    'M12 0 C12 -1.1 11.1 -1.6 10.2 -1.6 L3.4 -1.6 L-3.2 -10.5 L-5.6 -10.5 L-2.4 -1.6 L-7.6 -1.6 L-9.6 -4.4 L-11.4 -4.4 L-10.2 0 L-11.4 4.4 L-9.6 4.4 L-7.6 1.6 L-2.4 1.6 L-5.6 10.5 L-3.2 10.5 L3.4 1.6 L10.2 1.6 C11.1 1.6 12 1.1 12 0 Z',
  );
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';
  ctx.stroke(path);
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.restore();
}
