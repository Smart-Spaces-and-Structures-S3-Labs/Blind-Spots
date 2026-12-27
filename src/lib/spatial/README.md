# Shared parts of the browser tools

Opens models and scans, shows them in 3D and writes the exports.
Everything runs in the visitor's browser: a file is read by a worker on the same page and is never sent anywhere.

| Module          | What it gives                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------- |
| `types.ts`      | `SpatialModel` and `SpatialScan`: plain typed arrays, metres, Z up, float64 `origin`          |
| `open.ts`       | `openSpatial(file, { onProgress, signal, spacing })` → `Promise<SpatialModel \| SpatialScan>` |
| `worker-url.ts` | `startWorker(url)`: a module worker through the page's one Trusted Types policy               |
| `view.ts`       | `createView(host, options)`: the 3D view (three.js, loaded on demand)                         |
| `files.ts`      | `zip()`, `csv()`, `bcf()`, `download()`                                                       |
| `three.ts`      | the classes of three.js that go into the bundle; add one here when a tool needs it            |

Workers start through one Trusted Types policy, `s3-worker`, so a page that enforces Trusted Types has to allow it.
WebAssembly runs in workers only.

## 3D view

```ts
const view = await createView(host, { label: 'Building model' });
view.setModel(model); // or view.setScan(scan)
view.setMesh({ positions, indices, triColor, triElement }); // your own mesh; `indices` may be null
view.setTriangleColors(rgba); // 4 bytes per triangle of the mesh on show
view.setHidden(new Set([12, 40])); // element indices
view.pick(clientX, clientY); // { element, triangle, point } | null, point relative to origin
view.setClip({ normal: [0, 0, -1], point: [0, 0, 2.2] }); // keeps the side the normal points to; null for none
view.scene; // a THREE.Group in model coordinates (Z up): add your own objects, then call redraw()
view.THREE; // the same three.js, so that a tool never bundles a second one
view.redraw();
view.fit(bounds, { from: [1, -1, 0.7] });
view.camera(); // { position, direction, up, fov } for BCF
view.snapshot({ width: 1600, height: 1000 }); // PNG data URL
view.dispose();
```
