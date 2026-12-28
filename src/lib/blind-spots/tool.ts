/** The controls around the 3D view: opens files, starts the check and shows what it found. */
import { examples, ways as copy, type Example } from '@/data/blind-spots';
import { bcf, csv, download, type BcfTopic } from '../spatial/files.ts';
import { openSpatial } from '../spatial/open.ts';
import {
  SpatialError,
  type OpenOptions,
  type SpatialModel,
  type Unit,
  type Up,
} from '../spatial/types.ts';
import { ViewError } from '../spatial/view.ts';
import { STRETCH, type Ready } from './analyse.ts';
import { toModel } from './frame.ts';
import { bridgesIn } from './input.ts';
import type { Source } from './prepare.worker.ts';
import {
  DISTANCE,
  NEVER,
  OUT,
  REACH,
  blindSpots,
  byPart,
  gains,
  judge,
  leftOut,
  maskOf,
  nameOf,
  total,
  type BlindSpot,
  type Judged,
  type PartRow,
  type Share,
} from './results.ts';
import { start } from './run.ts';
import { SAMPLE_WATER, sampleBridge } from './sample-bridge.ts';
import { createScene, type SceneView } from './scene.ts';
import {
  BITS,
  WAYS,
  defaultSettings,
  type Settings,
  type Sight,
  type Under,
  type Way,
} from './types.ts';

const BOOM = {
  small: { riser: 7.5, reach: 6.94, height: 13.9 },
  large: { riser: 7.4, reach: 11.15, height: 18.1 },
};
const UNDER = {
  small: { reach: 9.4, down: 12.2, over: 2.7 },
  large: { reach: 18.8, down: 20.6, over: 4 },
};
/** Blind spots with a number in the picture, and rows shown before "Show all". */
const FIRST = 10;
const KINDS = { reach: REACH, distance: DISTANCE, never: NEVER } as const;

const nameWay = (w: Way) => copy.find((c) => c.id === w)!.name;
const percent = (part: number, whole: number) => {
  const p = whole ? (100 * part) / whole : 0;
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
};
const metres = (a: number) => (a < 10 ? a.toFixed(1) : String(Math.round(a)));
const millimetres = (d: number) =>
  d < 1 ? 'under 1 mm' : `about ${d < 10 ? d.toFixed(0) : Math.round(d / 5) * 5} mm`;

