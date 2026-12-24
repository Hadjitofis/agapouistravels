# Travel Map Video

Turn a list of stops into an animated travel-route map video, entirely in the browser. It's a static single-page app: no backend, no API keys, no paid services. It deploys to GitHub Pages as-is.

## Features

- **Route editor:** search for stops by city, airport code (e.g. `LHR`) or country. About 3,500 bundled cities work offline and instantly: the largest cities, every capital, and every city with a scheduled-service airport. Typing a country lists all of its cities. Paste a list of places (one per line, or separated by commas) to add them all at once. Countries in a list are placed at their capital. Nominatim is the online fallback, and you can also type `lat, lng` or tap the map. Drag to reorder. Each stop has a name and a stay duration.
- **Per-segment transport:** Air (great-circle arc), Car and Bus (OSRM road route), Train, Sea/Boat (a smooth curve with draggable ◆ bend points), Walk/Bike (FOSSGIS foot routing), and Jump (camera only, no line). Each segment has its own colour, width and dash style. Travel time is set automatically from distance on a compressed (logarithmic) scale, so 100 km and 400 km take about the same time. You can also set it by hand.
- **Route lines:** drawn as you travel, 1.75 px by default. *Look & feel → Route lines* recolours every leg at once or each way of travel (every flight, every train…); new legs of that type keep the chosen colour. A leg's own settings also have *Use for every … leg*. The round rainbow swatch opens a colour wheel for any colour. Optionally, the lines can stay hidden until the final zoom-out.
- **Route ahead:** an optional faint preview of the whole route that fades with distance, so the final destination is barely visible.
- **Password wall:** the site opens with a question. Only a SHA-256 hash of the answer is shipped (see `src/gate.ts`). This is a privacy screen, not real security, because the site is static.
- **Trip lists:** type or paste places separated by new lines, commas, semicolons or just spaces (phones often turn pasted line breaks into spaces; multi-word names like "North Macedonia" are recognised). Add `-train`, `-car`, `-bus`, `-boat`, `-walk`, `-bike` or `-skip` after a place to set how you travel to it; the default is a flight.
- **Trip list:** each stop reads "Country, City"; drag stops to reorder them (a line marks the exact gap the stop will land in).
- **Insert a stop:** every leg has an *Add stop* button; the next place you search for (or a pasted list) goes between those two stops and keeps that leg's style.
- **Adding on the map:** *Add on map* looks up the country you tap (Nominatim reverse geocoding) and adds the nearest bundled city in that country. *Add exact point* adds the tapped coordinates as they are.
- **Playback speed:** the speed button next to *Create video* has presets for 0.5×, 1×, 1.5× and 2×, plus a slider for anything in between. It scales the whole video (travel, stays, intro and ending), shows the new video length, and is saved with the project and in share links.
- **GPS import:** `.gpx`, `.kml`, `.tcx` and `.geojson`, parsed client-side. Tracks become segments with a custom path. Waypoints become stops. You can also drag files onto the window.
- **Video settings:** 16:9, 9:16, 1:1 and 4:5 at 720p/1080p/1440p and 24/30/60 fps. Nine free map styles, an optional globe projection, and three camera modes (follow, cinematic, overview). There's a title card, animated labels and a distance counter.
- **Export:**
  - *Real-time* (`MediaRecorder` on a composited canvas) produces WebM (MP4 on Safari).
  - *Frame-perfect* (WebCodecs via `mediabunny`) renders every frame after its tiles have loaded and writes exact timestamps, as MP4/H.264 or WebM.
  - *Convert to MP4* uses `ffmpeg.wasm` with the **single-threaded** core, so it needs no `SharedArrayBuffer` and no COOP/COEP headers.
- **Projects:** autosave to `localStorage` (a first visit starts empty), a *Clear all stops* button above the list, undo/redo, save/open `.json`, and compressed share links (`#p=…`).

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

- `src/data/cities.json` is built from [GeoNames](https://www.geonames.org) `cities15000` (CC BY 4.0) and [OurAirports](https://ourairports.com/data/) `airports.csv` (public domain). Rebuild it with `npm run cities -- /path/to/cities15000.txt /path/to/airports.csv 1000`.
- The whole site and the video text use Noto Sans (OFL), the map's own label font, self-hosted via `@fontsource-variable/noto-sans`. The icons are [Lucide](https://lucide.dev) (ISC). Headings use the condensed heavy cut of the same variable font (width axis), and the body text uses the regular width.
- Colour palette: Night Bordeaux `#540b0e` (main), Brown Red `#9e2a2b`, Honey Bronze `#e09f3e`, Dark Slate Grey `#335c67`, Vanilla Custard `#fff3b0`.
- `@ffmpeg/core` is GPL-2.0-or-later and is only downloaded when MP4 conversion is used. MapLibre GL JS is BSD-3-Clause. `@tmcw/togeojson` is BSD-2-Clause. `mediabunny` is MPL-2.0.

## Project layout

```
src/
  main.ts        app wiring: stage, playback, editor markers, export dialog, share links
  sidebar.ts     search box, stop list (drag & drop), leg editor and look & feel panel
  icons.ts       Lucide icons for the UI, plus the shaded 3D plane and vehicle badges drawn into the video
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
- Sea routes don't know where coastlines are. Drag the white diamond handles (add more with **Add a bend** in the leg editor) to steer around land.
