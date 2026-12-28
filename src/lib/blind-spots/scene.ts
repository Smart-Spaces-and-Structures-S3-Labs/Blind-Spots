/** What Blind Spots draws in the shared 3D view: tiles in their answer's colour, outlines, a ruler and markers. */
import type * as Three from '../spatial/three.ts';
import { createView, type SpatialView } from '../spatial/view.ts';
import type { Ready } from './analyse.ts';
import { caster } from './bvh.ts';
import {
  DISTANCE,
  NEVER,
  OUT,
  REACH,
  WAITING,
  bandOf,
  type BlindSpot,
  type Judged,
} from './results.ts';

type Vec3 = [number, number, number];
/** Marks triangles that are not tiles. */
const CONTEXT = 0xffffffff;

export interface SceneView {
  /** Returns whether the ground is shown: it is left out where it would cover the bridge. */
  show(ready: Ready, title: string): boolean;
  paint(judged: Judged): void;
  /** Shows one kind of answer only, or everything. */
  only(kind: number | null): void;
  /** Shows one blind spot only, inside the outlines of the bridge. */
  isolate(spot: BlindSpot | null): void;
  ground(on: boolean): void;
  mark(spots: readonly BlindSpot[], chosen: number): void;
  sight(line: { from: Vec3; to: Vec3; feet: number | null } | null): void;
  tileAt(x: number, y: number): number | null;
  preset(name: 'side' | 'back' | 'below' | 'above'): void;
  focus(spot: BlindSpot): void;
  readonly view: SpatialView;
}

