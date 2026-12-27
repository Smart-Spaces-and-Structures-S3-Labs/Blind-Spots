/** Turns a model so that the bridge runs along x: the grid then lines up with its faces, and long boxes stay small. */
import type { MeshInput, PartInfo } from './types.ts';

export interface Frame {
  /** Turn about z, in radians, from the analysis frame to the file's axes. */
  yaw: number;
  /** Point of the file (after its origin) that sits at the analysis frame's zero. */
  shift: [number, number, number];
}

/** From the analysis frame back to the model's own axes (still relative to the file's origin). */
export function toModel(f: Frame, p: ArrayLike<number>, at = 0): [number, number, number] {
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  return [
    p[at] * c - p[at + 1] * s + f.shift[0],
    p[at] * s + p[at + 1] * c + f.shift[1],
    p[at + 2] + f.shift[2],
  ];
}

export interface Shell {
  frame: Frame;
  /** Nine numbers per triangle, in the analysis frame, wound so that solids face outwards. */
  corners: Float32Array;
  triPart: Uint32Array;
  parts: PartInfo[];
  /** 1 for a part whose faces close up, so its outside is known. */
  closed: Uint8Array;
  /** Bounds of everything that is inspected. */
  min: [number, number, number];
  max: [number, number, number];
}

const bar = (m: MeshInput, tri: number, k: number) => m.indices[tri * 3 + k] * 3;

/** Direction of the bridge: the long way of its plan, then nudged onto its most common edge direction. */
function heading(m: MeshInput): number {
  const { positions: p, triPart, parts } = m;
  const n = triPart.length;
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let xx = 0;
  let xy = 0;
  let yy = 0;
  const DEG = 180;
  const edges = new Float64Array(DEG);
  for (let t = 0; t < n; t++) {
    if (parts[triPart[t]].role) continue;
    const a = bar(m, t, 0);
    const b = bar(m, t, 1);
    const c = bar(m, t, 2);
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    const w = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    const x = p[a] + p[b] + p[c];
    const y = p[a + 1] + p[b + 1] + p[c + 1];
    sw += w;
    sx += (w * x) / 3;
    sy += (w * y) / 3;
    // Second moments over the whole triangle, not only its centre: a deck may be just two triangles.
    xx += (w * (p[a] ** 2 + p[b] ** 2 + p[c] ** 2 + x * x)) / 12;
    xy += (w * (p[a] * p[a + 1] + p[b] * p[b + 1] + p[c] * p[c + 1] + x * y)) / 12;
    yy += (w * (p[a + 1] ** 2 + p[b + 1] ** 2 + p[c + 1] ** 2 + y * y)) / 12;
    for (const [i, j, o] of [
      [a, b, c],
      [b, c, a],
      [c, a, b],
    ]) {
      const ex = p[j] - p[i];
      const ey = p[j + 1] - p[i + 1];
      const l = Math.hypot(ex, ey);
      if (l < 0.3) continue;
      // The long side of a right-angled triangle is the diagonal of a rectangle, not an edge of the bridge.
      let corner = 0;
      for (let k = 0; k < 3; k++) corner += (p[i + k] - p[o + k]) * (p[j + k] - p[o + k]);
      if (Math.abs(corner) < 1e-3 * l * l) continue;
      const deg = ((Math.atan2(ey, ex) * 180) / Math.PI + 360) % 180;
      edges[Math.round(deg) % DEG] += l;
    }
  }
  if (!sw) return 0;
  const cxx = xx / sw - (sx / sw) ** 2;
  const cxy = xy / sw - (sx / sw) * (sy / sw);
  const cyy = yy / sw - (sy / sw) ** 2;
  const long = Math.atan2(2 * cxy, cxx - cyy) / 2;
  const at = Math.round((long * 180) / Math.PI);
  let best = 0;
  let turn = 0;
  for (let d = -12; d <= 12; d++) {
    const k = (((at + d) % DEG) + DEG) % DEG;
    const w = edges[k] + edges[(k + 90) % DEG];
    if (w > best * (1 + 1e-9)) {
      best = w;
      turn = d;
    }
  }
  return best > 0 ? ((at + turn) * Math.PI) / 180 : long;
}