export function mount(root: HTMLElement) {
  const $ = <T extends HTMLElement = HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-bs="${name}"]`)!;
  const all = <T extends HTMLElement = HTMLElement>(name: string) => [
    ...root.querySelectorAll<T>(`[data-bs="${name}"]`),
  ];
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.textContent = text;
    return e;
  };

  let scene: SceneView | null = null;
  let stop = () => {};
  let opening: AbortController | null = null;
  let source: Source;
  let title = '';
  let ready: Ready | null = null;
  let sight: Sight;
  let done: Uint8Array;
  let judged: Judged;
  let sum: Share;
  let spots: BlindSpot[] = [];
  let rows: PartRow[] = [];
  let chosen = -1;
  let everything = false;
  let finished = false;
  /** A check is running. */
  let checking = false;
  /** Opening another file has ended the check of the bridge on show, which has to start again if that file fails. */
  let cut = false;
  /** Fewer, larger patches: this device would take too long otherwise. */
  let coarse = false;
  /** What the reader had to guess or leave out in the file on show. */
  let remarks: string[] = [];
  /** The visitor's files on show, to read again in another unit, and how they were read if they don't say it. */
  let mineOnShow: File[] = [];
  let readAs: { unit: Unit; up: Up } | undefined;
  let only: keyof typeof KINDS | null = null;

  const groundOn = $<HTMLInputElement>('ground-on');
  /** The view from below has taken the ground away. */
  let covers = false;
  const boxes = all<HTMLInputElement>('way');
  const chosenWays = () => boxes.filter((b) => b.checked && !b.disabled).map((b) => b.value as Way);
  const field = (name: string) => $<HTMLInputElement | HTMLSelectElement>(name);

  // ---- Settings ---------------------------------------------------------------------------------------------------
  const number = (name: string): number | null => {
    const f = field(name) as HTMLInputElement;
    return f.value.trim() === '' || !Number.isFinite(f.valueAsNumber) ? null : f.valueAsNumber;
  };
  const clamp = (v: number | null, lo: number, hi: number, otherwise: number) =>
    v === null ? otherwise : Math.min(hi, Math.max(lo, v));
  /** Keeps a typed number inside the range of its field, and shows the visitor the one that is used. */
  const tidy = (name: string) => {
    const f = field(name) as HTMLInputElement;
    const v = number(name);
    if (v === null) return;
    const kept = Math.min(Number(f.max || Infinity), Math.max(Number(f.min || -Infinity), v));
    if (kept !== v) f.value = String(kept);
  };
  const settings = (): Settings => ({
    ...defaultSettings,
    arm: clamp(number('arm'), 0.3, 1.2, defaultSettings.arm),
    ladder: clamp(number('ladder'), 1, 10, defaultSettings.ladder),
    boom: BOOM[field('boom').value as keyof typeof BOOM],
    under: UNDER[field('under').value as keyof typeof UNDER],
    droneClear: Number(field('drone').value),
    base: field('base').value as Under,
    baseLevel: number('base-level'),
    waterLevel: number('water-level'),
  });

  // ---- Running ----------------------------------------------------------------------------------------------------
  const status = (text: string, ratio: number | null = null, error = false) => {
    const s = $('status');
    s.textContent = text;
    s.toggleAttribute('data-error', error);
    const bar = $<HTMLProgressElement>('progress');
    bar.hidden = !text || error;
    if (ratio === null) bar.removeAttribute('value');
    else bar.value = ratio;
  };

  const note = (lines: string[]) => {
    $('remarks').replaceChildren(...lines.map((t) => el('span', '', t)));
    $('remarks').hidden = !lines.length;
  };
  /** The unit and the way up, for a file that states neither. */
  const showReading = () => {
    $('read').hidden = !readAs;
    if (!readAs) return;
    field('unit').value = readAs.unit;
    field('up').value = readAs.up;
  };
  /** The button in the picture: stops what is running, or starts a stopped check again. */
  const offer = (what: 'Stop' | 'Check again' | null) => {
    const b = $<HTMLButtonElement>('stop');
    if (!what && document.activeElement === b) field('file').focus();
    b.hidden = !what;
    b.textContent = what ?? '';
  };

  const finish = (yes: boolean) => {
    finished = yes;
    for (const b of all<HTMLButtonElement>('export')) b.disabled = !yes;
  };
  const run = () => {
    stop();
    finish(false);
    ready = null;
    chosen = -1;
    checking = true;
    cut = false;
    root.setAttribute('aria-busy', 'true');
    offer('Stop');
    coarse = matchMedia('(max-width: 48em)').matches || (navigator.hardwareConcurrency || 4) <= 4;
    let last = 0;
    status('Reading the surfaces');
    stop = start(
      source,
      {
        settings: settings(),
        from: Number(field('from').value) || 0,
        tiles: coarse ? 25_000 : 60_000,
        cells: coarse ? 4e6 : 10e6,
      },
      {
        onStep: (text) => status(text),
        onReady(r, s, d, found) {
          ready = r;
          sight = s;
          done = d;
          covers = false;
          if (scene)
            groundOn.checked = scene.show(
              r,
              `3D view of ${title}, coloured by how well each surface can be inspected`,
            );
          describe(found);
          refresh();
        },
        onProgress(ratio) {
          status('Following the lines of sight', ratio);
          const now = performance.now();
          if (now - last < 250) return;
          last = now;
          refresh();
        },
        onDone() {
          finish(true);
          checking = false;
          root.removeAttribute('aria-busy');
          offer(null);
          status('');
          refresh();
          announce();
        },
        onError(text) {
          checking = false;
          root.removeAttribute('aria-busy');
          offer(null);
          status(text, null, true);
        },
      },
    );
  };

  /** What the model turned out to be: its length, its ground, and which ways it has no place for. */
  const describe = (found: { water: number | null; hasGround: boolean }) => {
    if (!ready) return;
    $('title').textContent = title;
    $('length').textContent = `${Math.round(ready.length)} m long`;
    // Levels are heights in the file. Below the bridge there can be a deep valley, above it nothing to stand on.
    const zero = ready.shell.frame.shift[2];
    for (const n of ['base-level', 'water-level']) {
      const f = field(n) as HTMLInputElement;
      f.min = String(Math.floor(ready.shell.min[2] + zero - 100));
      f.max = String(Math.ceil(ready.shell.max[2] + zero));
    }
    const long = ready.length > ready.to - ready.from + 1;
    $('stretch').hidden = !long;
    if (long) {
      const f = field('from') as HTMLInputElement;
      f.max = String(Math.floor(ready.length - STRETCH));
      f.value = String(Math.round(ready.from));
      sayStretch();
    }
    $('scan-note').hidden = source.kind !== 'scan';
    $('no-ground').hidden = found.hasGround;
    $('has-ground').hidden = !found.hasGround;
    if (found.water !== null)
      (field('water-level') as HTMLInputElement).placeholder = found.water.toFixed(1);
    for (const b of boxes) {
      const way = b.value as Way;
      const none = ready.field.found[way] === 0;
      b.disabled = none;
      const row = b.closest<HTMLElement>('[data-bs="row"]')!;
      const c = copy.find((w) => w.id === way)!;
      row.toggleAttribute('data-none', none);
      row.querySelector('[data-bs="note"]')!.textContent = none ? c.none : c.note;
    }
  };
  const sayStretch = () => {
    const from = Number(field('from').value);
    const end = ready ? Math.min(ready.length, from + STRETCH) : from + STRETCH;
    $('stretch-text').textContent =
      `Checking ${from} to ${Math.round(end)} m of ${ready ? Math.round(ready.length) : ''} m`;
  };

  // ---- Showing ----------------------------------------------------------------------------------------------------
  const refresh = () => {
    if (!ready) return;
    const mask = maskOf(chosenWays());
    judged = judge(ready.tiles, sight, mask, finished ? undefined : done);
    sum = total(ready.tiles, judged);
    scene?.paint(judged);
    for (const k of ['reach', 'distance', 'never'] as const) {
      $(`share-${k}`).textContent = sum.area ? percent(sum[k], sum.area) : '–';
      $(`bar-${k}`).style.flexGrow = String(sum[k]);
    }
    sum.bands.forEach((b, i) => ($(`band-${i}`).style.flexGrow = String(b)));
    const more = gains(ready.tiles, sight, mask);
    for (const b of boxes) {
      const g = more[WAYS.indexOf(b.value as Way)];
      const out = b.closest('[data-bs="row"]')!.querySelector('[data-bs="gain"]')!;
      const looks = b.value === 'drone';
      const share = (looks ? g.seen : g.reach) / (sum.area || 1);
      out.textContent =
        !finished || b.checked || b.disabled
          ? ''
          : share < 0.0005
            ? 'adds nothing'
            : `+${(share * 100).toFixed(share < 0.1 ? 1 : 0)}% ${looks ? 'seen' : 'in reach'}`;
    }
    if (!finished) return;
    chosen = -1;
    scene?.isolate(null);
    spots = blindSpots(ready.tiles, sight, judged, mask, ready.gap, ready.facing, ready.size, 0.05);
    rows = byPart(ready.tiles, judged);
    listSpots();
    listParts();
    const [covered, buried, wet] = leftOut(ready.tiles);
    $('left-out').textContent =
      `Shares are of the ${Math.round(sum.area)} m² that can be inspected. Not counted: ${Math.round(covered)} m² against other parts, ${Math.round(buried)} m² in the ground and ${Math.round(wet)} m² under water.${coarse ? ' Checked in larger patches, to suit a small screen or a processor with few cores. On a larger computer the shares can differ by a few points.' : ''}`;
    look(null);
  };
  const announce = () => {
    const names = chosenWays().map(nameWay).join(', ') || 'No access';
    $('live').textContent =
      `${names}: ${percent(sum.reach, sum.area)} within arm’s reach, ${percent(sum.distance, sum.area)} only from a distance, ${percent(sum.never, sum.area)} never seen.`;
  };

  const partName = (i: number) => nameOf(ready!.shell.parts[i]);
  const station = (x: number) => x - ready!.shell.min[0] + ready!.from;
  const where = (s: BlindSpot) => {
    const [a, b] = [station(s.min[0]), station(s.max[0])].map(Math.round);
    return a === b ? `At ${a} m` : `${a} to ${b} m`;
  };
  const called = (s: BlindSpot) => {
    const names = [...new Set(s.parts.map((p) => partName(p.part)))];
    return names.slice(0, 2).join(', ') + (names.length > 2 ? ` and ${names.length - 2} more` : '');
  };
  const why = (s: BlindSpot): string => {
    if (s.reason.kind === 'closed') return 'Closed in: no line of sight leads out.';
    if (s.reason.kind === 'narrow')
      return `Only ${Math.max(1, Math.round(s.reason.gap * 100))} cm in front of it, up to ${partName(s.reason.part)}.`;
    return s.reason.kind === 'access'
      ? 'Open, but out of sight from where you can be.'
      : 'Open, but too hidden for any way checked here.';
  };
  const remedy = (s: BlindSpot): string => {
    if (!s.helps) return 'No single way checked here would show even half of it.';
    const { way, sees, reaches } = s.helps;
    return `${nameWay(way)} would show ${percent(sees, 1)} of it${reaches >= 0.01 ? ` and bring ${percent(reaches, 1)} within reach` : ', but only from a distance'}.`;
  };

  const listSpots = () => {
    const list = $('spots');
    const focus =
      document.activeElement instanceof HTMLElement && list.contains(document.activeElement);
    list.replaceChildren(
      ...spots.slice(0, everything ? 200 : FIRST).map((s, i) => {
        const li = el('li', 'bst__spot');
        const b = el('button', 'bst__spot-btn');
        b.type = 'button';
        b.dataset.spot = String(i);
        b.setAttribute('aria-pressed', String(i === chosen));
        b.append(
          el('span', 'bst__spot-n', String(i + 1)),
          el('span', 'bst__spot-name', called(s)),
          el('span', 'bst__spot-size', `${metres(s.area)} m²`),
          el('span', 'bst__spot-text', `${where(s)}. ${why(s)} ${remedy(s)}`),
        );
        li.append(b);
        return li;
      }),
    );
    $('spots-count').textContent = spots.length
      ? `${spots.length} ${spots.length === 1 ? 'place' : 'places'}, ${metres(sum.never)} m² in all. Distances are along the bridge, from the 0 m end.`
      : 'Every surface that counts can be seen from somewhere with this access.';
    const more = $<HTMLButtonElement>('more');
    more.hidden = spots.length <= FIRST;
    more.textContent = everything ? 'Show the largest only' : `Show ${Math.min(200, spots.length)}`;
    if (focus) list.querySelector<HTMLElement>(`[data-spot="${Math.max(0, chosen)}"]`)?.focus();
    scene?.mark(spots.slice(0, FIRST), chosen);
  };
  const listParts = () => {
    $('parts').replaceChildren(
      ...rows.slice(0, 40).map((r) => {
        const tr = el('tr');
        const th = el('th', '', partName(r.part));
        th.scope = 'row';
        tr.append(
          th,
          ...[
            `${metres(r.area)} m²`,
            percent(r.reach, r.area),
            percent(r.distance, r.area),
            percent(r.never, r.area),
          ].map((t) => el('td', '', t)),
        );
        return tr;
      }),
    );
    $('parts-count').textContent =
      rows.length > 40
        ? `The 40 parts with the most hidden surface, of ${rows.length}. The CSV file has them all.`
        : '';
  };

  const show = (kind: keyof typeof KINDS | null) => {
    only = kind;
    for (const b of all<HTMLButtonElement>('only'))
      b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
    scene?.only(kind && KINDS[kind]);
  };
  const choose = (i: number) => {
    chosen = chosen === i ? -1 : i;
    for (const b of $('spots').querySelectorAll<HTMLElement>('[data-spot]'))
      b.setAttribute('aria-pressed', String(Number(b.dataset.spot) === chosen));
    look(null);
    show(null);
    // A blind spot is hidden by definition: draw the rest as outlines.
    scene?.isolate(spots[chosen] ?? null);
    if (chosen >= 0) scene?.focus(spots[chosen]);
    else scene?.preset('side');
    scene?.mark(spots.slice(0, Math.max(FIRST, chosen + 1)), chosen);
  };

  /** Explains one tile: who gets the closest look at it, from where. */
  const look = (tile: number | null) => {
    const box = $('look');
    if (tile === null || !ready || !finished) {
      box.replaceChildren(
        el('p', 'bst__hint', 'Select a surface in the 3D view to see the best view of it.'),
      );
      scene?.sight(null);
      return;
    }
    const { tiles, field: f, shell } = ready;
    const c = [0, 1, 2].map((k) => tiles.centre[tile * 3 + k]) as [number, number, number];
    let best = -1;
    for (const w of chosenWays()) {
      const b = WAYS.indexOf(w);
      if (sight.eye[tile * BITS + b] < 0) continue;
      if (best < 0 || sight.detail[tile * BITS + b] < sight.detail[tile * BITS + best]) best = b;
    }
    const p = shell.parts[tiles.part[tile]];
    const lines = [el('p', 'bst__look-name', nameOf(p))];
    const say = (t: string) => lines.push(el('p', '', t));
    if (judged.kind[tile] === OUT)
      say(
        [
          '',
          'Not counted: it lies against another part.',
          'Not counted: it is in the ground.',
          'Not counted: it is under water.',
        ][tiles.leftOut[tile]],
      );
    if (best < 0) {
      if (judged.kind[tile] !== OUT) say('Never seen with this access.');
      scene?.sight(null);
    } else {
      const cell = sight.eye[tile * BITS + best];
      const [, ny, nz] = f.size;
      const k = cell % nz;
      const col = (cell - k) / nz;
      const eye: [number, number, number] = [
        f.min[0] + (Math.floor(col / ny) + 0.5) * f.h,
        f.min[1] + ((col % ny) + 0.5) * f.h,
        f.min[2] + (k + 0.5) * f.h,
      ];
      const d = Math.hypot(...eye.map((v, a) => v - c[a]));
      const facing =
        Math.abs(eye.reduce((s, v, a) => s + (v - c[a]) * tiles.normal[tile * 3 + a], 0)) / d;
      const way = WAYS[best];
      const angle = Math.round((Math.asin(Math.min(1, facing)) * 180) / Math.PI);
      say(
        `${judged.kind[tile] === REACH ? 'Within arm’s reach' : 'Only from a distance'}. Best view: ${nameWay(way).toLowerCase()}, ${d.toFixed(1)} m away, at ${angle}° to the surface.`,
      );
      if (judged.kind[tile] === DISTANCE)
        say(`Smallest detail a sharp eye tells apart there: ${millimetres(judged.detail[tile])}.`);
      scene?.sight({
        from: eye,
        to: c,
        feet: way === 'drone' || way === 'rope' ? null : eye[2] - 1.6,
      });
    }
    box.replaceChildren(...lines);
  };

  // ---- Files --------------------------------------------------------------------------------------------------------
  const pickBridge = (models: SpatialModel[]) => {
    const list = bridgesIn(models);
    const select = field('bridge') as HTMLSelectElement;
    $('bridges').hidden = list.length < 2;
    select.replaceChildren(
      ...list.map((b) => {
        const o = el('option', '', b.name);
        o.value = b.key;
        return o;
      }),
    );
    return list[0]?.key;
  };
  const clearLevels = () => {
    for (const n of ['base-level', 'water-level']) {
      const f = field(n) as HTMLInputElement;
      f.value = '';
      f.min = f.max = '';
      f.placeholder = 'automatic';
    }
    field('base').value = 'ground';
    field('from').value = '0';
  };
  /** Marks the example that is open, with who made it, or none for a visitor's own file. */
  const credit = (id: Example['id'] | null) => {
    for (const b of all('example'))
      b.setAttribute('aria-pressed', String(b.dataset.example === id));
    for (const p of all('about')) p.hidden = p.dataset.example !== id;
  };
  const example = (id: string) => {
    const e = examples.find((x) => x.id === id)!;
    if (e.file) return void open([], e);
    opening?.abort();
    clearLevels();
    credit(e.id);
    note((remarks = []));
    readAs = undefined;
    showReading();
    for (const b of boxes) b.checked = e.ways.includes(b.value as Way);
    $('bridges').hidden = true;
    title = e.title;
    source = { kind: 'input', input: sampleBridge(), water: SAMPLE_WATER, hasGround: true };
    run();
  };
  /** After a file that didn't open: the bridge that was on show stays, and its check goes on if it wasn't done. */
  const back = (text: string) => {
    opening = null;
    showReading();
    if (cut) {
      note([text, ...remarks]);
      run();
      return;
    }
    root.removeAttribute('aria-busy');
    offer(finished ? null : 'Check again');
    status(text, null, Boolean(text));
  };
  /** Opens the visitor's files, or an example that comes with the site. */
  const open = async (
    files: File[],
    from?: Example,
    said: Pick<OpenOptions, 'unit' | 'up'> = {},
  ) => {
    if (!files.length && !from) return;
    stop();
    if (checking) cut = true;
    checking = false;
    opening?.abort();
    const mine = (opening = new AbortController());
    root.setAttribute('aria-busy', 'true');
    offer('Stop');
    note(remarks);
    try {
      if (from) {
        status('Loading the example');
        const got = await fetch(from.file!, { signal: mine.signal });
        if (!got.ok) throw new SpatialError('The example could not be loaded. Try again later.');
        files = [new File([await got.blob()], from.file!.split('/').pop()!)];
      }
      const got = [];
      for (const f of files)
        got.push(
          await openSpatial(f, {
            ...said,
            signal: mine.signal,
            spacing: 0.04,
            onProgress: (p) => status(`${p.stage}: ${f.name}`, p.ratio),
          }),
        );
      const models = got.filter((g) => g.kind === 'model');
      const scan = got.find((g) => g.kind === 'scan');
      if (scan && models.length)
        throw new SpatialError('Open models and scans one at a time, please.');
      clearLevels();
      credit(from?.id ?? null);
      note((remarks = [...new Set(got.flatMap((g) => g.warnings))]));
      mineOnShow = files;
      readAs = got.find((g) => g.read)?.read;
      showReading();
      title = from?.title ?? files[0].name;
      if (from) {
        for (const b of boxes) b.checked = from.ways.includes(b.value as Way);
        if (from.water !== undefined) {
          field('base').value = 'water';
          field('base-level').value = String(from.water);
        }
      }
      if (scan) {
        $('bridges').hidden = true;
        source = { kind: 'scan', scan };
      } else source = { kind: 'models', models, bridge: pickBridge(models) };
      run();
    } catch (e) {
      if (mine.signal.aborted) return;
      const text = e instanceof SpatialError ? e.message : 'This file could not be opened.';
      back(text);
    }
  };

  // ---- Taking the answer away ---------------------------------------------------------------------------------------
  const stem = () =>
    title
      .replace(/\.\w+$/, '')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .toLowerCase() || 'bridge';
  const share = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  const inFile = (p: readonly number[]) =>
    toModel(ready!.shell.frame, p).map((v, i) => v + origin()[i]) as [number, number, number];
  const origin = () =>
    source.kind === 'models'
      ? source.models[0].origin
      : source.kind === 'scan'
        ? source.scan.origin
        : [0, 0, 0];
  const access = () => chosenWays().map(nameWay).join('; ');
  const exports: Record<string, () => void> = {
    spots() {
      download(
        `blind-spots-${stem()}.csv`,
        csv([
          [
            'No.',
            'Area m2',
            'From m',
            'To m',
            'X',
            'Y',
            'Z',
            'Parts',
            'Why',
            'What would show it',
            'Access checked',
          ],
          ...spots.map((s, i) => [
            i + 1,
            round(s.area),
            round(station(s.min[0])),
            round(station(s.max[0])),
            ...inFile(s.centre).map(round),
            [...new Set(s.parts.map((p) => partName(p.part)))].slice(0, 12).join('; '),
            why(s),
            remedy(s),
            access(),
          ]),
        ]),
        'text/csv',
      );
    },
    parts() {
      download(
        `parts-${stem()}.csv`,
        csv([
          [
            'Part',
            'Class',
            'IFC GUID',
            'Area m2',
            'Within reach %',
            'From a distance %',
            'Never seen %',
            'Coarsest detail mm',
            'Access checked',
          ],
          ...rows.map((r) => {
            const p = ready!.shell.parts[r.part];
            return [
              nameOf(p),
              p.cls,
              p.guid,
              round(r.area),
              share(r.reach, r.area),
              share(r.distance, r.area),
              share(r.never, r.area),
              r.coarsest ? round(r.coarsest) : '',
              access(),
            ];
          }),
        ]),
        'text/csv',
      );
    },
    bcf() {
      if (!ready) return;
      const { yaw } = ready.shell.frame;
      const turn = (v: readonly number[]) =>
        [
          v[0] * Math.cos(yaw) - v[1] * Math.sin(yaw),
          v[0] * Math.sin(yaw) + v[1] * Math.cos(yaw),
          v[2],
        ] as [number, number, number];
      const was = { chosen, only };
      const topics: BcfTopic[] = spots.slice(0, 30).map((s, i) => {
        scene?.isolate(s);
        scene?.focus(s);
        const cam = scene?.view.camera();
        return {
          title: `Blind spot ${i + 1}: ${called(s)}`,
          description: `${metres(s.area)} m2, ${where(s)} along the bridge. ${why(s)} ${remedy(s)} Access checked: ${access()}.`,
          type: 'Inspection',
          guids: s.parts.slice(0, 20).map((p) => ready!.shell.parts[p.part].guid),
          camera: {
            position: inFile(cam?.position ?? s.centre),
            direction: turn(cam?.direction ?? [0, 1, 0]),
            up: turn(cam?.up ?? [0, 0, 1]),
            fov: cam?.fov ?? 45,
          },
          snapshot: scene?.view.snapshot({ width: 960, height: 600 }),
        };
      });
      download(
        `blind-spots-${stem()}.bcf`,
        bcf(topics, 'Blind Spots') as BlobPart,
        'application/octet-stream',
      );
      scene?.isolate(spots[was.chosen] ?? null);
      show(was.only);
      if (was.chosen >= 0) scene?.focus(spots[was.chosen]);
      else scene?.preset('side');
    },
    print() {
      const img = el('img');
      img.alt = 'The bridge, coloured by answer';
      if (scene) img.src = scene.view.snapshot({ width: 1800, height: 900 });
      $('print-image').replaceChildren(img);
      $('print-access').textContent =
        `Access checked: ${access()}. ${new Date().toLocaleDateString('en-GB', { dateStyle: 'long' })}.`;
      void img
        .decode()
        .catch(() => {})
        .then(() => print());
    },
  };

  // ---- Events ---------------------------------------------------------------------------------------------------------
  const file = field('file') as HTMLInputElement;
  file.addEventListener('change', () => {
    void open([...(file.files ?? [])]);
    file.value = '';
  });
  for (const n of ['unit', 'up'])
    field(n).addEventListener('change', () => {
      void open(mineOnShow, undefined, {
        unit: field('unit').value as Unit,
        up: field('up').value as Up,
      });
    });
  $('stop').addEventListener('click', () => {
    if (checking) {
      stop();
      checking = false;
      root.removeAttribute('aria-busy');
      status(
        ready
          ? 'Stopped. The shares cover only what was checked so far.'
          : 'Stopped before anything was checked.',
      );
      $('progress').hidden = true;
      offer('Check again');
    } else if (root.hasAttribute('aria-busy')) {
      opening?.abort();
      back('');
    } else run();
  });
  for (const b of all('example')) b.addEventListener('click', () => example(b.dataset.example!));
  for (const b of boxes)
    b.addEventListener('change', () => {
      show(null);
      refresh();
      if (finished) announce();
    });
  for (const b of all<HTMLButtonElement>('only'))
    b.addEventListener('click', () => {
      if (chosen >= 0) choose(chosen);
      const kind = b.dataset.kind as keyof typeof KINDS;
      show(only === kind ? null : kind);
    });
  for (const b of all<HTMLButtonElement>('preset'))
    b.addEventListener('click', () => {
      const from = b.dataset.view as 'side' | 'below';
      // From below, the ground would cover the bridge: take it away, and bring it back afterwards.
      if (from === 'below' && groundOn.checked) covers = true;
      if (covers) {
        groundOn.checked = from !== 'below';
        scene?.ground(groundOn.checked);
        covers = from === 'below';
      }
      scene?.preset(from);
    });
  groundOn.addEventListener('change', () => scene?.ground(groundOn.checked));
  for (const n of [
    'arm',
    'ladder',
    'boom',
    'under',
    'drone',
    'base',
    'base-level',
    'water-level',
    'from',
  ])
    field(n).addEventListener('change', () => {
      if (field(n) instanceof HTMLInputElement) tidy(n);
      run();
    });
  field('from').addEventListener('input', sayStretch);
  field('bridge').addEventListener('change', () => {
    if (source.kind === 'models') source.bridge = field('bridge').value;
    clearLevels();
    run();
  });
  $('spots').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-spot]');
    if (b) choose(Number(b.dataset.spot));
  });
  $('more').addEventListener('click', () => {
    everything = !everything;
    listSpots();
  });
  for (const b of all<HTMLButtonElement>('export'))
    b.addEventListener('click', () => exports[b.dataset.what!]());

  const stage = $('stage');
  let down: [number, number] | null = null;
  stage.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
  stage.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const tile = scene?.tileAt(e.clientX, e.clientY);
    look(tile ?? null);
  });
  // Anywhere on the page: a file dropped beside the picture would otherwise replace the page.
  for (const type of ['dragover', 'drop'] as const)
    addEventListener(type, (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (type === 'drop') void open([...(e.dataTransfer?.files ?? [])]);
    });

  // The example starts on its own, once the tool is on screen.
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    createScene(stage, '3D view of the bridge')
      .then((s) => (scene = s))
      .catch((e: unknown) => {
        stage.append(
          el('p', 'bst__hint', e instanceof ViewError ? e.message : 'The 3D view could not start.'),
        );
      })
      .finally(() => example('sample'));
  });
  seen.observe(root);
}
