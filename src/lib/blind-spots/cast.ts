/**
 * Sight lines, followed backwards: from each tile outwards until they hit something. Every cell on the way that can hold
 * an eye sees the tile, so one pass answers the question for all ways of access at once.
 */
import { buildBvh, caster, type Bvh } from './bvh.ts';
import type { Field } from './field.ts';
import {
  AIR,
  BITS,
  LEFT_OUT,
  TOUCH_MASK,
  bitOf,
  type Settings,
  type Sight,
  type Tiles,
} from './types.ts';

/** Nobody inspects a bridge from further away than this. */
export const FAR = 40;
/** A face closer than this to the next one can't be looked at from anywhere. */
const TOUCHING = 0.03;

const RAD = Math.PI / 180;

/** Which triangles belong to closed solids, and which part each one is. */
export interface Surroundings {
  bvh: Bvh;
  triPart: Uint32Array;
  closed: Uint8Array;
  /** How far off a surface lines of sight start, metres. */
  lift: number;
}

/**
 * Finds the tiles that are not judged: faces against other parts, faces inside other solids, and faces under ground or
 * under water. Also measures the free distance in front of each tile, and says which part ends it.
 */
export function setAside(tiles: Tiles, around: Surroundings, field: Field, corners: Float32Array) {
  const cast = caster(around.bvh);
  const { lift } = around;
  const single = new Map<number, ReturnType<typeof caster>>();
  const trisOf: number[][] = [];
  around.triPart.forEach((p, t) => (trisOf[p] ??= []).push(t));
  const alone = (part: number) => {
    let one = single.get(part);
    if (!one) {
      const own = trisOf[part].flatMap((t) => [...corners.subarray(t * 9, t * 9 + 9)]);
      single.set(part, (one = caster(buildBvh(Float32Array.from(own)))));
    }
    return one;
  };
  const { count, centre: c, normal: n, leftOut, twoSided } = tiles;
  const gap = new Float32Array(count);
  const facing = new Int32Array(count).fill(-1);
  const [, ny] = field.size;
  for (let i = 0; i < count; i++) {
    const x = c[i * 3];
    const y = c[i * 3 + 1];
    const z = c[i * 3 + 2];
    let free = 0;
    for (let side = 1; side >= (twoSided[i] ? -1 : 1); side -= 2) {
      const dx = n[i * 3] * side;
      const dy = n[i * 3 + 1] * side;
      const dz = n[i * 3 + 2] * side;
      const hit = cast(x + dx * lift, y + dy * lift, z + dz * lift, dx, dy, dz, FAR);
      const part = hit.tri < 0 ? -1 : around.triPart[hit.tri];
      // This side lies inside a solid if the way out meets that solid from behind first. Parts often run into each
      // other, so other parts can come before it.
      const first = hit.t;
      let inside = false;
      const met: number[] = [];
      let far = lift;
      let { tri, t, back } = hit;
      for (let k = 0; tri >= 0 && k < 24; k++) {
        const p = around.triPart[tri];
        if (around.closed[p] && !met.includes(p)) {
          // Where two parts touch, the step above skips one of the faces, so ask this part on its own.
          if (back && alone(p)(x + dx * lift, y + dy * lift, z + dz * lift, dx, dy, dz, FAR).back) {
            inside = true;
            break;
          }
          met.push(p);
        }
        far += t + 1e-3;
        ({ tri, t, back } = cast(x + dx * far, y + dy * far, z + dz * far, dx, dy, dz, FAR));
      }
      const d = inside ? 0 : first;
      if (d > free) {
        free = d;
        facing[i] = part;
      }
    }
    gap[i] = free;
    // The ground in front of the face counts, not the ground behind it.
    const ahead = twoSided[i] ? 0 : field.h / 2;
    const column =
      Math.floor((x + n[i * 3] * ahead - field.min[0]) / field.h) * ny +
      Math.floor((y + n[i * 3 + 1] * ahead - field.min[1]) / field.h);
    const front = twoSided[i] ? z : z + n[i * 3 + 2] * TOUCHING;
    if (front < (field.ground[column] ?? -Infinity)) leftOut[i] = LEFT_OUT.buried;
    else if (field.water !== null && front < field.water) leftOut[i] = LEFT_OUT.water;
    else if (free < TOUCHING) leftOut[i] = LEFT_OUT.covered;
    else leftOut[i] = LEFT_OUT.no;
  }
  return { gap, facing };
}

