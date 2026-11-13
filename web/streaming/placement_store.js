// Owner of the map's placements (cache/placements/v<n>/<map>/<row>_<col>.json
// and global.json): which WMOs and doodads stand where. A placement near a
// tile edge is listed by every tile it overlaps; it is kept once, by
// unique_id. Tile files are small and stay loaded once fetched. The WMO and
// doodad streamers read `wmos` and `doodads` and watch `version`, which
// grows whenever new placements arrived.
//
//   store.request(eye, radius)     fetch the tiles within radius (plus a tile: boxes reach over edges)
//   store.update()                 once per frame: start queued fetches

import { TILE_SIZE, tileKey, tilesWithin } from '../renderer/coordinates.js';
import { LoadQueue } from './load_queue.js';

const CONCURRENT_FETCHES = 4;   // tile files are a few kilobytes

export class PlacementStore {
  constructor({ loader, catalog, map }) {
    Object.assign(this, { loader, catalog, map });
    this.queue = new LoadQueue('placements', CONCURRENT_FETCHES);
    this.tiles = new Map();     // tile key or 'global' -> 'loading' | 'loaded' | 'failed'
    this.wmos = new Map();      // unique_id -> placement
    this.doodads = new Map();   // unique_id -> placement
    this.version = 0;
  }

  get failed() {
    return this.queue.failed;
  }

  request(eye, radius) {
    const keys = tilesWithin(eye.x, eye.y, radius + TILE_SIZE).map(({ row, col }) => tileKey(row, col))
      .filter((key) => this.map.placementTiles.has(key));
    if (this.map.placementGlobal) keys.push('global');
    for (const key of keys) {
      if (this.tiles.has(key)) continue;
      this.tiles.set(key, 'loading');
      const url = `${this.catalog.base('placements')}/${this.map.key}/${key}.json`;
      this.queue.enqueue(key, 0, () => this.loader.request('json', { url }).then(
        (document) => this.add(key, document),
        (error) => {
          this.tiles.set(key, 'failed');
          throw error;
        },
      ));
    }
  }

  add(key, document) {
    this.tiles.set(key, 'loaded');
    for (const placement of document.wmos || []) {
      if (placement.exists && !this.wmos.has(placement.unique_id)) this.wmos.set(placement.unique_id, placement);
    }
    for (const placement of document.doodads || []) {
      if (placement.exists && !this.doodads.has(placement.unique_id)) this.doodads.set(placement.unique_id, placement);
    }
    this.version += 1;
  }

  update() {
    this.queue.pump();
  }
}
