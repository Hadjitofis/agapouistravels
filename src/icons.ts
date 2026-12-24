import {
  ArrowUpDown,
  Bike,
  BusFront,
  Car,
  ChevronDown,
  Clapperboard,
  Clock,
  Download,
  Ellipsis,
  FolderOpen,
  Gauge,
  Globe,
  GripVertical,
  Link,
  MapPin,
  MapPinPlus,
  Plus,
  CornerDownRight,
  Palette,
  Maximize,
  Minimize,
  Crosshair,
  Maximize2,
  Pause,
  Plane,
  Play,
  Redo2,
  Route,
  Save,
  Search,
  Ship,
  Sparkles,
  TrainFront,
  Trash2,
  Undo2,
  Upload,
  WandSparkles,
  X,
  type IconNode,
} from 'lucide';

export const ICONS = {
  ArrowUpDown,
  Bike,
  BusFront,
  Car,
  ChevronDown,
  Clapperboard,
  Clock,
  Download,
  Ellipsis,
  FolderOpen,
  Gauge,
  Globe,
  GripVertical,
  Link,
  MapPin,
  MapPinPlus,
  Plus,
  CornerDownRight,
  Palette,
  Maximize,
  Minimize,
  Crosshair,
  Maximize2,
  Pause,
  Plane,
  Play,
  Redo2,
  Route,
  Save,
  Search,
  Ship,
  Sparkles,
  TrainFront,
  Trash2,
  Undo2,
  Upload,
  WandSparkles,
  X,
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof ICONS;

const esc = (v: unknown) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Inner SVG markup (paths, circles…) of a lucide icon. */
export function iconInner(node: IconNode): string {
  return node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}/>`)
    .join('');
}

export function iconSvg(name: IconName, size = 18, extra = ''): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="ic ${extra}" aria-hidden="true">${iconInner(ICONS[name])}</svg>`;
}

export function icon(name: IconName, size = 18, extra = ''): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = iconSvg(name, size, extra);
  return t.content.firstElementChild as SVGElement;
}

/** Replace every `<i data-icon="Name">` placeholder in the document with its SVG. */
export function hydrateIcons(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('i[data-icon]').forEach((el) => {
    const name = el.dataset.icon as IconName;
    if (!ICONS[name]) return;
    el.replaceWith(icon(name, Number(el.dataset.size) || 18));
  });
}

// ---------------------------------------------------------------- canvas images

const imageCache = new Map<string, HTMLImageElement>();

function svgImage(key: string, svg: string): HTMLImageElement {
  let img = imageCache.get(key);
  if (!img) {
    img = new Image();
    img.decoding = 'sync';
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    imageCache.set(key, img);
  }
  return img;
}

/** Round white badge with a coloured ring and a lucide icon, for vehicles in the video. */
export function badgeImage(name: IconName, color: string): HTMLImageElement {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 48 48">
    <circle cx="24" cy="24" r="21" fill="#ffffff" stroke="${color}" stroke-width="3.2"/>
    <g transform="translate(12.5 12.5) scale(0.96)" fill="none" stroke="${color}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">${iconInner(ICONS[name])}</g>
  </svg>`;
  return svgImage(`badge:${name}:${color}`, svg);
}

export function glyphImage(name: IconName, color: string): HTMLImageElement {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${iconInner(ICONS[name])}</svg>`;
  return svgImage(`glyph:${name}:${color}`, svg);
}

/**
 * Shaded, top-down airliner (nose pointing to +x) with a tail in the route colour.
 * Gradients give the fuselage, wings and engines a 3D look; the renderer adds a
 * ground shadow whose offset grows with altitude.
 */
