/**
 * Where an eye can be. The space around the bridge is split into cells, and each free cell gets one bit for every way
 * of bringing an eye there: on foot, on a ladder, in a boat, in a lift's basket and so on.
 *
 * Cells that touch any surface count as solid, so nobody looks through a plate or leans through a wall.
 */
import type { Shell } from './frame.ts';
import { AIR, bitOf, type Settings, type Way } from './types.ts';

export interface Field {
  /** Side of a cell, metres. */
  h: number;
  size: [number, number, number];
  /** Corner of the first cell. */
  min: [number, number, number];
  /** One value per cell, z fastest, then y, then x. */
  eyes: Uint16Array;
  /** Level of the ground or river bed per column; -Infinity where there is none. */
  ground: Float32Array;
  /** Water surface, or null. */
  water: number | null;
  /** How many places each way starts from: floor cells, lift positions, cells for a drone. 0 means it can't be used. */
  found: Record<Way, number>;
}

/** Room around the bridge that is looked at: beyond its ends, beside it and above it. */
const ENDS = 8;
const SIDES = 10;
const ABOVE = 3;
const STEP = 0.35;
/** Least headroom to be anywhere at all, and heights of the eye above the feet. */
const STAND = 1.2;
const KNEELING = 0.4;
const STANDING = 1.7;

