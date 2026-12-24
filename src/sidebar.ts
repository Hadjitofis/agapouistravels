import { $, debounce, h } from './dom';
import { coordResult, flagEmoji, searchNominatim, searchOffline } from './geocode';
import { defaultVia, formatDistance, parseCoords } from './geo';
import { MAP_STYLES, MODE_INFO, makeSegment, makeWaypoint, store } from './state';
import type { GeoResult, Project, Segment, TransportMode, VideoSettings } from './types';

export type RouteStatus = 'loading' | 'ok' | 'fallback' | undefined;

export interface SidebarHooks {
  routeStatus: (fromId: string) => RouteStatus;
  segmentDistance: (fromId: string) => number | undefined;
  focusStop: (id: string) => void;
}

const MODES = Object.keys(MODE_INFO) as TransportMode[];
const openSegments = new Set<string>();

// ---------------- search ----------------
export function initSearch() {
  const input = $<HTMLInputElement>('#search');
  const list = $<HTMLUListElement>('#search-results');
  let results: GeoResult[] = [];
  let active = 0;
  let ctl: AbortController | null = null;
  let status = '';

  const render = () => {
    list.replaceChildren(
      ...results.map((r, i) =>
        h(
          'li',
          {
            class: i === active ? 'active' : '',
            onmousedown: (e: Event) => {
              e.preventDefault();
              choose(r);
            },
          },
          h('span', {}, r.cc ? flagEmoji(r.cc) : r.source === 'coords' ? '📍' : '🌐'),
          h('span', { class: 'r-name' }, r.name),
          h('span', { class: 'r-detail' }, r.detail),
          h('span', { class: 'r-src' }, r.source === 'nominatim' ? 'OSM' : r.source === 'coords' ? '' : ''),
        ),
      ),
      ...(status ? [h('li', { class: 'r-status' }, status)] : []),
    );
    list.hidden = !results.length && !status;
  };

  const choose = (r: GeoResult) => {
    store.update(
      (p) => {
        const w = makeWaypoint({ name: r.name, lng: r.lng, lat: r.lat }, r.cc);
        const last = p.waypoints[p.waypoints.length - 1];
        if (last) {
          const prevMode = p.waypoints.length > 1 ? p.segments[p.waypoints[p.waypoints.length - 2].id]?.mode : undefined;
          p.segments[last.id] = makeSegment(last, w, prevMode ?? 'air');
        }
        p.waypoints.push(w);
      },
      { structural: true },
    );
    input.value = '';
    results = [];
    status = '';
    render();
  };

  const remote = debounce(async (q: string) => {
    ctl?.abort();
    ctl = new AbortController();
    status = 'Searching OpenStreetMap…';
    render();
    try {
      const online = await searchNominatim(q, ctl.signal);
      if (input.value.trim() !== q) return;
      const seen = new Set(results.map((r) => `${r.name}|${r.lat.toFixed(1)}|${r.lng.toFixed(1)}`));
      for (const r of online) {
        const k = `${r.name}|${r.lat.toFixed(1)}|${r.lng.toFixed(1)}`;
        if (!seen.has(k)) results.push(r);
        seen.add(k);
      }
      status = results.length ? '' : 'No results';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      status = results.length ? '' : 'Online search unavailable — try “lat, lng”.';
    }
    render();
  }, 500);

  input.addEventListener('input', () => {
    const q = input.value.trim();
    active = 0;
    status = '';
    ctl?.abort();
    if (!q) {
      results = [];
      render();
      return;
    }
    const c = coordResult(q);
    results = c ? [c] : searchOffline(q, 6);
    render();
    if (!c && q.length >= 3) remote(q);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') active = Math.min(results.length - 1, active + 1);
    else if (e.key === 'ArrowUp') active = Math.max(0, active - 1);
    else if (e.key === 'Enter' && results[active]) {
      e.preventDefault();
      choose(results[active]);
      return;
    } else if (e.key === 'Escape') {
      results = [];
      status = '';
    } else return;
    e.preventDefault();
    render();
  });
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 150));
  input.addEventListener('focus', () => render());
}

// ---------------- stops list ----------------
let dragId: string | null = null;

export function renderStops(p: Project, hooks: SidebarHooks) {
  const ol = $<HTMLOListElement>('#stops');
  $('#stops-empty').hidden = p.waypoints.length > 0;
  ol.replaceChildren(
    ...p.waypoints.flatMap((w, i) => {
      const items: HTMLElement[] = [stopCard(p, w.id, i, hooks)];
      if (i < p.waypoints.length - 1) items.push(segmentRow(p, p.segments[w.id], hooks));
      return items;
    }),
  );
}

