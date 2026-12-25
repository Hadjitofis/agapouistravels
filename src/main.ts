import '@fontsource-variable/noto-sans/wdth.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { Marker, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { $, h, toast } from './dom';
import {
  convertToMp4,
  fixWebmDuration,
  download,
  recordFramePerfect,
  recordRealtime,
  supportsMediaRecorder,
  supportsWebCodecs,
  warmTiles,
  type ExportResult,
} from './exporter';
import { nearestCity, reverseCountry } from './geocode';
import { defaultVia, formatDistance, unwrap } from './geo';
import { badgeImage, hydrateIcons, iconSvg, imagesReady, planeImage } from './icons';
import { importIntoProject } from './importer';
import { Renderer } from './renderer';
import { fetchRoute, routingProfile, segmentGeometry } from './routing';
import { initSearch, renderStops, renderVideoSettings, updateStatuses, type RouteStatus, type SidebarHooks } from './sidebar';
import { MODE_INFO, SPEED_MAX, SPEED_MIN, exportDimensions, makeSegment, makeWaypoint, normalize, resetToDemo, store } from './state';
import { buildTimeline, type Timeline } from './timeline';
import type { LngLat, Project } from './types';

setWorkerUrl(new URL(workerUrl, import.meta.url).href);

// ---------------------------------------------------------------- state
const routeStatus = new Map<string, RouteStatus>();
const inflight = new Set<string>();
const failed = new Set<string>();
let timeline!: Timeline;
let previewTime: number | null = null; // null = edit mode
let playing = false;
let exporting = false;
/** Map-click adding: snap to the nearest city in the country, or the exact spot. */
let addMode: 'off' | 'city' | 'point' = 'off';

const hooks: SidebarHooks = {
  routeStatus: (id) => routeStatus.get(id),
  segmentInfo: (id) => {
    const sg = timeline?.segments.find((s) => s.seg.fromId === id);
    return sg ? { distance: sg.path.length, duration: sg.end - sg.start } : undefined;
  },
  focusStop: (id) => {
    const w = store.project.waypoints.find((x) => x.id === id);
    if (!w) return;
    setEditMode();
    renderer.map.flyTo({ center: [w.lng, w.lat], zoom: Math.max(renderer.map.getZoom(), store.project.settings.stopZoom) });
  },
};

// ---------------------------------------------------------------- stage sizing
const stage = $('#stage');
const mapBox = $('#map-box');

function layoutStage() {
  if (exporting) return; // never resize mid-recording
  const s = store.project.settings;
  const [aw, ah] = s.aspect.split(':').map(Number);
  const cs = getComputedStyle(stage);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  // On phones the stage takes its height from the video shape.
  stage.style.setProperty('--ar', `${aw} / ${ah}`);
  const maxW = Math.max(100, stage.clientWidth - padX);
  const maxH = Math.max(100, stage.clientHeight - padY);
  let w = maxW;
  let hgt = (w * ah) / aw;
  if (hgt > maxH) {
    hgt = maxH;
    w = (hgt * aw) / ah;
  }
  mapBox.style.width = `${Math.floor(w)}px`;
  mapBox.style.height = `${Math.floor(hgt)}px`;
  renderer?.setTargetWidth(exportDimensions(s).width);
}

// ---------------------------------------------------------------- renderer
const renderer = new Renderer($('#map'), store.project.settings.mapStyle);
renderer.setGlobe(store.project.settings.globe);
renderer.onStyleReady = () => rebuild();
new ResizeObserver(() => {
  layoutStage();
  scheduleRebuild();
}).observe(stage);
layoutStage();

// ---------------------------------------------------------------- geometry + routing
function geometry(seg: Project['segments'][string], from: Project['waypoints'][number], to: Project['waypoints'][number]): LngLat[] {
  const { pts, pending } = segmentGeometry(seg, from, to);
  const profile = routingProfile(seg);
  if (!profile) routeStatus.delete(seg.fromId);
  else if (!pending) routeStatus.set(seg.fromId, 'ok');
  else {
    const key = `${profile}:${from.lng},${from.lat};${to.lng},${to.lat}`;
    if (!inflight.has(key) && !failed.has(key)) {
      inflight.add(key);
      routeStatus.set(seg.fromId, 'loading');
      fetchRoute(profile, [from.lng, from.lat], [to.lng, to.lat]).then((res) => {
        inflight.delete(key);
        if (!res) failed.add(key);
        scheduleRebuild(true);
      });
    } else if (failed.has(key)) routeStatus.set(seg.fromId, 'fallback');
  }
  return pts;
}

