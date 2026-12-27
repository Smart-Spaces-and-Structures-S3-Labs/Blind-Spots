/**
 * Turns the sight lines into answers for one choice of access. Everything here only recombines stored values, so
 * switching a way of access on or off takes milliseconds.
 */
import { BITS, WAYS, type PartInfo, type Sight, type Tiles, type Way } from './types.ts';

/** What a tile is, for the access that is switched on. */
export const REACH = 0;
export const DISTANCE = 1;
export const NEVER = 2;
export const OUT = 3;
/** Not looked at yet. */
export const WAITING = 4;

/** Upper ends of the bands for the smallest visible detail, in mm. The last band is open. */
export const BANDS = [1, 3, 10] as const;

export interface Judged {
  /** One of the classes above, per tile. */
  kind: Uint8Array;
  /** Smallest visible detail in mm, per tile. */
  detail: Float32Array;
}

export interface Share {
  area: number;
  reach: number;
  distance: number;
  never: number;
  /** Area per detail band, for what is seen from a distance. */
  bands: number[];
}

export interface PartRow extends Share {
  part: number;
  /** Largest of the smallest details, over what is seen from a distance: the worst view of this part. */
  coarsest: number;
}

export interface BlindSpot {
  tiles: Uint32Array;
  area: number;
  /** Parts with the most hidden area first. */
  parts: { part: number; area: number }[];
  centre: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
  reason: Reason;
  /** The simplest way, not switched on, that would show most of it, and how much of its area it shows and reaches. */
  helps: { way: Way; sees: number; reaches: number } | null;
}

export type Reason =
  /** No line of sight leads outside. */
  | { kind: 'closed' }
  /** Something is right in front of it. */
  | { kind: 'narrow'; gap: number; part: number }
  /** Open, but nobody with the chosen access gets in front of it. */
  | { kind: 'access' }
  /** Open, but no way of access has a line of sight to it. */
  | { kind: 'hidden' };

export const maskOf = (ways: Iterable<Way>): number => {
  let m = 0;
  for (const w of ways) m |= 1 << WAYS.indexOf(w);
  return m;
};

export function judge(tiles: Tiles, sight: Sight, mask: number, done?: Uint8Array): Judged {
  const kind = new Uint8Array(tiles.count);
  const detail = new Float32Array(tiles.count).fill(Infinity);
  const bits: number[] = [];
  for (let b = 0; b < BITS; b++) if (mask & (1 << b)) bits.push(b);
  for (let i = 0; i < tiles.count; i++) {
    if (tiles.leftOut[i]) {
      kind[i] = OUT;
      continue;
    }
    let best = Infinity;
    for (const b of bits) {
      const d = sight.detail[i * BITS + b];
      if (d < best) best = d;
    }
    detail[i] = best;
    if (sight.touch[i] & mask) kind[i] = REACH;
    else if (best < Infinity) kind[i] = DISTANCE;
    else kind[i] = done && !done[i] ? WAITING : NEVER;
  }
  return { kind, detail };
}

const share = (): Share => ({ area: 0, reach: 0, distance: 0, never: 0, bands: [0, 0, 0, 0] });

export const bandOf = (detail: number): number => {
  let b = 0;
  while (b < BANDS.length && detail > BANDS[b]) b++;
  return b;
};

const count = (s: Share, kind: number, detail: number, area: number) => {
  if (kind === OUT || kind === WAITING) return;
  s.area += area;
  if (kind === REACH) s.reach += area;
  else if (kind === NEVER) s.never += area;
  else {
    s.distance += area;
    s.bands[bandOf(detail)] += area;
  }
};

export function total(tiles: Tiles, { kind, detail }: Judged): Share {
  const s = share();
  for (let i = 0; i < tiles.count; i++) count(s, kind[i], detail[i], tiles.area[i]);
  return s;
}

/** Area that isn't judged, by reason: covered, buried, under water. */
export function leftOut(tiles: Tiles): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < tiles.count; i++)
    if (tiles.leftOut[i]) sum[tiles.leftOut[i] - 1] += tiles.area[i];
  return sum;
}

