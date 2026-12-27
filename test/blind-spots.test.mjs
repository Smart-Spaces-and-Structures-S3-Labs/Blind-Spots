import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createLazPerf } from 'laz-perf';
import { examples } from '../src/data/blind-spots.ts';
import { look, prepare } from '../src/lib/blind-spots/analyse.ts';
import { buildBvh, caster } from '../src/lib/blind-spots/bvh.ts';
import { shellOf, toModel } from '../src/lib/blind-spots/frame.ts';
import { fromScan } from '../src/lib/blind-spots/input.ts';
import { blindSpots, judge, maskOf, total } from '../src/lib/blind-spots/results.ts';
import { sampleBridge, SAMPLE_WATER } from '../src/lib/blind-spots/sample-bridge.ts';
import { readLas } from '../src/lib/spatial/read/las.ts';
import { cut } from '../src/lib/blind-spots/tiles.ts';
import { BITS, WAYS, defaultSettings, LEFT_OUT } from '../src/lib/blind-spots/types.ts';

const within = (v, lo, hi, what = '') =>
  assert.ok(v >= lo && v <= hi, `${what} ${v} is not in ${lo}–${hi}`);

/** Boxes as one model: [name, x0, x1, y0, y1, z0, z1]. A box named with ! is hollow: its faces look inwards. */
const boxes = (list) => {
  const positions = [];
  const indices = [];
  const triPart = [];
  const parts = [];
  const faces = [
    [0, 2, 1, 1, 2, 3],
    [4, 5, 6, 5, 7, 6],
    [0, 1, 4, 1, 5, 4],
    [2, 6, 3, 3, 6, 7],
    [0, 4, 2, 2, 4, 6],
    [1, 3, 5, 3, 7, 5],
  ].flat();
  for (const [label, x0, x1, y0, y1, z0, z1] of list) {
    const inward = label.endsWith('!');
    const name = label.replace('!', '');
    let part = parts.findIndex((p) => p.name === name);
    if (part < 0) part = parts.push({ guid: '', cls: 'IfcBeam', name }) - 1;
    const at = positions.length / 3;
    for (const z of [z0, z1])
      for (const y of [y0, y1]) for (const x of [x0, x1]) positions.push(x, y, z);
    for (let i = 0; i < faces.length; i += 3) {
      const [a, b, c] = faces.slice(i, i + 3);
      indices.push(...(inward ? [a, c, b] : [a, b, c]).map((v) => v + at));
      triPart.push(part);
    }
  }
  return {
    kind: 'mesh',
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
    triPart: Uint32Array.from(triPart),
    parts,
    origin: [0, 0, 0],
  };
};

const check = (input, settings = {}, tiles = 1200) => {
  const set = { ...defaultSettings, ...settings };
  const ready = prepare(input, { settings: set, from: 0, tiles, cells: 3e6 });
  return { ...ready, sight: look(ready, set) };
};
/** The tile of a part whose centre is nearest to a point, with a normal in a direction. */
const tileAt = ({ tiles, shell }, name, [x, y, z], [nx, ny, nz]) => {
  let best = -1;
  let far = Infinity;
  const { min } = shell;
  for (let i = 0; i < tiles.count; i++) {
    if (shell.parts[tiles.part[i]].name !== name) continue;
    if (
      tiles.normal[i * 3] * nx + tiles.normal[i * 3 + 1] * ny + tiles.normal[i * 3 + 2] * nz <
      0.9
    )
      continue;
    const d = Math.hypot(
      tiles.centre[i * 3] - x,
      tiles.centre[i * 3 + 1] - y,
      tiles.centre[i * 3 + 2] - min[2] - z,
    );
    if (d < far) {
      far = d;
      best = i;
    }
  }
  assert.ok(best >= 0, `no tile on ${name}`);
  return best;
};
const seen = (r, tile, way) => r.sight.detail[tile * BITS + WAYS.indexOf(way)];
const touched = (r, tile, way) => Boolean(r.sight.touch[tile] & maskOf([way]));

