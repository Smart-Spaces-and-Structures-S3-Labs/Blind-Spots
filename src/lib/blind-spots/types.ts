/**
 * Shared types for Blind Spots. Everything here is plain data, so it can be posted to a worker and read by the tests.
 * Lengths are metres. In the analysis frame x runs along the bridge, y across it and z up.
 */

export interface PartInfo {
  /** IFC GlobalId, or a stable id for models without one. */
  guid: string;
  /** IFC class, such as IfcBeam; empty when the file has none. */
  cls: string;
  name: string;
  /**
   * Parts without a role are inspected. 'ground' is terrain and river bed: solid all the way down. 'other' is whatever
   * else stands around, such as trees or a road below: it hides things and can be walked on.
   */
  role?: 'ground' | 'other';
}

/** Triangles with one part per triangle. Positions are relative to `origin`, in the file's own axes, z up. */
export interface MeshInput {
  kind: 'mesh';
  positions: Float32Array;
  indices: Uint32Array;
  /** Index into `parts`, one per triangle. */
  triPart: Uint32Array;
  parts: PartInfo[];
  origin: [number, number, number];
  /** How far off a surface lines of sight start, metres. Scans need more, because their points scatter. */
  lift?: number;
  /** Real area for each square metre of triangles. Less than 1 for scans, whose plates overlap. */
  areaScale?: number;
}

export const ACCESS_IDS = [
  'deck',
  'ground',
  'ladder',
  'boat',
  'boom',
  'under',
  'rope',
  'drone',
] as const;
export type AccessId = (typeof ACCESS_IDS)[number];

/** Ways of getting an eye somewhere: the kit, then two kinds of places that people may or may not be able to enter. */
export const WAYS = [...ACCESS_IDS, 'tops', 'inside'] as const;
export type Way = (typeof WAYS)[number];

/** One bit per way. */
export const bitOf = (id: Way): number => 1 << WAYS.indexOf(id);
/** Marks free space that is connected to the open air. */
export const AIR = 1 << 15;
/** A drone looks and never touches. */
export const TOUCH_MASK = 0x3ff & ~bitOf('drone');

export type Under = 'ground' | 'water' | 'traffic';

export interface Settings {
  /** Eye to surface for a close look (ISO 17637: 600 mm). */
  arm: number;
  /** Smallest angle between the line of sight and the surface for a close look, in degrees (ISO 17637: 30). */
  closeAngle: number;
  /** The same for a look from a distance. Our own choice: below this a surface is not counted as seen. */
  farAngle: number;
  /** Smallest detail seen per metre of distance, in mm (1 arcminute is 0.29). */
  detail: number;
  /** The same for the drone's camera. */
  droneDetail: number;
  /** Highest rung a person stands on. */
  ladder: number;
  boom: { riser: number; reach: number; height: number };
  under: { reach: number; down: number; over: number };
  /** Clear space a drone keeps on every side. */
  droneClear: number;
  /** Width a person on ropes needs. */
  ropeWidth: number;
  /** What lies under the bridge when the model has no ground of its own. */
  base: Under;
  /** Level of that ground or water in the file's own heights; null lets the tool choose. */
  baseLevel: number | null;
  /** Water level for a model with its own ground; null means no water. */
  waterLevel: number | null;
}

export const defaultSettings: Settings = {
  arm: 0.6,
  closeAngle: 30,
  farAngle: 10,
  detail: 0.29,
  droneDetail: 0.29,
  ladder: 3,
  boom: { riser: 7.4, reach: 11.15, height: 18.1 },
  under: { reach: 9.4, down: 12.2, over: 2.7 },
  droneClear: 1.5,
  ropeWidth: 0.7,
  base: 'ground',
  baseLevel: null,
  waterLevel: null,
};

/** Why a patch is not counted, or 0 when it is. */
export const LEFT_OUT = { no: 0, covered: 1, buried: 2, water: 3 } as const;

/** The model cut into tiles. One tile is one judgement. */
export interface Tiles {
  count: number;
  /** Centre, unit normal and area of each tile, in the analysis frame. */
  centre: Float32Array;
  normal: Float32Array;
  area: Float32Array;
  part: Uint32Array;
  leftOut: Uint8Array;
  /** Tiles whose outer side is unknown are judged from both sides. */
  twoSided: Uint8Array;
  /** Triangles to draw: positions (9 numbers each) and the tile each one belongs to. */
  mesh: Float32Array;
  meshTile: Uint32Array;
}

/** Values per tile in `Sight.detail`. */
export const BITS = WAYS.length;

/** What the rays found, one row per tile. */
export interface Sight {
  /** Smallest visible detail in mm, `BITS` values per tile; Infinity when that way never sees the tile. */
  detail: Float32Array;
  /** Ways that bring an eye within arm's length, as bits. */
  touch: Uint16Array;
  /** 1 when at least one line of sight reaches the open air. */
  open: Uint8Array;
  /** The cell with the best view, `BITS` values per tile; -1 when there is none. */
  eye: Int32Array;
}