let rebuildQueued = false;
let statusDirty = false;
let stopsDirty = false;
function scheduleRebuild(statusChanged = false) {
  statusDirty ||= statusChanged;
  if (rebuildQueued) return;
  rebuildQueued = true;
  requestAnimationFrame(() => {
    rebuildQueued = false;
    rebuild();
  });
}

function rebuild() {
  const p = store.project;
  timeline = buildTimeline(p, geometry, renderer.cssSize);
  renderer.setData(p, timeline);
  // Warm the vehicle images so they're decoded before playback / export.
  for (const sg of timeline.segments) {
    const img = sg.seg.mode === 'air' ? planeImage(sg.seg.color) : badgeImage(MODE_INFO[sg.seg.mode].icon, sg.seg.color);
    if (!img.complete) img.onload = () => draw();
  }
  if (previewTime !== null) previewTime = Math.min(previewTime, timeline.duration);
  draw();
  syncMarkers();
  updateSummary();
  if (statusDirty || stopsDirty) {
    statusDirty = false;
    stopsDirty = false;
    renderStops(p, hooks);
  } else updateStatuses(hooks);
}

function draw() {
  if (!timeline) return;
  if (previewTime === null) renderer.render(null, false);
  else renderer.render(timeline.frameAt(previewTime));
  const scrub = $<HTMLInputElement>('#scrub');
  const t = previewTime ?? 0;
  scrub.value = String(Math.round((t / Math.max(0.01, timeline.duration)) * 1000));
  $('#time').textContent = `${clock(t)} / ${clock(timeline.duration)}`;
  const badge = $('#mode-badge');
  badge.textContent = previewTime === null ? 'Editing · drag pins to move them' : exporting ? 'Recording' : 'Preview';
  badge.classList.toggle('preview', previewTime !== null);
  const playBtn = $('#btn-play');
  if (playBtn.dataset.state !== String(playing)) {
    playBtn.dataset.state = String(playing);
    playBtn.innerHTML = iconSvg(playing ? 'Pause' : 'Play', 20);
  }
  $('#btn-edit').hidden = previewTime === null;
}

const clock = (sec: number) => {
  const whole = Math.round(sec);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
};

function updateSummary() {
  syncSpeed();
  const n = store.project.waypoints.length;
  $('#trip-summary').textContent = n
    ? `${n} stop${n === 1 ? '' : 's'} · ${formatDistance(timeline.totalDistance)} · ${clock(timeline.duration)} video`
    : 'Add your first stop to begin';
}

