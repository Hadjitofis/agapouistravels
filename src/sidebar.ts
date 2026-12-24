import { $, debounce, h, toast } from './dom';
import {
  citiesInCountry,
  coordResult,
  isExactCountry,
  resolvePlaceOffline,
  searchCountries,
  parsePlaceList,
  type PlaceItem,
  searchNominatim,
  searchOffline,
  stopCountry,
  type CountryHit,
} from './geocode';
import { defaultVia, formatDistance } from './geo';
import { icon } from './icons';
import { COLOR_PRESETS, DEFAULT_WIDTH, MAP_STYLES, MODE_INFO, makeSegment, makeWaypoint, modeColor, setModeColor, store } from './state';
import type { GeoResult, Project, Segment, TransportMode, VideoSettings } from './types';

export type RouteStatus = 'loading' | 'ok' | 'fallback' | undefined;

export interface SidebarHooks {
  routeStatus: (fromId: string) => RouteStatus;
  segmentInfo: (fromId: string) => { distance: number; duration: number } | undefined;
  focusStop: (id: string) => void;
}

const MODES = Object.keys(MODE_INFO) as TransportMode[];
let openLeg: string | null = null;

/** When set, new stops go right after this stop instead of at the end. */
let insertAfter: string | null = null;

/** Start adding a stop between `afterId` and the stop after it. */
export function startInsert(afterId: string) {
  insertAfter = afterId;
  renderInsertBanner();
  const panel = $('#panel-route');
  panel.scrollTo({ top: 0, behavior: 'smooth' });
  $<HTMLInputElement>('#search').focus({ preventScroll: true });
}

function cancelInsert() {
  insertAfter = null;
  renderInsertBanner();
}

function renderInsertBanner() {
  const banner = $('#insert-banner');
  const p = store.project;
  const i = insertAfter ? p.waypoints.findIndex((w) => w.id === insertAfter) : -1;
  if (i < 0 || i >= p.waypoints.length - 1) insertAfter = null;
  banner.hidden = !insertAfter;
  $<HTMLInputElement>('#search').placeholder = insertAfter ? 'Which place goes here?' : 'Where to? City, country or airport code';
  if (!insertAfter) return;
  banner.replaceChildren(
    icon('CornerDownRight', 15),
    h('span', {}, 'Adding between ', h('b', {}, p.waypoints[i].label), ' and ', h('b', {}, p.waypoints[i + 1].label)),
    h('button', { type: 'button', class: 'link-btn', onclick: cancelInsert }, 'Cancel'),
  );
}

/**
 * Put new stops in the trip: after `insertAfter` if set, otherwise at the end.
 * Inserted stops inherit the style of the leg they split; `mode` overrides how
 * you travel to each new stop (flights by default at the end of the trip).
 */
function insertStops(p: Project, items: { name: string; lng: number; lat: number; cc?: string; mode?: TransportMode }[]) {
  let at = insertAfter ? p.waypoints.findIndex((w) => w.id === insertAfter) + 1 : 0;
  if (at <= 0) at = p.waypoints.length;
  for (const it of items) {
    const w = makeWaypoint({ name: it.name, lng: it.lng, lat: it.lat, ...(it.cc ? { cc: it.cc } : {}) });
    const prev = p.waypoints[at - 1];
    const next = p.waypoints[at];
    if (prev) {
      const old = p.segments[prev.id];
      const middle = !!next && !!old;
      const modeIn = it.mode ?? (middle ? old.mode : 'air');
      const style = middle && modeIn === old.mode ? { color: old.color, width: old.width, dashed: old.dashed } : {};
      p.segments[prev.id] = { ...makeSegment(prev, w, modeIn), ...style };
      if (middle) p.segments[w.id] = { ...makeSegment(w, next, old.mode), color: old.color, width: old.width, dashed: old.dashed };
    }
    p.waypoints.splice(at, 0, w);
    at++;
  }
  if (insertAfter) insertAfter = p.waypoints[at - 1].id; // keep adding in order
}

// ================================================================ search

type Item =
  | { kind: 'city'; r: GeoResult }
  | { kind: 'country'; c: CountryHit }
  | { kind: 'heading'; text: string }
  | { kind: 'status'; text: string }
  | { kind: 'list'; places: PlaceItem[] };

/** Text that should be added as a whole trip, not searched as one place. */
const asList = (text: string): PlaceItem[] | null => {
  const places = parsePlaceList(text);
  return places.length > 1 || places[0]?.mode ? places : null;
};

const describeList = (places: PlaceItem[]) =>
  places.map((p) => (p.mode && p.mode !== 'air' ? `${p.name} (${MODE_INFO[p.mode].label.toLowerCase()})` : p.name)).join(', ');

