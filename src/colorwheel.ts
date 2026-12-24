/**
 * Colour wheel picker: a round rainbow swatch that opens a hue/saturation
 * wheel with a brightness slider. The popover lives on <body> so it survives
 * the sidebar re-rendering after each pick.
 */
import { h } from './dom';

type HSV = { h: number; s: number; v: number };

function hexToHsv(hex: string): HSV {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0x540b0e;
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let hue = 0;
  if (d) {
    if (max === r) hue = ((g - b) / d) % 6;
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
  }
  return { h: hue, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h: hue, s, v }: HSV): string {
  const f = (n: number) => {
    const k = (n + hue / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

let openPop: { el: HTMLElement; close: () => void } | null = null;

/** Close any open colour wheel. */
export function closeColorWheel() {
  openPop?.close();
}

/**
 * A round rainbow swatch. Clicking it opens the wheel; `onPick` runs when a
 * colour is chosen (on release, not on every pixel of a drag).
 */
export function colorWheelSwatch(current: string, on: boolean, onPick: (hex: string) => void, label = 'Pick any colour'): HTMLElement {
  const btn = h('button', {
    type: 'button',
    class: `swatch swatch-wheel${on ? ' on' : ''}`,
    title: label,
    'aria-label': label,
    'aria-haspopup': 'dialog',
  });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openWheel(btn, current, onPick);
  });
  return btn;
}

function openWheel(anchor: HTMLElement, start: string, onPick: (hex: string) => void) {
  closeColorWheel();
  let hsv = hexToHsv(start);
  // Open bright so the wheel looks vivid; nothing is applied until a colour is tapped.
  hsv = { ...hsv, v: Math.max(hsv.v, 0.9) };
  let lastSent = start.toLowerCase();

  const knob = h('span', { class: 'cw-knob' });
  const dark = h('span', { class: 'cw-dark' });
  const wheel = h('div', { class: 'cw-wheel', role: 'slider', 'aria-label': 'Colour', tabindex: '0' }, dark, knob);
  const shade = h('input', { type: 'range', class: 'cw-shade', min: 0.15, max: 1, step: 0.01, value: hsv.v, 'aria-label': 'Brightness' });
  const preview = h('span', { class: 'cw-preview' });
  const hexIn = h('input', { class: 'cw-hex', value: hsvToHex(hsv), maxlength: 7, spellcheck: 'false', 'aria-label': 'Colour code' });
  const done = h('button', { type: 'button', class: 'cw-done' }, 'Done');
  const pop = h(
    'div',
    { class: 'cw-pop', role: 'dialog', 'aria-label': 'Choose a colour' },
    wheel,
    h('div', { class: 'cw-row' }, h('span', { class: 'cw-label' }, 'Brightness'), shade),
    h('div', { class: 'cw-row' }, preview, hexIn, done),
  );

  const paint = () => {
    const hex = hsvToHex(hsv);
    const full = hsvToHex({ ...hsv, v: 1 });
    const r = wheel.clientWidth / 2;
    const a = (hsv.h * Math.PI) / 180;
    knob.style.left = `${r + Math.sin(a) * hsv.s * r}px`;
    knob.style.top = `${r - Math.cos(a) * hsv.s * r}px`;
    knob.style.background = hex;
    dark.style.opacity = String((1 - hsv.v) * 0.85);
    shade.style.background = `linear-gradient(90deg, #000, ${full})`;
    preview.style.background = hex;
    if (document.activeElement !== hexIn) hexIn.value = hex;
  };
  const send = () => {
    const hex = hsvToHex(hsv);
    if (hex === lastSent) return;
    lastSent = hex;
    onPick(hex);
  };

  const pick = (e: PointerEvent) => {
    const b = wheel.getBoundingClientRect();
    const r = b.width / 2;
    const dx = e.clientX - b.left - r;
    const dy = e.clientY - b.top - r;
    hsv = { ...hsv, h: ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360, s: Math.min(1, Math.hypot(dx, dy) / r) };
    paint();
  };
  wheel.addEventListener('pointerdown', (e) => {
    wheel.setPointerCapture(e.pointerId);
    pick(e);
  });
  wheel.addEventListener('pointermove', (e) => {
    if (wheel.hasPointerCapture(e.pointerId)) pick(e);
  });
  wheel.addEventListener('pointerup', send);
  shade.addEventListener('input', () => {
    hsv = { ...hsv, v: +shade.value };
    paint();
  });
  shade.addEventListener('change', send);
  hexIn.addEventListener('input', () => {
    const v = hexIn.value.trim();
    if (/^#?[0-9a-f]{6}$/i.test(v)) {
      hsv = hexToHsv(v.startsWith('#') ? v : `#${v}`);
      shade.value = String(hsv.v);
      paint();
      send();
    }
  });

  const close = () => {
    pop.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey, true);
    openPop = null;
  };
  const outside = (e: Event) => {
    if (!pop.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  done.addEventListener('click', () => {
    send();
    close();
  });

  document.body.append(pop);
  // Below the swatch, kept on screen.
  const a = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const hgt = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, a.left + a.width / 2 - w / 2));
  const below = a.bottom + 8;
  const top = below + hgt > window.innerHeight - 8 ? Math.max(8, a.top - hgt - 8) : below;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  paint();
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  openPop = { el: pop, close };
}
