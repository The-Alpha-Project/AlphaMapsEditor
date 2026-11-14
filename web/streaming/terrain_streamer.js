// Owner of which terrain tiles are loaded, drawn and released around the
// camera (docs/ARKITEKTUR.md, Streaming), with the rings from the settings:
//
//   view    = render.view_distance                      fine tiles are drawn inside it
//   preload = view + streaming.preload_margin           fine tiles are loaded inside it
//   evict   = view + streaming.evict_margin             loads not yet finished are dropped outside it
//   far     = render.wdl_distance                       WDL tiles are loaded and may be drawn inside it
//
// Speed before memory: a loaded tile stays (hidden) when the camera moves
// away, and only the Residency releases it, once GPU memory passes the
// budget. A WDL tile is drawn wherever its fine tile is not drawn, so
// nothing is missing while fine tiles load; its skirts hide the cracks.
// The load order is distance weighted by the angle to the camera's facing
// (streaming.front_weight), recomputed when the camera has moved
// streaming.requeue_distance yards or turned streaming.requeue_angle degrees.
// Decoded tiles are added to the scene within streaming.attach_budget_ms per
// frame; they upload on their first visible draw (see renderer/gpu_uploader.js
// for why they are not pre-drawn).
//
// The terrain texture array and the tile layout belong to the view, not to a
// map (createTerrainShared): a map switch builds a new streamer on the same
// ones, and dispose() releases this map's tiles.

import { streamingBudget } from './streaming_budget.js';
import { TERRAIN_LAYER } from '../wmo/wmo_portals.js';
import { BufferAttribute } from 'three';
import { distanceToTile, tileCentre, tileKey, tileOf, tilesWithin } from '../renderer/coordinates.js';
import { FarTile } from '../terrain/far_tile.js';
import { FineTile } from '../terrain/fine_tile.js';
import { TerrainTextures } from '../terrain/terrain_textures.js';
import { LoadQueue } from './load_queue.js';

const TEXTURE_SIZE = 256;          // tileset textures are 256 x 256 (a few are smaller and scaled up)

// What every map's streamer shares: the terrain texture array, its load queue and the tile layout.
export function createTerrainShared({ loader, catalog, memory, renderer }) {
  const queue = new LoadQueue('terrain textures', 1);
  const textures = new TerrainTextures({
    loader, queue, memory, renderer, baseUrl: catalog.base('textures'), size: TEXTURE_SIZE,
  });
  return { queue, textures, layout: null };
}

export class TerrainStreamer {
  constructor({ scene, loader, catalog, map, settings, shared, memory, residency, liquidMaterials, pool,
    terrainShared }) {
    this.pool = pool;
    this.scene = scene;
    this.residency = residency;
    this.loader = loader;
    this.catalog = catalog;
    this.map = map;
    this.settings = settings;
    this.shared = shared;
    this.memory = memory;
    this.fineQueue = new LoadQueue('fine terrain', 1);
    this.terrainShared = terrainShared;
    this.textureQueue = terrainShared.queue;
    this.farQueue = new LoadQueue('far terrain', 1);
    this.textures = terrainShared.textures;
    this.liquidMaterials = liquidMaterials;
    this.layout = terrainShared.layout;
    this.fine = new Map();       // tile key -> record {row, col, state, tile, data, layerOf, priority}
    this.far = new Map();        // tile key -> record {row, col, state, tile, data, priority}
    this.attachQueue = [];       // records whose data is decoded and waits for the scene
    this.lastPlan = null;        // {x, y, angle} of the last plan
    this.applySettings();
  }

  async start() {
    if (this.terrainShared.layout !== null) {
      this.layout = this.terrainShared.layout;
      return;
    }
    const layout = await this.loader.request('layout', { url: `${this.catalog.base('terrain')}/layout.bin` });
    this.layout = {
      textureUv: new BufferAttribute(layout.textureUv, 2),
      atlasUv: new BufferAttribute(layout.atlasUv, 2),
    };
    this.memory.add('fine terrain', layout.textureUv.byteLength + layout.atlasUv.byteLength);
    this.terrainShared.layout = this.layout;
  }