// ---------------------------------------------------------------- editor markers
let markers: Marker[] = [];
function syncMarkers() {
  markers.forEach((m) => m.remove());
  markers = [];
  const p = store.project;
  p.waypoints.forEach((w, i) => {
    const el = h('div', { class: 'wp-marker', title: w.label || w.name }, i + 1);
    const m = new Marker({ element: el, draggable: true }).setLngLat([w.lng, w.lat]).addTo(renderer.map);
    m.on('dragend', () => {
      const ll = m.getLngLat().wrap();
      store.update(
        (pr) => {
          const t = pr.waypoints.find((x) => x.id === w.id);
          if (!t) return;
          t.lng = ll.lng;
          t.lat = ll.lat;
          delete t.cc; // moved: country comes from the nearest city again
          // Sea curves follow their endpoints.
          for (const s of Object.values(pr.segments)) {
            const idx = pr.waypoints.findIndex((x) => x.id === s.fromId);
            const next = pr.waypoints[idx + 1];
            if (s.mode === 'sea' && s.via.length === 1 && next && (s.fromId === w.id || next.id === w.id))
              s.via = [defaultVia([pr.waypoints[idx].lng, pr.waypoints[idx].lat], [next.lng, next.lat])];
          }
        },
        { structural: true },
      );
    });
    markers.push(m);
  });
  // Draggable bend points for sea routes.
  p.waypoints.forEach((w, i) => {
    const seg = p.segments[w.id];
    const next = p.waypoints[i + 1];
    if (!seg || !next || seg.mode !== 'sea' || seg.pathSource !== 'auto') return;
    const via = seg.via.length ? seg.via : [defaultVia([w.lng, w.lat], [next.lng, next.lat])];
    const aligned = unwrap([[w.lng, w.lat], ...via]).slice(1);
    aligned.forEach((v, vi) => {
      const el = h('div', { class: 'via-marker', title: 'Drag to bend the route · double-click to remove' });
      const m = new Marker({ element: el, draggable: true }).setLngLat(v).addTo(renderer.map);
      let original: LngLat[] = [];
      m.on('dragstart', () => (original = JSON.parse(JSON.stringify(store.project.segments[w.id].via))));
      m.on('drag', () => {
        // Live preview while dragging, without an undo step per pixel.
        const ll = m.getLngLat();
        const s = store.project.segments[w.id];
        if (!s.via.length) s.via = via.slice();
        s.via[vi] = [ll.lng, ll.lat];
        timeline = buildTimeline(store.project, geometry, renderer.cssSize);
        renderer.setData(store.project, timeline);
        draw();
      });
      m.on('dragend', () => {
        const ll = m.getLngLat();
        store.project.segments[w.id].via = original; // so the undo snapshot holds the pre-drag curve
        store.update((pr) => {
          const s = pr.segments[w.id];
          if (!s.via.length) s.via = via.slice();
          s.via[vi] = [ll.lng, ll.lat];
        });
      });
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        store.update(
          (pr) => {
            const s = pr.segments[w.id];
            s.via = (s.via.length ? s.via : via).filter((_, k) => k !== vi);
            if (!s.via.length) s.via = [defaultVia([w.lng, w.lat], [next.lng, next.lat], 0.0001)];
          },
          { structural: true },
        );
      });
      markers.push(m);
    });
  });
  document.body.classList.toggle('hide-markers', previewTime !== null || exporting);
}

renderer.map.on('click', (e) => {
  if (addMode === 'off' || previewTime !== null) return;
  const { lng, lat } = e.lngLat.wrap();
  const mode = addMode;
  // Queue clicks so stops are added in the order they were tapped, even while
  // a country lookup is still in flight.
  addQueue = addQueue.then(() =>
    mode === 'point' ? appendStop(`${lat.toFixed(4)}, ${lng.toFixed(4)}`, lng, lat) : addNearestCity(lng, lat),
  );
});
let addQueue: Promise<void> = Promise.resolve();

/** Add the bundled city nearest the click, staying inside the clicked country. */
async function addNearestCity(lng: number, lat: number) {
  const cc = await reverseCountry(lng, lat);
  const c = (cc && nearestCity(lng, lat, Infinity, cc)) || nearestCity(lng, lat, Infinity);
  if (!c) return appendStop(`${lat.toFixed(4)}, ${lng.toFixed(4)}`, lng, lat);
  appendStop(c.name, c.lng, c.lat, c.cc);
}

function appendStop(name: string, lng: number, lat: number, cc?: string) {
  store.update(
    (p) => {
      const w = makeWaypoint({ name, lng, lat, ...(cc ? { cc } : {}) });
      const last = p.waypoints[p.waypoints.length - 1];
      if (last) p.segments[last.id] = makeSegment(last, w, p.waypoints.length > 1 ? p.segments[p.waypoints[p.waypoints.length - 2].id]?.mode : 'air');
      p.waypoints.push(w);
    },
    { structural: true },
  );
}

// Interacting with the map during a paused preview returns to edit mode.
renderer.map.on('dragstart', () => {
  if (previewTime !== null && !playing && !exporting) setEditMode();
});

// ---------------------------------------------------------------- playback
let lastTs = 0;
function loop(ts: number) {
  if (!playing) return;
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  previewTime = Math.min(timeline.duration, (previewTime ?? 0) + dt);
  if (previewTime >= timeline.duration) playing = false;
  draw();
  if (playing) requestAnimationFrame(loop);
}

function play() {
  if (!store.project.waypoints.length) return toast('Add at least one stop first.');
  if (previewTime === null || previewTime >= timeline.duration) previewTime = 0;
  playing = true;
  document.body.classList.add('hide-markers');
  lastTs = performance.now();
  requestAnimationFrame(loop);
  draw();
}

function pause() {
  playing = false;
  draw();
}

function setEditMode() {
  playing = false;
  previewTime = null;
  document.body.classList.remove('hide-markers');
  draw();
}