export function planeImage(color: string): HTMLImageElement {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="440" viewBox="-110 -110 220 220">
  <defs>
    <linearGradient id="fus" x1="0" y1="-12" x2="0" y2="12" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#6b7789"/>
      <stop offset="0.2" stop-color="#dce3eb"/>
      <stop offset="0.4" stop-color="#ffffff"/>
      <stop offset="0.72" stop-color="#cfd7e1"/>
      <stop offset="1" stop-color="#5d697b"/>
    </linearGradient>
    <linearGradient id="wingL" x1="10" y1="0" x2="-50" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.5" stop-color="#d6dde6"/>
      <stop offset="1" stop-color="#94a0b1"/>
    </linearGradient>
    <linearGradient id="eng" x1="0" y1="-6" x2="0" y2="6" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#4b5563"/>
      <stop offset="0.45" stop-color="#9ca3af"/>
      <stop offset="1" stop-color="#374151"/>
    </linearGradient>
    <linearGradient id="tail" x1="0" y1="-4" x2="0" y2="4" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${color}" stop-opacity="0.75"/>
      <stop offset="0.5" stop-color="${color}"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.55"/>
    </linearGradient>
    <radialGradient id="nose" cx="92" cy="-3" r="14" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <!-- engines (under the wings, noses poking out ahead of the leading edge) -->
  <g>
    <rect x="-8" y="-46" width="28" height="12" rx="6" fill="url(#eng)"/>
    <rect x="-8" y="34" width="28" height="12" rx="6" fill="url(#eng)"/>
    <ellipse cx="19" cy="-40" rx="2.2" ry="4.6" fill="#1f2937"/>
    <ellipse cx="19" cy="40" rx="2.2" ry="4.6" fill="#1f2937"/>
  </g>
  <!-- main wings -->
  <path d="M24 -9 L-38 -98 Q-44 -103 -52 -99 L-30 -9 Z" fill="url(#wingL)" stroke="#8793a3" stroke-width="0.8"/>
  <path d="M24 9 L-38 98 Q-44 103 -52 99 L-30 9 Z" fill="url(#wingL)" stroke="#8793a3" stroke-width="0.8"/>
  <path d="M-38 -98 Q-44 -103 -52 -99 L-49 -93 L-39 -94 Z" fill="${color}"/>
  <path d="M-38 98 Q-44 103 -52 99 L-49 93 L-39 94 Z" fill="${color}"/>
  <!-- flap lines -->
  <path d="M-27 -16 L-44 -86 M-27 16 L-44 86" stroke="#9aa5b4" stroke-width="0.9" fill="none"/>
  <!-- horizontal stabilisers -->
  <path d="M-70 -8 L-94 -40 Q-98 -43 -103 -41 L-90 -7 Z" fill="url(#wingL)" stroke="#8793a3" stroke-width="0.8"/>
  <path d="M-70 8 L-94 40 Q-98 43 -103 41 L-90 7 Z" fill="url(#wingL)" stroke="#8793a3" stroke-width="0.8"/>
  <!-- fuselage -->
  <path d="M101 0 C101 -8 94 -11.5 82 -11.5 L-66 -11.5 C-84 -11.5 -99 -5 -106 0 C-99 5 -84 11.5 -66 11.5 L82 11.5 C94 11.5 101 8 101 0 Z" fill="url(#fus)" stroke="#7b8797" stroke-width="0.8"/>
  <path d="M101 0 C101 -8 94 -11.5 82 -11.5 L76 -11.5 L76 11.5 L82 11.5 C94 11.5 101 8 101 0 Z" fill="url(#nose)" opacity="0.8"/>
  <!-- highlight along the top of the fuselage -->
  <path d="M88 -3.4 L-80 -3.4" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
  <!-- cockpit windows -->
  <path d="M93 -6.5 Q98 0 93 6.5 L89 5 Q92.5 0 89 -5 Z" fill="#1e293b"/>
  <!-- vertical fin seen from above, in route colour -->
  <path d="M-62 -3.2 L-104 -2 Q-108 0 -104 2 L-62 3.2 Z" fill="url(#tail)"/>
</svg>`;
  return svgImage(`plane:${color}`, svg);
}

/** Resolves when every image created so far has decoded (call before exporting). */
export async function imagesReady(): Promise<void> {
  await Promise.all([...imageCache.values()].map((img) => (img.complete ? Promise.resolve() : img.decode().catch(() => undefined))));
}
