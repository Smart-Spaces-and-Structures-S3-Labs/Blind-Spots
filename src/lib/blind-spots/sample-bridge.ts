/**
 * The built-in example: a three-span steel girder road bridge, 74 m long, with one pier on the bank and one in the
 * river. It is drawn from typical dimensions and is not a real bridge.
 */
import type { MeshInput, PartInfo } from './types.ts';

type P2 = [number, number];
type P3 = [number, number, number];

/** Water surface of the example, in its own heights. */
export const SAMPLE_WATER = 0;

/** A stable 22-character IFC GlobalId from a number. */
function guidOf(n: number): string {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  let h = Math.imul(n + 1, 2654435761) >>> 0;
  let out = '1';
  for (let i = 0; i < 21; i++) {
    h = (Math.imul(h ^ (h >>> 15), 2246822519) + i * 40503) >>> 0;
    out += digits[(h >>> 11) & 63];
  }
  return out;
}

class Builder {
  positions: number[] = [];
  indices: number[] = [];
  triPart: number[] = [];
  parts: PartInfo[] = [];

  part(cls: string, name: string, role?: PartInfo['role']) {
    this.parts.push({ guid: guidOf(this.parts.length), cls, name, ...(role && { role }) });
  }
  face(points: P3[], triangles: number[][]) {
    const at = this.positions.length / 3;
    for (const p of points) this.positions.push(...p);
    for (const t of triangles) {
      this.indices.push(at + t[0], at + t[1], at + t[2]);
      this.triPart.push(this.parts.length - 1);
    }
  }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    this.extrude(
      [
        [y0, z0],
        [y1, z0],
        [y1, z1],
        [y0, z1],
      ],
      [
        [0, 1, 2],
        [0, 2, 3],
      ],
      (p, end) => [end ? x1 : x0, p[0], p[1]],
    );
  }
  /** Sweeps a section, given anticlockwise with its triangles, from one end to the other. */
  extrude(section: P2[], caps: number[][], place: (p: P2, end: 0 | 1) => P3) {
    const n = section.length;
    const a = section.map((p) => place(p, 0));
    const b = section.map((p) => place(p, 1));
    this.face(
      a,
      caps.map(([i, j, k]) => [i, k, j]),
    );
    this.face(b, caps);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      this.face(
        [a[i], a[j], b[j], b[i]],
        [
          [0, 1, 2],
          [0, 2, 3],
        ],
      );
    }
  }
  /** A round bar between two points. */
  bar(from: P3, to: P3, radius: number, sides: number, steps = 1) {
    const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const l = Math.hypot(d[0], d[1], d[2]);
    const w = d.map((v) => v / l);
    const up: P3 = Math.abs(w[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const u = [
      w[2] * up[1] - w[1] * up[2],
      w[0] * up[2] - w[2] * up[0],
      w[1] * up[0] - w[0] * up[1],
    ];
    const ul = Math.hypot(u[0], u[1], u[2]);
    for (let a = 0; a < 3; a++) u[a] /= ul;
    const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
    const ring: P2[] = [];
    for (let i = 0; i < sides; i++) {
      const t = (i / sides) * 2 * Math.PI;
      ring.push([Math.cos(t) * radius, Math.sin(t) * radius]);
    }
    const at = (p: P2, f: number): P3 => [
      from[0] + d[0] * f + u[0] * p[0] + v[0] * p[1],
      from[1] + d[1] * f + u[1] * p[0] + v[1] * p[1],
      from[2] + d[2] * f + u[2] * p[0] + v[2] * p[1],
    ];
    const caps: number[][] = [];
    for (let i = 1; i + 1 < sides; i++) caps.push([0, i, i + 1]);
    this.face(
      ring.map((p) => at(p, 0)),
      caps.map(([i, j, k]) => [i, k, j]),
    );
    this.face(
      ring.map((p) => at(p, 1)),
      caps,
    );
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        this.face(
          [
            at(ring[i], s / steps),
            at(ring[j], s / steps),
            at(ring[j], (s + 1) / steps),
            at(ring[i], (s + 1) / steps),
          ],
          [
            [0, 1, 2],
            [0, 2, 3],
          ],
        );
      }
    }
  }
  /** A steel angle between two points in the plane x = const, legs along x and across the bar. */
  angle(x: number, a: P2, b: P2, leg: number, thick: number) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const w = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    const side = [-w[1], w[0]];
    const section: P2[] = [
      [0, 0],
      [leg, 0],
      [leg, thick],
      [thick, thick],
      [thick, leg],
      [0, leg],
    ];
    this.extrude(
      section,
      [
        [0, 1, 2],
        [0, 2, 3],
        [0, 3, 4],
        [0, 4, 5],
      ],
      (p, end) => {
        const q = end ? b : a;
        const s = p[1] - leg / 2;
        return [x + p[0], q[0] + side[0] * s, q[1] + side[1] * s];
      },
    );
  }
}

