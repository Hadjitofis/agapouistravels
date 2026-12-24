# Travel Map Video

Turn a list of stops into an animated travel-route map video, entirely in the browser. It's a static single-page app: no backend, no API keys, no paid services. It deploys to GitHub Pages as-is.

## Features

- **Route editor:** search for stops (≈1,000 bundled cities work offline and instantly, with Nominatim as an online fallback), type `lat, lng`, or click the map. Drag to reorder. Each stop has a label, a flag or emoji, and a pause duration.
- **Per-segment transport:** Air (great-circle arc), Car (OSRM road route), Train, Sea/Boat (a smooth curve with draggable ◆ bend points), Walk/Bike (FOSSGIS foot routing), and Jump (camera only, no line). Each segment has its own colour, width, dash style, duration and icon.
- **GPS import:** `.gpx`, `.kml`, `.tcx` and `.geojson`, parsed client-side. Tracks become segments with a custom path. Waypoints become stops. You can also drag files onto the window.
- **Video settings:** 16:9, 9:16, 1:1 and 4:5 at 720p/1080p/1440p and 24/30/60 fps. Nine free map styles, an optional globe projection, and three camera modes (follow, cinematic, overview). There's a title card, animated labels and a distance counter.
- **Export:**
  - *Real-time* (`MediaRecorder` on a composited canvas) produces WebM (MP4 on Safari).
  - *Frame-perfect* (WebCodecs via `mediabunny`) renders every frame after its tiles have loaded and writes exact timestamps, as MP4/H.264 or WebM.
  - *Convert to MP4* uses `ffmpeg.wasm` with the **single-threaded** core, so it needs no `SharedArrayBuffer` and no COOP/COEP headers.
- **Projects:** autosave to `localStorage`, undo/redo, save/open `.json`, and compressed share links (`#p=…`).

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + build to dist/
npm run preview
```

## Deploy to GitHub Pages

1. Push this folder to a GitHub repository with `main` as the default branch.
2. In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Push to `main`. [.github/workflows/deploy.yml](.github/workflows/deploy.yml) runs `npm ci && npm run build` and publishes `dist/`.

`vite.config.ts` uses `base: './'`, so every asset (including the MapLibre worker, the ffmpeg worker and wasm, and the city data) loads relative to the page, under any sub-path. To use an absolute base, build with `VITE_BASE=/<repo>/ npm run build`.

## Free services used (keyless)

| Purpose | Service | Notes |
| --- | --- | --- |
| Vector tiles | [OpenFreeMap](https://openfreemap.org), [CARTO basemaps](https://carto.com/basemaps) | Attribution is burned into exported videos |
| Geocoding fallback | [Nominatim](https://nominatim.org) | Debounced, at most 1 request per second, cached in `localStorage` |
| Car routing | `router.project-osrm.org` (OSRM demo), falling back to `routing.openstreetmap.de` | Throttled and cached. Falls back to a geodesic line if unavailable |
| Foot/bike routing | `routing.openstreetmap.de` (FOSSGIS) | Same throttling and fallback |

These are community services. Follow their usage policies, and for heavy traffic consider self-hosting tiles or routing.

## Data & licences

- `src/data/cities.json` is built from [GeoNames](https://www.geonames.org) `cities15000` (CC BY 4.0). Rebuild it with `npm run cities -- /path/to/cities15000.txt 1000`.
- `@ffmpeg/core` is GPL-2.0-or-later and is only downloaded when MP4 conversion is used. MapLibre GL JS is BSD-3-Clause. `@tmcw/togeojson` is BSD-2-Clause. `mediabunny` is MPL-2.0.

## Project layout

```
src/
  main.ts        app wiring: stage, playback, editor markers, export dialog, share links
  sidebar.ts     search box, stop list (drag & drop), segment and video settings
  timeline.ts    turns a project into a timed animation; camera and frame state at time t
  renderer.ts    MapLibre map, route layers, 2D overlay (labels, icons, title), compositing
  exporter.ts    MediaRecorder / WebCodecs / ffmpeg.wasm export
  routing.ts     path geometry per mode, OSRM fetch and cache
  geocode.ts     offline city search, Nominatim, coordinate parsing
  importer.ts    GPX / KML / TCX / GeoJSON import
  geo.ts         great-circle, splines, path sampling, Mercator helpers
  state.ts       project model, defaults, undo/redo store
```

## Tips

- Keep the tab visible while exporting. Browsers throttle background tabs.
- Frame-perfect export is slower than real time but never shows half-loaded tiles. Use it for final renders.
- Sea routes don't know where coastlines are. Drag the ◆ handles (and add more bends in **More ▾**) to steer around land.