$('#btn-play').addEventListener('click', () => (playing ? pause() : play()));
$('#btn-edit').addEventListener('click', () => {
  setEditMode();
  fitAll();
});
$('#scrub').addEventListener('input', (e) => {
  playing = false;
  previewTime = (+(e.target as HTMLInputElement).value / 1000) * timeline.duration;
  document.body.classList.add('hide-markers');
  draw();
});

function fitAll() {
  rebuild(); // make sure the overview reflects the latest edits
  const c = timeline.overview;
  renderer.map.easeTo({ center: c.center, zoom: c.zoom, bearing: 0, pitch: 0, duration: 600 });
}
window.addEventListener('tmv:fit', () => {
  setEditMode();
  setTimeout(fitAll, 30);
});
$('#btn-fit').addEventListener('click', () => {
  setEditMode();
  fitAll();
});

function setAddMode(mode: typeof addMode) {
  addMode = mode;
  document.querySelectorAll<HTMLElement>('[data-add]').forEach((b) => b.classList.toggle('on', b.dataset.add === mode));
  document.body.classList.toggle('add-click', mode !== 'off');
  if (mode === 'off') return;
  setEditMode();
  toast(mode === 'city' ? 'Tap the map to add the nearest city in that country.' : 'Tap the map to add a stop at that exact spot.');
}
document.querySelectorAll<HTMLElement>('[data-add]').forEach((b) =>
  b.addEventListener('click', () => setAddMode(addMode === b.dataset.add ? 'off' : (b.dataset.add as typeof addMode))),
);

// ---------------------------------------------------------------- toolbar quick settings
const aspectSwitch = $('#quick-aspect');
aspectSwitch.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-aspect]');
  if (btn) store.update((p) => (p.settings.aspect = btn.dataset.aspect as Project['settings']['aspect']), { structural: true });
});
$<HTMLInputElement>('#quick-globe').addEventListener('change', (e) =>
  store.update((p) => (p.settings.globe = (e.target as HTMLInputElement).checked), { structural: true }),
);

function syncToolbar() {
  const s = store.project.settings;
  aspectSwitch.querySelectorAll<HTMLElement>('[data-aspect]').forEach((b) => b.classList.toggle('on', b.dataset.aspect === s.aspect));
  $<HTMLInputElement>('#quick-globe').checked = s.globe;
}

// ---------------------------------------------------------------- speed control
const speedBtn = $('#btn-speed');
const speedPop = $('#speed-pop');
const speedRange = $<HTMLInputElement>('#speed-range');
const fmtSpeed = (v: number) => `${+v.toFixed(2)}×`;

function setSpeed(v: number) {
  const speed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(v * 100) / 100));
  if (speed === store.project.settings.speed) return;
  store.update((p) => (p.settings.speed = speed));
}

function syncSpeed() {
  const v = store.project.settings.speed;
  $('#speed-label').textContent = fmtSpeed(v);
  speedBtn.classList.toggle('changed', Math.abs(v - 1) > 0.001);
  if (document.activeElement !== speedRange) speedRange.value = String(v);
  speedPop.querySelectorAll<HTMLElement>('[data-speed]').forEach((b) => b.classList.toggle('on', Math.abs(+b.dataset.speed! - v) < 0.001));
  if (timeline) $('#speed-len').textContent = `Video length ${clock(timeline.duration)}`;
}

speedBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  speedPop.hidden = !speedPop.hidden;
  speedBtn.setAttribute('aria-expanded', String(!speedPop.hidden));
});
speedPop.addEventListener('click', (e) => {
  e.stopPropagation();
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-speed]');
  if (b) setSpeed(+b.dataset.speed!);
});
speedRange.addEventListener('input', () => setSpeed(+speedRange.value));
document.addEventListener('click', () => {
  speedPop.hidden = true;
  speedBtn.setAttribute('aria-expanded', 'false');
});

// ---------------------------------------------------------------- tabs, menu, keyboard
document.querySelectorAll<HTMLButtonElement>('.tab').forEach((tab) =>
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $('#panel-route').hidden = tab.dataset.tab !== 'route';
    $('#panel-video').hidden = tab.dataset.tab !== 'video';
  }),
);

