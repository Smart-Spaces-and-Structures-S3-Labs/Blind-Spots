/** From the shared file reader's models and scans to what the analysis takes in. */
import type { SpatialElement, SpatialModel, SpatialScan } from '../spatial/types.ts';
import type { MeshInput, PartInfo } from './types.ts';

/** A bridge named in the file. A file can hold several, and only one is checked at a time. */
export interface BridgeChoice {
  key: string;
  name: string;
  parts: number;
}

/** Cast into concrete or without a surface of its own. */
const LEAVE =
  /^Ifc(Reinforc|Tendon|Space|Opening|Virtual|Annotation|Grid|Alignment|Referent|Positioning|Port|Distribution.*Port)/;
const SOIL = /^Ifc(Site|GeographicElement|Geotechnic|Geomodel|Geoslice|\w*Stratum|EarthworksCut)/;
const WATER = /\b(water|stream|river surface|wasser|wasserspiegel|fluss|gew[aä]sser)\b/i;
const GROUND =
  /ground|soil|terrain|gel[aä]nde|grass|lawn|meadow|earth|topo|\bbed\b|boden|wiese|rasen|sohle/i;
const PLANT = /VEGETATION/i;

/** Which bridge an element belongs to: the path from the project down to the IfcBridge. */
const bridgeOf = (e: SpatialElement): string | null => {
  const i = e.path.findIndex((c) => c.ifcClass === 'IfcBridge');
  return i < 0
    ? null
    : e.path
        .slice(0, i + 1)
        .map((c) => c.name)
        .join('\u0001');
};

export function bridgesIn(models: readonly SpatialModel[]): BridgeChoice[] {
  const found = new Map<string, BridgeChoice>();
  models.forEach((m) => {
    for (const e of m.elements) {
      const key = bridgeOf(e);
      if (key === null) continue;
      const b = found.get(key);
      if (b) b.parts++;
      else found.set(key, { key, name: key.split('\u0001').pop() || 'Bridge', parts: 1 });
    }
  });
  const all = [...found.values()].sort((a, b) => b.parts - a.parts);
  // Two bridges of the same name are told apart by where the file puts them.
  for (const b of all) {
    if (all.filter((o) => o.name === b.name).length < 2) continue;
    const above = b.key.split('\u0001').slice(0, -1).pop();
    if (above) b.name += ` (${above})`;
  }
  return all;
}

export interface Prepared {
  input: MeshInput;
  /** Water surface found in the model, in the file's own heights, or null. */
  water: number | null;
  hasGround: boolean;
}

