/** Runs the analysis in workers: one prepares the model, the others follow lines of sight. */
import { startWorker } from '../spatial/worker-url.ts';
import { STAGES, unseen, type Plan, type Ready } from './analyse.ts';
import { emptySight } from './cast.ts';
import lookUrl from './look.worker.ts?worker&url';
import type { LookReply, LookRequest } from './look.worker.ts';
import prepareUrl from './prepare.worker.ts?worker&url';
import type { PrepareReply, PrepareRequest, Source } from './prepare.worker.ts';
import { BITS, type Settings, type Sight } from './types.ts';

export interface Handlers {
  onStep(text: string, ratio: number | null): void;
  /** The model is ready to draw. `sight` and `done` fill up afterwards. */
  onReady(
    ready: Ready,
    sight: Sight,
    done: Uint8Array,
    found: { water: number | null; hasGround: boolean },
  ): void;
  onProgress(ratio: number): void;
  onDone(): void;
  onError(text: string): void;
}

const BATCH = 400;
const FAILED = 'The check could not run in this browser. Reload the page and try again.';

export function start(source: Source, plan: Plan, on: Handlers): () => void {
  const workers: Worker[] = [];
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const w of workers) w.terminate();
  };
  const fail = (text: string) => {
    if (stopped) return;
    stop();
    on.onError(text);
  };
  const add = (url: string) => {
    const w = startWorker(url);
    w.addEventListener('error', () => fail(FAILED));
    workers.push(w);
    return w;
  };

  const first = add(prepareUrl);
  first.addEventListener('message', ({ data }: MessageEvent<PrepareReply>) => {
    if (stopped) return;
    if ('step' in data) on.onStep(data.step, null);
    else if ('error' in data) fail(data.error);
    else {
      first.terminate();
      const settings = { ...plan.settings, waterLevel: plan.settings.waterLevel ?? data.water };
      const { ready } = data;
      const sight = emptySight(ready.tiles.count);
      const done = new Uint8Array(ready.tiles.count);
      on.onReady(ready, sight, done, data);
      look(ready, settings, sight, done).catch(() => fail(FAILED));
    }
  });
  first.postMessage({ source, plan } satisfies PrepareRequest);

  async function look(ready: Ready, settings: Settings, sight: Sight, done: Uint8Array) {
    const cores = navigator.hardwareConcurrency || 4;
    const pool = Array.from({ length: Math.min(6, Math.max(1, cores - 1)) }, () => add(lookUrl));
    const { tiles, around, field, near } = ready;
    // The workers don't need the triangles that are drawn.
    const bare = { ...tiles, mesh: new Float32Array(0), meshTile: new Uint32Array(0) };
    const init = { tiles: bare, around, field, near };
    for (const w of pool) w.postMessage({ init, settings } satisfies LookRequest);

    // From one end of the bridge to the other, so that the picture fills in like a survey.
    const order = Uint32Array.from({ length: tiles.count }, (_, i) => i)
      .filter((i) => !tiles.leftOut[i])
      .sort((a, b) => tiles.centre[a * 3] - tiles.centre[b * 3]);
    const jobs = STAGES.flatMap((s, pass) => [
      { rays: s.rays as number, pass, hiddenOnly: 'hiddenOnly' in s },
      ...Array.from({ length: s.share }, () => ({ rays: 0, pass, hiddenOnly: false })),
    ]);
    // Rough share of the time that each job takes.
    const weight = jobs.map((j) => (j.hiddenOnly ? 30 : j.rays || 8));
    const all = weight.reduce((a, b) => a + b, 0);
    let before = 0;
    for (let j = 0; j < jobs.length; j++) {
      const job = jobs[j];
      if (!job.rays) for (const w of pool) w.postMessage({ eye: sight.eye } satisfies LookRequest);
      const list = job.hiddenOnly ? order.filter((i) => unseen(sight, i, BITS)) : order;
      await spread(pool, list, job, sight, (part) => {
        if (j === 0) for (const i of part.tiles) done[i] = 1;
        on.onProgress((before + (weight[j] * part.at) / Math.max(1, list.length)) / all);
      });
      if (stopped) return;
      before += weight[j];
    }
    stop();
    on.onDone();
  }

  /** Hands out batches, and gives each worker the next one as soon as it returns the last. */
  function spread(
    pool: Worker[],
    list: Uint32Array,
    job: { rays: number; pass: number },
    sight: Sight,
    onPart: (part: { tiles: Uint32Array; at: number }) => void,
  ): Promise<void> {
    if (!list.length) return Promise.resolve();
    return new Promise((resolve) => {
      let next = 0;
      let back = 0;
      const give = (w: Worker) => {
        if (next >= list.length) return;
        const tiles = list.slice(next, next + BATCH);
        next += tiles.length;
        const rows = emptySight(tiles.length);
        tiles.forEach((t, r) => {
          rows.detail.set(sight.detail.subarray(t * BITS, (t + 1) * BITS), r * BITS);
          rows.eye.set(sight.eye.subarray(t * BITS, (t + 1) * BITS), r * BITS);
          rows.touch[r] = sight.touch[t];
          rows.open[r] = sight.open[t];
        });
        w.postMessage({ tiles, rows, rays: job.rays, pass: job.pass } satisfies LookRequest, [
          tiles.buffer,
          rows.detail.buffer,
          rows.touch.buffer,
          rows.open.buffer,
          rows.eye.buffer,
        ]);
      };
      for (const w of pool) {
        w.onmessage = ({ data: { tiles, rows } }: MessageEvent<LookReply>) => {
          if (stopped) return;
          tiles.forEach((t, r) => {
            sight.detail.set(rows.detail.subarray(r * BITS, (r + 1) * BITS), t * BITS);
            sight.eye.set(rows.eye.subarray(r * BITS, (r + 1) * BITS), t * BITS);
            sight.touch[t] = rows.touch[r];
            sight.open[t] = rows.open[r];
          });
          back += tiles.length;
          onPart({ tiles, at: back });
          if (back === list.length) resolve();
          else give(w);
        };
        give(w);
        give(w); // a second batch in hand, so that no worker waits for the page
      }
    });
  }

  return stop;
}