export function byPart(tiles: Tiles, { kind, detail }: Judged): PartRow[] {
  const rows = new Map<number, PartRow>();
  for (let i = 0; i < tiles.count; i++) {
    if (kind[i] === OUT) continue;
    let r = rows.get(tiles.part[i]);
    if (!r) rows.set(tiles.part[i], (r = { ...share(), part: tiles.part[i], coarsest: 0 }));
    count(r, kind[i], detail[i], tiles.area[i]);
    if (kind[i] === DISTANCE && detail[i] > r.coarsest) r.coarsest = detail[i];
  }
  return [...rows.values()].sort(
    (a, b) => b.never - a.never || b.distance - a.distance || a.part - b.part,
  );
}

/** What one more way of access would add: area that comes within reach, and area that is seen for the first time. */
export function gains(tiles: Tiles, sight: Sight, mask: number): { reach: number; seen: number }[] {
  const out = WAYS.map(() => ({ reach: 0, seen: 0 }));
  for (let i = 0; i < tiles.count; i++) {
    if (tiles.leftOut[i]) continue;
    const touched = sight.touch[i] & mask;
    let seen = false;
    for (let b = 0; b < BITS && !seen; b++)
      seen = Boolean(mask & (1 << b)) && sight.detail[i * BITS + b] < Infinity;
    if (touched && seen) continue;
    for (let b = 0; b < BITS; b++) {
      if (mask & (1 << b)) continue;
      if (!touched && sight.touch[i] & (1 << b)) out[b].reach += tiles.area[i];
      if (!seen && sight.detail[i * BITS + b] < Infinity) out[b].seen += tiles.area[i];
    }
  }
  return out;
}

/** Tiles this close to each other belong to the same blind spot, or a little further when the tiles are large. */
const JOIN = 0.6;
/** A blind spot runs no further than this along the bridge, so that it stays one place to go to. */
const LONGEST = 6;

/**
 * Groups the hidden tiles into places. The bridge is first cut into stretches where little is hidden, then each stretch
 * into connected groups.
 */
export function blindSpots(
  tiles: Tiles,
  sight: Sight,
  judged: Judged,
  mask: number,
  gap: Float32Array,
  facing: Int32Array,
  size: number,
  smallest = 0.02,
): BlindSpot[] {
  const join = Math.max(JOIN, size * 1.6);
  const hidden: number[] = [];
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < tiles.count; i++) {
    if (judged.kind[i] !== NEVER) continue;
    hidden.push(i);
    lo = Math.min(lo, tiles.centre[i * 3]);
    hi = Math.max(hi, tiles.centre[i * 3]);
  }
  if (!hidden.length) return [];

  const BIN = 0.25;
  const bins = Math.floor((hi - lo) / BIN) + 1;
  const load = new Float64Array(bins);
  const binOf = (i: number) => Math.min(bins - 1, Math.floor((tiles.centre[i * 3] - lo) / BIN));
  for (const i of hidden) load[binOf(i)] += tiles.area[i];
  const stretch = new Int32Array(bins);
  const split = (from: number, to: number) => {
    if ((to - from) * BIN <= LONGEST) return;
    // Cut where the least is hidden, not too near to an end.
    const edge = Math.min(Math.round(1.5 / BIN), Math.floor((to - from) / 3));
    let best = Infinity;
    let at = from + edge;
    for (let b = from + edge; b < to - edge; b++) {
      const v =
        load[b - 1] + 2 * load[b] + (load[b + 1] ?? 0) + 1e-6 * Math.abs(b - (from + to) / 2);
      if (v < best) {
        best = v;
        at = b;
      }
    }
    for (let b = at; b < to; b++) stretch[b] += 1e6 / 2 ** Math.min(18, depth);
    depth++;
    split(from, at);
    split(at, to);
    depth--;
  };
  let depth = 0;
  split(0, bins);
  let id = 0;
  const zone = new Int32Array(bins);
  for (let b = 1; b < bins; b++) zone[b] = stretch[b] === stretch[b - 1] ? id : ++id;

  // Join tiles through a grid of cells: same stretch, and centres no further apart than `join`.
  const key = (z: number, i: number, j: number, k: number) => `${z}|${i}|${j}|${k}`;
  const grid = new Map<string, number[]>();
  const cellOf = (i: number, a: number) => Math.floor(tiles.centre[i * 3 + a] / join);
  for (const i of hidden) {
    const q = key(zone[binOf(i)], cellOf(i, 0), cellOf(i, 1), cellOf(i, 2));
    const list = grid.get(q);
    if (list) list.push(i);
    else grid.set(q, [i]);
  }
  const taken = new Uint8Array(tiles.count);
  const spots: BlindSpot[] = [];
  for (const start of hidden) {
    if (taken[start]) continue;
    taken[start] = 1;
    const group = [start];
    for (let q = 0; q < group.length; q++) {
      const i = group[q];
      const z = zone[binOf(i)];
      const [a, b, c] = [cellOf(i, 0), cellOf(i, 1), cellOf(i, 2)];
      for (let da = -1; da <= 1; da++)
        for (let db = -1; db <= 1; db++)
          for (let dc = -1; dc <= 1; dc++) {
            const list = grid.get(key(z, a + da, b + db, c + dc));
            if (!list) continue;
            for (let k = list.length - 1; k >= 0; k--) {
              const o = list[k];
              const d = Math.hypot(
                tiles.centre[o * 3] - tiles.centre[i * 3],
                tiles.centre[o * 3 + 1] - tiles.centre[i * 3 + 1],
                tiles.centre[o * 3 + 2] - tiles.centre[i * 3 + 2],
              );
              if (d > join) continue;
              if (!taken[o]) {
                taken[o] = 1;
                group.push(o);
              }
              list[k] = list[list.length - 1];
              list.pop();
            }
          }
    }
    const spot = describe(group, tiles, sight, mask, gap, facing);
    if (spot.area >= smallest) spots.push(spot);
  }
  return spots.sort((a, b) => b.area - a.area);
}