  // A map switch: every tile of this map leaves the scene and the GPU (resident ones through their release,
  // done by the view's residency sweep first); loads still running are ignored when they finish.
  dispose() {
    for (const [records, queue] of [[this.fine, this.fineQueue], [this.far, this.farQueue]]) {
      for (const [key, record] of records) {
        if (record.state === 'attached') {
          this.residency.remove(record.residencyKey);
          this.removeTile(record);
        } else {
          queue.drop(key);
          if (record.data !== null) this.discardData(record);
        }
        record.state = 'evicted';   // a load still running sees this and discards its data
      }
      records.clear();
    }
    this.attachQueue = [];
  }

  applySettings() {
    const value = (key) => this.settings.value(key);
    this.fineQueue.setConcurrency(value('streaming.concurrency_terrain'));
    this.textureQueue.setConcurrency(value('streaming.concurrency_terrain'));
    this.farQueue.setConcurrency(value('streaming.concurrency_wdl'));
    this.lastPlan = null;   // replan with the new radii
  }

  radii() {
    const value = (key) => this.settings.value(key);
    const view = value('render.view_distance');
    return {
      view,
      preload: view + value('streaming.preload_margin'),
      evict: view + Math.max(value('streaming.evict_margin'), value('streaming.preload_margin')),
      far: value('render.wdl_distance'),
      farEvict: value('render.wdl_distance') + value('streaming.evict_margin'),
      hysteresis: value('streaming.cache_hysteresis'),
    };
  }

  // Once per frame. eye: {x, y, z, forward: {x, y, z}} in world axes.
  update(eye) {
    if (this.needsPlan(eye)) this.plan(eye);
    this.fineQueue.pump();
    this.farQueue.pump();
    this.textureQueue.pump();
    const started = performance.now();
    this.attach(streamingBudget.grant());   // the frame's shared streaming budget (streaming_budget.js)
    streamingBudget.spend(performance.now() - started);
    this.showAndHide(eye);
  }

  needsPlan(eye) {
    if (this.lastPlan === null) return true;
    const moved = Math.hypot(eye.x - this.lastPlan.x, eye.y - this.lastPlan.y);
    const angle = Math.atan2(eye.forward.y, eye.forward.x);
    let turned = Math.abs(angle - this.lastPlan.angle) * (180 / Math.PI);
    if (turned > 180) turned = 360 - turned;
    return moved >= this.settings.value('streaming.requeue_distance')
      || turned >= this.settings.value('streaming.requeue_angle');
  }

  plan(eye) {
    const radii = this.radii();
    this.lastPlan = { x: eye.x, y: eye.y, angle: Math.atan2(eye.forward.y, eye.forward.x) };
    const existing = (tiles) => ({ row, col }) => tiles.has(tileKey(row, col));
    const fineWanted = tilesWithin(eye.x, eye.y, radii.preload).filter(existing(this.map.fineTiles));
    const farWanted = tilesWithin(eye.x, eye.y, radii.far).filter(existing(this.map.farTiles));
    this.request('fine', fineWanted, eye);
    this.request('far', farWanted, eye);
    this.dropFarLoads(this.fine, eye, radii.evict, this.fineQueue);
    this.dropFarLoads(this.far, eye, radii.farEvict, this.farQueue);
    this.updateResidency(this.fine, eye, radii.preload);
    this.updateResidency(this.far, eye, radii.far);
  }

  // Loaded tiles stay; the Residency decides when they go. Wanted = inside the loading ring.
  updateResidency(records, eye, radius) {
    for (const record of records.values()) {
      if (record.state !== 'attached') continue;
      const distance = distanceToTile(eye.x, eye.y, record.row, record.col);
      this.residency.update(record.residencyKey, { wanted: distance <= radius, distance, lastUsed: record.lastUsed });
    }
  }

