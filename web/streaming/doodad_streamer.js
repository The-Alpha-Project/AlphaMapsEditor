// Owner of doodads around the camera: trees, fences and rocks placed on the
// terrain (MDDF, from the PlacementStore, kept once by unique_id) and the
// doodads inside placed WMOs (set 0 and the placement's set, added by the
// WmoStreamer). Each model (MdxModel) is loaded once and drawn as one
// InstancedMesh per part for all its placements. Settings (all live):
//
//   lod.doodad_preload_radius   models are loaded for instances inside it
//   lod.doodad_render_radius    instances are drawn inside it (and never beyond the fog)
//   spawns.load_doodads         terrain doodads on/off
//   spawns.load_wmo_doodads     doodads inside WMOs on/off
//   streaming.concurrency_doodads  simultaneous model fetches
//
// Which instances are drawn is recomputed when the camera has moved
// streaming.requeue_distance yards (not every frame), looking only at the
// grid cells (GRID_CELL yards) within the preload radius; models whose drawn
// instances must be rewritten are then rewritten a few per frame within
// streaming.attach_budget_ms (one replan over 41 000 instances took 6-12 ms
// in one frame). Loaded models stay; the Residency releases them past the
// memory budget.

import { Box3, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Sphere, Vector3 } from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { MdxModel } from '../mdx/mdx_model.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { LoadQueue } from './load_queue.js';

const MIN_CAPACITY = 16;
const GRID_CELL = 64;   // yards
const LIGHT_OUTSIDE = [1, 1, 1, 0];

export class DoodadStreamer {
  constructor({ scene, loader, catalog, settings, shared, wmoLight, memory, residency, textures, placements,
    firstDraws }) {
    Object.assign(this, { scene, loader, catalog, settings, shared, wmoLight, memory, residency, textures,
      placements, firstDraws });
    this.held = new Set();          // instanced meshes with instances, not yet allowed their first draw
    this.queue = new LoadQueue('doodads', 1);
    this.instances = new Map();   // key -> {key, path, kind, matrix, position (three.js axes), scale, light, distance}
    this.grid = new Map();        // cell key -> instances in it (three.js x, z)
    this.redraw = new Set();      // ready model records whose drawn instances must be rewritten
    this.models = new Map();      // path -> record
    this.building = [];
    this.seenVersion = -1;
    this.lastPlan = null;
    this.eyeThree = new Vector3();
    this.reach = 0;
    this.planning = null;   // a plan in progress
    this.applySettings();
  }

  applySettings() {
    this.queue.setConcurrency(this.settings.value('streaming.concurrency_doodads'));
    this.lastPlan = null;
    this.planning = null;
  }

  update(eye, fogFar) {
    if (this.placements.version !== this.seenVersion) this.addTerrainDoodads();
    const budget = this.settings.value('streaming.attach_budget_ms');
    if (this.planning === null && this.needsPlan(eye, fogFar)) this.plan(eye, fogFar);
    if (this.planning !== null) this.continuePlan(budget / 2);
    else this.drawSome(budget);
    this.releaseHeld();
    this.queue.pump();
    this.build(this.settings.value('streaming.attach_budget_ms'));
  }

  needsPlan(eye, fogFar) {
    if (this.lastPlan === null || this.lastPlan.fogFar !== fogFar) return true;
    return Math.hypot(eye.x - this.lastPlan.x, eye.y - this.lastPlan.y, eye.z - this.lastPlan.z)
      >= this.settings.value('streaming.requeue_distance');
  }

  // --- Instances ---------------------------------------------------------------

  addTerrainDoodads() {
    this.seenVersion = this.placements.version;
    for (const [id, placement] of this.placements.doodads) {
      const key = `t${id}`;
      if (this.instances.has(key)) continue;
      const matrix = new Matrix4().compose(new Vector3().fromArray(placement.translation),
        new Quaternion().fromArray(placement.rotation), new Vector3().setScalar(placement.scale));
      this.addInstance(key, placement.model, 'terrain', matrix, placement.scale, LIGHT_OUTSIDE);
    }
    this.lastPlan = null;
  }

  // doodads: WmoModel.doodads(set); world: the placed WMO's matrixWorld.
  addWmoDoodads(wmoId, world, doodads) {
    for (const doodad of doodads) {
      const matrix = new Matrix4().multiplyMatrices(world, doodad.matrix);
      const scale = new Vector3().setFromMatrixScale(matrix).x;
      const light = [doodad.color[0] / 255, doodad.color[1] / 255, doodad.color[2] / 255, 1];
      this.addInstance(`w${wmoId}:${doodad.index}`, doodad.model, 'wmo', matrix, scale, light);
    }
    this.lastPlan = null;
  }