function stopCard(p: Project, id: string, index: number, hooks: SidebarHooks): HTMLElement {
  const w = p.waypoints[index];
  const set = (fn: (wp: typeof w) => void) =>
    store.update((pr) => {
      const t = pr.waypoints.find((x) => x.id === id);
      if (t) fn(t);
    });

  const coordInput = h('input', {
    value: `${w.lat.toFixed(5)}, ${w.lng.toFixed(5)}`,
    title: 'Latitude, longitude',
    onchange: (e: Event) => {
      const el = e.target as HTMLInputElement;
      const c = parseCoords(el.value);
      el.classList.toggle('invalid', !c);
      if (c) set((t) => ((t.lng = c[0]), (t.lat = c[1])));
    },
  });

  const li = h(
    'li',
    { class: 'stop', draggable: 'true', dataset: { id } },
    h(
      'div',
      { class: 'stop-row' },
      h('span', { class: 'handle', title: 'Drag to reorder' }, '⋮⋮'),
      h('span', { class: 'num', onclick: () => hooks.focusStop(id), title: 'Show on map', style: 'cursor:pointer' }, index + 1),
      h('input', {
        class: 'emoji-in',
        value: w.emoji,
        maxlength: 8,
        title: 'Flag / emoji',
        placeholder: '🏳️',
        oninput: (e: Event) => set((t) => (t.emoji = (e.target as HTMLInputElement).value)),
      }),
      h('input', {
        class: 'label-in',
        value: w.label,
        placeholder: w.name,
        title: 'Label shown in the video',
        oninput: (e: Event) => set((t) => (t.label = (e.target as HTMLInputElement).value)),
      }),
      h('button', {
        class: 'icon-btn danger',
        title: 'Remove stop',
        onclick: () =>
          store.update(
            (pr) => {
              pr.waypoints = pr.waypoints.filter((x) => x.id !== id);
              delete pr.segments[id];
            },
            { structural: true },
          ),
      }, '✕'),
    ),
    h(
      'div',
      { class: 'stop-details' },
      h('label', { class: 'field' }, 'Coordinates', coordInput),
      h(
        'label',
        { class: 'field' },
        'Pause (s)',
        h('input', {
          type: 'number',
          min: 0,
          max: 30,
          step: 0.5,
          value: w.dwell,
          oninput: (e: Event) => set((t) => (t.dwell = Math.max(0, +(e.target as HTMLInputElement).value || 0))),
        }),
      ),
    ),
  );

  li.addEventListener('dragstart', (e) => {
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT') {
      e.preventDefault();
      return;
    }
    dragId = id;
    li.classList.add('dragging');
    e.dataTransfer!.effectAllowed = 'move';
    e.dataTransfer!.setData('text/plain', id);
  });
  li.addEventListener('dragend', () => {
    dragId = null;
    li.classList.remove('dragging');
    document.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  });
  li.addEventListener('dragover', (e) => {
    if (!dragId || dragId === id) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    li.classList.toggle('drop-before', before);
    li.classList.toggle('drop-after', !before);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    const from = dragId;
    if (!from || from === id) return;
    const before = li.classList.contains('drop-before');
    store.update(
      (pr) => {
        const moving = pr.waypoints.find((x) => x.id === from)!;
        const rest = pr.waypoints.filter((x) => x.id !== from);
        let idx = rest.findIndex((x) => x.id === id);
        if (!before) idx++;
        rest.splice(idx, 0, moving);
        pr.waypoints = rest;
        resetSeaCurves(pr);
      },
      { structural: true },
    );
  });
  return li;
}

/** After a reorder, sea curves pointing at old neighbours no longer make sense. */
function resetSeaCurves(pr: Project) {
  pr.waypoints.forEach((w, i) => {
    const s = pr.segments[w.id];
    const next = pr.waypoints[i + 1];
    if (s && next && s.mode === 'sea' && s.pathSource !== 'custom') s.via = [defaultVia([w.lng, w.lat], [next.lng, next.lat])];
    if (s && s.pathSource === 'custom' && s.track) {
      // An imported track no longer connects these stops.
      s.pathSource = 'auto';
      s.track = undefined;
    }
  });
}

