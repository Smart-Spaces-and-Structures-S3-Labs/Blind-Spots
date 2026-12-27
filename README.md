# Blind Spots

Which surfaces of a bridge can an inspector get within arm's reach of, only see from a distance, or never see? Open a
model or a scan, choose the access you have, and Blind Spots colours every surface and lists the hidden places, with the
reason and what would show them.

It runs in the browser. Files are read on your own computer and are not uploaded.

## Run it

Needs Node.js 22.23.4 or later.

```sh
npm ci
npm run dev      # http://localhost:4321
npm run verify   # format, types, tests and build
```

The page starts with a made-up bridge, and has two real ones in `public/examples/blind-spots/`:

- a truss span of the Chesapeake Bay Bridge-Tunnel, cut out of an approximate
  [IFC model](https://github.com/buildingsmart-community/Community-Sample-Test-Files) by buildingSMART Community
  Projects (MIT, map data © OpenStreetMap contributors);
- a laser scan of a road bridge, thinned from bridge 8 of [SemanticBridge](https://zenodo.org/records/18738225) by
  Kellner et al. (CC BY 4.0).

Their credits and what we changed are in `public/licences.txt`. Keep that file with them.

It opens IFC, OBJ, STL, GLB and PLY models, and LAS, LAZ and PLY scans.

## How it works

1. **Places.** Space around the bridge is split into cells. A cell counts for a way of access (deck, ground, ladder, boat,
   boom lift, under-bridge unit, ropes, drone, pier tops, closed rooms) if an eye can be there.
2. **Sight lines.** Surfaces are cut into patches, and rays go out from each patch until something blocks them. Every ray
   checks the cells it crosses for all ways of access at once, so ticking a box needs no new rays.
3. **Answer.** Within reach means an eye within 60 cm, at 30° or more to the surface. Farther away, the tool gives the
   smallest detail a sharp eye can tell apart: one arcminute, about 0.3 mm per metre.

| Folder                | What it holds                                                                           |
| --------------------- | --------------------------------------------------------------------------------------- |
| `src/lib/blind-spots` | places (`field`), sight lines (`cast`), answers (`results`), workers, 3D view, controls |
| `src/lib/spatial`     | file readers, 3D view and exports, with its own README                                  |
| `src/data`            | the page's words, assumptions and sources                                               |
| `test`                | cases with a known answer                                                               |

## Limits

It checks shape and access only. It checks no standard or safety rule, finds no defects, and does not replace an
inspection plan by a qualified engineer. Lifts and under-bridge units are simple stick models. A scan holds only what the
scanner saw, so its share of "never seen" comes out too low. The page lists the rest.

The idea is not new: Japan's National Institute for Land and Infrastructure Management showed a prototype "inspection 3D
simulator" in [2019](https://www.nilim.go.jp/lab/qbg/achievements/papers/pdf/201911_dourokaigi_1067.pdf).

## Serving it

The workers use WebAssembly to read IFC and LAZ files. If your site sets a Content-Security-Policy, serve
`/_astro/worker/*` with `script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'`.

## Licence

[MIT](LICENSE), © 2026 Smart Spaces and Structures Labs (S3 Labs). The example files keep
their own licences (`public/licences.txt`). The S3 Labs name and logo are not part of the licence.
The libraries it uses keep their own licences: see [licences.txt](public/licences.txt).
