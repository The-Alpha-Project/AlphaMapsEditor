// Owner of the map's spawns on this page: NPCs and game objects from
// alpha-core's world database, fetched per tile from the app
// (GET /api/spawns/<map>/<row>_<col>, app/spawns/routes.py) with the displays
// they use. Tiles stay loaded once fetched. The SpawnStreamer reads
// `creatures`, `gameobjects` and the two display maps, and watches `version`,
// which grows whenever a tile arrived.
//
//   store.request(eye, radius)     fetch the tiles within radius
//   store.update()                 once per frame: start queued fetches
//
// Every tile within the radius is asked for, with or without terrain: a
// dungeon's spawns stand in its global WMO, where the map has no tiles.

import { tileKey, tilesWithin } from '../renderer/coordinates.js';
import { LoadQueue } from './load_queue.js';

const CONCURRENT_FETCHES = 3;   // one database query per tile (about 25 ms each, measured)

export class SpawnStore {
  constructor({ loader, map }) {
    Object.assign(this, { loader, map });
    this.queue = new LoadQueue('spawns', CONCURRENT_FETCHES);
    this.tiles = new Map();              // tile key -> 'loading' | 'loaded' | 'failed'
    this.creatures = new Map();          // spawn_id -> creature spawn
    this.gameobjects = new Map();        // spawn_id -> game object spawn
    this.creatureDisplays = new Map();   // display id -> {model, textures, geosets, humanoid}
    this.gameobjectDisplays = new Map(); // display id -> {model}
    this.version = 0;
  }

  get failed() {
    return this.queue.failed;
  }

  request(eye, radius) {
    for (const { row, col } of tilesWithin(eye.x, eye.y, radius)) {
      const key = tileKey(row, col);
      if (this.tiles.has(key)) continue;
      this.tiles.set(key, 'loading');
      const url = `/api/spawns/${this.map.id}/${key}`;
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
    for (const [id, display] of Object.entries(document.creature_displays)) this.creatureDisplays.set(Number(id), display);
    for (const [id, display] of Object.entries(document.gameobject_displays)) {
      this.gameobjectDisplays.set(Number(id), display);
    }
    for (const spawn of document.creatures) this.creatures.set(spawn.id, spawn);
    for (const spawn of document.gameobjects) this.gameobjects.set(spawn.id, spawn);
    this.version += 1;
  }

  update() {
    this.queue.pump();
  }
}