  removeWmoDoodads(wmoId) {
    const prefix = `w${wmoId}:`;
    for (const [key, instance] of this.instances) {
      if (!key.startsWith(prefix)) continue;
      this.instances.delete(key);
      const cell = this.grid.get(instance.cell);
      cell.splice(cell.indexOf(instance), 1);
      const record = this.models.get(instance.path);
      if (record !== undefined) record.instances.delete(instance);
    }
    this.lastPlan = null;
  }

  addInstance(key, path, kind, matrix, scale, light) {
    if (this.instances.has(key)) return;
    const position = new Vector3().setFromMatrixPosition(matrix);
    const cell = cellKey(Math.floor(position.x / GRID_CELL), Math.floor(position.z / GRID_CELL));
    const instance = { key, path, kind, matrix, position, scale, light, distance: Infinity, cell };
    this.instances.set(key, instance);
    if (!this.grid.has(cell)) this.grid.set(cell, []);
    this.grid.get(cell).push(instance);
  }

  // The grid cells within radius of the eye (three.js axes), as arrays of instances.
  cellsNear(radius) {
    const found = [];
    const low = { x: Math.floor((this.eyeThree.x - radius) / GRID_CELL), z: Math.floor((this.eyeThree.z - radius) / GRID_CELL) };
    const high = { x: Math.floor((this.eyeThree.x + radius) / GRID_CELL), z: Math.floor((this.eyeThree.z + radius) / GRID_CELL) };
    for (let x = low.x; x <= high.x; x += 1) {
      for (let z = low.z; z <= high.z; z += 1) {
        const cell = this.grid.get(cellKey(x, z));
        if (cell !== undefined) found.push(cell);
      }
    }
    return found;
  }

  // --- Plan: what to load, what to draw ---------------------------------------------

  // A plan walks the cells near the eye a slice per frame; when it is through, every model's
  // drawn instances are known and the changed ones are queued for rewriting.
  plan(eye, fogFar) {
    this.lastPlan = { x: eye.x, y: eye.y, z: eye.z, fogFar };
    worldToThree(eye.x, eye.y, eye.z, this.eyeThree);
    const preload = this.settings.value('lod.doodad_preload_radius');
    this.planning = {
      preload,
      reach: Math.min(this.settings.value('lod.doodad_render_radius'), fogFar),
      show: { terrain: this.settings.value('spawns.load_doodads') === true,
        wmo: this.settings.value('spawns.load_wmo_doodads') === true },
      cells: this.cellsNear(preload),
      next: 0,
      visible: new Map(),   // record -> instances
    };
  }

  continuePlan(budgetMs) {
    const plan = this.planning;
    const started = performance.now();
    while (plan.next < plan.cells.length && performance.now() - started < budgetMs) {
      for (const instance of plan.cells[plan.next]) {
        if (!plan.show[instance.kind]) continue;
        instance.distance = instance.position.distanceTo(this.eyeThree);
        if (instance.distance > plan.preload) continue;
        const record = this.want(instance);
        if (!plan.visible.has(record)) plan.visible.set(record, []);
        plan.visible.get(record).push(instance);
      }
      plan.next += 1;
    }
    if (plan.next < plan.cells.length) return;
    this.planning = null;
    this.reach = plan.reach;
    for (const record of this.models.values()) {
      record.visible = plan.visible.get(record) || [];
      record.distance = record.visible.reduce((nearest, instance) => Math.min(nearest, instance.distance), Infinity);
      if (record.state === 'queued') this.queue.setPriority(record.path, record.distance);
      if (record.state !== 'ready') continue;
      if (record.visible.length > 0 || record.shown > 0) this.redraw.add(record);
      this.residency.update(record.key, { wanted: record.distance <= plan.preload, distance: record.distance,
        lastUsed: record.lastUsed });
    }
  }

  // Rewrite queued models' instances within the frame's budget (at least one model per frame).
  drawSome(budgetMs) {
    const started = performance.now();
    let done = 0;
    for (const record of this.redraw) {
      if (done > 0 && performance.now() - started >= budgetMs) break;
      this.redraw.delete(record);
      if (record.state === 'ready' && this.models.get(record.path) === record) this.draw(record, this.reach);
      done += 1;
    }
  }

  want(instance) {
    let record = this.models.get(instance.path);
    if (record === undefined) {
      record = { path: instance.path, key: `doodad ${instance.path}`, state: 'queued', model: null, meshes: [],
        capacity: 0, visible: [], instances: new Set(), distance: instance.distance, lastUsed: performance.now() };
      this.models.set(instance.path, record);
      this.queue.enqueue(instance.path, instance.distance, () => this.load(record));
    }
    record.instances.add(instance);
    return record;
  }