export function initSearch() {
  const input = $<HTMLInputElement>('#search');
  const list = $<HTMLUListElement>('#search-results');
  let items: Item[] = [];
  let active = 0;
  let ctl: AbortController | null = null;
  let expanded: string | null = null; // country code whose cities are listed

  const selectable = () => items.map((it, i) => (it.kind === 'city' || it.kind === 'country' || it.kind === 'list' ? i : -1)).filter((i) => i >= 0);
  let listRow: Item | null = null; // "Add N stops" row shown above normal results

  const render = () => {
    list.replaceChildren(
      ...items.map((it, i) => {
        if (it.kind === 'heading') return h('li', { class: 'r-heading' }, it.text);
        if (it.kind === 'status') return h('li', { class: 'r-status' }, it.text);
        if (it.kind === 'list')
          return h(
            'li',
            {
              class: `r-list ${i === active ? 'active' : ''}`,
              onmousedown: (e: Event) => {
                e.preventDefault();
                activate(it);
              },
            },
            h('span', { class: 'r-ic' }, icon('Route', 16)),
            h(
              'span',
              { class: 'r-text' },
              h('span', { class: 'r-name' }, `Add ${it.places.length} stop${it.places.length === 1 ? '' : 's'}`),
              h('span', { class: 'r-detail r-wrap' }, describeList(it.places)),
            ),
          );
        const isCountry = it.kind === 'country';
        const li = h(
          'li',
          {
            class: `${i === active ? 'active' : ''} ${isCountry ? 'r-country' : ''}`,
            onmousedown: (e: Event) => {
              e.preventDefault();
              activate(it);
            },
          },
          h('span', { class: 'r-ic' }, icon(isCountry ? 'Globe' : it.r.source === 'coords' ? 'MapPin' : it.r.detail.includes('·') ? 'Plane' : 'MapPin', 16)),
          h(
            'span',
            { class: 'r-text' },
            h('span', { class: 'r-name' }, isCountry ? it.c.name : it.r.name),
            h('span', { class: 'r-detail' }, isCountry ? `See all ${it.c.count} cities` : it.r.detail),
          ),
        );
        return li;
      }),
    );
    list.hidden = !items.length;
    list.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
  };

  const activate = (it: Item) => {
    if (it.kind === 'list') {
      addList(it.places);
    } else if (it.kind === 'country') {
      expanded = it.c.cc;
      build(input.value.trim());
      input.focus();
    } else if (it.kind === 'city') choose(it.r);
  };

  const choose = (r: GeoResult) => {
    const inserting = !!insertAfter;
    store.update((p) => insertStops(p, [{ name: r.name, lng: r.lng, lat: r.lat, cc: r.cc }]), { structural: true });
    if (inserting) cancelInsert();
    input.value = '';
    items = [];
    expanded = null;
    render();
  };

  /** Build the dropdown for a query (offline results only; online results are appended later). */
  const addList = (places: PlaceItem[]) => {
    input.value = '';
    items = [];
    listRow = null;
    expanded = null;
    render();
    addPlaceList(places);
  };

  const build = (q: string) => {
    items = listRow ? [listRow] : [];
    active = 0;
    if (!q) return render();
    const c = coordResult(q);
    if (c) {
      items = [{ kind: 'city', r: c }];
      return render();
    }
    // A clear list (new lines, commas, "-train"): only offer to add it.
    if (listRow && /[\n;,]|[-–—(]\s*[a-z]+\)?\s*$/i.test(q)) return render();
    const countries = searchCountries(q);
    const exact = countries.find((k) => isExactCountry(q, k.cc));
    const listCountry = expanded && countries.some((k) => k.cc === expanded) ? expanded : exact?.cc;
    if (listCountry) {
      const k = countries.find((x) => x.cc === listCountry)!;
      items.push({ kind: 'heading', text: `Cities in ${k.name} (${k.count})` });
      items.push(...citiesInCountry(listCountry).map((r) => ({ kind: 'city' as const, r })));
    } else {
      const cities = searchOffline(q, 7);
      items.push(...cities.map((r) => ({ kind: 'city' as const, r })));
      if (countries.length) {
        items.push({ kind: 'heading', text: 'Countries' });
        items.push(...countries.map((k) => ({ kind: 'country' as const, c: k })));
      }
      if (q.length >= 3 && cities.length < 3 && !listRow) remote(q);
    }
    const first = selectable()[0];
    active = first ?? 0;
    render();
  };

  const remote = debounce(async (q: string) => {
    ctl?.abort();
    ctl = new AbortController();
    const status: Item = { kind: 'status', text: 'Searching more places…' };
    items.push(status);
    render();
    try {
      const online = await searchNominatim(q, ctl.signal);
      if (input.value.trim() !== q) return;
      items = items.filter((it) => it !== status);
      const seen = new Set(items.flatMap((it) => (it.kind === 'city' ? [`${it.r.name}|${it.r.lat.toFixed(1)}|${it.r.lng.toFixed(1)}`] : [])));
      const extra = online.filter((r) => !seen.has(`${r.name}|${r.lat.toFixed(1)}|${r.lng.toFixed(1)}`));
      if (extra.length) {
        // Online results go right after the offline city matches, before the country list.
        const at = items.findIndex((it) => it.kind === 'heading');
        items.splice(at < 0 ? items.length : at, 0, ...extra.map((r) => ({ kind: 'city' as const, r })));
      }
      if (!items.length) items.push({ kind: 'status', text: 'No places found. Try another spelling, or type “lat, lng”.' });
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      items = items.filter((it) => it !== status);
      if (!items.length) items.push({ kind: 'status', text: 'Online search is unavailable right now. Try a bigger city, or type “lat, lng”.' });
    }
    if (!selectable().includes(active)) active = selectable()[0] ?? 0;
    render();
  }, 450);

  let lastLen = 0;
  input.addEventListener('input', (e) => {
    ctl?.abort();
    expanded = null;
    const q = input.value.trim();
    const places = asList(q);
    // Phones paste through the keyboard, often without a paste event and with
    // line breaks turned into spaces: a big jump in length is treated as a paste.
    const ie = e as InputEvent;
    const inserted = (ie.data ?? '').trim();
    const pasted =
      ie.inputType === 'insertFromPaste' ||
      (inserted.length >= 8 && /\s/.test(inserted)) || // several words in one go
      (!ie.data && input.value.length - lastLen >= 20);
    lastLen = input.value.length;
    if (places && places.length > 1 && pasted) {
      lastLen = 0;
      return addList(places);
    }
    listRow = places ? { kind: 'list', places } : null;
    build(q);
  });

  // Pasting several lines (or a comma list) adds every place at once.
  input.addEventListener('paste', (e) => {
    const places = asList(e.clipboardData?.getData('text') ?? '');
    if (!places || places.length < 2) return;
    e.preventDefault();
    lastLen = 0;
    addList(places);
  });

  input.addEventListener('keydown', (e) => {
    const sel = selectable();
    const pos = sel.indexOf(active);
    if (e.key === 'ArrowDown') active = sel[Math.min(sel.length - 1, pos + 1)] ?? active;
    else if (e.key === 'ArrowUp') active = sel[Math.max(0, pos - 1)] ?? active;
    else if (e.key === 'Enter' && items[active]) {
      e.preventDefault();
      activate(items[active]);
      return;
    } else if (e.key === 'Escape') {
      if (!items.length) cancelInsert();
      items = [];
      expanded = null;
    } else return;
    e.preventDefault();
    render();
  });
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 150));
  input.addEventListener('focus', () => items.length && render());
}