export const emptySight = (count: number): Sight => ({
  detail: new Float32Array(count * BITS).fill(Infinity),
  touch: new Uint16Array(count),
  open: new Uint8Array(count),
  eye: new Int32Array(count * BITS).fill(-1),
});

/** A small, fast source of random numbers, so that the same model always gives the same answer. */
const noise = (seed: number) => {
  let s = (Math.imul(seed, 0x9e3779b1) ^ 0x5bd1e995) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Returns a function that sends `rays` lines out from one tile and adds what they find to `out` at row `row`. */
export function looker(tiles: Tiles, around: Surroundings, field: Field, set: Settings) {
  const cast = caster(around.bvh);
  const { centre, normal, twoSided } = tiles;
  const { eyes, h, min } = field;
  const [nx, ny, nz] = field.size;
  const stepX = ny * nz;
  const lowest = Math.sin(set.farAngle * RAD);
  const close = Math.sin(set.closeAngle * RAD);
  const drone = 31 - Math.clz32(bitOf('drone'));
  const perMetre = Array.from({ length: BITS }, (_, b) =>
    b === drone ? set.droneDetail : set.detail,
  );
  const usable = Object.values(field.found).reduce((bits, n, b) => (n ? bits | (1 << b) : bits), 0);

  return (tile: number, row: number, rays: number, pass: number, out: Sight) => {
    const random = noise(tile * 8 + pass);
    const { detail, touch, open, eye } = out;
    const px = centre[tile * 3];
    const py = centre[tile * 3 + 1];
    const pz = centre[tile * 3 + 2];
    for (let side = 1; side >= (twoSided[tile] ? -1 : 1); side -= 2) {
      const wx = normal[tile * 3] * side;
      const wy = normal[tile * 3 + 1] * side;
      const wz = normal[tile * 3 + 2] * side;
      // Two directions in the face.
      const flat = Math.abs(wz) < 0.9;
      let ux = flat ? -wy : 0;
      let uy = flat ? wx : -wz;
      let uz = flat ? 0 : wy;
      const l = Math.hypot(ux, uy, uz);
      ux /= l;
      uy /= l;
      uz /= l;
      const vx = wy * uz - wz * uy;
      const vy = wz * ux - wx * uz;
      const vz = wx * uy - wy * ux;
      const turn = random() * 2 * Math.PI;
      const shift = random();
      const ox = px + wx * around.lift;
      const oy = py + wy * around.lift;
      const oz = pz + wz * around.lift;
      for (let r = 0; r < rays; r++) {
        const s = lowest + (1 - lowest) * ((r + shift) / rays);
        const q = Math.sqrt(1 - s * s);
        const a = turn + r * GOLDEN;
        const cu = q * Math.cos(a);
        const cv = q * Math.sin(a);
        const dx = ux * cu + vx * cv + wx * s;
        const dy = uy * cu + vy * cv + wy * s;
        const dz = uz * cu + vz * cv + wz * s;

        // Look no further than where a way could still improve on what it already sees.
        let rest = usable;
        let limit = 0;
        for (let b = 0; b < BITS; b++) {
          if (!(rest & (1 << b))) continue;
          const useful = (detail[row * BITS + b] * s) / perMetre[b];
          if (useful < h) rest &= ~(1 << b);
          else if (useful > limit) limit = useful;
        }
        if (!open[row]) {
          rest |= AIR;
          limit = FAR;
        }
        if (!rest) continue;
        if (limit > FAR) limit = FAR;
        const end = cast(ox, oy, oz, dx, dy, dz, limit).t;

        // Walk through the cells up to there.
        const gx = (ox - min[0]) / h;
        const gy = (oy - min[1]) / h;
        const gz = (oz - min[2]) / h;
        let i = Math.floor(gx);
        let j = Math.floor(gy);
        let k = Math.floor(gz);
        const si = dx > 0 ? 1 : -1;
        const sj = dy > 0 ? 1 : -1;
        const sk = dz > 0 ? 1 : -1;
        const tx = h / Math.max(1e-9, Math.abs(dx));
        const ty = h / Math.max(1e-9, Math.abs(dy));
        const tz = h / Math.max(1e-9, Math.abs(dz));
        let nextX = (dx > 0 ? i + 1 - gx : gx - i) * tx;
        let nextY = (dy > 0 ? j + 1 - gy : gy - j) * ty;
        let nextZ = (dz > 0 ? k + 1 - gz : gz - k) * tz;
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
        let o = (i * ny + j) * nz + k;
        let t0 = 0;
        for (;;) {
          const t1 =
            nextX < nextY ? (nextX < nextZ ? nextX : nextZ) : nextY < nextZ ? nextY : nextZ;
          if (t1 > end) break;
          let m = eyes[o] & rest;
          if (m) {
            rest &= ~m;
            if (m & AIR) {
              open[row] = 1;
              m &= ~AIR;
            }
            // Where the line enters the cell is, on average, where the free places begin.
            const d = t0;
            if (d <= set.arm && s >= close) touch[row] |= m & TOUCH_MASK;
            while (m) {
              const b = 31 - Math.clz32(m);
              m &= ~(1 << b);
              const seen = (perMetre[b] * d) / s;
              if (seen < detail[row * BITS + b]) {
                detail[row * BITS + b] = seen;
                eye[row * BITS + b] = o;
              }
            }
            if (!rest) break;
          }
          t0 = t1;
          if (nextX === t1) {
            i += si;
            if (i < 0 || i >= nx) break;
            o += si * stepX;
            nextX += tx;
          } else if (nextY === t1) {
            j += sj;
            if (j < 0 || j >= ny) break;
            o += sj * nz;
            nextY += ty;
          } else {
            k += sk;
            if (k < 0 || k >= nz) break;
            o += sk;
            nextZ += tz;
          }
        }
      }
    }
  };
}

/** Neighbours looked up per tile. */
export const AROUND = 8;

/** The nearest tiles that face about the same way, up to AROUND of them per tile; -1 fills the rest. */
export function neighbours(tiles: Tiles, size: number): Int32Array {
  const { count, centre: c, normal: n, leftOut, area } = tiles;
  const reach = size * 2.2;
  const out = new Int32Array(count * AROUND).fill(-1);
  const best = new Float64Array(AROUND);

  /** Looks for the neighbours of these tiles within `radius`, and returns the tiles that have too few there. */
  const search = (wanted: Iterable<number>, radius: number): number[] => {
    const grid = new Map<number, number[]>();
    const key = (x: number, y: number, z: number) =>
      (Math.floor(x / radius) + 32768) * 4294967296 +
      (Math.floor(y / radius) + 32768) * 65536 +
      Math.floor(z / radius) +
      32768;
    for (let i = 0; i < count; i++) {
      if (leftOut[i]) continue;
      const k = key(c[i * 3], c[i * 3 + 1], c[i * 3 + 2]);
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
    const few: number[] = [];
    for (const i of wanted) {
      if (leftOut[i]) continue;
      best.fill(radius);
      out.fill(-1, i * AROUND, (i + 1) * AROUND);
      const [x, y, z] = [c[i * 3], c[i * 3 + 1], c[i * 3 + 2]];
      const [nx, ny, nz] = [n[i * 3], n[i * 3 + 1], n[i * 3 + 2]];
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let d = -1; d <= 1; d++) {
            const list = grid.get(key(x + a * radius, y + b * radius, z + d * radius));
            if (!list) continue;
            for (const o of list) {
              if (o === i) continue;
              const [dx, dy, dz] = [c[o * 3] - x, c[o * 3 + 1] - y, c[o * 3 + 2] - z];
              const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
              if (far >= best[AROUND - 1]) continue;
              if (n[o * 3] * nx + n[o * 3 + 1] * ny + n[o * 3 + 2] * nz < 0.8) continue;
              let at = AROUND - 1;
              while (at > 0 && best[at - 1] > far) {
                best[at] = best[at - 1];
                out[i * AROUND + at] = out[i * AROUND + at - 1];
                at--;
              }
              best[at] = far;
              out[i * AROUND + at] = o;
            }
          }
      if (out[(i + 1) * AROUND - 1] < 0) few.push(i);
    }
    return few;
  };

  // Most tiles find enough close by. Only the others look as far as allowed, which takes much longer in a dense scan.
  let total = 0;
  for (let i = 0; i < count; i++) total += area[i];
  const close = 3 * Math.sqrt(total / (count || 1));
  const every = Array.from({ length: count }, (_, i) => i);
  if (close < reach / 2) search(search(every, close), reach);
  else search(every, reach);
  return out;
}

/**
 * Tries the best viewpoints of a tile's neighbours on the tile itself. Views through narrow gaps are easy to miss with
 * random lines, but once one tile has found such a view, its neighbours usually share it.
 *
 * `all` holds the results of every tile; what is found for `tile` goes to row `row` of `out`.
 */
export function sharer(
  tiles: Tiles,
  around: Surroundings,
  field: Field,
  set: Settings,
  near: Int32Array,
) {
  const cast = caster(around.bvh);
  const { centre, normal, twoSided } = tiles;
  const { h, min } = field;
  const [, ny, nz] = field.size;
  const lowest = Math.sin(set.farAngle * RAD);
  const close = Math.sin(set.closeAngle * RAD);
  const drone = 31 - Math.clz32(bitOf('drone'));

  return (tile: number, all: Pick<Sight, 'eye'>, row: number, out: Sight) => {
    let changed = false;
    for (let b = 0; b < BITS; b++) {
      const perMetre = b === drone ? set.droneDetail : set.detail;
      let last = -1;
      for (let a = 0; a < AROUND; a++) {
        const o = near[tile * AROUND + a];
        if (o < 0) break;
        const cell = all.eye[o * BITS + b];
        if (cell < 0 || cell === last || cell === out.eye[row * BITS + b]) continue;
        last = cell;
        const k = cell % nz;
        const c = (cell - k) / nz;
        const j = c % ny;
        let dx = min[0] + ((c - j) / ny + 0.5) * h - centre[tile * 3];
        let dy = min[1] + (j + 0.5) * h - centre[tile * 3 + 1];
        let dz = min[2] + (k + 0.5) * h - centre[tile * 3 + 2];
        const far = Math.hypot(dx, dy, dz);
        const d = Math.max(0, far - h / 2);
        dx /= far;
        dy /= far;
        dz /= far;
        let s = dx * normal[tile * 3] + dy * normal[tile * 3 + 1] + dz * normal[tile * 3 + 2];
        const side = s < 0 && twoSided[tile] ? -1 : 1;
        s *= side;
        if (s < lowest || d > FAR) continue;
        const seen = (perMetre * d) / s;
        const touches =
          d <= set.arm && s >= close && Boolean((1 << b) & TOUCH_MASK & ~out.touch[row]);
        // A slightly better view isn't worth a ray.
        if (!touches && seen > out.detail[row * BITS + b] * 0.93) continue;
        const e = side * around.lift;
        const hit = cast(
          centre[tile * 3] + normal[tile * 3] * e,
          centre[tile * 3 + 1] + normal[tile * 3 + 1] * e,
          centre[tile * 3 + 2] + normal[tile * 3 + 2] * e,
          dx,
          dy,
          dz,
          far,
        );
        if (hit.tri >= 0) continue;
        changed = true;
        out.open[row] = 1;
        if (touches) out.touch[row] |= 1 << b;
        if (seen < out.detail[row * BITS + b]) {
          out.detail[row * BITS + b] = seen;
          out.eye[row * BITS + b] = cell;
        }
      }
    }
    return changed;
  };
}
