// Owner of WMO buildings around the camera: their placements (cache/
// placements, one file per tile, a WMO listed by every tile it overlaps and
// kept once by unique_id), their models (one WmoModel per GLB, shared by all
// its placements) and which instances are drawn. Distances are to the WMO's
// world box (MODF), so a city as large as Stormwind counts as near when its
// edge is. Settings (all live):
//
//   lod.wmo_preload_radius   models are loaded inside it, nearest and in front first
//   lod.wmo_unload_radius    queued loads beyond it are dropped
//   lod.wmo_render_radius    instances are drawn inside it (the far plane clips at the fog anyway)
//   streaming.concurrency_wmo  simultaneous model fetches
//
// Loaded models stay when the camera moves away; the Residency releases them
// (all their instances) when GPU memory passes the budget. New models are
// built a slice per frame and uploaded by the GpuUploader before they show.
// Each frame whole WMO groups outside the view, beyond lod.wmo_render_radius
// or beyond the fog's end are hidden, so three.js never walks the thousands
// of meshes of a far city.

import { Frustum, Matrix4 } from 'three';
import { TILE_SIZE, tileKey, tilesWithin } from '../renderer/coordinates.js';
import { WmoModel } from '../wmo/wmo_model.js';
import { LoadQueue } from './load_queue.js';

export class WmoStreamer {
  constructor({ scene, loader, catalog, map, settings, shared, wmoLight, memory, residency, uploader,
    textures, liquidMaterials }) {
    Object.assign(this, { scene, loader, catalog, map, settings, shared, wmoLight, memory, residency, uploader,
      textures, liquidMaterials });
    this.placementQueue = new LoadQueue('placements', 4);
    this.modelQueue = new LoadQueue('wmo', 1);
    this.tiles = new Map();         // tile key -> 'loading' | 'loaded' | 'failed'
    this.instances = new Map();     // unique_id -> {placement, distance, group, model path}
    this.models = new Map();        // path -> {state, model, data, instances: Set, distance, lastUsed}
    this.building = [];             // model records being built, oldest first
    this.placing = [];              // instances being copied from their model, oldest first
    this.lastPlan = null;
    this.frustum = new Frustum();
    this.viewProjection = new Matrix4();
    this.applySettings();
  }

  applySettings() {
    this.modelQueue.setConcurrency(this.settings.value('streaming.concurrency_wmo'));
    this.lastPlan = null;
  }

  // camera: the three.js camera, for culling groups; fogFar: nothing is drawn beyond it (Infinity without fog).
  update(eye, camera, fogFar) {
    if (this.needsPlan(eye)) this.plan(eye);
    this.placementQueue.pump();
    this.modelQueue.pump();
    this.build(this.settings.value('streaming.attach_budget_ms'));
    this.showAndHide(eye, camera, fogFar);
  }

  needsPlan(eye) {
    if (this.lastPlan === null) return true;
    return Math.hypot(eye.x - this.lastPlan.x, eye.y - this.lastPlan.y, eye.z - this.lastPlan.z)
      >= this.settings.value('streaming.requeue_distance');
  }

  plan(eye) {
    this.lastPlan = { x: eye.x, y: eye.y, z: eye.z };
    const preload = this.settings.value('lod.wmo_preload_radius');
    this.requestPlacements(eye, preload);
    const unload = this.settings.value('lod.wmo_unload_radius');
    for (const record of this.models.values()) record.distance = Infinity;
    for (const instance of this.instances.values()) {
      instance.distance = distanceToBox(eye, instance.placement.bounds);
      const record = this.models.get(instance.path);
      if (record !== undefined) record.distance = Math.min(record.distance, instance.distance);
      if (instance.distance <= preload) this.want(instance, eye);
    }
    for (const [path, record] of this.models) {
      if (record.state === 'queued' && record.distance > unload) {
        this.modelQueue.drop(path);
        this.models.delete(path);
        continue;
      }
      if (record.state === 'queued') this.modelQueue.setPriority(path, this.priority(eye, record.distance));
      if (record.state === 'ready') {
        this.residency.update(record.key, { wanted: record.distance <= preload, distance: record.distance,
          lastUsed: record.lastUsed });
      }
    }
  }

  // Placement files of the tiles within the radius (plus a tile: a WMO is listed where its box is).
  requestPlacements(eye, radius) {
    const keys = tilesWithin(eye.x, eye.y, radius + TILE_SIZE).map(({ row, col }) => tileKey(row, col))
      .filter((key) => this.map.placementTiles.has(key));
    if (this.map.placementGlobal) keys.push('global');
    for (const key of keys) {
      if (this.tiles.has(key)) continue;
      this.tiles.set(key, 'loading');
      const url = `${this.catalog.base('placements')}/${this.map.key}/${key}.json`;
      this.placementQueue.enqueue(key, 0, () => this.loader.request('json', { url }).then(
        (document) => {
          this.tiles.set(key, 'loaded');
          for (const placement of document.wmos) this.addPlacement(placement);
          this.lastPlan = null;
        },
        (error) => {
          this.tiles.set(key, 'failed');
          throw error;
        },
      ));
    }
  }