/** Growing list of numbers. */
class List<T extends Float32Array | Int32Array | Uint8Array> {
  data: T;
  length = 0;
  constructor(first: T) {
    this.data = first;
  }
  push(v: number) {
    if (this.length === this.data.length) {
      const next = new (this.data.constructor as new (n: number) => T)(this.data.length * 2);
      next.set(this.data as never);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
}

export function buildField(shell: Shell, set: Settings, budget = 10e6): Field {
  const { corners, triPart, parts, closed, min: lo, max: hi } = shell;
  const count = triPart.length;
  const isGround = parts.map((p) => p.role === 'ground');
  const hasTerrain = triPart.some((p) => isGround[p]);
  const zero = shell.frame.shift[2];

  // ---- What lies under the bridge -----------------------------------------------------------------------------------
  const x0 = lo[0] - ENDS;
  const x1 = hi[0] + ENDS;
  const y0 = lo[1] - SIDES;
  const y1 = hi[1] + SIDES;
  const level = set.baseLevel === null ? groundLevel(shell) : set.baseLevel - zero;
  let water: number | null = null;
  if (hasTerrain) water = set.waterLevel === null ? null : set.waterLevel - zero;
  else if (set.base === 'water') water = level;

  let bottom = level;
  if (hasTerrain) {
    bottom = lo[2];
    const h = 1;
    const rough = centres(
      corners,
      triPart,
      x0,
      y0,
      h,
      Math.ceil((x1 - x0) / h),
      Math.ceil((y1 - y0) / h),
      (p) => isGround[p],
    );
    for (let i = 0; i < rough.z.length; i++) if (rough.z.data[i] < bottom) bottom = rough.z.data[i];
    bottom = Math.max(bottom, lo[2] - 60);
    if (water !== null) bottom = Math.max(bottom, water - 1);
  }
  const top = hi[2] + ABOVE;
  let h = Math.max(0.2, Math.cbrt(((x1 - x0) * (y1 - y0) * (top - bottom + 0.8)) / budget));
  h = Math.ceil(h * 100) / 100;
  const z0 = bottom - 2 * h;
  const nx = Math.ceil((x1 - x0) / h);
  const ny = Math.ceil((y1 - y0) / h);
  const nz = Math.ceil((top - z0) / h);
  const columns = nx * ny;
  const cells = columns * nz;
  const dy = nz;
  const dx = ny * nz;
  const kOf = (z: number) => Math.floor((z - z0) / h);

  // ---- Solid cells --------------------------------------------------------------------------------------------------
  const solid = new Uint8Array(cells);
  surfaces(corners, count, x0, y0, z0, h, nx, ny, nz, solid);

  // Where vertical lines through the middle of each column cross the surfaces.
  const cross = centres(corners, triPart, x0, y0, h, nx, ny, () => true);
  const first = new Int32Array(columns + 1);
  for (let i = 0; i < cross.z.length; i++) first[cross.column.data[i] + 1]++;
  for (let c = 0; c < columns; c++) first[c + 1] += first[c];
  const sorted = new Int32Array(cross.z.length);
  {
    const next = first.slice();
    for (let i = 0; i < cross.z.length; i++) sorted[next[cross.column.data[i]]++] = i;
  }
  const cz = cross.z.data;
  const cn = cross.slope.data;
  const cp = cross.part.data;

  const ground = new Float32Array(columns).fill(-Infinity);
  const fill = (c: number, from: number, to: number) => {
    const a = Math.max(0, kOf(from));
    const b = Math.min(nz - 1, kOf(to));
    if (b >= a) solid.fill(1, c * nz + a, c * nz + b + 1);
  };
  for (let c = 0; c < columns; c++) {
    const from = first[c];
    const to = first[c + 1];
    if (to - from > 1) {
      const slice = sorted.subarray(from, to);
      // Inside of solids: between a face that looks down and the next one that looks up, part by part.
      slice.sort((a, b) => cp[a] - cp[b] || cz[a] - cz[b]);
      let part = -1;
      let depth = 0;
      let start = 0;
      for (const i of slice) {
        if (cp[i] !== part) {
          part = cp[i];
          depth = 0;
        }
        if (!closed[part]) continue;
        if (cn[i] < 0) {
          if (depth++ === 0) start = cz[i];
        } else if (depth > 0 && --depth === 0) fill(c, start, cz[i]);
      }
      slice.sort((a, b) => cz[a] - cz[b]);
    }
    if (hasTerrain) {
      for (let s = from; s < to; s++) {
        const i = sorted[s];
        if (isGround[cp[i]] && (cn[i] > 0 || !closed[cp[i]])) {
          ground[c] = cz[i];
          break;
        }
      }
    } else ground[c] = set.base === 'water' ? level - 2 : level;
    if (ground[c] > -Infinity) fill(c, z0, ground[c]);
    if (water !== null && (ground[c] === -Infinity || ground[c] < water)) fill(c, z0, water);
  }

  // ---- Floors: places wide enough to stand on, with room above --------------------------------------------------------
  const fz = new List(new Float32Array(1 << 14));
  const fn = new List(new Float32Array(1 << 14));
  const fh = new List(new Float32Array(1 << 14));
  const fc = new List(new Int32Array(1 << 14));
  /** 1 for ground and other surroundings, 0 for the structure itself. */
  const fg = new List(new Uint8Array(1 << 14));
  const floorOf = new Int32Array(columns + 1);
  const least = Math.max(1, Math.ceil((STAND - 1.5 * h) / h));
  for (let c = 0; c < columns; c++) {
    floorOf[c] = fz.length;
    const add = (z: number, slope: number, around: number, from: number) => {
      let room = Infinity;
      for (let s = from; s < first[c + 1]; s++) {
        const above = cz[sorted[s]] - z;
        if (above > 0.05) {
          room = above;
          break;
        }
      }
      if (room < STAND) return;
      const k = kOf(z) + 1;
      let free = 0;
      // The cell above the floor may hold the rise of a slope or a kerb.
      const start = solid[c * nz + Math.min(nz - 1, k)] ? k + 1 : k;
      while (free < least && start + free < nz && !solid[c * nz + start + free]) free++;
      if (free < least) return;
      fz.push(z);
      fn.push(slope);
      fh.push(room);
      fc.push(c);
      fg.push(around);
    };
    if (!hasTerrain && set.base === 'ground') add(ground[c], 1, 1, first[c]);
    for (let s = first[c]; s < first[c + 1]; s++) {
      const i = sorted[s];
      const around = parts[cp[i]].role ? 1 : 0;
      const slope = closed[cp[i]] ? cn[i] : Math.abs(cn[i]);
      if (slope < (around ? 0.766 : 0.9)) continue;
      if (water !== null && cz[i] < water) continue;
      if (cz[i] < ground[c] - 0.01) continue;
      add(cz[i], slope, around, s + 1);
    }
  }
  floorOf[columns] = fz.length;
  const floors = fz.length;
  const Z = fz.data;
  const beside = (f: number, di: number, dj: number) => {
    const c = fc.data[f];
    const j = (c % ny) + dj;
    const i = ((c / ny) | 0) + di;
    if (j < 0 || j >= ny || i < 0 || i >= nx) return -1;
    const o = i * ny + j;
    let best = -1;
    let gap = STEP;
    for (let g = floorOf[o]; g < floorOf[o + 1]; g++) {
      const d = Math.abs(Z[g] - Z[f]);
      if (d <= gap) {
        gap = d;
        best = g;
      }
    }
    return best;
  };
  const AROUND = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];
  /** Neighbours in the eight directions, or -1. */
  const link = new Int32Array(floors * 8);
  for (let f = 0; f < floors; f++)
    for (let a = 0; a < 8; a++) link[f * 8 + a] = beside(f, AROUND[a][0], AROUND[a][1]);
  const core = new Uint8Array(floors);
  for (let f = 0; f < floors; f++) {
    let all = 1;
    for (let a = 0; a < 8 && all; a++) if (link[f * 8 + a] < 0) all = 0;
    core[f] = all;
  }
  // Connected areas, ground and structure apart. The rim of an area belongs to it as well.
  const area = new Int32Array(floors).fill(-1);
  const sizes: number[] = [];
  const queue = new Int32Array(floors);
  for (let f = 0; f < floors; f++) {
    if (!core[f] || area[f] >= 0) continue;
    const id = sizes.length;
    let tail = 0;
    queue[tail++] = f;
    area[f] = id;
    for (let head = 0; head < tail; head++) {
      const g = queue[head];
      for (let a = 0; a < 4; a++) {
        const o = link[g * 8 + a];
        if (o >= 0 && core[o] && area[o] < 0 && fg.data[o] === fg.data[f]) {
          area[o] = id;
          queue[tail++] = o;
        }
      }
    }
    sizes.push(tail);
  }
  for (let f = 0; f < floors; f++) {
    if (core[f]) continue;
    for (let a = 0; a < 8 && area[f] < 0; a++) {
      const o = link[f * 8 + a];
      if (o >= 0 && core[o] && fg.data[o] === fg.data[f]) area[f] = area[o];
    }
    if (area[f] >= 0) sizes[area[f]]++;
  }

  // ---- Room to move, and what is connected to the open air ------------------------------------------------------------
  const reachCells = Math.min(15, Math.ceil(Math.max(0.6, set.droneClear) / h) + 1);
  const room = clearance(solid, nx, ny, nz, reachCells);
  const eyes = new Uint16Array(cells);
  const need = (metres: number) =>
    Math.min(reachCells * reachCells, Math.ceil((metres / h) ** 2 - 1e-6));
  const marks = new Uint8Array(cells);
  const outside = (clear: number, bit: number, keep?: (c: number, k: number) => boolean) => {
    marks.fill(0);
    flood(room, clear, marks, nx, ny, nz);
    let n = 0;
    for (let c = 0; c < columns; c++) {
      for (let k = 0, o = c * nz; k < nz; k++, o++) {
        if (marks[o] && (!keep || keep(c, k))) {
          eyes[o] |= bit;
          n++;
        }
      }
    }
    return n;
  };
  outside(1, AIR);

  const found = {
    deck: 0,
    ground: 0,
    ladder: 0,
    boat: 0,
    boom: 0,
    under: 0,
    rope: 0,
    drone: 0,
    tops: 0,
    inside: 0,
  } satisfies Record<Way, number>;

  // Ropes hang from the structure, so they need some of it above or beside them.
  const tops = new Float32Array(columns).fill(-Infinity);
  for (let c = 0; c < columns; c++) {
    for (let s = first[c + 1] - 1; s >= first[c]; s--) {
      if (parts[cp[sorted[s]]].role) continue;
      tops[c] = cz[sorted[s]];
      break;
    }
  }
  const hang = widest(tops, nx, ny, Math.round(1.5 / h));
  found.rope = outside(
    need(set.ropeWidth / 2),
    bitOf('rope'),
    (c, k) => z0 + (k + 0.5) * h < hang[c] + 1 && z0 + (k + 0.5) * h > ground[c] + 0.5,
  );
  /** Cells where a person with some room is connected to the outside. */
  const roomy = marks.slice();
  found.drone = outside(need(set.droneClear), bitOf('drone'));

  // ---- What each floor is ---------------------------------------------------------------------------------------------
  const DECK = 1;
  const GROUND = 2;
  const TOPS = 3;
  const INSIDE = 4;
  const kind = new Uint8Array(sizes.length);
  {
    const sky = new Float64Array(sizes.length);
    const height = new Float64Array(sizes.length);
    const out = new Float64Array(sizes.length);
    const onGround = new Uint8Array(sizes.length);
    for (let f = 0; f < floors; f++) {
      const a = area[f];
      if (a < 0) continue;
      if (fh.data[f] === Infinity) sky[a]++;
      height[a] += Z[f];
      const c = fc.data[f] * nz;
      const k = Math.min(nz - 1, kOf(Z[f] + 0.9));
      if (roomy[c + k]) out[a]++;
      onGround[a] = fg.data[f];
    }
    const cell = h * h;
    let deck = -1;
    for (let a = 0; a < sizes.length; a++)
      if (!onGround[a] && sky[a] > sizes[a] / 2 && (deck < 0 || sizes[a] > sizes[deck])) deck = a;
    for (let a = 0; a < sizes.length; a++) {
      if (onGround[a]) kind[a] = sizes[a] * cell >= 2 ? GROUND : 0;
      else if (
        sky[a] > sizes[a] / 2 &&
        sizes[a] >= sizes[deck] * 0.1 &&
        Math.abs(height[a] / sizes[a] - height[deck] / sizes[deck]) < 2.5
      )
        kind[a] = DECK;
      else if (sizes[a] * cell >= 0.8) kind[a] = out[a] > 0 ? TOPS : INSIDE;
    }
  }
  const kindOf = (f: number) => (area[f] < 0 ? 0 : kind[area[f]]);

  // ---- Eyes -------------------------------------------------------------------------------------------------------------
  const near = new Uint8Array(cells);
  const buckets = Array.from({ length: 16 }, () => new List(new Int32Array(1 << 10)));
  /** Lets every cell in `from` lean `metres` through free cells, sideways and down, and gives all of them the bit. */
  const lean = (from: List<Int32Array>, metres: number, bit: number) => {
    const limit = Math.min(15, Math.round((metres / h) * 3));
    near.fill(0);
    for (const b of buckets) b.length = 0;
    for (let i = 0; i < from.length; i++) {
      const o = from.data[i];
      if (near[o]) continue;
      near[o] = 1;
      eyes[o] |= bit;
      buckets[0].push(o);
    }
    for (let d = 0; d < limit; d++) {
      const b = buckets[d];
      for (let q = 0; q < b.length; q++) {
        const o = b.data[q];
        if (near[o] !== d + 1) continue;
        const k = o % nz;
        const c = (o - k) / nz;
        const j = c % ny;
        const i = (c - j) / ny;
        for (let a = -1; a <= 1; a++) {
          if (i + a < 0 || i + a >= nx) continue;
          for (let e = -1; e <= 1; e++) {
            if (j + e < 0 || j + e >= ny) continue;
            for (let g = k > 0 ? -1 : 0; g <= 0; g++) {
              const steps = Math.abs(a) + Math.abs(e) - g;
              if (!steps) continue;
              const to = d + 2 + steps;
              if (to > limit) continue;
              const p = o + a * dx + e * dy + g;
              if (solid[p] || (near[p] && near[p] <= to + 1)) continue;
              near[p] = to + 1;
              eyes[p] |= bit;
              buckets[to].push(p);
            }
          }
        }
      }
    }
  };
  const from = new List(new Int32Array(1 << 14));
  /** Leaning only matters near something solid: further out, the next place to stand is just as good. */
  const tight = need(1.2);
  /** Cells between two heights above a floor, up to the first solid one. `lowest` is where leaning starts. */
  const column = (c: number, z: number, low: number, high: number, bit: number, lowest: number) => {
    const a = Math.max(0, Math.ceil((z + low - z0) / h - 0.5));
    const b = Math.min(nz - 1, Math.floor((z + high - z0) / h - 0.5));
    const s = Math.ceil((z + lowest - z0) / h - 0.5);
    for (let k = a, o = c * nz + a; k <= b; k++, o++) {
      if (solid[o]) return;
      eyes[o] |= bit;
      if (k >= s && room[o] < tight) from.push(o);
    }
  };
  for (const [way, k] of [
    ['deck', DECK],
    ['ground', GROUND],
    ['tops', TOPS],
    ['inside', INSIDE],
  ] as const) {
    from.length = 0;
    for (let f = 0; f < floors; f++) {
      if (kindOf(f) !== k) continue;
      found[way]++;
      column(fc.data[f], Z[f], KNEELING, Math.min(STANDING, fh.data[f] - 0.1), bitOf(way), 1.2);
    }
    lean(from, 0.6, bitOf(way));
  }

  from.length = 0;
  for (let f = 0; f < floors; f++) {
    const k = kindOf(f);
    if ((k !== GROUND && k !== DECK) || fn.data[f] < 0.966) continue;
    found.ladder++;
    column(
      fc.data[f],
      Z[f],
      KNEELING,
      Math.min(set.ladder + 1.65, fh.data[f] - 0.1),
      bitOf('ladder'),
      1.2,
    );
  }
  lean(from, 0.4, bitOf('ladder'));

  if (water !== null) {
    from.length = 0;
    const clear = need(0.6);
    const k = kOf(water + 1);
    for (let c = 0; c < columns; c++) {
      if (ground[c] > water - 0.3 || k >= nz || room[c * nz + k] < clear) continue;
      if (hasTerrain && ground[c] === -Infinity) continue;
      let free = true;
      for (let q = kOf(water) + 1; q <= k && free; q++) free = !solid[c * nz + q];
      if (!free) continue;
      found.boat++;
      column(c, water, 1, STANDING, bitOf('boat'), 1);
    }
    lean(from, 0.6, bitOf('boat'));
  }

  // ---- Baskets --------------------------------------------------------------------------------------------------------
  // The arms move on a grid of twice the size, with a solid rim so that they stop at its edge.
  const H = 2 * h;
  const mx = Math.ceil(nx / 2) + 2;
  const my = Math.ceil(ny / 2) + 2;
  const mz = Math.ceil(nz / 2) + 2;
  const block = new Uint8Array(mx * my * mz).fill(1);
  for (let i = 0; i < mx - 2; i++)
    for (let j = 0; j < my - 2; j++)
      for (let k = 0; k < mz - 2; k++) {
        let any = 0;
        for (let a = 0; a < 2; a++)
          for (let b = 0; b < 2; b++)
            for (let d = 0; d < 2; d++) {
              const p = 2 * i + a;
              const q = 2 * j + b;
              const r = 2 * k + d;
              if (p < nx && q < ny && r < nz) any |= solid[(p * ny + q) * nz + r];
            }
        block[((i + 1) * my + j + 1) * mz + k + 1] = any;
      }
  const at = (c: number) => ((((c / ny) | 0) >> 1) + 1) * my + ((c % ny) >> 1) + 1;
  const level2 = (z: number) => Math.floor((z - z0) / H) + 1;

  /** Turns reached cells into eyes: the basket must fit, and a person in it stands 1.1 to 1.7 m above its floor. */
  const baskets = (reached: Uint8Array, bit: number) => {
    from.length = 0;
    const clear = need(0.5);
    const [feet, hips, head] = [0.5, 0.9, 1.4].map((m) => Math.round(m / h));
    let n = 0;
    for (let o = 0; o < reached.length; o++) {
      if (!reached[o]) continue;
      const k = o % mz;
      const c = (o - k) / mz;
      const j = c % my;
      const i = (c - j) / my;
      let any = 0;
      for (let a = 0; a < 8; a++) {
        const p = 2 * (i - 1) + (a & 1);
        const q = 2 * (j - 1) + ((a >> 1) & 1);
        if (p >= nx || q >= ny) continue;
        const col = (p * ny + q) * nz;
        const floor = 2 * (k - 1) + (a >> 2);
        if (floor + head >= nz || room[col + floor + hips] < clear) continue;
        if (room[col + floor + feet] < clear || room[col + floor + head] < clear) continue;
        any = 1;
        column(p * ny + q, z0 + (floor + 0.5) * h, 1.1, STANDING, bit, 1.1);
      }
      n += any;
    }
    lean(from, 0.7, bit);
    return n;
  };
  /** How far each floor is from the edge of the area it lies in, in cells. `ok` says which floors count. */
  const inward = (ok: (f: number) => boolean) => {
    const d = new Uint16Array(floors);
    const good = new Uint8Array(floors);
    for (let f = 0; f < floors; f++) good[f] = ok(f) ? 1 : 0;
    let tail = 0;
    for (let f = 0; f < floors; f++) {
      if (!good[f]) continue;
      for (let a = 0; a < 8; a++) {
        const o = link[f * 8 + a];
        if (o >= 0 && good[o]) continue;
        // The edge of the picture is not the edge of the floor.
        const c = fc.data[f];
        const j = (c % ny) + AROUND[a][1];
        const i = ((c / ny) | 0) + AROUND[a][0];
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        d[f] = 1;
        queue[tail++] = f;
        break;
      }
    }
    for (let head = 0; head < tail; head++) {
      const f = queue[head];
      for (let a = 0; a < 8; a++) {
        const o = link[f * 8 + a];
        if (o < 0 || !good[o] || d[o]) continue;
        d[o] = d[f] + 1;
        queue[tail++] = o;
      }
    }
    for (let f = 0; f < floors; f++) if (good[f] && !d[f]) d[f] = 65535;
    return d;
  };
  const pace = (metres: number) => Math.max(1, Math.round(metres / h));

  {
    const reached = new Uint8Array(block.length);
    const { riser, reach, height } = set.boom;
    const fan = rays3(reach / H, my * mz, mz, 75);
    const edge = inward((f) => {
      const k = kindOf(f);
      return (k === GROUND || k === DECK) && fn.data[f] >= 0.996 && fh.data[f] >= 2.4;
    });
    const wide = pace(1.2);
    // Lift positions are tried every 1.8 m, and up to 3 m apart where there is a lot of open ground.
    let open = 0;
    for (let f = 0; f < floors; f++) if (edge[f] >= wide) open++;
    const grid = pace(Math.min(3, Math.max(1.8, h * Math.sqrt(open / 1200))));
    const risers = [2, (2 + riser) / 2, riser].filter(
      (r, i, all) => r <= riser && all.indexOf(r) === i,
    );
    for (let f = 0; f < floors; f++) {
      if (edge[f] < wide) continue;
      const c = fc.data[f];
      if (((c / ny) | 0) % grid || (c % ny) % grid) continue;
      found.boom++;
      const col = at(c) * mz;
      let k = level2(Z[f] + H);
      const lowest = level2(Z[f] + 0.2);
      const highest = level2(Z[f] + Math.min(height, riser + reach) + 0.2);
      for (const r of risers) {
        const to = level2(Z[f] + r);
        while (k <= to && k < mz && !block[col + k]) k++;
        if (k <= to) break;
        fire(fan, block, reached, col + to, lowest - to, highest - to);
      }
    }
    found.boom = found.boom ? baskets(reached, bitOf('boom')) : 0;
  }

  {
    const reached = new Uint8Array(block.length);
    const arm = new Uint8Array(block.length);
    const { reach, down, over } = set.under;
    const flat = rays2(reach / H, my * mz, mz);
    const swing = rays2((1.75 + over) / H, my * mz, mz);
    const edge = inward((f) => kindOf(f) === DECK && fn.data[f] >= 0.98 && fh.data[f] >= 3.5);
    const wide = pace(1.2);
    const mast = new Map<number, number>();
    for (let f = 0; f < floors; f++) {
      if (edge[f] !== wide) continue;
      const base = at(fc.data[f]) * mz + level2(Z[f] + 2);
      for (let r = 0; r < swing.count; r++) {
        for (let s = swing.from[r]; s < swing.from[r + 1]; s++) {
          const o = base + swing.step[s];
          if (block[o]) break;
          const col = (o / mz) | 0;
          if (mast.has(col)) continue;
          // The mast goes down here if nothing is in its way until it is well below the deck.
          let free = 0;
          while (!block[o - free]) free++;
          if (free * H < 3.5) continue;
          mast.set(col, Z[f]);
          break;
        }
      }
    }
    const up = Math.round(3 / H);
    const below = Math.round(1 / H);
    for (const [col, deck] of mast) {
      const lowest = Math.max(1, level2(deck - down));
      for (let k = level2(deck + 2); k >= lowest && !block[col * mz + k]; k--) {
        if (k > level2(deck - 0.4)) continue;
        arm[col * mz + k] = 1;
        for (let r = 0; r < flat.count; r++) {
          for (let s = flat.from[r]; s < flat.from[r + 1]; s++) {
            const o = col * mz + k + flat.step[s];
            if (block[o]) break;
            arm[o] = 1;
          }
        }
      }
    }
    if (mast.size) {
      let highest = 0;
      for (const deck of mast.values()) highest = Math.max(highest, level2(deck - 0.5));
      for (let o = 0; o < arm.length; o++) {
        if (!arm[o]) continue;
        const k = o % mz;
        reached[o] = 1;
        for (let s = 1; s <= up && k + s <= highest && !block[o + s]; s++) reached[o + s] = 1;
        for (let s = 1; s <= below && !block[o - s]; s++) reached[o - s] = 1;
      }
      found.under = baskets(reached, bitOf('under'));
    }
  }

  return { h, size: [nx, ny, nz], min: [x0, y0, z0], eyes, ground, water, found };
}

/** Without any ground in the model, it is taken at the foot of the lowest part that isn't a foundation. */
function groundLevel({ corners, triPart, parts }: Shell): number {
  const buried = parts.map(
    (p) => p.role || /pile|footing|foundation|fundament|pfahl|caisson/i.test(`${p.cls} ${p.name}`),
  );
  let low = Infinity;
  let lowest = Infinity;
  for (let t = 0; t < triPart.length; t++) {
    for (let k = 2; k < 9; k += 3) {
      const z = corners[t * 9 + k];
      if (z < lowest) lowest = z;
      if (!buried[triPart[t]] && z < low) low = z;
    }
  }
  return low === Infinity ? lowest : low;
}

/** Vertical lines through the middle of every column: where they cross which part, and how steep it is there. */
function centres(
  corners: Float32Array,
  triPart: Uint32Array,
  x0: number,
  y0: number,
  h: number,
  nx: number,
  ny: number,
  use: (part: number) => boolean,
) {
  const column = new List(new Int32Array(1 << 14));
  const z = new List(new Float32Array(1 << 14));
  const slope = new List(new Float32Array(1 << 14));
  const part = new List(new Int32Array(1 << 14));
  // A hair off centre, so that lines don't run along the edges of faces that sit on the grid.
  const sx = x0 + 0.50071 * h;
  const sy = y0 + 0.50113 * h;
  for (let t = 0; t < triPart.length; t++) {
    if (!use(triPart[t])) continue;
    const i = t * 9;
    const ax = corners[i];
    const ay = corners[i + 1];
    const az = corners[i + 2];
    const ux = corners[i + 3] - ax;
    const uy = corners[i + 4] - ay;
    const uz = corners[i + 5] - az;
    const vx = corners[i + 6] - ax;
    const vy = corners[i + 7] - ay;
    const vz = corners[i + 8] - az;
    const nz = ux * vy - uy * vx;
    if (Math.abs(nz) < 1e-9) continue;
    const nX = uy * vz - uz * vy;
    const nY = uz * vx - ux * vz;
    const s = nz / Math.hypot(nX, nY, nz);
    if (Math.abs(s) < 1e-3) continue;
    const i0 = Math.max(0, Math.ceil((ax + Math.min(0, ux, vx) - sx) / h));
    const i1 = Math.min(nx - 1, Math.floor((ax + Math.max(0, ux, vx) - sx) / h));
    const j0 = Math.max(0, Math.ceil((ay + Math.min(0, uy, vy) - sy) / h));
    const j1 = Math.min(ny - 1, Math.floor((ay + Math.max(0, uy, vy) - sy) / h));
    for (let p = i0; p <= i1; p++) {
      const x = sx + p * h - ax;
      for (let q = j0; q <= j1; q++) {
        const y = sy + q * h - ay;
        const a = (x * vy - y * vx) / nz;
        const b = (ux * y - uy * x) / nz;
        if (a < 0 || b < 0 || a + b > 1) continue;
        column.push(p * ny + q);
        z.push(az + a * uz + b * vz);
        slope.push(s);
        part.push(triPart[t]);
      }
    }
  }
  return { column, z, slope, part };
}

/** Marks every cell that a triangle passes through, column by column. */
function surfaces(
  corners: Float32Array,
  count: number,
  x0: number,
  y0: number,
  z0: number,
  h: number,
  nx: number,
  ny: number,
  nz: number,
  solid: Uint8Array,
) {
  let a = new Float64Array(30);
  let b = new Float64Array(30);
  let strip = new Float64Array(30);
  /** Cuts `n` corners of `from` at a line across x (axis 0) or y (axis 1), and keeps one side in `to`. */
  const cut = (
    from: Float64Array,
    n: number,
    to: Float64Array,
    axis: number,
    line: number,
    sign: number,
  ) => {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const p = i * 3;
      const q = i + 1 === n ? 0 : p + 3;
      const u = (from[p + axis] - line) * sign;
      const v = (from[q + axis] - line) * sign;
      if (u >= 0) {
        to[m * 3] = from[p];
        to[m * 3 + 1] = from[p + 1];
        to[m * 3 + 2] = from[p + 2];
        m++;
      }
      if (u >= 0 !== v >= 0) {
        const f = u / (u - v);
        to[m * 3] = from[p] + (from[q] - from[p]) * f;
        to[m * 3 + 1] = from[p + 1] + (from[q + 1] - from[p + 1]) * f;
        to[m * 3 + 2] = from[p + 2] + (from[q + 2] - from[p + 2]) * f;
        m++;
      }
    }
    return m;
  };
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const lowX = Math.min(corners[o], corners[o + 3], corners[o + 6]) - x0;
    const highX = Math.max(corners[o], corners[o + 3], corners[o + 6]) - x0;
    const i0 = Math.max(0, Math.floor(lowX / h));
    const i1 = Math.min(nx - 1, Math.floor(highX / h));
    for (let i = i0; i <= i1; i++) {
      for (let k = 0; k < 9; k += 3) {
        a[k] = corners[o + k] - x0;
        a[k + 1] = corners[o + k + 1] - y0;
        a[k + 2] = corners[o + k + 2] - z0;
      }
      let n = 3;
      if (i > i0) {
        n = cut(a, n, b, 0, i * h, 1);
        [a, b] = [b, a];
      }
      if (i < i1) {
        n = cut(a, n, b, 0, (i + 1) * h, -1);
        [a, b] = [b, a];
      }
      if (!n) continue;
      let lowY = Infinity;
      let highY = -Infinity;
      for (let k = 0; k < n; k++) {
        const y = a[k * 3 + 1];
        if (y < lowY) lowY = y;
        if (y > highY) highY = y;
      }
      const j0 = Math.max(0, Math.floor(lowY / h));
      const j1 = Math.min(ny - 1, Math.floor(highY / h));
      strip.set(a.subarray(0, n * 3));
      for (let j = j0; j <= j1; j++) {
        a.set(strip.subarray(0, n * 3));
        let m = n;
        if (j > j0) {
          m = cut(a, m, b, 1, j * h, 1);
          [a, b] = [b, a];
        }
        if (j < j1) {
          m = cut(a, m, b, 1, (j + 1) * h, -1);
          [a, b] = [b, a];
        }
        if (!m) continue;
        let low = Infinity;
        let high = -Infinity;
        for (let k = 0; k < m; k++) {
          const z = a[k * 3 + 2];
          if (z < low) low = z;
          if (z > high) high = z;
        }
        const k0 = Math.max(0, Math.floor(low / h));
        const k1 = Math.min(nz - 1, Math.floor(high / h));
        if (k1 >= k0) {
          const c = (i * ny + j) * nz;
          for (let k = k0; k <= k1; k++) solid[c + k] = 1;
        }
      }
    }
  }
  strip = a;
}