  request(kind, wanted, eye) {
    const records = kind === 'fine' ? this.fine : this.far;
    const queue = kind === 'fine' ? this.fineQueue : this.farQueue;
    for (const { row, col } of wanted) {
      const key = tileKey(row, col);
      const priority = this.priority(eye, row, col);
      const record = records.get(key);
      if (record === undefined) {
        const created = { kind, key, row, col, state: 'queued', tile: null, object: null, data: null,
          layerOf: null, priority };
        records.set(key, created);
        const load = kind === 'fine' ? () => this.loadFine(created) : () => this.loadFar(created);
        queue.enqueue(key, priority, load);
      } else if (record.state === 'queued') {
        record.priority = priority;
        queue.setPriority(key, priority);
      }
    }
  }

  // Near and in front first, near and behind next, far away last.
  priority(eye, row, col) {
    const distance = distanceToTile(eye.x, eye.y, row, col);
    const centre = tileCentre(row, col);
    const toward = Math.hypot(centre.x - eye.x, centre.y - eye.y);
    const flat = Math.hypot(eye.forward.x, eye.forward.y);
    const cosine = toward < 1 || flat < 1e-6
      ? 1 : ((centre.x - eye.x) * eye.forward.x + (centre.y - eye.y) * eye.forward.y) / (toward * flat);
    return distance * (1 + this.settings.value('streaming.front_weight') * (1 - cosine));
  }

  // Loads not finished yet are dropped beyond the radius; tiles on the GPU are left to the Residency.
  dropFarLoads(records, eye, radius, queue) {
    for (const [key, record] of records) {
      if (record.state === 'attached') continue;
      if (distanceToTile(eye.x, eye.y, record.row, record.col) <= radius) continue;
      records.delete(key);
      record.state = 'evicted';
      queue.drop(key);
      if (record.data !== null) this.discardData(record);
      // A record still loading sees 'evicted' when its data arrives and discards it.
    }
  }

  // Called by the Residency when memory is needed.
  release(record) {
    const records = record.kind === 'fine' ? this.fine : this.far;
    console.assert(records.get(record.key) === record, 'released a tile that is not current', record.key);
    records.delete(record.key);
    record.state = 'evicted';
    this.removeTile(record);
  }

  async loadFine(record) {
    record.state = 'loading';
    const data = await this.loader.request('terrain', {
      base: this.catalog.base('terrain'), liquidBase: this.catalog.base('liquid'), map: this.map.key,
      row: record.row, col: record.col, liquid: this.map.liquidTiles.has(record.key),
    }).catch((error) => {
      record.state = 'failed';
      throw error;
    });
    if (record.state === 'evicted') return;
    record.data = data;
    record.state = 'textures';
    // Textures load in their own queue, so this tile's fetch slot is free meanwhile.
    this.textures.acquire(data.textures, data.missing, record.priority).then((layerOf) => {
      if (record.state === 'evicted') {
        this.textures.release(data.textures, data.missing);
        return;
      }
      record.layerOf = layerOf;
      record.state = 'decoded';
      this.attachQueue.push(record);
    });
  }

  async loadFar(record) {
    record.state = 'loading';
    const url = `${this.catalog.base('wdl')}/${this.map.key}/${record.row}_${record.col}.glb`;
    const data = await this.loader.request('wdl', { url }).catch((error) => {
      record.state = 'failed';
      throw error;
    });
    if (record.state === 'evicted') {
        return;
    }
    record.data = data;
    record.state = 'decoded';
    this.attachQueue.push(record);
  }

