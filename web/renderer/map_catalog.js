// Owner of what the cache says exists: the manifest's step paths and, per
// map, which terrain, far-terrain, liquid, minimap and placement tiles there are and its lights.
// Everything is fetched through the loader workers.
//
//   catalog = await MapCatalog.load(loader)
//   map = await catalog.map(mapId)     -> MapData, or null if the cache has neither terrain nor a global WMO
//                                         for it (an instance can be only a WMO: Blackfathom, Uldaman)

import { tileKey } from './coordinates.js';

export class MapCatalog {
  constructor(loader, manifest, terrainMaps, lightMaps, minimap) {
    this.loader = loader;
    this.manifest = manifest;
    this.terrainMaps = terrainMaps;      // terrain maps.json entries
    this.lightMaps = new Set(lightMaps);
    this.minimap = minimap;              // minimap maps.json: tile size, native zoom, yards per pixel, maps
  }

  static async load(loader) {
    const manifest = await loader.request('json', { url: '/cache/manifest.json' });
    if (!manifest.complete) throw new Error('the cache is not completely extracted (make extract)');
    const path = (step) => `/cache/${manifest.steps[step].path}`;
    const [terrainMaps, lightMaps, minimap] = await Promise.all([
      loader.request('json', { url: `${path('terrain')}/maps.json` }),
      loader.request('json', { url: `${path('lights')}/maps.json` }),
      loader.request('json', { url: `${path('minimap')}/maps.json` }),
    ]);
    return new MapCatalog(loader, manifest, terrainMaps.maps, lightMaps.maps, minimap);
  }

  base(step) {
    return `/cache/${this.manifest.steps[step].path}`;
  }

  async map(mapId) {
    const entry = this.terrainMaps.find((candidate) => candidate.ids.includes(mapId));
    if (entry === undefined || (entry.tiles === 0 && !entry.global_wmo)) return null;
    const key = entry.key;
    const json = (url) => this.loader.request('json', { url });
    const optional = (url) => json(url).catch(() => null);
    const [terrain, far, liquid, lights, placements] = await Promise.all([
      json(`${this.base('terrain')}/${key}/tiles.json`),
      optional(`${this.base('wdl')}/${key}/tiles.json`),
      optional(`${this.base('liquid')}/${key}/tiles.json`),
      this.lightMaps.has(key) ? json(`${this.base('lights')}/${key}.json`) : Promise.resolve(null),
      optional(`${this.base('placements')}/${key}/tiles.json`),
    ]);
    const minimap = this.minimap.maps.find((candidate) => candidate.key === key);
    return {
      id: mapId,
      ids: entry.ids,
      key,
      name: entry.name,
      fineTiles: new Map(terrain.tiles.map(([row, col, minZ, maxZ]) => [tileKey(row, col), { row, col, minZ, maxZ }])),
      farTiles: new Map((far === null ? [] : far.tiles).map(([row, col]) => [tileKey(row, col), { row, col }])),
      liquidTiles: new Set((liquid === null ? [] : liquid.tiles).map(([row, col]) => tileKey(row, col))),
      lights,
      // [row, col] of the minimap's native tiles; empty when the map has none
      minimapTiles: minimap === undefined ? [] : minimap.tiles,
      // tiles with a placements file (WMOs, doodads), and whether the map has a global WMO (dungeons)
      placementTiles: new Set((placements === null ? [] : placements.tiles).map(([row, col]) => tileKey(row, col))),
      placementGlobal: placements !== null && placements.global === true,
    };
  }
}