/**
 * Append places in order; names not in the offline list are looked up online
 * (≤ 1 request / second). Each leg uses the place's mode, or flies by default.
 */
async function addPlaceList(list: PlaceItem[]) {
  const names = list.map((p) => p.name);
  const found: (GeoResult | null)[] = names.map((n) => resolvePlaceOffline(n));
  const missing = names.filter((_, i) => !found[i]);
  if (missing.length) toast(`Looking up ${missing.length} place${missing.length === 1 ? '' : 's'} online…`, 4000);
  for (let i = 0; i < names.length; i++) {
    if (found[i]) continue;
    try {
      found[i] = (await searchNominatim(names[i]))[0] ?? null;
    } catch {
      found[i] = null;
    }
  }
  const places = found.flatMap((r, i) => (r ? [{ name: r.name, lng: r.lng, lat: r.lat, cc: r.cc, mode: list[i].mode }] : []));
  if (places.length) {
    const inserting = !!insertAfter;
    store.update((p) => insertStops(p, places), { structural: true });
    if (inserting) cancelInsert();
  }
  const failed = names.filter((_, i) => !found[i]);
  toast(
    failed.length
      ? `Added ${places.length} of ${names.length} places. Couldn't find: ${failed.join(', ')}`
      : `Added ${places.length} places to your trip.`,
    failed.length ? 5000 : 1500,
  );
  window.dispatchEvent(new CustomEvent('tmv:fit'));
}

// ================================================================ journey list

let dragId: string | null = null;
/** Where a dragged stop would land: 0 = before the first stop, n = after the last. */
let dropSlot = -1;

function hideDropLine() {
  dropSlot = -1;
  const line = document.getElementById('drop-line');
  if (line) line.hidden = true;
}

/**
 * Reordering: the whole list is one drop zone (leg rows included), and a
 * single line marks the gap the stop will land in, between the previous
 * stop's leg and the next stop.
 */