  // Build the scene objects of decoded tiles within the frame's budget.
  attach(budgetMs) {
    const started = performance.now();
    while (this.attachQueue.length > 0 && this.layout !== null && performance.now() - started < budgetMs) {
      const record = this.attachQueue.shift();
      if (record.state !== 'decoded') continue;   // evicted while waiting
      const isFine = record.kind === 'fine';
      record.tile = isFine
        ? new FineTile({
          data: record.data, layout: this.layout, shared: this.shared.uniforms, textures: this.textures.uniform,
          layerOf: record.layerOf, liquidMaterials: this.liquidMaterials, memory: this.memory, pool: this.pool,
        })
        : new FarTile({ data: record.data, shared: this.shared.uniforms, memory: this.memory, pool: this.pool });
      record.object = isFine ? record.tile.group : record.tile.mesh;
      record.object.visible = false;
      // Its own layer: inside a building it is drawn only through the portals (wmo/wmo_portals.js).
      record.object.traverse((object) => object.layers.set(TERRAIN_LAYER));
      this.scene.add(record.object);
      record.data = null;
      this.attached(record);
    }
  }

  attached(record) {
    record.state = 'attached';
    record.lastUsed = performance.now();
    record.residencyKey = `terrain ${record.kind} ${record.key}`;
    this.residency.add(record.residencyKey, {
      wanted: true, distance: 0, lastUsed: record.lastUsed, release: () => this.release(record),
    });
  }

  // The ground straight below a ray's origin (raycaster.ray pointing down): the hit in the chunk of the drawn
  // fine tile there, else in the WDL tile there; undefined when none is drawn.
  groundBelow(raycaster) {
    const origin = raycaster.ray.origin;
    const { row, col } = tileOf(-origin.z, -origin.x);   // three.js -> world x, y
    const key = tileKey(row, col);
    const fine = this.fine.get(key);
    if (fine !== undefined && fine.state === 'attached' && fine.object.visible) return fine.tile.intersectDown(raycaster)[0];
    const far = this.far.get(key);
    if (far !== undefined && far.state === 'attached' && far.object.visible) return raycaster.intersectObject(far.object, true)[0];
    return undefined;
  }

  // Fine tiles inside the view distance; WDL wherever the fine tile is not drawn.
  showAndHide(eye) {
    const radii = this.radii();
    const now = performance.now();
    for (const record of this.fine.values()) {
      if (record.state !== 'attached') continue;
      const distance = distanceToTile(eye.x, eye.y, record.row, record.col);
      record.object.visible = distance <= radii.view + (record.object.visible ? radii.hysteresis : 0);
      if (record.object.visible) record.lastUsed = now;
    }
    for (const record of this.far.values()) {
      if (record.state !== 'attached') continue;
      const fine = this.fine.get(record.key);
      const fineDrawn = fine !== undefined && fine.state === 'attached' && fine.object.visible;
      const distance = distanceToTile(eye.x, eye.y, record.row, record.col);
      record.object.visible = !fineDrawn && distance <= radii.far;
      if (record.object.visible) record.lastUsed = now;
    }
  }

  removeTile(record) {
    this.scene.remove(record.object);
    if (record.kind === 'fine') this.textures.release(record.tile.textures, record.tile.missing);
    record.tile.dispose();
    record.tile = null;
    record.object = null;
  }

  discardData(record) {
    if (record.layerOf !== null) this.textures.release(record.data.textures, record.data.missing);
    record.data = null;
  }

  stats() {
    const count = (records, state) => [...records.values()].filter((record) => record.state === state).length;
    return {
      fineAttached: count(this.fine, 'attached'),
      farAttached: count(this.far, 'attached'),
      fineQueued: this.fineQueue.queued,
      fineActive: this.fineQueue.active,
      farQueued: this.farQueue.queued,
      farActive: this.farQueue.active,
      texturesQueued: this.textureQueue.queued,
      texturesActive: this.textureQueue.active,
      attachWaiting: this.attachQueue.length,
      textureLayers: `${this.textures.loadedCount}/${this.textures.layerCount}`,
      failed: this.fineQueue.failed + this.farQueue.failed + this.textureQueue.failed,
    };
  }
}