  addPlacement(placement) {
    if (!placement.exists || this.instances.has(placement.unique_id)) return;
    this.instances.set(placement.unique_id, { placement, path: placement.model, distance: Infinity, group: null });
  }

  want(instance, eye) {
    let record = this.models.get(instance.path);
    if (record === undefined) {
      record = { path: instance.path, state: 'queued', model: null, instances: new Set(),
        distance: instance.distance, lastUsed: performance.now(), key: `wmo ${instance.path}` };
      this.models.set(instance.path, record);
      this.modelQueue.enqueue(instance.path, this.priority(eye, instance.distance), () => this.load(record));
    }
    record.instances.add(instance);
    if (record.state === 'ready' && instance.group === null) this.place(record, instance);
  }

  priority(eye, distance) {
    return distance;
  }

  async load(record) {
    record.state = 'loading';
    const url = `${this.catalog.base('models')}/${record.path}`;
    const data = await this.loader.request('model', { url }).catch((error) => {
      record.state = 'failed';
      throw error;
    });
    if (this.models.get(record.path) !== record) return;   // dropped while loading
    record.model = new WmoModel({
      path: record.path, data, textures: this.textures, shared: this.shared.uniforms, wmoLight: this.wmoLight,
      liquidMaterials: this.liquidMaterials, memory: this.memory,
    });
    record.state = 'building';
    record.loadedAt = performance.now();
    this.building.push(record);
  }

  // Build templates and place instances within the frame's budget; finished templates wait for
  // their textures, then upload.
  build(budgetMs) {
    const deadline = performance.now() + budgetMs;
    while (this.placing.length > 0 && performance.now() < deadline) {
      const instance = this.placing[0];
      if (!instance.building.step(deadline)) break;
      this.placing.shift();
      this.placed(instance);
    }
    while (this.building.length > 0 && performance.now() < deadline) {
      const record = this.building[0];
      if (!record.model.step(deadline)) break;
      this.building.shift();
      record.state = 'uploading';
      record.model.ready
        .then(() => this.uploader.upload(record.model.meshes))
        .then(() => this.ready(record));
    }
  }

  ready(record) {
    if (this.models.get(record.path) !== record) return;
    record.state = 'ready';
    record.readyAt = performance.now();
    this.residency.add(record.key, {
      wanted: true, distance: record.distance, lastUsed: performance.now(), release: () => this.release(record),
    });
    for (const instance of record.instances) {
      if (instance.group === null) this.place(record, instance);
    }
  }

  place(record, instance) {
    if (instance.building) return;
    instance.building = record.model.instance(instance.placement);
    instance.record = record;
    this.placing.push(instance);
  }

  placed(instance) {
    const { group, parts } = instance.building;
    instance.building = null;
    if (this.models.get(instance.path) !== instance.record) return;   // released meanwhile
    instance.group = group;
    instance.parts = parts;
    instance.group.visible = false;
    this.scene.add(instance.group);
  }

  showAndHide(eye, camera, fogFar) {
    const radius = this.settings.value('lod.wmo_render_radius');
    const now = performance.now();
    camera.updateMatrixWorld();
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    for (const instance of this.instances.values()) {
      if (instance.group === null) continue;
      const distance = distanceToBox(eye, instance.placement.bounds);
      instance.group.visible = distance <= radius && distance <= fogFar;
      if (!instance.group.visible) continue;
      this.models.get(instance.path).lastUsed = now;
      const reach = Math.min(radius, fogFar);
      for (const part of instance.parts) {
        const sphere = part.sphere;
        part.object.visible = this.frustum.intersectsSphere(sphere)
          && camera.position.distanceTo(sphere.center) - sphere.radius <= reach;
      }
    }
  }

  // Called by the Residency: the model and all its instances go.
  release(record) {
    for (const instance of record.instances) {
      if (instance.group !== null) this.scene.remove(instance.group);
      instance.group = null;
      instance.parts = null;
      instance.building = null;
    }
    this.placing = this.placing.filter((instance) => instance.record !== record);
    record.model.dispose();
    this.models.delete(record.path);
  }

  stats() {
    const count = (state) => [...this.models.values()].filter((record) => record.state === state).length;
    let shown = 0;
    for (const instance of this.instances.values()) if (instance.group !== null && instance.group.visible) shown += 1;
    return {
      models: count('ready'),
      queued: this.modelQueue.queued,
      active: this.modelQueue.active,
      building: this.building.length + count('uploading') + this.placing.length,
      placements: this.instances.size,
      shown,
      failed: this.modelQueue.failed + this.placementQueue.failed,
    };
  }
}

// 3D distance from the eye to a world box [[min], [max]] (0 inside it).
export function distanceToBox(eye, [low, high]) {
  const dx = Math.max(low[0] - eye.x, 0, eye.x - high[0]);
  const dy = Math.max(low[1] - eye.y, 0, eye.y - high[1]);
  const dz = Math.max(low[2] - eye.z, 0, eye.z - high[2]);
  return Math.hypot(dx, dy, dz);
}