function initListDrop(ol: HTMLOListElement) {
  if (ol.dataset.dropReady) return;
  ol.dataset.dropReady = '1';
  const stops = () => [...ol.querySelectorAll<HTMLElement>(':scope > .stop')];
  ol.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const items = stops();
    const from = items.findIndex((li) => li.dataset.id === dragId);
    let slot = items.findIndex((li) => {
      const r = li.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (slot < 0) slot = items.length;
    let line = document.getElementById('drop-line');
    if (!line) {
      line = h('div', { id: 'drop-line', class: 'drop-line' });
      ol.append(line);
    }
    // Dropping right where it already is changes nothing: no line.
    if (slot === from || slot === from + 1) return hideDropLine();
    dropSlot = slot;
    const olTop = ol.getBoundingClientRect().top;
    const y = slot < items.length ? items[slot].getBoundingClientRect().top - olTop : ol.getBoundingClientRect().height;
    line.style.top = `${Math.round(y) - 2}px`;
    line.hidden = false;
  });
  ol.addEventListener('dragleave', (e) => {
    if (!ol.contains(e.relatedTarget as Node | null)) hideDropLine();
  });
  ol.addEventListener('drop', (e) => {
    e.preventDefault();
    const fromId = dragId;
    const slot = dropSlot;
    hideDropLine();
    if (!fromId || slot < 0) return;
    store.update(
      (pr) => {
        const from = pr.waypoints.findIndex((x) => x.id === fromId);
        if (from < 0) return;
        const [moving] = pr.waypoints.splice(from, 1);
        pr.waypoints.splice(from < slot ? slot - 1 : slot, 0, moving);
        resetSeaCurves(pr);
      },
      { structural: true },
    );
  });
}

export function renderStops(p: Project, hooks: SidebarHooks) {
  const ol = $<HTMLOListElement>('#stops');
  initListDrop(ol);
  $('#stops-empty').hidden = p.waypoints.length > 0;
  $('#journey-head').hidden = p.waypoints.length === 0;
  renderInsertBanner();
  $('#journey-count').textContent = p.waypoints.length === 1 ? '1 stop' : `${p.waypoints.length} stops`;
  ol.replaceChildren(
    ...p.waypoints.flatMap((w, i) => {
      const items: HTMLElement[] = [stopCard(p, w.id, i, hooks)];
      if (i < p.waypoints.length - 1) items.push(legRow(p, p.segments[w.id], hooks));
      return items;
    }),
  );
}

const fmtSec = (s: number) => `${+s.toFixed(2)} s`;
const fmtLeg = (s: number) => `${s.toFixed(1)} s`;

function stopCard(p: Project, id: string, index: number, hooks: SidebarHooks): HTMLElement {
  const w = p.waypoints[index];
  const set = (fn: (wp: typeof w) => void) =>
    store.update((pr) => {
      const t = pr.waypoints.find((x) => x.id === id);
      if (t) fn(t);
    });

  const stayVal = h('span', { class: 'val' }, fmtSec(w.dwell));
  const country = stopCountry(w);
  const sub = w.label && w.label !== w.name ? w.name : `${w.lat.toFixed(3)}, ${w.lng.toFixed(3)}`;

  const li = h(
    'li',
    { class: 'stop', draggable: 'true', dataset: { id } },
    h('span', { class: 'handle', title: 'Drag to reorder' }, icon('GripVertical', 16)),
    h('span', { class: 'pin', onclick: () => hooks.focusStop(id), title: 'Show on the map' }, index + 1),
    h(
      'div',
      { class: 'stop-main' },
      h(
        'div',
        { class: 'stop-title' },
        country ? h('span', { class: 'stop-country' }, `${country},`) : null,
        h('input', {
          class: 'label-in',
          value: w.label,
          placeholder: w.name,
          title: 'Name shown in the video',
          'aria-label': 'Stop name',
          oninput: (e: Event) => set((t) => (t.label = (e.target as HTMLInputElement).value)),
        }),
      ),
      h('div', { class: 'stop-sub' }, icon('MapPin', 13), sub),
      h(
        'label',
        { class: 'stay', title: 'How long the video pauses here' },
        icon('Clock', 14),
        'Stay',
        h('input', {
          type: 'range',
          min: 0,
          max: 3,
          step: 0.25,
          value: w.dwell,
          oninput: (e: Event) => {
            const v = +(e.target as HTMLInputElement).value;
            stayVal.textContent = fmtSec(v);
            set((t) => (t.dwell = v));
          },
        }),
        stayVal,
      ),
    ),
    h(
      'button',
      {
        class: 'icon-btn remove',
        title: 'Remove this stop',
        'aria-label': 'Remove stop',
        onclick: () =>
          store.update(
            (pr) => {
              pr.waypoints = pr.waypoints.filter((x) => x.id !== id);
              delete pr.segments[id];
            },
            { structural: true },
          ),
      },
      icon('X', 16),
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
    hideDropLine();
  });
  return li;
}

/** After a reorder, sea curves and imported tracks no longer connect the right stops. */
function resetSeaCurves(pr: Project) {
  pr.waypoints.forEach((w, i) => {
    const s = pr.segments[w.id];
    const next = pr.waypoints[i + 1];
    if (s && next && s.mode === 'sea' && s.pathSource !== 'custom') s.via = [defaultVia([w.lng, w.lat], [next.lng, next.lat])];
    if (s && s.pathSource === 'custom' && s.track) {
      s.pathSource = 'auto';
      s.track = undefined;
    }
  });
}