/** Squared distance, in cells, from each cell to the nearest solid one, up to `far` cells. */
function clearance(solid: Uint8Array, nx: number, ny: number, nz: number, far: number): Uint8Array {
  const n = solid.length;
  const cap = far * far;
  const out = new Uint8Array(n);
  // Along z: plain distance.
  for (let c = 0; c < n; c += nz) {
    let d = far;
    for (let o = c; o < c + nz; o++) {
      d = solid[o] ? 0 : d < far ? d + 1 : far;
      out[o] = d;
    }
    d = far;
    for (let o = c + nz - 1; o >= c; o--) {
      d = solid[o] ? 0 : d < far ? d + 1 : far;
      if (d < out[o]) out[o] = d;
    }
  }
  for (let o = 0; o < n; o++) out[o] = Math.min(cap, out[o] * out[o]);
  const line = new Uint8Array(Math.max(nx, ny));
  const sweep = (stride: number, length: number, start: number) => {
    let flat = true;
    for (let i = 0, o = start; i < length; i++, o += stride) {
      line[i] = out[o];
      if (line[i] !== line[0]) flat = false;
    }
    if (flat) return;
    for (let i = 0, o = start; i < length; i++, o += stride) {
      let best = line[i];
      for (let d = 1; d < far && d * d < best; d++) {
        const dd = d * d;
        if (i >= d && line[i - d] + dd < best) best = line[i - d] + dd;
        if (i + d < length && line[i + d] + dd < best) best = line[i + d] + dd;
      }
      out[o] = best;
    }
  };
  for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) sweep(nz, ny, i * ny * nz + k);
  for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) sweep(ny * nz, nx, j * nz + k);
  return out;
}