function segmentRow(p: Project, seg: Segment, hooks: SidebarHooks): HTMLElement {
  const id = seg.fromId;
  const set = (fn: (s: Segment) => void, structural = false) =>
    store.update((pr) => {
      const s = pr.segments[id];
      if (s) fn(s);
    }, { structural });
  const open = openSegments.has(id);
  const status = hooks.routeStatus(id);
  const dist = hooks.segmentDistance(id);
  const statusText =
    status === 'loading' ? '⏳ routing…' : status === 'fallback' ? '⚠ road route unavailable — straight line' : status === 'ok' ? '✓ road route' : '';

  const idx = p.waypoints.findIndex((w) => w.id === id);
  const toWp = p.waypoints[idx + 1];

  const extra = h(
    'div',
    { class: 'seg-extra', hidden: !open },
    h(
      'label',
      { class: 'field' },
      'Path',
      h(
        'select',
        {
          onchange: (e: Event) => set((s) => (s.pathSource = (e.target as HTMLSelectElement).value as Segment['pathSource']), true),
        },
        h('option', { value: 'auto', selected: seg.pathSource === 'auto' }, seg.mode === 'car' || seg.mode === 'walk' ? 'Follow roads / paths' : seg.mode === 'sea' ? 'Curve (drag ◆ on map)' : 'Great-circle arc'),
        h('option', { value: 'straight', selected: seg.pathSource === 'straight' }, 'Straight / geodesic'),
        seg.track ? h('option', { value: 'custom', selected: seg.pathSource === 'custom' }, 'Imported GPS track') : null,
      ),
    ),
    h(
      'label',
      { class: 'field' },
      'Icon (emoji)',
      h('input', {
        value: seg.icon,
        placeholder: MODE_INFO[seg.mode].icon || 'none',
        maxlength: 8,
        oninput: (e: Event) => set((s) => (s.icon = (e.target as HTMLInputElement).value)),
      }),
    ),
    h(
      'label',
      { class: 'field' },
      `Line width (${seg.width}px)`,
      h('input', {
        type: 'range',
        min: 1,
        max: 12,
        step: 0.5,
        value: seg.width,
        oninput: (e: Event) => {
          const v = +(e.target as HTMLInputElement).value;
          ((e.target as HTMLElement).parentElement!.firstChild as Text).textContent = `Line width (${v}px)`;
          set((s) => (s.width = v));
        },
      }),
    ),
    seg.mode === 'sea'
      ? h(
          'div',
          { class: 'field', style: 'justify-content:flex-end; flex-direction:row; gap:6px' },
          h('button', {
            class: 'small-btn',
            title: 'Add another bend point',
            onclick: () =>
              set((s) => {
                const a = [p.waypoints[idx].lng, p.waypoints[idx].lat] as [number, number];
                const last = s.via[s.via.length - 1] ?? a;
                const b = toWp ? ([toWp.lng, toWp.lat] as [number, number]) : a;
                s.via.push([(last[0] + b[0]) / 2, (last[1] + b[1]) / 2]);
              }, true),
          }, '＋ bend'),
          h('button', {
            class: 'small-btn',
            title: 'Reset the curve',
            onclick: () =>
              set((s) => {
                if (toWp) s.via = [defaultVia([p.waypoints[idx].lng, p.waypoints[idx].lat], [toWp.lng, toWp.lat])];
              }, true),
          }, '↺ reset'),
        )
      : null,
    statusText || dist ? h('div', { class: `status ${status ?? ''} wide` }, [dist ? formatDistance(dist) : '', statusText].filter(Boolean).join(' · ')) : null,
  );

  return h(
    'li',
    { class: 'segment', dataset: { seg: id } },
    h(
      'div',
      { class: 'modes' },
      ...MODES.map((m) =>
        h(
          'button',
          {
            class: seg.mode === m ? 'on' : '',
            title: MODE_INFO[m].label,
            onclick: () =>
              set((s) => {
                s.mode = m;
                s.color = MODE_INFO[m].color;
                s.dashed = MODE_INFO[m].dashed;
                if (s.pathSource === 'custom' && !s.track) s.pathSource = 'auto';
                if (m === 'sea' && !s.via.length && toWp) s.via = [defaultVia([p.waypoints[idx].lng, p.waypoints[idx].lat], [toWp.lng, toWp.lat])];
              }, true),
          },
          MODE_INFO[m].icon || '⤼',
        ),
      ),
    ),
    h(
      'div',
      { class: 'seg-row' },
      h('label', { title: 'Travel time in seconds' }, '⏱ ', h('input', {
        type: 'number',
        min: 0.5,
        max: 60,
        step: 0.5,
        value: seg.duration,
        oninput: (e: Event) => set((s) => (s.duration = Math.max(0.5, +(e.target as HTMLInputElement).value || 0.5))),
      }), ' s'),
      seg.mode !== 'jump'
        ? h('input', {
            type: 'color',
            value: seg.color,
            title: 'Line colour',
            oninput: (e: Event) => set((s) => (s.color = (e.target as HTMLInputElement).value)),
          })
        : null,
      seg.mode !== 'jump'
        ? h('label', { class: 'check', title: 'Dashed line' }, h('input', {
            type: 'checkbox',
            checked: seg.dashed,
            onchange: (e: Event) => set((s) => (s.dashed = (e.target as HTMLInputElement).checked)),
          }), 'dashed')
        : h('span', {}, 'camera jumps, no line'),
      h('button', {
        class: 'seg-more',
        onclick: (e: Event) => {
          if (openSegments.has(id)) openSegments.delete(id);
          else openSegments.add(id);
          extra.hidden = !openSegments.has(id);
          (e.target as HTMLElement).textContent = extra.hidden ? 'More ▾' : 'Less ▴';
        },
      }, open ? 'Less ▴' : 'More ▾'),
      h('span', { class: `status ${status ?? ''}`, dataset: { status: id } }, status === 'loading' ? '⏳' : status === 'fallback' ? '⚠' : ''),
    ),
    extra,
  );
}