test('the tree finds the same hit as trying every triangle', () => {
  let s = 1;
  const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const n = 400;
  const corners = Float32Array.from(
    { length: n * 9 },
    (_, i) => (random() - 0.5) * (i % 9 < 3 ? 20 : 20),
  );
  for (let t = 0; t < n; t++)
    for (let k = 3; k < 9; k++)
      corners[t * 9 + k] = corners[t * 9 + (k % 3)] + (random() - 0.5) * 3;
  const cast = caster(buildBvh(corners));
  const one = Array.from({ length: n }, (_, t) =>
    caster(buildBvh(corners.slice(t * 9, t * 9 + 9))),
  );
  let hits = 0;
  for (let i = 0; i < 500; i++) {
    const o = [0, 0, 0].map(() => (random() - 0.5) * 24);
    const d = [0, 0, 0].map(() => random() - 0.5);
    const l = Math.hypot(...d);
    const ray = [...o, ...d.map((v) => v / l), 40];
    const { t, tri } = cast(...ray);
    let best = 40;
    let which = -1;
    one.forEach((c, k) => {
      const h = c(...ray);
      if (h.tri >= 0 && h.t < best) {
        best = h.t;
        which = k;
      }
    });
    assert.equal(tri, which);
    assert.ok(Math.abs(t - best) < 1e-4);
    if (tri >= 0) hits++;
  }
  assert.ok(hits > 50);
});

test('the bridge is turned to run along x', () => {
  for (const turn of [0, 30, 100, -65]) {
    const model = boxes([
      ['Deck', -20, 20, -12, 12, 10, 10.5],
      ['Pier', -0.5, 0.5, -6, 6, 0, 10],
    ]);
    const a = (turn * Math.PI) / 180;
    const p = model.positions;
    for (let i = 0; i < p.length; i += 3) {
      const [x, y] = [p[i], p[i + 1]];
      p[i] = x * Math.cos(a) - y * Math.sin(a) + 300;
      p[i + 1] = x * Math.sin(a) + y * Math.cos(a) - 80;
    }
    const s = shellOf(model);
    within(s.max[0] - s.min[0], 39.99, 40.3, `length at ${turn}°`);
    within(s.max[1] - s.min[1], 23.99, 24.5, `width at ${turn}°`);
    // Back in the file's own axes, the ends are where they were.
    const [x, y] = toModel(s.frame, [20, 0, 0]);
    within(Math.abs((x - 300) * Math.cos(a) + (y + 80) * Math.sin(a)), 19.9, 20.1, 'end');
  }
});

test('the tiles cover every face once', () => {
  const shell = shellOf(sampleBridge());
  let area = 0;
  for (let t = 0; t < shell.triPart.length; t++) {
    if (shell.parts[shell.triPart[t]].role) continue;
    const [a, b, c] = [0, 3, 6].map((k) => shell.corners.subarray(t * 9 + k, t * 9 + k + 3));
    const u = [0, 1, 2].map((k) => b[k] - a[k]);
    const v = [0, 1, 2].map((k) => c[k] - a[k]);
    area +=
      Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) /
      2;
  }
  const tiles = cut(shell, 20000);
  within(tiles.area.reduce((s, a) => s + a, 0) / area, 0.9999, 1.0001, 'share of the area');
  within(tiles.count, 10000, 24000, 'tiles');
});

test('a soffit is seen from as far as the ground is below the eye', () => {
  const height = 6;
  const r = check(
    boxes([
      ['Deck', -10, 10, -3, 3, height, height + 0.3],
      ['Pier', -0.4, 0.4, -2, 2, 0, height],
    ]),
  );
  const tile = tileAt(r, 'Deck', [5, 0, height], [0, 0, -1]);
  // Eyes are 1.7 m up, and a cell is 0.2 m.
  within(seen(r, tile, 'ground') / 0.29, height - 1.8, height - 1.6, 'distance from the ground');
  assert.equal(seen(r, tile, 'deck'), Infinity);
  assert.ok(!touched(r, tile, 'ground'));
  // On a 3 m rung the eye is at 4.65 m: 1.35 m short of it.
  within(seen(r, tile, 'ladder') / 0.29, 1.25, 1.5, 'distance from the ladder');
  assert.ok(!touched(r, tile, 'ladder'));
  assert.ok(touched(r, tile, 'boom'));
  const top = tileAt(r, 'Deck', [5, 0, height + 0.3], [0, 0, 1]);
  assert.ok(touched(r, top, 'deck'));
  assert.equal(seen(r, top, 'ground'), Infinity);
});

test('a longer ladder brings the same soffit within reach', () => {
  const r = check(
    boxes([
      ['Deck', -10, 10, -3, 3, 6, 6.3],
      ['Pier', -0.4, 0.4, -2, 2, 0, 6],
    ]),
    { ladder: 4 },
  );
  assert.ok(touched(r, tileAt(r, 'Deck', [5, 0, 6], [0, 0, -1]), 'ladder'));
});