/** Marks all cells with at least `clear` room that are connected to the top of the grid. */
function flood(
  room: Uint8Array,
  clear: number,
  marks: Uint8Array,
  nx: number,
  ny: number,
  nz: number,
) {
  const stack = new List(new Int32Array(1 << 14));
  for (let c = 0; c < nx * ny; c++) if (room[c * nz + nz - 1] >= clear) stack.push(c * nz + nz - 1);
  while (stack.length) {
    const o = stack.data[--stack.length];
    if (marks[o]) continue;
    const c = (o / nz) | 0;
    const base = c * nz;
    let a = o;
    let b = o;
    while (a > base && room[a - 1] >= clear) a--;
    while (b < base + nz - 1 && room[b + 1] >= clear) b++;
    marks.fill(1, a, b + 1);
    const j = c % ny;
    const i = (c / ny) | 0;
    for (const d of [
      i > 0 ? -ny * nz : 0,
      i < nx - 1 ? ny * nz : 0,
      j > 0 ? -nz : 0,
      j < ny - 1 ? nz : 0,
    ]) {
      if (!d) continue;
      let inside = false;
      for (let p = a + d; p <= b + d; p++) {
        const free = room[p] >= clear && !marks[p];
        if (free && !inside) stack.push(p);
        inside = free;
      }
    }
  }
}