/** Update only the routing indicators (no full re-render, inputs keep focus). */
export function updateStatuses(hooks: SidebarHooks) {
  document.querySelectorAll<HTMLElement>('[data-status]').forEach((el) => {
    const st = hooks.routeStatus(el.dataset.status!);
    el.className = `status ${st ?? ''}`;
    el.textContent = st === 'loading' ? '⏳' : st === 'fallback' ? '⚠' : '';
    el.title = st === 'fallback' ? 'Road routing unavailable — using a straight line' : '';
  });
}

// ---------------- video settings ----------------
export function renderVideoSettings(s: VideoSettings) {
  const panel = $('#panel-video');
  const set = <K extends keyof VideoSettings>(k: K, v: VideoSettings[K], structural = false) =>
    store.update((p) => (p.settings[k] = v), { structural });

  const text = (k: 'title' | 'subtitle', label: string, ph = '') =>
    h('label', { class: 'field wide' }, label, h('input', { value: s[k], placeholder: ph, oninput: (e: Event) => set(k, (e.target as HTMLInputElement).value) }));

  const select = <K extends keyof VideoSettings>(k: K, label: string, opts: [string, string][], num = false, wide = false) =>
    h(
      'label',
      { class: `field${wide ? ' wide' : ''}` },
      label,
      h(
        'select',
        { onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; set(k, (num ? +v : v) as VideoSettings[K], true); } },
        ...opts.map(([v, t]) => h('option', { value: v, selected: String(s[k]) === v }, t)),
      ),
    );

  const range = (k: 'pitch' | 'stopZoom' | 'intro' | 'outro' | 'bitrateMbps', label: string, min: number, max: number, step: number, unit = '') => {
    const val = h('span', { class: 'range-val' }, `${s[k]}${unit}`);
    return h(
      'label',
      { class: 'field' },
      h('span', {}, label, ' ', val),
      h('input', {
        type: 'range',
        min,
        max,
        step,
        value: s[k],
        oninput: (e: Event) => {
          const v = +(e.target as HTMLInputElement).value;
          val.textContent = `${v}${unit}`;
          set(k, v);
        },
      }),
    );
  };

  const check = (k: 'showLabels' | 'showFuturePath' | 'showStats' | 'globe', label: string) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s[k], onchange: (e: Event) => set(k, (e.target as HTMLInputElement).checked, true) }), label);

  panel.replaceChildren(
    h(
      'div',
      { class: 'settings' },
      h('h3', {}, 'Title card'),
      h('div', { class: 'grid' }, text('title', 'Title', 'My Trip'), text('subtitle', 'Subtitle', 'Summer 2026')),
      h('h3', {}, 'Format'),
      h(
        'div',
        { class: 'grid' },
        select('aspect', 'Aspect ratio', [['16:9', '16:9 Landscape'], ['9:16', '9:16 Story'], ['1:1', '1:1 Square'], ['4:5', '4:5 Portrait']]),
        select('resolution', 'Resolution', [['720', '720p'], ['1080', '1080p'], ['1440', '1440p']], true),
        select('fps', 'Frame rate', [['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps']], true),
        range('bitrateMbps', 'Bitrate', 2, 40, 1, ' Mbps'),
      ),
      h('h3', {}, 'Map'),
      h(
        'div',
        { class: 'grid' },
        select('mapStyle', 'Style', MAP_STYLES.map((m) => [m.id, m.label]), false, true),
        check('globe', '🌍 Globe projection'),
        check('showFuturePath', 'Preview upcoming route'),
      ),
      h('h3', {}, 'Camera'),
      h(
        'div',
        { class: 'grid' },
        select('camera', 'Mode', [['follow', 'Follow traveller'], ['cinematic', 'Cinematic (rotate + tilt)'], ['overview', 'Static overview']], false, true),
        range('stopZoom', 'Stop zoom', 2, 14, 0.5),
        range('pitch', 'Tilt', 0, 60, 1, '°'),
        range('intro', 'Intro', 0, 10, 0.5, 's'),
        range('outro', 'Outro', 0, 10, 0.5, 's'),
      ),
      h('h3', {}, 'Overlays'),
      h(
        'div',
        { class: 'grid' },
        check('showLabels', 'Stop labels'),
        check('showStats', 'Distance counter'),
        select('labelTheme', 'Label theme', [['light', 'Light'], ['dark', 'Dark']], false, true),
      ),
    ),
  );
}