function legRow(p: Project, seg: Segment, hooks: SidebarHooks): HTMLElement {
  const id = seg.fromId;
  const info = MODE_INFO[seg.mode];
  const set = (fn: (s: Segment) => void, structural = false) =>
    store.update((pr) => {
      const s = pr.segments[id];
      if (s) fn(s);
    }, { structural });
  const status = hooks.routeStatus(id);
  const si = hooks.segmentInfo(id);
  const idx = p.waypoints.findIndex((w) => w.id === id);
  const fromWp = p.waypoints[idx];
  const toWp = p.waypoints[idx + 1];
  const open = openLeg === id;

  const meta = si ? [seg.mode !== 'jump' ? formatDistance(si.distance) : '', fmtLeg(si.duration)].filter(Boolean).join(' · ') : '';
  const pill = h(
    'button',
    {
      class: 'leg-pill',
      title: 'Change how you travel this leg',
      onclick: () => {
        openLeg = open ? null : id;
        renderStops(store.project, hooks);
      },
    },
    h('span', { class: 'mode-ic', style: `color:${seg.mode === 'jump' ? '#98a1a5' : seg.color}` }, icon(info.icon, 17)),
    info.label,
    meta ? h('span', { class: 'meta' }, meta) : null,
    h('span', { class: 'chev' }, icon('ChevronDown', 16)),
  );
  const addHere = h(
    'button',
    {
      class: `leg-add${insertAfter === id ? ' on' : ''}`,
      type: 'button',
      title: `Add a stop between ${fromWp?.label ?? ''} and ${toWp?.label ?? ''}`,
      onclick: () => startInsert(id),
    },
    icon('Plus', 14),
    h('span', {}, 'Add stop'),
  );
  const statusEl = h(
    'span',
    { class: `leg-status ${status ?? ''}`, dataset: { status: id } },
    status === 'loading' ? 'Finding the road…' : status === 'fallback' ? 'Road route unavailable, using a straight line' : '',
  );

  const li = h('li', { class: `leg${open ? ' open' : ''}`, dataset: { seg: id } }, h('div', { class: 'leg-line' }, pill, addHere), statusEl);
  if (!open) return li;

  // ---- editor ----
  const modeGrid = h(
    'div',
    { class: 'mode-grid' },
    ...MODES.map((m) =>
      h(
        'button',
        {
          class: seg.mode === m ? 'on' : '',
          onclick: () =>
            set((s) => {
              s.mode = m;
              s.color = modeColor(m);
              s.dashed = MODE_INFO[m].dashed;
              if (s.pathSource === 'custom' && !s.track) s.pathSource = 'auto';
              if (m === 'sea' && !s.via.length && toWp) s.via = [defaultVia([fromWp.lng, fromWp.lat], [toWp.lng, toWp.lat])];
            }, true),
        },
        icon(MODE_INFO[m].icon, 20),
        MODE_INFO[m].label,
      ),
    ),
  );

  const swatches = h(
    'div',
    { class: 'swatches' },
    ...COLOR_PRESETS.map((c) =>
      h('button', {
        class: `swatch${seg.color.toLowerCase() === c ? ' on' : ''}`,
        style: `background:${c}`,
        title: c,
        'aria-label': `Colour ${c}`,
        onclick: () => set((s) => (s.color = c), true),
      }),
    ),
    h(
      'label',
      { class: `swatch swatch-custom${COLOR_PRESETS.includes(seg.color.toLowerCase()) ? '' : ' on'}`, title: 'Pick any colour' },
      h('input', { type: 'color', value: seg.color, onchange: (e: Event) => set((s) => (s.color = (e.target as HTMLInputElement).value), true) }),
    ),
  );

  const sameType = Object.values(p.segments).filter((sg) => sg.mode === seg.mode && p.waypoints.some((w, i) => w.id === sg.fromId && i < p.waypoints.length - 1));
  const applyType =
    seg.mode !== 'jump'
      ? h(
          'button',
          {
            class: 'small-btn apply-type',
            type: 'button',
            title: `New ${MODE_INFO[seg.mode].label.toLowerCase()} legs will use this colour too`,
            onclick: () => setModeColor(seg.mode, seg.color),
          },
          h('span', { class: 'dot', style: `background:${seg.color}` }),
          sameType.length > 1 ? `Use for every ${MODE_INFO[seg.mode].label.toLowerCase()} leg (${sameType.length})` : `Use for every ${MODE_INFO[seg.mode].label.toLowerCase()} leg`,
        )
      : null;

  const toggle = (options: [string, string][], current: string, onPick: (v: string) => void) =>
    h(
      'div',
      { class: 'seg-toggle' },
      ...options.map(([v, label]) => h('button', { class: current === v ? 'on' : '', onclick: () => onPick(v) }, label)),
    );

  const durVal = h('span', { class: 'val' }, fmtSec(seg.duration));
  const durationBlock = h(
    'div',
    {},
    h(
      'label',
      { class: 'switch-row', style: 'padding:0' },
      h('span', { class: 'ed-label', style: 'margin:0' }, 'Time it automatically by distance'),
      h('input', {
        type: 'checkbox',
        class: 'switch',
        checked: seg.autoDuration,
        onchange: (e: Event) =>
          set((s) => {
            s.autoDuration = (e.target as HTMLInputElement).checked;
            if (!s.autoDuration && si) s.duration = Math.round(si.duration * 2) / 2;
          }, true),
      }),
    ),
    seg.autoDuration
      ? h('p', { class: 'hint', style: 'margin-top:6px' }, `Takes ${si ? fmtLeg(si.duration) : '…'} in the video. Use the speed button next to Create video to speed up the whole video.`)
      : h(
          'div',
          { class: 'range-line', style: 'margin-top:8px' },
          h('input', {
            type: 'range',
            min: 0.5,
            max: 10,
            step: 0.5,
            value: seg.duration,
            oninput: (e: Event) => {
              const v = +(e.target as HTMLInputElement).value;
              durVal.textContent = fmtSec(v);
              set((s) => (s.duration = v));
            },
          }),
          durVal,
        ),
  );

  const widthVal = h('span', { class: 'val' }, `${seg.width}px`);
  const editor = h(
    'div',
    { class: 'leg-editor' },
    h('div', {}, h('div', { class: 'ed-label' }, 'How do you get there?'), modeGrid),
    seg.mode !== 'jump'
      ? h(
          'div',
          {},
          h('div', { class: 'ed-label' }, 'Line'),
          swatches,
          applyType,
          h(
            'div',
            { class: 'row', style: 'margin-top:10px' },
            toggle([['solid', 'Solid'], ['dashed', 'Dashed']], seg.dashed ? 'dashed' : 'solid', (v) => set((s) => (s.dashed = v === 'dashed'), true)),
            h(
              'div',
              { class: 'range-line', style: 'flex:1' },
              h('input', {
                type: 'range',
                min: 0.5,
                max: 8,
                step: 0.25,
                value: seg.width,
                title: 'Thickness',
                oninput: (e: Event) => {
                  const v = +(e.target as HTMLInputElement).value;
                  widthVal.textContent = `${v}px`;
                  set((s) => (s.width = v));
                },
              }),
              widthVal,
            ),
          ),
        )
      : h('p', { class: 'hint' }, 'The camera moves straight to the next stop without drawing a line.'),
    seg.mode === 'car' || seg.mode === 'bus' || seg.mode === 'walk' || seg.track
      ? h(
          'div',
          {},
          h('div', { class: 'ed-label' }, 'Path'),
          toggle(
            [
              ...(seg.track ? ([['custom', 'GPS track']] as [string, string][]) : []),
              ['auto', seg.mode === 'walk' ? 'Follow paths' : seg.mode === 'car' || seg.mode === 'bus' ? 'Follow roads' : 'Natural'],
              ['straight', 'Straight line'],
            ],
            seg.pathSource,
            (v) => set((s) => (s.pathSource = v as Segment['pathSource']), true),
          ),
        )
      : null,
    seg.mode === 'sea'
      ? h(
          'div',
          {},
          h('div', { class: 'ed-label' }, 'Boat route'),
          h('p', { class: 'hint', style: 'margin-bottom:8px' }, 'Drag the white diamonds on the map to steer around land.'),
          h(
            'div',
            { class: 'row' },
            h('button', {
              class: 'small-btn',
              onclick: () =>
                set((s) => {
                  const a: [number, number] = [fromWp.lng, fromWp.lat];
                  const last = s.via[s.via.length - 1] ?? a;
                  const b: [number, number] = toWp ? [toWp.lng, toWp.lat] : a;
                  s.via.push([(last[0] + b[0]) / 2, (last[1] + b[1]) / 2]);
                }, true),
            }, 'Add a bend'),
            h('button', {
              class: 'small-btn',
              onclick: () =>
                set((s) => {
                  if (toWp) s.via = [defaultVia([fromWp.lng, fromWp.lat], [toWp.lng, toWp.lat])];
                }, true),
            }, 'Reset curve'),
          ),
        )
      : null,
    h('div', {}, h('div', { class: 'ed-label' }, 'Duration'), durationBlock),
  );
  li.append(editor);
  return li;
}