/** From least to most effort. Pier tops and insides come before the machines, as they need only a way in. */
export const EFFORT: readonly Way[] = [
  'ground',
  'deck',
  'ladder',
  'tops',
  'boat',
  'boom',
  'under',
  'inside',
  'rope',
  'drone',
];

function describe(
  group: number[],
  tiles: Tiles,
  sight: Sight,
  mask: number,
  gap: Float32Array,
  facing: Int32Array,
): BlindSpot {
  let area = 0;
  let closed = 0;
  let narrow = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const centre: [number, number, number] = [0, 0, 0];
  const parts = new Map<number, number>();
  const front = new Map<number, number>();
  const sees = new Float64Array(BITS);
  const reaches = new Float64Array(BITS);
  const gaps: [number, number][] = [];
  for (const i of group) {
    const a = tiles.area[i];
    area += a;
    if (!sight.open[i]) closed += a;
    if (gap[i] < 0.5 && facing[i] >= 0) {
      narrow += a;
      gaps.push([gap[i], a]);
      front.set(facing[i], (front.get(facing[i]) ?? 0) + a);
    }
    parts.set(tiles.part[i], (parts.get(tiles.part[i]) ?? 0) + a);
    for (let k = 0; k < 3; k++) {
      const v = tiles.centre[i * 3 + k];
      centre[k] += v * a;
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
    for (let b = 0; b < BITS; b++) {
      if (sight.detail[i * BITS + b] < Infinity) sees[b] += a;
      if (sight.touch[i] & (1 << b)) reaches[b] += a;
    }
  }
  for (let k = 0; k < 3; k++) centre[k] /= area;

  let helps: BlindSpot['helps'] = null;
  for (const way of EFFORT) {
    const b = WAYS.indexOf(way);
    if (mask & (1 << b)) continue;
    const share = sees[b] / area;
    if (share < 0.5) continue;
    helps = { way, sees: share, reaches: reaches[b] / area };
    break;
  }
  let reason: Reason;
  if (closed > area / 2) reason = { kind: 'closed' };
  else if (narrow > area / 2) {
    gaps.sort((p, q) => p[0] - q[0]);
    let sum = 0;
    let median = 0;
    for (const [g, a] of gaps) {
      sum += a;
      median = g;
      if (sum >= narrow / 2) break;
    }
    const part = [...front].sort((p, q) => q[1] - p[1])[0][0];
    reason = { kind: 'narrow', gap: median, part };
  } else reason = { kind: helps ? 'access' : 'hidden' };
  return {
    tiles: Uint32Array.from(group),
    area,
    parts: [...parts].map(([part, a]) => ({ part, area: a })).sort((p, q) => q.area - p.area),
    centre,
    min,
    max,
    reason,
    helps,
  };
}

/** A part's name for a list: its own name, or its class when it has none. */
export const nameOf = (p: PartInfo | undefined): string =>
  p?.name ||
  (p?.cls ? p.cls.replace(/^Ifc/, '').replace(/([a-z])([A-Z])/g, '$1 $2') : '') ||
  'Unnamed part';
