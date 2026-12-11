// Owner of WMO buildings around the camera: their instances (from the
// PlacementStore, kept once by unique_id), their models (one WmoModel per
// GLB, shared by all its placements) and which instances are drawn. A placed
// WMO hands its doodads (set 0 and its own set) to the DoodadStreamer. Distances are to the WMO's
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
// built a slice per frame and shown once their textures are in the pool;
// their meshes upload on their first visible draw.
// Each frame whole WMO groups outside the view, beyond lod.wmo_render_radius
// or beyond the fog's end are hidden, so three.js never walks the thousands
// of meshes of a far city.

import { streamingBudget } from './streaming_budget.js';
import { Box3, Frustum, Matrix4, Vector3 } from 'three';
import { WmoModel } from '../wmo/wmo_model.js';
import { dataIssues } from '../issues/data_issues.js';
import { LoadQueue } from './load_queue.js';

export class WmoStreamer {
  constructor({ scene, loader, catalog, settings, shared, wmoLight, memory, residency, textures, liquidMaterials,
    placements, doodads, firstDraws }) {
    Object.assign(this, { scene, loader, catalog, settings, shared, wmoLight, memory, residency, textures,
      liquidMaterials, placements, doodads, firstDraws });
    this.modelQueue = new LoadQueue('wmo', 1);
    this.seenVersion = -1;
    this.instances = new Map();     // unique_id -> {placement, distance, group, model path}
    // Portal culling (wmo/wmo_portals.js): whether a group of a placed WMO is reached; set by the WorldView.
    this.groupShown = () => true;
    this.version = 0;   // grows whenever a placed building appears or goes (units are linked to groups again)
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
    if (this.placements.version !== this.seenVersion) this.addPlacements();
    if (this.needsPlan(eye)) this.plan(eye);
    this.modelQueue.pump();
    const started = performance.now();
    this.build(streamingBudget.grant());   // the frame's shared streaming budget (streaming_budget.js)
    streamingBudget.spend(performance.now() - started);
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

  addPlacements() {
    this.seenVersion = this.placements.version;
    for (const [id, placement] of this.placements.wmos) {
      if (!this.instances.has(id)) this.instances.set(id, { placement, path: placement.model, distance: Infinity, group: null });
    }
    this.lastPlan = null;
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
    await dataIssues.ready;   // the groups without light (render.light_unlit_wmo_groups) are known before building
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
  // their textures.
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
      record.state = 'textures';
      record.model.ready.then(() => this.ready(record));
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
    const { group, parts, batches } = instance.building;
    instance.building = null;
    if (this.models.get(instance.path) !== instance.record) return;   // released meanwhile
    instance.group = group;
    instance.parts = parts;
    instance.batches = batches;
    instance.group.visible = false;
    this.scene.add(instance.group);
    this.version += 1;
    const placement = instance.placement;
    if (placement.fitBounds) placement.bounds = worldBox(group, parts);
    this.doodads.addWmoDoodads(placement.unique_id, group.matrixWorld, instance.record.model.doodads(placement.doodad_set));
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
        // Portal culling per WMO group; a group's liquid is a node of its own without a group index and goes
        // with its group (hidden with it as its child).
        const group = part.object.userData.wmoGroup;
        part.object.visible = (group === undefined || this.groupShown(instance.placement.unique_id, group))
          && this.frustum.intersectsSphere(sphere)
          && camera.position.distanceTo(sphere.center) - sphere.radius <= reach
          && this.firstDraws.allow(part.object, part.bytes);
      }
      if (instance.batches) instance.batches.update(this.firstDraws);   // merged batches (wmo/wmo_model.js)
    }
  }

  // Called by the Residency: the model and all its instances go.
  release(record) {
    this.version += 1;
    for (const instance of record.instances) {
      if (instance.group !== null) {
        this.scene.remove(instance.group);
        this.doodads.removeWmoDoodads(instance.placement.unique_id);
      }
      instance.group = null;
      instance.parts = null;
      instance.batches = null;
      instance.building = null;
    }
    this.placing = this.placing.filter((instance) => instance.record !== record);
    record.model.dispose();
    this.models.delete(record.path);
  }

  // A map switch: every model of this map goes, with its instances (released as the Residency would);
  // models still loading or building are dropped, and their results ignored when they arrive.
  dispose() {
    for (const record of [...this.models.values()]) {
      if (record.state === 'ready') {
        this.residency.remove(record.key);
        this.release(record);
      } else if (record.model) {
        record.model.dispose();
      }
      this.modelQueue.drop(record.path);
    }
    this.models.clear();
    this.instances.clear();
    this.building = [];
    this.placing = [];
  }

  stats() {
    const count = (state) => [...this.models.values()].filter((record) => record.state === state).length;
    let shown = 0;
    for (const instance of this.instances.values()) if (instance.group !== null && instance.group.visible) shown += 1;
    return {
      models: count('ready'),
      queued: this.modelQueue.queued,
      active: this.modelQueue.active,
      building: this.building.length + count('textures') + this.placing.length,
      placements: this.instances.size,
      shown,
      failed: this.modelQueue.failed + this.placements.failed,
    };
  }
}

// 3D distance from the eye to a world box [[min], [max]] (0 inside it).
// The world box (world axes, [[min x, y, z], [max x, y, z]]) of a placed WMO: its groups' own boxes (wmo/wmo_model.js
// userData.bounds) placed (the merged material batches span other placements and are left out).
function worldBox(group, parts) {
  group.updateMatrixWorld(true);
  const box = new Box3();
  for (const { object } of parts) {
    const bounds = object.userData.bounds;
    if (bounds === undefined) continue;
    box.union(new Box3().set(new Vector3().fromArray(bounds.min), new Vector3().fromArray(bounds.max))
      .applyMatrix4(object.matrixWorld));
  }
  return [[-box.max.z, -box.max.x, box.min.y], [-box.min.z, -box.min.x, box.max.y]];
}

export function distanceToBox(eye, [low, high]) {
  const dx = Math.max(low[0] - eye.x, 0, eye.x - high[0]);
  const dy = Math.max(low[1] - eye.y, 0, eye.y - high[1]);
  const dz = Math.max(low[2] - eye.z, 0, eye.z - high[2]);
  return Math.hypot(dx, dy, dz);
}