/** Puts one or more models of the same place together. Everything outside the chosen bridge only hides things. */
export function fromModels(models: readonly SpatialModel[], bridge?: string): Prepared {
  const origin = models[0].origin;
  const several = models.some((m) => m.elements.some((e) => bridgeOf(e) !== null));
  const parts: PartInfo[] = [];
  let vertices = 0;
  let triangles = 0;
  for (const m of models) {
    vertices += m.positions.length / 3;
    triangles += m.triElement.length;
  }
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(triangles * 3);
  const triPart = new Uint32Array(triangles);
  let water: number | null = null;
  let waterArea = 0;
  let v = 0;
  let t = 0;
  for (const m of models) {
    const shift = m.origin.map((o, i) => o - origin[i]);
    for (let i = 0; i < m.positions.length; i++)
      positions[v * 3 + i] = m.positions[i] + shift[i % 3];
    const first = parts.length;
    const drop = new Uint8Array(m.elements.length);
    m.elements.forEach((e, k) => {
      const label = `${e.name} ${e.typeName}`;
      const own =
        !several || (bridge === undefined ? bridgeOf(e) !== null : bridgeOf(e) === bridge);
      const inSite = e.path.at(-1)?.ifcClass === 'IfcSite';
      const soil = e.terrain || SOIL.test(e.ifcClass) || (inSite && !own && GROUND.test(label));
      if (LEAVE.test(e.ifcClass)) drop[k] = 1;
      let role: PartInfo['role'];
      if (soil) {
        if (WATER.test(label) && !/\bbed\b|sohle/i.test(label)) drop[k] = 2;
        role = PLANT.test(e.predefinedType) && !GROUND.test(label) ? 'other' : 'ground';
      } else if (!own || /^IfcEarthworks/.test(e.ifcClass)) role = 'other';
      parts.push({
        guid: e.guid,
        cls: e.ifcClass,
        name: e.name || e.typeName,
        ...(role && { role }),
      });
    });
    for (let i = 0; i < m.triElement.length; i++) {
      const e = m.triElement[i];
      const c = [0, 1, 2].map((k) => m.indices[i * 3 + k]);
      if (drop[e] === 2) {
        // The top of a body of water gives its level.
        const p = c.map((q) => [0, 1, 2].map((a) => m.positions[q * 3 + a] + m.origin[a]));
        const nz =
          (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
        const flat =
          Math.max(p[0][2], p[1][2], p[2][2]) - Math.min(p[0][2], p[1][2], p[2][2]) < 0.05;
        if (flat && Math.abs(nz) > 1e-9) {
          if (water === null || p[0][2] > water + 0.05) {
            water = p[0][2];
            waterArea = 0;
          }
          waterArea += Math.abs(nz);
        }
      }
      if (drop[e]) continue;
      for (let k = 0; k < 3; k++) indices[t * 3 + k] = c[k] + v;
      triPart[t++] = first + e;
    }
    v += m.positions.length / 3;
  }
  if (!waterArea) water = null;
  return {
    input: {
      kind: 'mesh',
      positions,
      indices: indices.slice(0, t * 3),
      triPart: triPart.slice(0, t),
      parts,
      origin,
    },
    water,
    hasGround: parts.some((p) => p.role === 'ground'),
  };
}

/** Points kept of a scan. More would not change what can be reached, only the time it takes. */
const POINTS = 150_000;

/** One number for a cell of a grid, up to 65,000 cells each way from the origin. */
const cellKey = (a: number, b: number, c: number) =>
  ((a + 65536) * 131072 + b + 65536) * 131072 + c + 65536;

/** Classes that only stand in the way: plants, buildings and power lines. */
const AROUND = new Set([3, 4, 5, 6, 13, 14, 15, 16]);

/**
 * Turns a scan into small plates, one per point, that lie in the surface around it. Classified scans say which points
 * are ground (class 2) and water (class 9). In the others it is worked out from the shape.
 */
export function fromScan(scan: SpatialScan): Prepared {
  const { positions: p, classes, origin } = scan;
  const total = p.length / 3;
  let step = Math.max(0.05, scan.spacing);
  let kept: number[] = [];
  for (;;) {
    const seen = new Set<number>();
    kept = [];
    for (let i = 0; i < total; i++) {
      const c = classes?.[i];
      if (c === 7 || c === 18) continue; // noise
      const k = cellKey(
        Math.floor(p[i * 3] / step),
        Math.floor(p[i * 3 + 1] / step),
        Math.floor(p[i * 3 + 2] / step),
      );
      if (seen.has(k)) continue;
      seen.add(k);
      kept.push(i);
      if (kept.length > POINTS) break;
    }
    if (kept.length <= POINTS) break;
    step *= 1.25;
  }

  const cell = step * 2.5;
  const grid = new Map<number, number[]>();
  const at = (i: number) => [0, 1, 2].map((a) => Math.floor(p[i * 3 + a] / cell));
  for (const i of kept) {
    const [a, b, c] = at(i);
    const k = cellKey(a, b, c);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }

  const classified = classes?.some((c) => c === 2) ?? false;
  const floor = classified ? null : terrain(p, kept);
  /** Ground by class, or else what lies on the terrain and doesn't stand up from it, as a column would. */
  const isGround = (i: number, up: number) =>
    floor
      ? up > 0.5 && p[i * 3 + 2] - (floor.get(squareOf(p, i)) ?? -Infinity) < 0.8
      : classes![i] === 2;

  const xyz: number[] = [];
  const triPart: number[] = [];
  const levels: number[] = [];
  let ground = false;
  let real = 0;
  let drawn = 0;
  for (const i of kept) {
    if (classes?.[i] === 9) {
      levels.push(p[i * 3 + 2] + origin[2]);
      continue;
    }
    const near: number[] = [];
    const [a, b, c] = at(i);
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++)
        for (let w = -1; w <= 1; w++)
          for (const o of grid.get(cellKey(a + u, b + v, c + w)) ?? []) {
            const dx = p[o * 3] - p[i * 3];
            const dy = p[o * 3 + 1] - p[i * 3 + 1];
            const dz = p[o * 3 + 2] - p[i * 3 + 2];
            if (dx * dx + dy * dy + dz * dz < cell * cell) near.push(o);
          }
    if (near.length < 4) continue;
    const n = facing(p, near);
    // Two directions in the plate.
    const u = Math.abs(n[2]) < 0.9 ? [-n[1], n[0], 0] : [0, -n[2], n[1]];
    const l = Math.hypot(...u);
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const r = step * 0.8;
    drawn += 4 * r * r;
    // Its share of the disc that its neighbours fill.
    real += (Math.PI * cell * cell) / near.length;
    const corner = (s: number, t: number) =>
      [0, 1, 2].map((k) => p[i * 3 + k] + ((u[k] * s + v[k] * t) * r) / l);
    const q = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    xyz.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]);
    const part = AROUND.has(classes?.[i] ?? 0) ? 2 : isGround(i, Math.abs(n[2])) ? 1 : 0;
    if (part === 1) ground = true;
    triPart.push(part, part);
  }
  levels.sort((a, b) => a - b);
  return {
    input: {
      kind: 'mesh',
      positions: Float32Array.from(xyz),
      indices: Uint32Array.from({ length: xyz.length / 3 }, (_, k) => k),
      triPart: Uint32Array.from(triPart),
      parts: [
        { guid: '', cls: '', name: 'Scanned surface' },
        { guid: '', cls: '', name: 'Scanned ground', role: 'ground' },
        { guid: '', cls: '', name: 'Scanned surroundings', role: 'other' },
      ],
      origin,
      lift: step * 0.8,
      areaScale: drawn ? Math.min(1, real / drawn) : 1,
    },
    water: levels.length > 20 ? levels[levels.length >> 1] : null,
    hasGround: ground,
  };
}