  // Write the drawn instances of a ready model into its instanced meshes.
  draw(record, reach) {
    const radius = record.model.radius;
    const drawn = record.visible.filter((instance) => instance.distance - radius * instance.scale <= reach);
    if (drawn.length > record.capacity) this.grow(record, drawn.length);
    for (const mesh of record.meshes) {
      const light = mesh.geometry.getAttribute('instanceLight');
      drawn.forEach((instance, index) => {
        mesh.setMatrixAt(index, instance.matrix);
        light.setXYZW(index, ...instance.light);
      });
      mesh.count = drawn.length;
      mesh.instanceMatrix.needsUpdate = true;
      light.needsUpdate = true;
      mesh.boundingSphere = boundsOf(drawn, mesh.geometry);
      mesh.visible = false;
      if (drawn.length > 0) this.held.add(mesh);
      else this.held.delete(mesh);
    }
    record.shown = drawn.length;
    if (drawn.length > 0) record.lastUsed = performance.now();
  }

  // Meshes with instances become visible once the first-draw budget lets them (at once after their first draw).
  releaseHeld() {
    for (const mesh of this.held) {
      if (!this.firstDraws.allow(mesh, mesh.userData.bytes)) continue;
      mesh.visible = true;
      this.held.delete(mesh);
    }
  }

  // InstancedMeshes with room for at least `count` instances (twice that, so growing is rare).
  grow(record, count) {
    const capacity = Math.max(MIN_CAPACITY, count * 2);
    for (const mesh of record.meshes) {
      this.scene.remove(mesh);
      this.held.delete(mesh);
      mesh.dispose();
    }
    record.meshes = record.model.parts.map((part) => {
      part.geometry.setAttribute('instanceLight', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
      const mesh = new InstancedMesh(part.geometry, part.material, capacity);
      mesh.userData.bytes = geometryBytes(part.geometry) + capacity * 80;   // geometry, matrices and light
      mesh.renderOrder = part.renderOrder;
      mesh.matrixAutoUpdate = false;   // at the origin: the instance matrices are world matrices
      this.scene.add(mesh);
      return mesh;
    });
    record.capacity = capacity;
  }

  // --- Loading -----------------------------------------------------------------

  async load(record) {
    record.state = 'loading';
    const url = `${this.catalog.base('models')}/${record.path}`;
    const data = await this.loader.request('model', { url }).catch((error) => {
      record.state = 'failed';
      throw error;
    });
    if (this.models.get(record.path) !== record) return;
    record.model = new MdxModel({ path: record.path, data, textures: this.textures, shared: this.shared.uniforms,
      wmoLight: this.wmoLight, memory: this.memory });
    record.state = 'building';
    this.building.push(record);
  }

  build(budgetMs) {
    const deadline = performance.now() + budgetMs;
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
    this.residency.add(record.key, { wanted: true, distance: record.distance, lastUsed: performance.now(),
      release: () => this.release(record) });
    this.redraw.add(record);
  }

  // Called by the Residency.
  release(record) {
    this.redraw.delete(record);
    for (const mesh of record.meshes) {
      this.scene.remove(mesh);
      this.held.delete(mesh);
      mesh.dispose();
    }
    record.model.dispose();
    this.models.delete(record.path);
  }

  stats() {
    let models = 0;
    let shown = 0;
    let building = this.building.length;
    for (const record of this.models.values()) {
      if (record.state === 'ready') {
        models += 1;
        shown += record.shown || 0;
      }
      if (record.state === 'textures') building += 1;
    }
    return { models, shown, instances: this.instances.size, queued: this.queue.queued, active: this.queue.active,
      building, failed: this.queue.failed };
  }
}

// The sphere around the drawn instances, for three.js's frustum culling of the whole InstancedMesh
// (no allocation per instance).
function boundsOf(drawn, geometry) {
  if (drawn.length === 0) return new Sphere(new Vector3(), 0);
  const local = geometry.boundingSphere;
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  const centre = new Vector3();
  for (const instance of drawn) {
    centre.copy(local.center).applyMatrix4(instance.matrix);
    const r = local.radius * instance.scale;
    low[0] = Math.min(low[0], centre.x - r); high[0] = Math.max(high[0], centre.x + r);
    low[1] = Math.min(low[1], centre.y - r); high[1] = Math.max(high[1], centre.y + r);
    low[2] = Math.min(low[2], centre.z - r); high[2] = Math.max(high[2], centre.z + r);
  }
  return new Box3(new Vector3(...low), new Vector3(...high)).getBoundingSphere(new Sphere());
}

function cellKey(x, z) {
  return `${x},${z}`;
}
