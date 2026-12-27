/**
 * Cuts every face into tiles of about the same size. A 30 m web plate is two triangles in the file, but its lower edge
 * may be in reach while its top is not, so each tile gets a judgement of its own.
 *
 * - Large faces: triangles in one plane share a grid that fits the face, so tiles are whole rectangles.
 * - Small triangles (curves, railings, scans): neighbours that face the same way are put together.
 */
import type { Shell } from './frame.ts';
import type { Tiles } from './types.ts';

class Floats {
  data = new Float32Array(1 << 16);
  length = 0;
  reserve(extra: number) {
    if (this.length + extra <= this.data.length) return;
    const next = new Float32Array(Math.max(this.data.length * 2, this.length + extra));
    next.set(this.data);
    this.data = next;
  }
}

interface Plane {
  part: number;
  tris: number[];
  n: [number, number, number];
  u: [number, number, number];
  v: [number, number, number];
  u0: number;
  v0: number;
  lu: number;
  lv: number;
}

const unit = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

/**
 * Cuts the shell. `wanted` is roughly how many tiles to make; `finest` is the smallest tile side.
 * Only parts that are inspected are cut, and only between `from` and `to` along the bridge.
 */
export function cut(
  shell: Shell,
  wanted: number,
  finest = 0.15,
  coarsest = 2,
): Tiles & { size: number } {
  const { corners, triPart, parts, closed, min, max } = shell;
  const count = triPart.length;
  const within = (x: number) => x >= min[0] - 1e-3 && x <= max[0] + 1e-3;

  let total = 0;
  const normals = new Float32Array(count * 3);
  const areas = new Float32Array(count);
  for (let t = 0; t < count; t++) {
    if (parts[triPart[t]].role) continue;
    const i = t * 9;
    const ux = corners[i + 3] - corners[i];
    const uy = corners[i + 4] - corners[i + 1];
    const uz = corners[i + 5] - corners[i + 2];
    const vx = corners[i + 6] - corners[i];
    const vy = corners[i + 7] - corners[i + 1];
    const vz = corners[i + 8] - corners[i + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) continue;
    normals.set([nx / l, ny / l, nz / l], t * 3);
    areas[t] = l / 2;
    total += l / 2;
  }

  // Planes, for triangles that are not small themselves.
  const planes = new Map<string, Plane>();
  const small: number[] = [];
  const guess = Math.min(coarsest, Math.max(finest, Math.sqrt(total / wanted)));
  for (let t = 0; t < count; t++) {
    if (!areas[t]) continue;
    const i = t * 9;
    let long = 0;
    for (const [a, b] of [
      [0, 3],
      [3, 6],
      [6, 0],
    ]) {
      long = Math.max(
        long,
        Math.hypot(
          corners[i + a] - corners[i + b],
          corners[i + a + 1] - corners[i + b + 1],
          corners[i + a + 2] - corners[i + b + 2],
        ),
      );
    }
    if (long < guess * 1.2) {
      small.push(t);
      continue;
    }
    const n: [number, number, number] = [normals[t * 3], normals[t * 3 + 1], normals[t * 3 + 2]];
    const d = n[0] * corners[i] + n[1] * corners[i + 1] + n[2] * corners[i + 2];
    const key = `${triPart[t]}|${Math.round(n[0] * 200)}|${Math.round(n[1] * 200)}|${Math.round(n[2] * 200)}|${Math.round(d * 100)}`;
    const p = planes.get(key);
    if (p) p.tris.push(t);
    else
      planes.set(key, {
        part: triPart[t],
        tris: [t],
        n,
        u: [1, 0, 0],
        v: [0, 1, 0],
        u0: 0,
        v0: 0,
        lu: 0,
        lv: 0,
      });
  }

  for (const p of planes.values()) {
    const { n } = p;
    if (Math.abs(n[2]) < 0.95) p.u = unit(-n[1], n[0], 0);
    else {
      // A level face: line its tiles up with its longest edge.
      let long = 0;
      for (const t of p.tris) {
        const i = t * 9;
        for (const [a, b] of [
          [0, 3],
          [3, 6],
          [6, 0],
        ]) {
          const e = [0, 1, 2].map((k) => corners[i + b + k] - corners[i + a + k]);
          const l = Math.hypot(e[0], e[1], e[2]);
          // The diagonal is the longest edge of every rectangle, so an edge only counts if it is not one.
          const o = 9 - a - b;
          const f = [0, 1, 2].map((k) => corners[i + o + k] - corners[i + a + k]);
          const g = [0, 1, 2].map((k) => corners[i + o + k] - corners[i + b + k]);
          const right = Math.abs(f[0] * g[0] + f[1] * g[1] + f[2] * g[2]) < 1e-3 * l * l;
          if (!right && l > long) {
            long = l;
            p.u = unit(e[0], e[1], e[2]);
          }
        }
      }
    }
    p.v = [
      n[1] * p.u[2] - n[2] * p.u[1],
      n[2] * p.u[0] - n[0] * p.u[2],
      n[0] * p.u[1] - n[1] * p.u[0],
    ];
    let u1 = -Infinity;
    let v1 = -Infinity;
    p.u0 = p.v0 = Infinity;
    for (const t of p.tris) {
      for (let k = 0; k < 9; k += 3) {
        const i = t * 9 + k;
        const u = corners[i] * p.u[0] + corners[i + 1] * p.u[1] + corners[i + 2] * p.u[2];
        const v = corners[i] * p.v[0] + corners[i + 1] * p.v[1] + corners[i + 2] * p.v[2];
        if (u < p.u0) p.u0 = u;
        if (u > u1) u1 = u;
        if (v < p.v0) p.v0 = v;
        if (v > v1) v1 = v;
      }
    }
    p.lu = u1 - p.u0;
    p.lv = v1 - p.v0;
  }

  // Narrow faces take more tiles than their area suggests, so the size is checked against a count.
  let size = guess;
  const cells = (l: number) => Math.max(1, Math.round(l / size));
  for (let round = 0; round < 24; round++) {
    let n = 0;
    for (const p of planes.values()) n += cells(p.lu) * cells(p.lv);
    if (n + small.length / 8 <= wanted * 1.15 || size >= coarsest) break;
    size = Math.min(coarsest, size * 1.12);
  }

  const mesh = new Floats();
  let meshTile = new Uint32Array(1 << 14);
  let tris = 0;
  const centre: number[] = [];
  const normal: number[] = [];
  const area: number[] = [];
  const tilePart: number[] = [];
  /** Area of the piece that gave a tile its centre. */
  const lead: number[] = [];

  const newTile = (part: number, n: ArrayLike<number>) => {
    centre.push(0, 0, 0);
    normal.push(n[0], n[1], n[2]);
    area.push(0);
    tilePart.push(part);
    lead.push(0);
    return area.length - 1;
  };
  const addTriangle = (tile: number, p: ArrayLike<number>, a: number, b: number, c: number) => {
    mesh.reserve(9);
    for (const k of [a, b, c]) {
      mesh.data[mesh.length++] = p[k];
      mesh.data[mesh.length++] = p[k + 1];
      mesh.data[mesh.length++] = p[k + 2];
    }
    if (tris === meshTile.length) {
      const next = new Uint32Array(tris * 2);
      next.set(meshTile);
      meshTile = next;
    }
    meshTile[tris++] = tile;
  };

  // Polygon clipping in the plane: uv pairs, at most 3 + 4 corners.
  let poly = new Float64Array(24);
  let next = new Float64Array(24);
  /** Keeps the side of `at` where the coordinate `axis` is larger (sign 1) or smaller (sign -1). */
  const clip = (n: number, axis: number, at: number, sign: number) => {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = (poly[i * 2 + axis] - at) * sign;
      const b = (poly[j * 2 + axis] - at) * sign;
      if (a >= 0) {
        next[m * 2] = poly[i * 2];
        next[m * 2 + 1] = poly[i * 2 + 1];
        m++;
      }
      if (a >= 0 !== b >= 0) {
        const f = a / (a - b);
        next[m * 2] = poly[i * 2] + (poly[j * 2] - poly[i * 2]) * f;
        next[m * 2 + 1] = poly[i * 2 + 1] + (poly[j * 2 + 1] - poly[i * 2 + 1]) * f;
        m++;
      }
    }
    const s = poly;
    poly = next;
    next = s;
    return m;
  };
  const world = new Float32Array(27);

  for (const p of planes.values()) {
    const nu = cells(p.lu);
    const nv = cells(p.lv);
    const du = p.lu / nu || 1;
    const dv = p.lv / nv || 1;
    const made = new Map<number, number>();
    const d =
      p.n[0] * corners[p.tris[0] * 9] +
      p.n[1] * corners[p.tris[0] * 9 + 1] +
      p.n[2] * corners[p.tris[0] * 9 + 2];
    for (const t of p.tris) {
      const uv: number[] = [];
      for (let k = 0; k < 9; k += 3) {
        const i = t * 9 + k;
        uv.push(
          corners[i] * p.u[0] + corners[i + 1] * p.u[1] + corners[i + 2] * p.u[2] - p.u0,
          corners[i] * p.v[0] + corners[i + 1] * p.v[1] + corners[i + 2] * p.v[2] - p.v0,
        );
      }
      const lo = (a: number) => Math.min(uv[a], uv[2 + a], uv[4 + a]);
      const hi = (a: number) => Math.max(uv[a], uv[2 + a], uv[4 + a]);
      const j0 = Math.max(0, Math.floor(lo(1) / dv - 1e-6));
      const j1 = Math.min(nv - 1, Math.floor(hi(1) / dv - 1e-6));
      const i0 = Math.max(0, Math.floor(lo(0) / du - 1e-6));
      const i1 = Math.min(nu - 1, Math.floor(hi(0) / du - 1e-6));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          for (let k = 0; k < 6; k++) poly[k] = uv[k];
          let m = 3;
          if (j > j0) m = clip(m, 1, j * dv, 1);
          if (m && j < j1) m = clip(m, 1, (j + 1) * dv, -1);
          if (m && i > i0) m = clip(m, 0, i * du, 1);
          if (m && i < i1) m = clip(m, 0, (i + 1) * du, -1);
          if (m < 3) continue;
          let a2 = 0;
          let cu = 0;
          let cv = 0;
          for (let k = 0; k < m; k++) {
            const q = (k + 1) % m;
            const w = poly[k * 2] * poly[q * 2 + 1] - poly[q * 2] * poly[k * 2 + 1];
            a2 += w;
            cu += (poly[k * 2] + poly[q * 2]) * w;
            cv += (poly[k * 2 + 1] + poly[q * 2 + 1]) * w;
          }
          if (Math.abs(a2) < 1e-9) continue;
          cu /= 3 * a2;
          cv /= 3 * a2;
          const at = (u: number, v: number, o: number) => {
            for (let a = 0; a < 3; a++)
              world[o + a] = (u + p.u0) * p.u[a] + (v + p.v0) * p.v[a] + d * p.n[a];
          };
          at(cu, cv, 24);
          if (!within(world[24])) continue;
          let tile = made.get(j * nu + i);
          if (tile === undefined) {
            tile = newTile(p.part, p.n);
            made.set(j * nu + i, tile);
          }
          const piece = Math.abs(a2) / 2;
          area[tile] += piece;
          if (piece > lead[tile]) {
            lead[tile] = piece;
            for (let a = 0; a < 3; a++) centre[tile * 3 + a] = world[24 + a];
          }
          for (let k = 0; k < m; k++) at(poly[k * 2], poly[k * 2 + 1], k * 3);
          for (let k = 1; k + 1 < m; k++) addTriangle(tile, world, 0, k * 3, k * 3 + 3);
        }
      }
    }
  }

  // Small triangles: one tile per part, cell and rough direction.
  const groups = new Map<string, number>();
  const bin = (v: number) => (v > 0.45 ? 2 : v < -0.45 ? 0 : 1);
  for (const t of small) {
    const i = t * 9;
    const x = (corners[i] + corners[i + 3] + corners[i + 6]) / 3;
    const y = (corners[i + 1] + corners[i + 4] + corners[i + 7]) / 3;
    const z = (corners[i + 2] + corners[i + 5] + corners[i + 8]) / 3;
    if (!within(x)) continue;
    const n = normals.subarray(t * 3, t * 3 + 3);
    const key = `${triPart[t]}|${Math.floor(x / size)}|${Math.floor(y / size)}|${Math.floor(z / size)}|${bin(n[0]) * 9 + bin(n[1]) * 3 + bin(n[2])}`;
    let tile = groups.get(key);
    if (tile === undefined) {
      tile = newTile(triPart[t], [0, 0, 0]);
      groups.set(key, tile);
    }
    area[tile] += areas[t];
    for (let a = 0; a < 3; a++) normal[tile * 3 + a] += n[a] * areas[t];
    if (areas[t] > lead[tile]) {
      lead[tile] = areas[t];
      centre[tile * 3] = x;
      centre[tile * 3 + 1] = y;
      centre[tile * 3 + 2] = z;
    }
    addTriangle(tile, corners, i, i + 3, i + 6);
  }
  for (const tile of groups.values()) {
    const n = unit(normal[tile * 3], normal[tile * 3 + 1], normal[tile * 3 + 2]);
    for (let a = 0; a < 3; a++) normal[tile * 3 + a] = n[a];
  }

  const n = area.length;
  const twoSided = new Uint8Array(n);
  for (let i = 0; i < n; i++) twoSided[i] = closed[tilePart[i]] ? 0 : 1;
  return {
    size,
    count: n,
    centre: Float32Array.from(centre),
    normal: Float32Array.from(normal),
    area: Float32Array.from(area),
    part: Uint32Array.from(tilePart),
    leftOut: new Uint8Array(n),
    twoSided,
    mesh: mesh.data.slice(0, mesh.length),
    meshTile: meshTile.slice(0, tris),
  };
}