const spread = (from: number, to: number, step: number) => {
  const n = Math.max(1, Math.round((to - from) / step));
  return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
};

export function sampleBridge(): MeshInput {
  const b = new Builder();

  // Levels, from the water up.
  const deckTop = 8;
  const slab = 0.24;
  const top = deckTop - slab;
  const depth = 1.3;
  const low = top - depth;
  const seat = low - 0.3;
  const bench = 4.9;
  const plain = 1.2;
  const bed = -1.5;
  // Along the bridge.
  const end = 37;
  const pier = 15;
  const front = 36.35;
  const girders = [-4.6, -2.3, 0, 2.3, 4.6];

  // Ground: a bank with a flat plain on the left, the river, a bank on the right.
  const profile = (x: number): number => {
    const line = (pts: P2[]) => {
      for (let i = 1; i < pts.length; i++) {
        if (x <= pts[i][0]) {
          const [x0, z0] = pts[i - 1];
          const [x1, z1] = pts[i];
          return z0 + ((z1 - z0) * (x - x0)) / (x1 - x0);
        }
      }
      return pts[pts.length - 1][1];
    };
    return line([
      [-60, 8],
      [-42.55, 8],
      [-front, bench],
      [-35.35, bench],
      [-27.95, plain],
      [-9, plain],
      [-3.6, bed],
      [22.55, bed],
      [35.35, bench],
      [front, bench],
      [42.55, 8],
      [60, 8],
    ]);
  };
  const height = (x: number, y: number) => {
    const out = Math.abs(x);
    if (Math.abs(y) < 5.9) return out > 37.6 ? deckTop - (out < 42 ? 0.3 : 0) : profile(x);
    const floor = x < 0 ? plain : Math.min(profile(x), plain);
    return Math.max(
      Math.min(profile(x), floor),
      Math.min(profile(x), deckTop - Math.max(0, Math.abs(y) - 7) / 2),
    );
  };
  const xs = [
    ...spread(-58, -42.55, 4),
    ...spread(-42.5, -37.7, 1.5),
    -37.5,
    ...spread(-front, -35.35, 1),
    ...spread(-34, -27.95, 1.6),
    ...spread(-25, -9, 4),
    ...spread(-7.6, -3.6, 1.4),
    ...spread(0, 22.55, 5),
    ...spread(24, 35.35, 1.6),
    front,
    37.5,
    ...spread(37.7, 42.5, 1.5),
    ...spread(42.55, 58, 4),
  ];
  const ys = [...spread(-26, -7, 2.4), -5.95, -5.8, 0, 5.8, 5.95, ...spread(7, 26, 2.4)];
  b.part('IfcGeographicElement', 'Ground and river bed', 'ground');
  b.face(
    xs.flatMap((x) => ys.map((y): P3 => [x, y, height(x, y)])),
    xs.slice(1).flatMap((_, i) =>
      ys.slice(1).flatMap((__, j) => {
        const a = i * ys.length + j;
        const c = a + ys.length;
        return [
          [a, c, c + 1],
          [a, c + 1, a + 1],
        ];
      }),
    ),
  );

  // Deck.
  b.part('IfcSlab', 'Deck slab');
  b.box(-37.42, 37.42, -5.6, 5.6, top, deckTop);
  for (const [name, y] of [
    ['Parapet, upstream', -5.6],
    ['Parapet, downstream', 5.3],
  ] as const) {
    b.part('IfcWall', name);
    b.box(-37.42, 37.42, y, y + 0.3, deckTop, deckTop + 1.1);
  }

  // Girders.
  const half = 0.2;
  const web = 0.007;
  const flange = 0.025;
  const section: P2[] = [
    [-half, low],
    [half, low],
    [half, low + flange],
    [web, low + flange],
    [web, top - flange],
    [half, top - flange],
    [half, top],
    [-half, top],
    [-half, top - flange],
    [-web, top - flange],
    [-web, low + flange],
    [-half, low + flange],
  ];
  const caps = [
    [0, 1, 2],
    [0, 2, 3],
    [0, 3, 10],
    [0, 10, 11],
    [10, 3, 4],
    [10, 4, 9],
    [9, 4, 5],
    [9, 5, 6],
    [9, 6, 7],
    [9, 7, 8],
  ];
  girders.forEach((y, i) => {
    b.part('IfcBeam', `Girder ${i + 1}`);
    b.extrude(section, caps, (p, e) => [e ? 37.3 : -37.3, y + p[0], p[1]]);
  });

  // Splices, bracing and stiffeners.
  const joints = [-7.5, 7.5];
  const bays = girders.slice(1).map((y, i): P2 => [girders[i], y]);
  const lines = [
    ...spread(-end, -pier, 5.5),
    ...spread(-pier, pier, 5).slice(1),
    ...spread(pier, end, 5.5).slice(1),
  ];
  const bearing = (x: number) =>
    Math.abs(Math.abs(x) - end) < 0.01 || Math.abs(Math.abs(x) - pier) < 0.01;
  const stiff = (x: number, y: number, side: number, wide: number, thick: number) => {
    const a = y + side * web;
    const c = y + side * (web + wide);
    b.box(x - thick / 2, x + thick / 2, Math.min(a, c), Math.max(a, c), low + flange, top - flange);
  };
  joints.forEach((x, s) => {
    girders.forEach((y, i) => {
      b.part('IfcPlate', `Splice ${s + 1}, girder ${i + 1}`);
      for (const side of [-1, 1]) {
        const a = y + side * web;
        const c = y + side * (web + 0.012);
        b.box(x - 0.25, x + 0.25, Math.min(a, c), Math.max(a, c), low + 0.13, top - 0.13);
      }
      b.box(x - 0.4, x + 0.4, y - half, y + half, low - 0.02, low);
    });
  });
  lines.forEach((x, n) => {
    girders.forEach((y, i) => {
      b.part('IfcPlate', `Stiffeners at frame ${n + 1}, girder ${i + 1}`);
      if (i > 0) stiff(x, y, -1, 0.17, bearing(x) ? 0.02 : 0.012);
      if (i < girders.length - 1) stiff(x, y, 1, 0.17, bearing(x) ? 0.02 : 0.012);
    });
    bays.forEach(([y0, y1], i) => {
      const a = y0 + 0.13;
      const c = y1 - 0.13;
      const from = x + (bearing(x) ? 0.01 : 0.006);
      if (bearing(x)) {
        b.part('IfcBeam', `Diaphragm ${n + 1}-${i + 1}`);
        b.box(from, from + 0.012, a, c, low + 0.25, top - 0.15);
        b.box(from + 0.012, from + 0.1, a, c, top - 0.162, top - 0.15);
        b.box(from + 0.012, from + 0.1, a, c, low + 0.25, low + 0.262);
        return;
      }
      b.part('IfcMember', `Cross-frame ${n + 1}, bay ${i + 1}`);
      b.angle(from, [a, low + 0.15], [c, low + 0.15], 0.1, 0.01);
      b.angle(from, [a, low + 0.2], [c, top - 0.2], 0.1, 0.01);
      b.angle(from + 0.11, [c, low + 0.2], [a, top - 0.2], 0.1, 0.01);
      b.angle(from, [a, top - 0.15], [c, top - 0.15], 0.1, 0.01);
    });
  });

  // A water main between girders 3 and 4.
  b.part('IfcPipeSegment', 'Water main');
  b.bar([-37.4, 1.15, low + 0.62], [37.4, 1.15, low + 0.62], 0.2, 20, 14);
  b.part('IfcDiscreteAccessory', 'Pipe hangers');
  for (const x of spread(-34, 34, 4)) {
    for (const y of [0.9, 1.4]) b.box(x - 0.01, x + 0.01, y - 0.01, y + 0.01, low + 0.4, top);
    b.box(x - 0.03, x + 0.03, 0.88, 1.42, low + 0.37, low + 0.4);
  }

  // Supports.
  for (const [name, x, s] of [
    ['Left abutment', -end, -1],
    ['Right abutment', end, 1],
  ] as const) {
    b.part('IfcWall', name);
    const wall: P2[] = [
      [front, 3.2],
      [37.8, 3.2],
      [37.8, deckTop],
      [37.45, deckTop],
      [37.45, seat],
      [front, seat],
    ];
    b.extrude(
      wall,
      [
        [0, 1, 4],
        [0, 4, 5],
        [1, 2, 3],
        [1, 3, 4],
      ],
      // Seen from the other end the section runs the other way round.
      (p, e) => [s * p[0], (e ? -6 : 6) * s, p[1]],
    );
    b.part('IfcFooting', `${name} footing`);
    b.box(Math.min(s * 35.6, s * 39.2), Math.max(s * 35.6, s * 39.2), -6.2, 6.2, 2.4, 3.2);
    for (const [side, y] of [
      ['upstream', -6],
      ['downstream', 5.6],
    ] as const) {
      b.part('IfcWall', `${name} wing wall ${side}`);
      b.box(
        Math.min(s * 37.8, s * 42.5),
        Math.max(s * 37.8, s * 42.5),
        y,
        y + 0.4,
        3.2,
        deckTop + 1.1,
      );
    }
    b.part('IfcSlab', `${name} approach slab`);
    b.box(
      Math.min(s * 37.8, s * 42),
      Math.max(s * 37.8, s * 42),
      -5.6,
      5.6,
      deckTop - 0.3,
      deckTop,
    );
    girders.forEach((y, i) => bearingAt(`${name.toLowerCase()}, girder ${i + 1}`, x, y));
  }
  for (const [name, x, foot] of [
    ['Pier 1', -pier, 0.2],
    ['Pier 2', pier, -2.7],
  ] as const) {
    b.part('IfcBeam', `${name} cap`);
    const cap: P2[] = [
      [-5.3, seat - 0.7],
      [-3.9, seat - 1.2],
      [3.9, seat - 1.2],
      [5.3, seat - 0.7],
      [5.3, seat],
      [-5.3, seat],
    ];
    b.extrude(
      cap,
      [
        [0, 1, 5],
        [1, 2, 5],
        [2, 4, 5],
        [2, 3, 4],
      ],
      (p, e) => [x + (e ? 0.7 : -0.7), p[0], p[1]],
    );
    [-3.4, 0, 3.4].forEach((y, i) => {
      b.part('IfcColumn', `${name} column ${i + 1}`);
      b.bar([x, y, foot + 0.8], [x, y, seat - 1.2], 0.5, 28, 5);
    });
    b.part('IfcFooting', `${name} footing`);
    b.box(x - 1.4, x + 1.4, -5, 5, foot, foot + 0.8);
    girders.forEach((y, i) => bearingAt(`${name.toLowerCase()}, girder ${i + 1}`, x, y));
  }

  function bearingAt(where: string, x: number, y: number) {
    b.part('IfcBearing', `Bearing, ${where}`);
    b.box(x - 0.15, x + 0.15, y - 0.18, y + 0.18, low - 0.12, low);
    b.part('IfcBuildingElementPart', `Plinth, ${where}`);
    b.box(x - 0.25, x + 0.25, y - 0.3, y + 0.3, seat, low - 0.12);
  }

  return {
    kind: 'mesh',
    positions: Float32Array.from(b.positions),
    indices: Uint32Array.from(b.indices),
    triPart: Uint32Array.from(b.triPart),
    parts: b.parts,
    origin: [0, 0, 0],
  };
}
