/** Follows lines of sight for a batch of tiles at a time. Several of these run side by side. */
import { looker, sharer, type Surroundings } from './cast.ts';
import type { Field } from './field.ts';
import type { Settings, Sight, Tiles } from './types.ts';

export type LookRequest =
  | {
      init: { tiles: Tiles; around: Surroundings; field: Field; near: Int32Array };
      settings: Settings;
    }
  /** Best viewpoints of every tile so far, for sharing. */
  | { eye: Int32Array }
  | { tiles: Uint32Array; rows: Sight; rays: number; pass: number };
/** The rows come back with what was found. `rays` 0 means that viewpoints were shared instead. */
export type LookReply = { tiles: Uint32Array; rows: Sight };

let cast: ReturnType<typeof looker>;
let share: ReturnType<typeof sharer>;
let all: Pick<Sight, 'eye'>;

self.addEventListener('message', ({ data }: MessageEvent<LookRequest>) => {
  if ('init' in data) {
    const { tiles, around, field, near } = data.init;
    cast = looker(tiles, around, field, data.settings);
    share = sharer(tiles, around, field, data.settings, near);
    return;
  }
  if ('eye' in data) {
    all = data;
    return;
  }
  const { tiles, rows, rays, pass } = data;
  tiles.forEach((tile, row) =>
    rays ? cast(tile, row, rays, pass, rows) : share(tile, all, row, rows),
  );
  (self as unknown as Worker).postMessage({ tiles, rows } satisfies LookReply, [
    tiles.buffer,
    rows.detail.buffer,
    rows.touch.buffer,
    rows.open.buffer,
    rows.eye.buffer,
  ]);
});
