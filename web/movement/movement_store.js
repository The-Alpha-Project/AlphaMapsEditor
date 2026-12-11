// Owner of the NPCs' movement data on this page (step 3.8): paths, wanderers and formation links per tile from
// the app (GET /api/movement/<map>/<row>_<col>, app/spawns/creatures/movement.py), fetched only for tiles
// someone asks for (the path view while it is on, the walkers while playing), kept once fetched.
//
//   const store = new MovementStore({ loader, map })
//   store.request(eye, radius)    ask for the tiles within radius
//   store.update()                once per frame: start queued fetches
//   store.tiles                   tile key -> {state: 'loading' | 'loaded' | 'failed', document}
//   store.version                 grows whenever a tile arrived
//   store.refresh() -> Promise    every loaded tile fetched again, each kept until its new document is in (after a
//                                 path was saved: edits/edit_sync.js)

import { tileKey, tilesWithin } from '../renderer/coordinates.js';
import { LoadQueue } from '../streaming/load_queue.js';

const CONCURRENT_FETCHES = 2;   // one database query per tile (about 45 ms each, measured)

export class MovementStore {
  constructor({ loader, map }) {
    Object.assign(this, { loader, map });
    this.queue = new LoadQueue('movement', CONCURRENT_FETCHES);
    this.tiles = new Map();
    this.version = 0;
  }

  request(eye, radius) {
    for (const { row, col } of tilesWithin(eye.x, eye.y, radius)) {
      const key = tileKey(row, col);
      if (this.tiles.has(key)) continue;
      const tile = { state: 'loading', document: null };
      this.tiles.set(key, tile);
      const url = `/api/movement/${this.map.id}/${key}`;
      this.queue.enqueue(key, 0, () => this.loader.request('json', { url }).then(
        (document) => {
          tile.state = 'loaded';
          tile.document = document;
          this.version += 1;
        },
        (error) => {
          tile.state = 'failed';
          throw error;
        },
      ));
    }
  }

  update() {
    this.queue.pump();
  }

  refresh() {
    return Promise.all([...this.tiles.entries()].filter(([, tile]) => tile.state === 'loaded').map(([key, tile]) =>
      this.loader.request('json', { url: `/api/movement/${this.map.id}/${key}` }).then((document) => {
        tile.document = document;
        this.version += 1;
      }, () => {})));
  }
}