/** Reads the model into the analysis frame. `keep` leaves out parts nobody inspects, such as reinforcement. */
export function shellOf(m: MeshInput, keep: (part: PartInfo) => boolean = () => true): Shell {
  const yaw = heading(m);
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const { positions: p, triPart, parts } = m;
  const use = parts.map(keep);
  const total = triPart.length;
  let n = 0;
  for (let t = 0; t < total; t++) if (use[triPart[t]]) n++;

  const corners = new Float32Array(n * 9);
  const part = new Uint32Array(n);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let o = 0;
  for (let t = 0; t < total; t++) {
    if (!use[triPart[t]]) continue;
    part[o / 9] = triPart[t];
    const inspected = !parts[triPart[t]].role;
    for (let k = 0; k < 3; k++) {
      const i = bar(m, t, k);
      const q = [p[i] * cs + p[i + 1] * sn, p[i + 1] * cs - p[i] * sn, p[i + 2]];
      for (let a = 0; a < 3; a++) {
        corners[o++] = q[a];
        if (!inspected) continue;
        if (q[a] < min[a]) min[a] = q[a];
        if (q[a] > max[a]) max[a] = q[a];
      }
    }
  }
  if (min[0] === Infinity) throw new Error('The file has no surfaces to inspect.');

  const shift = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
  for (let i = 0; i < corners.length; i += 3) {
    corners[i] -= shift[0];
    corners[i + 1] -= shift[1];
    corners[i + 2] -= shift[2];
  }
  for (let a = 0; a < 3; a++) {
    min[a] -= shift[a];
    max[a] -= shift[a];
  }

  // A closed surface has area vectors that cancel. Its signed volume then says which way its faces point.
  const sum = new Float64Array(parts.length * 5);
  for (let t = 0; t < n; t++) {
    const i = t * 9;
    const c = corners;
    const ux = c[i + 3] - c[i];
    const uy = c[i + 4] - c[i + 1];
    const uz = c[i + 5] - c[i + 2];
    const vx = c[i + 6] - c[i];
    const vy = c[i + 7] - c[i + 1];
    const vz = c[i + 8] - c[i + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const s = part[t] * 5;
    sum[s] += nx;
    sum[s + 1] += ny;
    sum[s + 2] += nz;
    sum[s + 3] += Math.hypot(nx, ny, nz);
    sum[s + 4] += c[i] * nx + c[i + 1] * ny + c[i + 2] * nz;
  }
  const closed = new Uint8Array(parts.length);
  const flip = new Uint8Array(parts.length);
  for (let k = 0; k < parts.length; k++) {
    const s = k * 5;
    if (!sum[s + 3]) continue;
    closed[k] = Math.hypot(sum[s], sum[s + 1], sum[s + 2]) < 0.01 * sum[s + 3] ? 1 : 0;
    flip[k] = closed[k] && sum[s + 4] < 0 ? 1 : 0;
  }
  for (let t = 0; t < n; t++) {
    if (!flip[part[t]]) continue;
    for (let a = 0; a < 3; a++) {
      const i = t * 9 + 3 + a;
      const keepIt = corners[i];
      corners[i] = corners[i + 3];
      corners[i + 3] = keepIt;
    }
  }
  return {
    frame: {
      yaw,
      shift: [shift[0] * cs - shift[1] * sn, shift[0] * sn + shift[1] * cs, shift[2]],
    },
    corners,
    triPart: part,
    parts,
    closed,
    min,
    max,
  };
}

/** Keeps the triangles that touch a stretch of the bridge, with some of its surroundings. */
export function cropped(shell: Shell, from: number, to: number, margin: number): Shell {
  const { corners, triPart, parts } = shell;
  const keep: number[] = [];
  const min: [number, number, number] = [from, Infinity, Infinity];
  const max: [number, number, number] = [to, -Infinity, -Infinity];
  for (let t = 0; t < triPart.length; t++) {
    const i = t * 9;
    const lo = Math.min(corners[i], corners[i + 3], corners[i + 6]);
    const hi = Math.max(corners[i], corners[i + 3], corners[i + 6]);
    if (hi < from - margin || lo > to + margin) continue;
    keep.push(t);
    if (parts[triPart[t]].role || hi < from || lo > to) continue;
    for (let k = 0; k < 9; k += 3) {
      for (let a = 1; a < 3; a++) {
        const v = corners[i + k + a];
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      }
    }
  }
  const c = new Float32Array(keep.length * 9);
  const p = new Uint32Array(keep.length);
  keep.forEach((t, k) => {
    c.set(corners.subarray(t * 9, t * 9 + 9), k * 9);
    p[k] = triPart[t];
  });
  min[0] = Math.max(min[0], shell.min[0]);
  max[0] = Math.min(max[0], shell.max[0]);
  return { ...shell, corners: c, triPart: p, min, max };
}