test('a closed box is a blind spot unless somebody gets inside', () => {
  const r = check(
    boxes([
      ['Box', -12, 12, -2, 2, 5, 7.5],
      ['Box!', -11.7, 11.7, -1.7, 1.7, 5.3, 7.2],
      ['Pier', -0.5, 0.5, -1, 1, 0, 5],
    ]),
  );
  const tile = tileAt(r, 'Box', [6, 0, 5.3], [0, 0, 1]);
  assert.equal(r.sight.open[tile], 0);
  for (const way of WAYS) if (way !== 'inside') assert.equal(seen(r, tile, way), Infinity, way);
  assert.ok(touched(r, tile, 'inside'));

  const outside = maskOf(WAYS.filter((w) => w !== 'inside'));
  const judged = judge(r.tiles, r.sight, outside);
  const spots = blindSpots(r.tiles, r.sight, judged, outside, r.gap, r.facing, r.size);
  const area = 2 * (23.4 * 3.4 + 23.4 * 1.9 + 3.4 * 1.9);
  within(spots.reduce((s, b) => s + b.area, 0) / area, 0.99, 1.01, 'hidden share of the inside');
  for (const s of spots) {
    assert.equal(s.reason.kind, 'closed');
    assert.equal(s.helps?.way, 'inside');
  }
});

test('an under-bridge unit reaches as far as its arm is long', () => {
  const wide = boxes([
    ['Deck', -20, 20, -12, 12, 10, 10.5],
    ['Kerb 1', -20, 20, -12, -11.7, 10.5, 11.6],
    ['Kerb 2', -20, 20, 11.7, 12, 10.5, 11.6],
    ['Pier', -0.5, 0.5, -6, 6, 0, 10],
  ]);
  const small = check(wide, { base: 'water' });
  const at = (r, y) => touched(r, tileAt(r, 'Deck', [8, y, 10], [0, 0, -1]), 'under');
  // 9.4 m of arm from half a metre outside the edge, then a step and an arm's length.
  assert.ok(at(small, 11));
  assert.ok(at(small, 4));
  assert.ok(!at(small, 0));
  const large = check(wide, { base: 'water', under: { reach: 18.8, down: 20.6, over: 4 } });
  assert.ok(at(large, 0));
  assert.equal(small.field.found.ground, 0);
  assert.ok(small.field.found.boat > 0);
});

test('a lift reaches up to its own height', () => {
  const high = boxes([
    ['Deck', -10, 10, -3, 3, 17, 17.4],
    ['Pier', -0.5, 0.5, -2, 2, 0, 17],
  ]);
  const at = (boom) => {
    const r = check(high, { boom });
    return touched(r, tileAt(r, 'Deck', [5, 0, 17], [0, 0, -1]), 'boom');
  };
  assert.ok(at({ riser: 7.4, reach: 11.15, height: 18.1 }));
  assert.ok(!at({ riser: 7.5, reach: 6.94, height: 13.9 }));
});

test('faces against other parts, in the ground and under water are not judged', () => {
  const r = check(sampleBridge(), { waterLevel: SAMPLE_WATER }, 8000);
  const kinds = new Map();
  for (let i = 0; i < r.tiles.count; i++) {
    const name = r.shell.parts[r.tiles.part[i]].name;
    if (!kinds.has(name)) kinds.set(name, new Set());
    kinds.get(name).add(r.tiles.leftOut[i]);
  }
  assert.deepEqual([...kinds.get('Pier 1 footing')], [LEFT_OUT.buried]);
  assert.ok(kinds.get('Pier 2 column 1').has(LEFT_OUT.water));
  assert.ok(!kinds.get('Pier 1 column 1').has(LEFT_OUT.water));
  assert.ok(kinds.get('Girder 3').has(LEFT_OUT.covered));

  // The example has something to show for every answer.
  const foot = total(r.tiles, judge(r.tiles, r.sight, maskOf(['deck', 'ground'])));
  const all = total(r.tiles, judge(r.tiles, r.sight, maskOf(WAYS)));
  within(foot.reach / foot.area, 0.25, 0.4, 'reach on foot');
  within(foot.never / foot.area, 0.05, 0.12, 'never seen on foot');
  within(all.never / all.area, 0.002, 0.02, 'never seen with everything');
  assert.ok(all.reach > foot.reach * 2);
  // The space behind the end diaphragms stays hidden whatever the kit.
  const mask = maskOf(WAYS);
  const judged = judge(r.tiles, r.sight, mask);
  const spots = blindSpots(r.tiles, r.sight, judged, mask, r.gap, r.facing, r.size);
  for (const s of spots.slice(0, 2))
    within(Math.abs(s.centre[0]), 36.8, 37.5, 'largest blind spots');
  assert.equal(spots[0].helps, null);
});