const menuPop = $('#menu-pop');
$('#btn-menu').addEventListener('click', (e) => {
  e.stopPropagation();
  menuPop.hidden = !menuPop.hidden;
});
document.addEventListener('click', () => (menuPop.hidden = true));
menuPop.addEventListener('click', async (e) => {
  const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
  menuPop.hidden = true;
  switch (action) {
    case 'import-gps':
      $<HTMLInputElement>('#file-gps').click();
      break;
    case 'open':
      $<HTMLInputElement>('#file-project').click();
      break;
    case 'save': {
      const blob = new Blob([JSON.stringify(store.project, null, 2)], { type: 'application/json' });
      download(blob, `${slug(store.project.settings.title)}.travelmap.json`);
      break;
    }
    case 'share':
      await copyShareLink();
      break;
    case 'reverse':
      store.update(
        (p) => {
          const modes = p.waypoints.slice(0, -1).map((w) => p.segments[w.id]);
          p.waypoints.reverse();
          const segs: Project['segments'] = {};
          modes.reverse().forEach((s, i) => {
            const from = p.waypoints[i];
            const to = p.waypoints[i + 1];
            segs[from.id] = {
              ...s,
              fromId: from.id,
              via: s.via.slice().reverse(),
              track: s.track?.slice().reverse(),
            };
            if (s.mode === 'sea' && !s.via.length) segs[from.id].via = [defaultVia([from.lng, from.lat], [to.lng, to.lat])];
          });
          p.segments = segs;
        },
        { structural: true },
      );
      break;
    case 'demo':
      resetToDemo();
      setTimeout(fitAll, 50);
      break;
    case 'clear':
      clearStops();
      break;
  }
});

function clearStops() {
  if (!store.project.waypoints.length) return;
  if (!confirm('Remove all stops?')) return;
  setEditMode();
  store.update((p) => ((p.waypoints = []), (p.segments = {})), { structural: true });
}
$('#btn-clear').addEventListener('click', clearStops);

$('#btn-undo').addEventListener('click', () => store.undo());
$('#btn-redo').addEventListener('click', () => store.redo());

document.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement).tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    if (e.shiftKey) store.redo();
    else store.undo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) {
    e.preventDefault();
    store.redo();
  } else if (e.key === ' ' && !typing && !exporting) {
    e.preventDefault();
    if (playing) pause();
    else play();
  } else if (e.key === 'Escape' && !exporting && !typing) {
    if (document.body.classList.contains('theater')) setTheater(false);
    else if (!speedPop.hidden) {
      speedPop.hidden = true;
      speedBtn.setAttribute('aria-expanded', 'false');
    } else setEditMode();
  }
});

// ---------------------------------------------------------------- full screen
// A CSS "theater" mode (works everywhere, including iPhone), plus real full
// screen and a landscape/portrait lock where the browser allows it.
const fsBtn = $('#btn-fullscreen');
function setTheater(on: boolean) {
  if (document.body.classList.contains('theater') === on) return;
  document.body.classList.toggle('theater', on);
  fsBtn.innerHTML = iconSvg(on ? 'Minimize' : 'Maximize', 18);
  fsBtn.title = on ? 'Exit full screen' : 'Full screen';
  fsBtn.setAttribute('aria-label', fsBtn.title);
  if (on) {
    const [aw, ah] = store.project.settings.aspect.split(':').map(Number);
    document.documentElement
      .requestFullscreen?.()
      .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.(aw >= ah ? 'landscape' : 'portrait'))
      .catch(() => undefined);
  } else {
    screen.orientation?.unlock?.();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  }
  requestAnimationFrame(() => {
    layoutStage();
    scheduleRebuild();
  });
}
fsBtn.addEventListener('click', () => setTheater(!document.body.classList.contains('theater')));
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) setTheater(false);
});

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'travel-map';

// ---------------------------------------------------------------- file import
$<HTMLInputElement>('#file-gps').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  await importFiles(files);
});

async function importFiles(files: File[]) {
  for (const f of files) {
    try {
      const text = await f.text();
      let summary = { points: 0, tracks: 0 };
      store.update((p) => (summary = importIntoProject(p, text, f.name)), { structural: true });
      toast(`Imported ${f.name}: ${summary.tracks} track(s), ${summary.points} point(s).`);
    } catch (err) {
      toast(`Couldn't import ${f.name}: ${(err as Error).message}`, 5000);
    }
  }
  setEditMode();
  setTimeout(fitAll, 50);
}

$<HTMLInputElement>('#file-project').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  try {
    store.replace(normalize(JSON.parse(await f.text())));
    toast(`Opened ${f.name}`);
    setTimeout(fitAll, 50);
  } catch {
    toast('That file is not a valid project.');
  }
});