export async function createScene(host: HTMLElement, label: string): Promise<SceneView> {
  const view = await createView(host, { label });
  const { THREE } = view;
  const probe = document.createElement('i');
  probe.hidden = true;
  host.append(probe);
  const color = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const rgb = (name: string): Vec3 => {
    const m = color(name).match(/[\d.]+/g) ?? ['128', '128', '128'];
    return [Number(m[0]), Number(m[1]), Number(m[2])];
  };

  let ready: Ready | null = null;
  let judged: Judged | null = null;
  let colors = new Uint8Array(0);
  let shownKind: number | null = null;
  let alone: BlindSpot | null = null;
  let withGround = true;
  const fixed = new THREE.Group();
  const spots = new THREE.Group();
  const look = new THREE.Group();
  view.scene.add(fixed, spots, look);
  const ink = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.45 });
  const signal = new THREE.LineBasicMaterial({ depthTest: false });
  const solid = new THREE.MeshBasicMaterial();

  const empty = (g: Three.Group) => {
    for (const o of [...g.children]) {
      const s = o as Three.Sprite & Three.LineSegments;
      if (s.isSprite) {
        s.material.map?.dispose();
        s.material.dispose();
      } else s.geometry?.dispose();
      g.remove(o);
    }
  };

  /** A word or a number that keeps its size on screen. */
  const tag = (text: string, at: Vec3, chosen: boolean | null) => {
    const c = document.createElement('canvas');
    const g = c.getContext('2d')!;
    const round = chosen !== null;
    const font = `600 44px ${getComputedStyle(document.body).fontFamily}`;
    g.font = font;
    const wide = Math.ceil(g.measureText(text).width) + 16;
    // Sizing a canvas clears its state, font included.
    c.height = 72;
    c.width = round ? 72 : wide;
    g.font = font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (round) {
      g.beginPath();
      g.arc(36, 36, 33, 0, Math.PI * 2);
      g.fillStyle = color(chosen ? '--c-fg' : '--c-bg');
      g.fill();
      g.lineWidth = 5;
      g.strokeStyle = color('--c-fg');
      g.stroke();
    }
    g.fillStyle = color(chosen ? '--c-bg' : '--c-fg');
    g.fillText(text, c.width / 2, 38);
    const map = new THREE.CanvasTexture(c);
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map,
        depthTest: false,
        sizeAttenuation: false,
        transparent: true,
      }),
    );
    const size = round ? 0.045 : 0.034;
    s.scale.set((size * c.width) / c.height, size, 1);
    s.position.set(...at);
    s.renderOrder = 5;
    return s;
  };

  /** Outlines, and a ruler along the bridge with its zero at the first end. */
  const drawFixed = () => {
    empty(fixed);
    if (!ready) return;
    const { min, max } = ready.shell;
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.BufferAttribute(ready.edges, 3));
    fixed.add(new THREE.LineSegments(lines, ink));
    const long = ready.to - ready.from;
    const every = long > 60 ? 20 : long > 25 ? 10 : 5;
    const [y, z] = [min[1] - 1.5, max[2] + 0.4];
    const p: number[] = [min[0], y, z, max[0], y, z];
    for (let s = Math.ceil(ready.from / every - 1e-6) * every; s <= ready.to + 0.01; s += every) {
      const x = min[0] + s - ready.from;
      p.push(x, y - 0.4, z, x, y + 0.4, z);
      fixed.add(tag(`${s} m`, [x, y, z + 1.1], null));
    }
    const ruler = new THREE.BufferGeometry();
    ruler.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p), 3));
    fixed.add(new THREE.LineSegments(ruler, ink));
  };

  const fill = () => {
    if (!ready || !judged) return;
    const kinds: Record<number, Vec3> = {
      [REACH]: rgb('--bs-reach'),
      [NEVER]: rgb('--bs-never'),
      [OUT]: rgb('--bs-out'),
      [WAITING]: rgb('--c-surface-2'),
    };
    const bands = [1, 2, 3, 4].map((n) => rgb(`--bs-far-${n}`));
    const { meshTile, count } = ready.tiles;
    const per = new Uint8Array(count * 3);
    for (let i = 0; i < count; i++) {
      const k = judged.kind[i];
      per.set(k === DISTANCE ? bands[bandOf(judged.detail[i])] : kinds[k], i * 3);
    }
    for (let t = 0; t < meshTile.length; t++) {
      const o = meshTile[t] * 3;
      colors[t * 4] = per[o];
      colors[t * 4 + 1] = per[o + 1];
      colors[t * 4 + 2] = per[o + 2];
      colors[t * 4 + 3] = 255;
    }
    const [ground, water] = [rgb('--bs-ground'), rgb('--bs-water')];
    const context = ready.context.length / 9;
    for (let t = meshTile.length; t < colors.length / 4; t++) {
      const wet = t >= meshTile.length + context;
      colors.set(wet ? water : ground, t * 4);
      colors[t * 4 + 3] = wet ? 120 : 255;
    }
    view.setTriangleColors(colors);
  };

  const hide = () => {
    if (!ready || !judged) return;
    const hidden = new Set<number>();
    if (alone) {
      const keep = new Set(alone.tiles);
      for (let i = 0; i < ready.tiles.count; i++) if (!keep.has(i)) hidden.add(i);
    } else if (shownKind !== null)
      for (let i = 0; i < ready.tiles.count; i++) if (judged.kind[i] !== shownKind) hidden.add(i);
    if (alone || shownKind !== null || !withGround) hidden.add(CONTEXT);
    view.setHidden(hidden);
  };

  const repaint = () => {
    ink.color.setStyle(color('--c-fg'));
    signal.color.setStyle(color('--c-fg'));
    solid.color.setStyle(color('--c-fg'));
    drawFixed();
    fill();
    view.redraw();
  };
  addEventListener('s3:themechange', () => setTimeout(repaint));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint);

  /** Whether the surroundings are in front of more than half of the bridge, judged by a sample of its tiles. */
  const covered = () => {
    if (!ready) return false;
    const { tiles, around, shell } = ready;
    const cast = caster(around.bvh);
    const eye = view.camera().position;
    const step = Math.max(1, Math.floor(tiles.count / 400));
    let behind = 0;
    let all = 0;
    for (let i = 0; i < tiles.count; i += step) {
      if (tiles.leftOut[i]) continue;
      const to = eye.map((v, a) => tiles.centre[i * 3 + a] - v);
      const far = Math.hypot(...to);
      const hit = cast(...(eye as Vec3), to[0] / far, to[1] / far, to[2] / far, far - 0.05);
      all++;
      if (hit.tri >= 0 && shell.parts[around.triPart[hit.tri]].role) behind++;
    }
    return behind > all / 2;
  };

  const api: SceneView = {
    view,
    show(next, title) {
      ready = next;
      judged = null;
      alone = null;
      const { mesh, meshTile } = next.tiles;
      const { min, max } = next.shell;
      const water: number[] = [];
      if (next.field.water !== null) {
        const [x0, x1, y0, y1, z] = [
          min[0] - 8,
          max[0] + 8,
          min[1] - 10,
          max[1] + 10,
          next.field.water,
        ];
        water.push(x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z);
      }
      const positions = new Float32Array(mesh.length + next.context.length + water.length);
      positions.set(mesh);
      positions.set(next.context, mesh.length);
      positions.set(water, mesh.length + next.context.length);
      const n = positions.length / 9;
      const triElement = new Uint32Array(n).fill(CONTEXT);
      triElement.set(meshTile);
      colors = new Uint8Array(n * 4).fill(200);
      view.canvas.setAttribute('aria-label', title);
      view.setMesh({ positions, indices: null, triColor: colors.slice(), triElement });
      empty(spots);
      empty(look);
      repaint();
      withGround = true;
      for (const from of ['side', 'above'] as const) {
        api.preset(from);
        if (!covered()) return true;
      }
      api.ground(false);
      api.preset('side');
      return false;
    },
    paint(next) {
      judged = next;
      fill();
      if (alone || shownKind !== null || !withGround) hide();
    },
    only(kind) {
      shownKind = kind;
      hide();
    },
    isolate(spot) {
      alone = spot;
      hide();
    },
    ground(on) {
      withGround = on;
      hide();
    },
    mark(list, chosen) {
      empty(spots);
      list.forEach((s, i) => {
        if (chosen < 0 || i === chosen) spots.add(tag(String(i + 1), s.centre, i === chosen));
      });
      view.redraw();
    },
    sight(line) {
      empty(look);
      if (line) {
        const { from, to, feet } = line;
        const g = new THREE.BufferGeometry();
        g.setAttribute(
          'position',
          new THREE.BufferAttribute(Float32Array.from([...from, ...to]), 3),
        );
        const l = new THREE.LineSegments(g, signal);
        l.renderOrder = 4;
        look.add(l);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), solid);
        head.position.set(from[0], from[1], from[2]);
        look.add(head);
        if (feet !== null) {
          const tall = Math.max(0.2, from[2] - 0.2 - feet);
          const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.12, tall, 12), solid);
          body.rotation.x = Math.PI / 2;
          body.position.set(from[0], from[1], feet + tall / 2);
          look.add(body);
        }
      }
      view.redraw();
    },
    tileAt(x, y) {
      const hit = view.pick(x, y);
      return hit && hit.element !== CONTEXT ? hit.element : null;
    },
    preset(name) {
      if (!ready) return;
      const { min, max } = ready.shell;
      const from = {
        side: [-0.3, -1, -0.07],
        back: [0.3, 1, -0.07],
        below: [-0.35, -0.8, -0.62],
        above: [-0.35, -0.8, 1],
      }[name] as Vec3;
      view.fit({ min, max }, { from, margin: 0.98 });
    },
    focus(s) {
      const grow = 1.2;
      view.fit(
        {
          min: s.min.map((v) => v - grow) as Vec3,
          max: s.max.map((v) => v + grow) as Vec3,
        },
        // From the side, a little below: most blind spots are under the deck.
        { from: [-0.55, -1, -0.3], margin: 1.2 },
      );
    },
  };
  return api;
}