test('a part inside another solid is not judged, even with a third part in between', () => {
  const r = check(
    boxes([
      ['Ground', -20, 20, -20, 20, -1, 0],
      ['Pier', -2, 2, -2, 2, 0, 6],
      ['Core', -0.5, 0.5, -0.5, 0.5, 1, 5],
      ['Bar', 1, 1.2, -0.5, 0.5, 1, 5],
    ]),
  );
  for (let i = 0; i < r.tiles.count; i++)
    if (['Core', 'Bar'].includes(r.shell.parts[r.tiles.part[i]].name))
      assert.equal(r.tiles.leftOut[i], LEFT_OUT.covered);
});

test('a scan is told apart into ground and bridge, and its area comes out right', () => {
  // A slab of 12 × 6 × 0.5 m, 4 m above flat ground of 20 × 14 m, with a point every 5 cm or so.
  const points = [];
  let seed = 7;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const face = (at, u, v) => {
    const n = Math.hypot(...u) * Math.hypot(...v) * 400;
    for (let i = 0; i < n; i++) {
      const [a, b] = [chance(), chance()];
      points.push(...at.map((c, k) => c + u[k] * a + v[k] * b));
    }
  };
  face([-10, -7, 0], [20, 0, 0], [0, 14, 0]);
  for (const z of [4, 4.5]) face([-6, -3, z], [12, 0, 0], [0, 6, 0]);
  for (const y of [-3, 3]) face([-6, y, 4], [12, 0, 0], [0, 0, 0.5]);
  for (const x of [-6, 6]) face([x, -3, 4], [0, 6, 0], [0, 0, 0.5]);
  const { input, hasGround } = fromScan({
    kind: 'scan',
    name: 'slab',
    positions: Float32Array.from(points),
    colors: null,
    classes: null,
    origin: [0, 0, 0],
    spacing: 0.05,
  });
  assert.ok(hasGround);
  const set = { ...defaultSettings };
  const r = prepare(input, { settings: set, from: 0, tiles: 4000, cells: 1e6 });
  const sum = total(r.tiles, judge(r.tiles, look(r, set), maskOf(['deck', 'ground'])));
  within(sum.area, 162 * 0.85, 162 * 1.15, 'area');
  within(sum.never / sum.area, 0, 0.03, 'never seen');
  within(r.length, 11.5, 12.5, 'length');
});

test('plants and buildings in a classified scan are not taken for the bridge', () => {
  const positions = [];
  const classes = [];
  const plate = (x0, z, cls) => {
    for (let x = 0; x < 4; x += 0.1)
      for (let y = 0; y < 4; y += 0.1) {
        positions.push(x0 + x, y, z);
        classes.push(cls);
      }
  };
  plate(0, 0, 2);
  plate(0, 5, 17);
  plate(6, 5, 5);
  plate(12, 5, 6);
  const { input } = fromScan({
    kind: 'scan',
    name: 'classes',
    positions: Float32Array.from(positions),
    colors: null,
    classes: Uint8Array.from(classes),
    origin: [0, 0, 0],
    spacing: 0.1,
  });
  for (let t = 0; t < input.triPart.length; t++) {
    const [x, , z] = input.positions.slice(t * 9, t * 9 + 3);
    const role = input.parts[input.triPart[t]].role;
    assert.equal(role, x > 5 ? 'other' : z < 1 ? 'ground' : undefined);
  }
});

test('the scanned example is a bridge of about 60 m over ground', async () => {
  const { file } = examples.find((e) => e.id === 'scan');
  const bytes = new Uint8Array(readFileSync(`public${file}`));
  const scan = await readLas(bytes, 'scan.laz', 0.2, createLazPerf, () => {});
  const { input, hasGround } = fromScan(scan);
  assert.ok(hasGround);
  const r = check(input, {}, 3000);
  within(r.length, 57, 63, 'length');
  const sum = total(r.tiles, judge(r.tiles, r.sight, maskOf(['deck', 'ground'])));
  within(sum.reach / sum.area, 0.4, 0.7, 'within reach');
  within(sum.never / sum.area, 0, 0.05, 'never seen');
});

test('every example has its file and says who made it', () => {
  const credits = readFileSync('public/licences.txt', 'utf8');
  for (const e of examples.filter((x) => x.file)) {
    assert.ok(credits.includes(e.file.slice(1)), `${e.file} is not in public/licences.txt`);
    assert.ok(existsSync(`public${e.file}`), e.file);
    assert.ok(e.about.some((x) => typeof x === 'object'));
  }
});