/** Update only the routing indicators (no full re-render, inputs keep focus). */
export function updateStatuses(hooks: SidebarHooks) {
  document.querySelectorAll<HTMLElement>('[data-status]').forEach((el) => {
    const st = hooks.routeStatus(el.dataset.status!);
    el.className = `leg-status ${st ?? ''}`;
    el.textContent = st === 'loading' ? 'Finding the road…' : st === 'fallback' ? 'Road route unavailable, using a straight line' : '';
  });
}

// ================================================================ look & feel

/** Colour and thickness for every leg at once. */
function routeLinesSection(section: (title: string, sub: string | null, ...body: (Node | null)[]) => HTMLElement) {
  const legs = () => {
    const p = store.project;
    return p.waypoints.slice(0, -1).map((w) => p.segments[w.id]).filter((sg) => sg && sg.mode !== 'jump');
  };
  const current = legs();
  const colors = new Set(current.map((sg) => sg.color.toLowerCase()));
  const shared = colors.size === 1 ? [...colors][0] : null;
  const width = current[0]?.width ?? DEFAULT_WIDTH;
  const setAll = (fn: (sg: Segment) => void, structural = true) =>
    store.update(
      (p) => {
        for (const w of p.waypoints.slice(0, -1)) {
          const sg = p.segments[w.id];
          if (sg && sg.mode !== 'jump') fn(sg);
        }
      },
      { structural },
    );
  const widthVal = h('span', { class: 'val' }, `${width}px`);
  const usedModes = MODES.filter((m) => m !== 'jump' && current.some((sg) => sg.mode === m));
  /** One colour for everything, remembered for new legs of every type. */
  const paintAll = (c: string) =>
    store.update(
      (p) => {
        p.settings.modeColors = Object.fromEntries(MODES.filter((m) => m !== 'jump').map((m) => [m, c]));
        for (const sg of Object.values(p.segments)) if (sg.mode !== 'jump') sg.color = c;
      },
      { structural: true },
    );
  return section(
    'Route lines',
    current.length ? 'Colour the whole route, or each way of travel. To colour one leg on its own, open it in Your trip.' : 'Add a few stops first, then pick a colour for the whole route.',
    h('div', { class: 'ed-label' }, 'Every leg'),
    h(
      'div',
      { class: 'swatches' },
      ...COLOR_PRESETS.map((c) =>
        h('button', {
          class: `swatch${shared === c ? ' on' : ''}`,
          style: `background:${c}`,
          title: c,
          'aria-label': `Colour every leg ${c}`,
          onclick: () => paintAll(c),
        }),
      ),
      h(
        'label',
        { class: `swatch swatch-custom${shared && !COLOR_PRESETS.includes(shared) ? ' on' : ''}`, title: 'Pick any colour' },
        h('input', { type: 'color', value: shared ?? '#540b0e', onchange: (e: Event) => paintAll((e.target as HTMLInputElement).value) }),
      ),
    ),
    usedModes.length
      ? h(
          'div',
          { class: 'mode-colors' },
          h('div', { class: 'ed-label' }, 'By way of travel'),
          ...usedModes.map((m) => {
            const cs = new Set(current.filter((sg) => sg.mode === m).map((sg) => sg.color.toLowerCase()));
            const now = cs.size === 1 ? [...cs][0] : null;
            return h(
              'div',
              { class: 'mode-color-row' },
              h('span', { class: 'mc-name' }, icon(MODE_INFO[m].icon, 15), MODE_INFO[m].label),
              h(
                'div',
                { class: 'swatches small' },
                ...COLOR_PRESETS.map((c) =>
                  h('button', {
                    class: `swatch${now === c ? ' on' : ''}`,
                    style: `background:${c}`,
                    title: c,
                    'aria-label': `Every ${MODE_INFO[m].label} leg ${c}`,
                    onclick: () => setModeColor(m, c),
                  }),
                ),
                h(
                  'label',
                  { class: `swatch swatch-custom${now && !COLOR_PRESETS.includes(now) ? ' on' : ''}`, title: 'Pick any colour' },
                  h('input', { type: 'color', value: now ?? MODE_INFO[m].color, onchange: (e: Event) => setModeColor(m, (e.target as HTMLInputElement).value) }),
                ),
              ),
            );
          }),
        )
      : null,
    h(
      'div',
      { class: 'row', style: 'margin:10px 0 14px' },
      h(
        'button',
        {
          class: 'small-btn',
          type: 'button',
          onclick: () =>
            store.update(
              (p) => {
                p.settings.modeColors = {};
                for (const sg of Object.values(p.segments)) sg.color = MODE_INFO[sg.mode].color;
              },
              { structural: true },
            ),
        },
        icon('Palette', 14),
        ' Reset to the default colours',
      ),
    ),
    h('div', { class: 'ed-label' }, 'Thickness'),
    h(
      'div',
      { class: 'range-line' },
      h('input', {
        type: 'range',
        min: 0.5,
        max: 6,
        step: 0.25,
        value: width,
        'aria-label': 'Line thickness for every leg',
        oninput: (e: Event) => {
          const v = +(e.target as HTMLInputElement).value;
          widthVal.textContent = `${v}px`;
          setAll((sg) => (sg.width = v), false);
        },
      }),
      widthVal,
    ),
  );
}

