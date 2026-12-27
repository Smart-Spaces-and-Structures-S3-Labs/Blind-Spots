/** First step, off the page's own thread: finds the places to stand and cuts the surfaces into tiles. */
import { prepare, type Plan, type Ready } from './analyse.ts';
import { fromModels, fromScan, type Prepared } from './input.ts';
import type { SpatialModel, SpatialScan } from '../spatial/types.ts';
import type { MeshInput } from './types.ts';

export type Source =
  | { kind: 'input'; input: MeshInput; water: number | null; hasGround: boolean }
  | { kind: 'models'; models: SpatialModel[]; bridge?: string }
  | { kind: 'scan'; scan: SpatialScan };

export type PrepareRequest = { source: Source; plan: Plan };
export type PrepareReply =
  { step: string } | { ready: Ready; water: number | null; hasGround: boolean } | { error: string };

const post = (r: PrepareReply, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(r, transfer);

const read = (s: Source): Prepared => {
  if (s.kind === 'models') return fromModels(s.models, s.bridge);
  if (s.kind === 'scan') return fromScan(s.scan);
  return s;
};

self.addEventListener('message', ({ data }: MessageEvent<PrepareRequest>) => {
  try {
    post({ step: 'Reading the surfaces' });
    const { input, water, hasGround } = read(data.source);
    const settings = { ...data.plan.settings };
    // Water found in the file counts unless the visitor gave a level.
    settings.waterLevel ??= water;
    const ready = prepare(input, { ...data.plan, settings }, (step) => post({ step }));
    if (!ready.tiles.count) throw new Error('The file has no surfaces to inspect.');
    post({ ready, water, hasGround }, [
      ready.tiles.mesh.buffer,
      ready.edges.buffer,
      ready.context.buffer,
    ]);
  } catch (e) {
    const known = e instanceof Error && /no surfaces/.test(e.message);
    post({
      error: known
        ? 'This file has no surfaces to inspect.'
        : 'This model could not be checked. It may be too large for this device’s memory.',
    });
  }
});