const squareOf = (p: Float32Array, i: number) =>
  `${Math.floor(p[i * 3])},${Math.floor(p[i * 3 + 1])}`;

/**
 * Height of the terrain per square metre, for scans without classes. It starts in the lowest third and spreads to
 * squares whose lowest point can be walked up to. The deck stays out, because it lies far above the ground beside it.
 */
function terrain(p: Float32Array, kept: number[]): Map<string, number> {
  const lowest = new Map<string, number>();
  let low = Infinity;
  let high = -Infinity;
  for (const i of kept) {
    const z = p[i * 3 + 2];
    low = Math.min(low, z);
    high = Math.max(high, z);
    const k = squareOf(p, i);
    lowest.set(k, Math.min(lowest.get(k) ?? Infinity, z));
  }
  const near = [-2, -1, 0, 1, 2];
  const around = (k: string) => {
    const [x, y] = k.split(',').map(Number);
    return near.flatMap((u) =>
      near
        .map((v) => [`${x + u},${y + v}`, Math.hypot(u, v)] as const)
        .filter(([o]) => lowest.has(o)),
    );
  };
  const found = new Map<string, number>();
  const open: string[] = [];
  for (const [k, z] of lowest)
    if (z < low + (high - low) / 3 && around(k).every(([o, d]) => z - lowest.get(o)! <= d + 0.3)) {
      found.set(k, z);
      open.push(k);
    }
  for (let k = open.pop(); k !== undefined; k = open.pop())
    for (const [o, d] of around(k)) {
      const z = lowest.get(o)!;
      if (found.has(o) || Math.abs(z - found.get(k)!) > d * 0.9) continue;
      found.set(o, z);
      open.push(o);
    }
  return found;
}

/** The direction in which a handful of points is flattest, by power iteration on the inverse of their spread. */
function facing(p: Float32Array, near: number[]): number[] {
  const m = [0, 0, 0];
  for (const i of near) for (let k = 0; k < 3; k++) m[k] += p[i * 3 + k] / near.length;
  const c = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (const i of near) {
    const [x, y, z] = [0, 1, 2].map((k) => p[i * 3 + k] - m[k]);
    [x * x, x * y, x * z, y * y, y * z, z * z].forEach((v, k) => (c[k] += v));
  }
  const e = (c[0] + c[3] + c[5]) * 1e-4 + 1e-12;
  const [xx, xy, xz, yy, yz, zz] = [c[0] + e, c[1], c[2], c[3] + e, c[4], c[5] + e];
  // Adjugate: the inverse up to a factor.
  const A = [yy * zz - yz * yz, xz * yz - xy * zz, xy * yz - xz * yy];
  const B = [A[1], xx * zz - xz * xz, xy * xz - xx * yz];
  const C = [A[2], B[2], xx * yy - xy * xy];
  let n = [0.31, 0.42, 0.85];
  for (let i = 0; i < 12; i++) {
    n = [A, B, C].map((r) => r[0] * n[0] + r[1] * n[1] + r[2] * n[2]);
    const l = Math.hypot(...n) || 1;
    n = n.map((v) => v / l);
  }
  // Both sides are judged, so the sign only has to be the same for neighbours.
  const main = n.reduce((b, v, k) => (Math.abs(v) > Math.abs(n[b]) ? k : b), 0);
  return n[main] < 0 ? n.map((v) => -v) : n;
}