// Drag & drop files onto the window.
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  const project = files.find((f) => f.name.endsWith('.travelmap.json'));
  if (project) {
    project.text().then((t) => store.replace(normalize(JSON.parse(t))));
    return;
  }
  importFiles(files);
});

// ---------------------------------------------------------------- share links (#p=...)
async function encodeProject(p: Project): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(p));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = '';
  buf.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function decodeProject(s: string): Promise<Project> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return normalize(JSON.parse(await new Response(stream).text()));
}

async function copyShareLink() {
  // Imported GPS tracks can be huge; leave them out of links.
  const p: Project = JSON.parse(JSON.stringify(store.project));
  let dropped = false;
  for (const s of Object.values(p.segments)) {
    if (s.track && s.track.length > 200) {
      const step = Math.ceil(s.track.length / 200);
      s.track = s.track.filter((_, i) => i % step === 0 || i === s.track!.length - 1);
      dropped = true;
    }
  }
  const url = `${location.origin}${location.pathname}#p=${await encodeProject(p)}`;
  try {
    await navigator.clipboard.writeText(url);
    toast(dropped ? 'Link copied (GPS tracks simplified to keep it short).' : 'Share link copied to clipboard.');
  } catch {
    prompt('Copy this link:', url);
  }
}

async function loadFromHash() {
  const m = location.hash.match(/#p=([\w-]+)/);
  if (!m) return false;
  try {
    store.replace(await decodeProject(m[1]));
    history.replaceState(null, '', location.pathname + location.search);
    toast('Loaded trip from link.');
    return true;
  } catch {
    toast('The shared link could not be read.');
    return false;
  }
}

// ---------------------------------------------------------------- export dialog
const dlg = $<HTMLDialogElement>('#export-dialog');
const form = $<HTMLFormElement>('#export-form');
let exportAbort: AbortController | null = null;
let lastResult: ExportResult | null = null;

function updateExportOptions() {
  const method = (form.elements.namedItem('method') as RadioNodeList).value;
  $('#opts-realtime').hidden = method !== 'realtime';
  $('#opts-frames').hidden = method !== 'frames';
}
form.addEventListener('change', updateExportOptions);

$('#btn-export').addEventListener('click', () => {
  if (!store.project.waypoints.length) return toast('Add at least one stop first.');
  pause();
  const s = store.project.settings;
  const { width, height } = exportDimensions(s);
  $('#export-size').textContent = `${s.aspect} · ${width}×${height} · ${clock(timeline.duration)} long at ${fmtSpeed(s.speed)} speed`;
  const wc = supportsWebCodecs();
  const webcodecsLabel = $('#method-webcodecs');
  webcodecsLabel.classList.toggle('disabled', !wc);
  (webcodecsLabel.querySelector('input') as HTMLInputElement).disabled = !wc;
  if (!supportsMediaRecorder() && wc) (form.elements.namedItem('method') as RadioNodeList).value = 'frames';
  $('#export-progress').hidden = true;
  $('#export-result').hidden = true;
  $<HTMLButtonElement>('#export-start').disabled = false;
  $('#export-cancel').textContent = 'Close';
  updateExportOptions();
  dlg.showModal();
});

function setProgress(f: number, msg: string) {
  $('#export-bar').style.width = `${Math.round(f * 100)}%`;
  $('#export-msg').textContent = msg;
}

function showResult(res: ExportResult) {
  lastResult = res;
  const url = URL.createObjectURL(res.blob);
  const video = $<HTMLVideoElement>('#export-video');
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = url;
  const a = $<HTMLAnchorElement>('#export-download');
  a.href = url;
  a.download = `${slug(store.project.settings.title)}.${res.ext}`;
  a.innerHTML = `${iconSvg('Download', 18)} Download ${res.ext.toUpperCase()} · ${(res.blob.size / 1e6).toFixed(1)} MB`;
  $('#export-to-mp4').hidden = res.ext === 'mp4';
  $('#export-result').hidden = false;
}

async function runExport(task: (signal: AbortSignal) => Promise<ExportResult>) {
  exportAbort = new AbortController();
  exporting = true;
  document.body.classList.add('exporting', 'hide-markers');
  $<HTMLButtonElement>('#export-start').disabled = true;
  $('#export-cancel').textContent = 'Cancel';
  $('#export-progress').hidden = false;
  $('#export-result').hidden = true;
  const interactive = renderer.map.dragPan.isEnabled();
  renderer.map.dragPan.disable();
  renderer.map.scrollZoom.disable();
  const t0 = performance.now();
  try {
    const res = await task(exportAbort.signal);
    setProgress(1, `Your video is ready (took ${((performance.now() - t0) / 1000).toFixed(0)} s).`);
    showResult(res);
  } catch (err) {
    if ((err as Error).name === 'AbortError') setProgress(0, 'Cancelled.');
    else {
      console.error(err);
      setProgress(0, `Export failed: ${(err as Error).message}`);
    }
  } finally {
    exporting = false;
    exportAbort = null;
    document.body.classList.remove('exporting');
    if (interactive) renderer.map.dragPan.enable();
    renderer.map.scrollZoom.enable();
    $<HTMLButtonElement>('#export-start').disabled = false;
    $('#export-cancel').textContent = 'Close';
    previewTime = timeline.duration;
    layoutStage();
    draw();
  }
}

$('#export-start').addEventListener('click', () => {
  const s = store.project.settings;
  const size = exportDimensions(s);
  const fd = new FormData(form);
  const method = fd.get('method');
  playing = false;
  previewTime = 0;
  rebuild();
  runExport(async (signal) => {
    const job = { signal, onProgress: setProgress };
    await Promise.all([document.fonts.ready, imagesReady()]);
    if (method === 'frames') {
      return recordFramePerfect(renderer, timeline, s, size, (fd.get('container') as 'mp4' | 'webm') ?? 'mp4', job);
    }
    if (fd.get('warm')) await warmTiles(renderer, timeline, job);
    const res = await fixWebmDuration(await recordRealtime(renderer, timeline, s, size, job));
    if (fd.get('mp4') && res.ext !== 'mp4') {
      showResult(res); // keep the WebM available even if conversion fails
      return convertToMp4(res.blob, s, job);
    }
    return res;
  });
});

$('#export-to-mp4').addEventListener('click', () => {
  if (!lastResult) return;
  const src = lastResult.blob;
  runExport((signal) => convertToMp4(src, store.project.settings, { signal, onProgress: setProgress }));
});

$('#export-cancel').addEventListener('click', () => {
  if (exportAbort) exportAbort.abort();
  else dlg.close();
});
dlg.addEventListener('cancel', (e) => {
  if (exporting) e.preventDefault();
});

// ---------------------------------------------------------------- store wiring
let lastStyle = store.project.settings.mapStyle;
let lastGlobe = store.project.settings.globe;
let lastAspect = store.project.settings.aspect;
let lastRes = store.project.settings.resolution;
let lastSpeed = store.project.settings.speed;

store.subscribe((p, { structural }) => {
  const s = p.settings;
  if (s.mapStyle !== lastStyle) {
    lastStyle = s.mapStyle;
    renderer.setStyle(s.mapStyle);
  }
  if (s.globe !== lastGlobe) {
    lastGlobe = s.globe;
    renderer.setGlobe(s.globe);
  }
  if (s.speed !== lastSpeed) {
    // Same moment of the trip, re-timed: scale the preview position.
    if (previewTime !== null) previewTime *= lastSpeed / s.speed;
    lastSpeed = s.speed;
  }
  if (s.aspect !== lastAspect || s.resolution !== lastRes) {
    lastAspect = s.aspect;
    lastRes = s.resolution;
    layoutStage();
  }
  if (structural) {
    stopsDirty = true; // re-rendered in rebuild(), once durations are known
    renderVideoSettings(s);
    syncToolbar();
  }
  scheduleRebuild();
});

// ---------------------------------------------------------------- boot
initSearch();
hydrateIcons();
// Redraw the canvas text once the bundled font has loaded.
document.fonts.load('600 16px "Noto Sans Variable"').then(() => draw()).catch(() => undefined);
(async () => {
  await loadFromHash();
  const p = store.project;
  renderVideoSettings(p.settings);
  syncToolbar();
  layoutStage();
  stopsDirty = true; // render the stop list after the first rebuild, when leg durations are known
  rebuild();
  const c = timeline.overview;
  renderer.map.jumpTo({ center: c.center, zoom: c.zoom });
})();

// Dev-only handle for debugging in the console.
if (import.meta.env.DEV) Object.assign(globalThis, { __tmv: { renderer, store } });