export function renderVideoSettings(s: VideoSettings) {
  const panel = $('#panel-video');
  const scrollTop = panel.scrollTop;
  const advOpen = !!panel.querySelector('details.advanced[open]');
  const set = <K extends keyof VideoSettings>(k: K, v: VideoSettings[K], structural = true) =>
    store.update((p) => (p.settings[k] = v), { structural });

  const section = (title: string, sub: string | null, ...body: (Node | null)[]) =>
    h('section', { class: 'section' }, h('h3', {}, title), sub ? h('p', { class: 'sub' }, sub) : null, ...body);

  const aspects: [VideoSettings['aspect'], string, string][] = [
    ['16:9', 'Landscape', 's169'],
    ['9:16', 'Story', 's916'],
    ['1:1', 'Square', 's11'],
    ['4:5', 'Portrait', 's45'],
  ];

  const cameras: [VideoSettings['camera'], string, string][] = [
    ['follow', 'Follow', 'Stays close to the traveller'],
    ['cinematic', 'Cinematic', 'Tilts and turns with the route'],
    ['overview', 'Overview', 'Whole route, camera stays still'],
  ];

  const switchRow = (k: 'globe' | 'showLabels' | 'showStats' | 'showFuturePath' | 'routeAtEnd', label: string) =>
    h('label', { class: 'switch-row' }, h('span', {}, label), h('input', { type: 'checkbox', class: 'switch', checked: s[k], onchange: (e: Event) => set(k, (e.target as HTMLInputElement).checked) }));

  const range = (k: 'pitch' | 'stopZoom' | 'intro' | 'outro' | 'bitrateMbps', label: string, min: number, max: number, step: number, unit = '') => {
    const val = h('span', { class: 'val' }, `${s[k]}${unit}`);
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
          set(k, v, false);
        },
      }),
    );
  };

  const select = <K extends 'resolution' | 'fps'>(k: K, label: string, opts: [number, string][]) =>
    h(
      'label',
      { class: 'field' },
      label,
      h(
        'select',
        { onchange: (e: Event) => set(k, +(e.target as HTMLSelectElement).value as VideoSettings[K]) },
        ...opts.map(([v, t]) => h('option', { value: v, selected: s[k] === v }, t)),
      ),
    );

  const advanced = h(
    'details',
    { class: 'advanced', open: advOpen },
    h('summary', {}, 'More settings', icon('ChevronDown', 16)),
    h(
      'div',
      { class: 'adv-grid' },
      select('resolution', 'Resolution', [[720, '720p (HD)'], [1080, '1080p (Full HD)'], [1440, '1440p (2K)']]),
      select('fps', 'Smoothness', [[24, '24 fps (film)'], [30, '30 fps'], [60, '60 fps (smoothest)']]),
      range('stopZoom', 'Zoom at stops', 2, 14, 0.5),
      range('pitch', '3D tilt', 0, 60, 1, '°'),
      range('intro', 'Intro', 0, 8, 0.5, ' s'),
      range('outro', 'Ending', 0, 8, 0.5, ' s'),
      range('bitrateMbps', 'Video quality', 4, 40, 1, ' Mbps'),
    ),
  );

  panel.replaceChildren(
    section(
      'Title',
      'Shown at the start and the end of your video.',
      h('input', { class: 'text-in', value: s.title, placeholder: 'e.g. Summer in Europe', oninput: (e: Event) => set('title', (e.target as HTMLInputElement).value, false) }),
      h('input', { class: 'text-in', value: s.subtitle, placeholder: 'Subtitle (optional)', oninput: (e: Event) => set('subtitle', (e.target as HTMLInputElement).value, false) }),
    ),
    section(
      'Video shape',
      null,
      h(
        'div',
        { class: 'aspect-row' },
        ...aspects.map(([v, label, cls]) =>
          h('button', { class: `aspect-opt${s.aspect === v ? ' on' : ''}`, onclick: () => set('aspect', v) }, h('span', { class: 'shape-box' }, h('span', { class: `shape ${cls}` })), h('b', {}, label), h('small', {}, v)),
        ),
      ),
    ),
    section(
      'Map style',
      null,
      h(
        'div',
        { class: 'style-grid' },
        ...MAP_STYLES.map((m) =>
          h(
            'button',
            { class: `style-opt${s.mapStyle === m.id ? ' on' : ''}`, onclick: () => set('mapStyle', m.id) },
            h(
              'span',
              { class: 'map-swatch', style: `background:${m.swatch[0]}` },
              h('span', { class: 'water', style: `background:${m.swatch[1]}` }),
              h('span', { class: 'road', style: `background:${m.swatch[2]}` }),
            ),
            h('b', {}, m.label),
          ),
        ),
      ),
      switchRow('globe', 'Show the earth as a globe'),
    ),
    section(
      'Camera',
      null,
      h(
        'div',
        { class: 'choice-list' },
        ...cameras.map(([v, label, desc]) =>
          h('button', { class: `choice-row${s.camera === v ? ' on' : ''}`, onclick: () => set('camera', v) }, h('span', { class: 'radio-dot' }), h('span', {}, h('b', {}, label), h('small', {}, desc))),
        ),
      ),
    ),
    routeLinesSection(section),
    section(
      'On the map',
      null,
      switchRow('showLabels', 'Show place names'),
      switchRow('showStats', 'Show distance travelled'),
      switchRow('routeAtEnd', 'Reveal the route lines only at the end'),
      switchRow('showFuturePath', 'Show the route ahead, fading towards the end'),
      h(
        'label',
        { class: 'switch-row' },
        h('span', {}, 'Dark name tags'),
        h('input', { type: 'checkbox', class: 'switch', checked: s.labelTheme === 'dark', onchange: (e: Event) => set('labelTheme', (e.target as HTMLInputElement).checked ? 'dark' : 'light') }),
      ),
    ),
    advanced,
  );
  panel.scrollTop = scrollTop;
}