/** The highest value within `r` columns, in a square. */
function widest(v: Float32Array, nx: number, ny: number, r: number): Float32Array {
  const pass = new Float32Array(v.length);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      let m = -Infinity;
      for (let q = Math.max(0, j - r); q <= Math.min(ny - 1, j + r); q++)
        m = Math.max(m, v[i * ny + q]);
      pass[i * ny + j] = m;
    }
  const out = new Float32Array(v.length);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      let m = -Infinity;
      for (let p = Math.max(0, i - r); p <= Math.min(nx - 1, i + r); p++)
        m = Math.max(m, pass[p * ny + j]);
      out[i * ny + j] = m;
    }
  return out;
}

/** Straight lines from a cell, as steps in the array: line r is step[from[r]] up to step[from[r + 1]]. */
interface Fan {
  count: number;
  from: Int32Array;
  step: Int32Array;
  /** Height of each step, in cells above the start. */
  rise: Int16Array;
}

function fanOf(directions: [number, number, number][], reach: number, dx: number, dy: number): Fan {
  const from = [0];
  const step: number[] = [];
  const rise: number[] = [];
  for (const [x, y, z] of directions) {
    const n = Math.ceil(reach / Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) - 1e-9);
    let last = 0;
    for (let s = 1; s <= n * 2; s++) {
      const t = s / 2;
      if (t > reach) break;
      const k = Math.round(z * t);
      const o = Math.round(x * t) * dx + Math.round(y * t) * dy + k;
      if (o === last) continue;
      step.push(o);
      rise.push(k);
      last = o;
    }
    from.push(step.length);
  }
  return {
    count: directions.length,
    from: Int32Array.from(from),
    step: Int32Array.from(step),
    rise: Int16Array.from(rise),
  };
}

