/**
 * The whole analysis, step by step, without any browser API. The page runs the steps in workers and the tests run them in
 * one go.
 */
import { buildBvh } from './bvh.ts';
import { emptySight, looker, neighbours, setAside, sharer, type Surroundings } from './cast.ts';
import { buildField, type Field } from './field.ts';
import { cropped, shellOf, type Shell } from './frame.ts';
import { cut } from './tiles.ts';
import type { MeshInput, Settings, Sight, Tiles } from './types.ts';

/** Longest stretch that is checked at once. */
export const STRETCH = 100;
/** Surroundings kept beyond the ends of a stretch. */
const MARGIN = 12;

export interface Plan {
  settings: Settings;
  /** Where the stretch starts, from the bridge's first end, in metres. */
  from: number;
  /** About how many tiles to make, and how many cells to split the space into. */
  tiles: number;
  cells: number;
}

/** Everything that stays the same while the lines of sight are followed. Plain data, so it can go to other workers. */
export interface Ready {
  shell: Pick<Shell, 'frame' | 'parts' | 'min' | 'max'>;
  /** Length of the whole bridge, and the stretch that is checked. */
  length: number;
  from: number;
  to: number;
  tiles: Tiles;
  /** Side of a tile, metres. */
  size: number;
  around: Surroundings;
  field: Field;
  gap: Float32Array;
  facing: Int32Array;
  near: Int32Array;
  /** To draw: outlines of the parts (two points each) and the surroundings (nine numbers per triangle). */
  edges: Float32Array;
  context: Float32Array;
}

/** Lines where two faces of a part meet at an angle, and along open rims. */
function outlines({ corners: c, triPart, parts }: Shell): Float32Array {
  const lines: number[] = [];
  let open = new Map<string, { t: number; k: number }>();
  const normal = (t: number) => {
    const i = t * 9;
    const u = [0, 1, 2].map((a) => c[i + 3 + a] - c[i + a]);
    const v = [0, 1, 2].map((a) => c[i + 6 + a] - c[i + a]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    return n.map((x) => x / l);
  };
  const line = (t: number, k: number) => {
    const [i, j] = [t * 9 + k * 3, t * 9 + ((k + 1) % 3) * 3];
    lines.push(c[i], c[i + 1], c[i + 2], c[j], c[j + 1], c[j + 2]);
  };
  const flush = () => {
    for (const e of open.values()) line(e.t, e.k);
    open = new Map();
  };
  const name = (i: number) =>
    `${Math.round(c[i] * 1000)},${Math.round(c[i + 1] * 1000)},${Math.round(c[i + 2] * 1000)}`;
  for (let t = 0; t < triPart.length; t++) {
    if (t && triPart[t] !== triPart[t - 1]) flush();
    if (parts[triPart[t]].role) continue;
    for (let k = 0; k < 3; k++) {
      const [a, b] = [name(t * 9 + k * 3), name(t * 9 + ((k + 1) % 3) * 3)];
      if (a === b) continue;
      const id = a < b ? `${a}|${b}` : `${b}|${a}`;
      const other = open.get(id);
      if (!other) {
        open.set(id, { t, k });
        continue;
      }
      open.delete(id);
      const [m, n] = [normal(other.t), normal(t)];
      if (Math.abs(m[0] * n[0] + m[1] * n[1] + m[2] * n[2]) < 0.9) line(t, k);
    }
  }
  flush();
  return Float32Array.from(lines);
}

/** Beyond this many triangles the outlines would be a tangle, as in a scan. */
const OUTLINE_LIMIT = 250_000;

function surroundings({ corners, triPart, parts }: Shell): Float32Array {
  const keep: number[] = [];
  for (let t = 0; t < triPart.length; t++) if (parts[triPart[t]].role) keep.push(t);
  const out = new Float32Array(keep.length * 9);
  keep.forEach((t, k) => out.set(corners.subarray(t * 9, t * 9 + 9), k * 9));
  return out;
}

export function prepare(
  input: MeshInput,
  plan: Plan,
  step: (name: string) => void = () => {},
): Ready {
  step('Finding the bridge');
  const whole = shellOf(input);
  const length = whole.max[0] - whole.min[0];
  let shell = whole;
  let from = 0;
  let to = length;
  if (length > STRETCH * 1.15) {
    from = Math.min(Math.max(0, plan.from), length - STRETCH);
    to = from + STRETCH;
    shell = cropped(whole, whole.min[0] + from, whole.min[0] + to, MARGIN);
  }
  step('Finding places to stand, reach and hover');
  const field = buildField(shell, plan.settings, plan.cells);
  step('Cutting the surfaces into patches');
  const { size, ...tiles } = cut(shell, plan.tiles);
  if (input.areaScale) for (let i = 0; i < tiles.count; i++) tiles.area[i] *= input.areaScale;
  const around = {
    bvh: buildBvh(shell.corners),
    triPart: shell.triPart,
    closed: shell.closed,
    lift: input.lift ?? 1e-3,
  };
  const { gap, facing } = setAside(tiles, around, field, shell.corners);
  const near = neighbours(tiles, size);
  const { frame, parts, min, max } = shell;
  const outline = !input.lift && shell.triPart.length < OUTLINE_LIMIT;
  const edges = outline ? outlines(shell) : new Float32Array(0);
  return {
    shell: { frame, parts, min, max },
    length,
    from,
    to,
    tiles,
    size,
    around,
    field,
    gap,
    facing,
    near,
    edges,
    context: surroundings(shell),
  };
}

/**
 * What happens to the tiles, in order: rays from every tile, then viewpoints shared between neighbours. The last rays
 * are only for tiles that nothing has seen by then.
 */
export const STAGES = [
  { rays: 96, share: 1 },
  { rays: 160, share: 2 },
  { rays: 768, share: 1, hiddenOnly: true },
] as const;

export const unseen = (sight: Sight, row: number, bits: number): boolean => {
  for (let b = 0; b < bits; b++) if (sight.eye[row * bits + b] >= 0) return false;
  return true;
};

/** All stages on the present thread. */
export function look(ready: Ready, settings: Settings): Sight {
  const { tiles, around, field, near } = ready;
  const sight = emptySight(tiles.count);
  const cast = looker(tiles, around, field, settings);
  const share = sharer(tiles, around, field, settings, near);
  const bits = sight.eye.length / tiles.count;
  STAGES.forEach((stage, pass) => {
    for (let i = 0; i < tiles.count; i++) {
      if (tiles.leftOut[i] || ('hiddenOnly' in stage && !unseen(sight, i, bits))) continue;
      cast(i, i, stage.rays, pass, sight);
    }
    for (let k = 0; k < stage.share; k++) {
      const before = {
        detail: sight.detail.slice(),
        touch: sight.touch.slice(),
        open: sight.open.slice(),
        eye: sight.eye.slice(),
      };
      for (let i = 0; i < tiles.count; i++) if (!tiles.leftOut[i]) share(i, before, i, sight);
    }
  });
  return sight;
}