function rays3(reach: number, dx: number, dy: number, steepest: number): Fan {
  const n = Math.ceil(4 * Math.PI * reach * reach);
  const up = Math.sin((steepest * Math.PI) / 180);
  const directions: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * i + 1) / n;
    if (Math.abs(z) > up) continue;
    const r = Math.sqrt(1 - z * z);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    directions.push([r * Math.cos(a), r * Math.sin(a), z]);
  }
  return fanOf(directions, reach, dx, dy);
}

function rays2(reach: number, dx: number, dy: number): Fan {
  const n = Math.ceil(2 * Math.PI * reach);
  const directions = Array.from({ length: n }, (_, i): [number, number, number] => {
    const a = (i / n) * 2 * Math.PI;
    return [Math.cos(a), Math.sin(a), 0];
  });
  return fanOf(directions, reach, dx, dy);
}

/** Follows every line of a fan until it meets something solid, and marks the cells between two heights. */
function fire(
  fan: Fan,
  block: Uint8Array,
  reached: Uint8Array,
  start: number,
  lowest: number,
  highest: number,
) {
  const { count, from, step, rise } = fan;
  for (let r = 0; r < count; r++) {
    for (let s = from[r]; s < from[r + 1]; s++) {
      const o = start + step[s];
      if (block[o]) break;
      if (rise[s] >= lowest && rise[s] <= highest) reached[o] = 1;
    }
  }
}
