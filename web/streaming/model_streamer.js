// Draws many placed copies of MDX model variants around the camera: each
// variant (MdxModel: a model with a display's textures and geosets) is loaded
// once and drawn as one InstancedMesh per part for all its instances. Its
// feeders (the DoodadStreamer, the SpawnStreamer) add and remove instances;
// this owns everything after that:
//
//   streamer.addInstance(key, variant, kind, matrix, scale, light, cull)
//       variant  {key, url, textures, geosets}: the same key means the same model, textures and geosets
//       kind     the feeder's kind of instance, shown or hidden as a whole (config.shows(kind))
//       matrix   world matrix (three.js axes); scale its uniform scale
//       light    instanceLight: [r, g, b, inside ? 1 : 0] (mdx/mdx_material.js)
//       cull     null, or {wmo, groups}: the instance belongs to these groups of a placed WMO and is drawn
//                only while the portal walk shows one of them (wmo/wmo_portals.js, applied by cull());
//                or 'link': the instance is linked to the WMO group it stands in by link() (units, terrain
//                doodads: the client's CMap::LinkEntity)
//   streamer.modelOf(variantKey)         the variant's MdxModel once it is ready, else null
//   streamer.readyVersion                grows whenever a variant becomes ready
//   streamer.moveInstance(key, matrix)   a new world matrix for one instance, written in place if drawn
//   streamer.setMotion(key, motion)      'walk', 'run' or null: the instance's rows in its bones texture (rowOf)
//   streamer.setState(key, state)        its stand or emote state ({name, mode} | undefined) changed while playing
//   instance.state                       {name, mode} or undefined: a unit's stand or emote state (step 3.8d), its
//                                        own rows while it stands (rowOf; set by the feeder after addInstance)
//   streamer.poseStates(seconds)         once per frame, playing or not: state rows new since the last frame at
//                                        their frozen pose (mdx/mdx_model.js posePending)
//   streamer.resetPoses()                play stopped: every ready model's skeleton and texture animations back to
//                                        their frozen pose (mdx/mdx_model.js resetPose)
//   streamer.refreshBounds()             once per frame after moves: the instanced meshes' bounds again
//   streamer.link(locate, version)       once per frame: links drawn 'link' instances, LINK_BUDGET_MS a frame,
//                                        again whenever version (the placed buildings) changed
//   streamer.cull(isShown)               once per frame, isShown(cull, position, radius): hides or shows drawn instances that have `cull`
//                                        in place (a zero matrix in their slot), without a rewrite
//   streamer.removeInstance(key), streamer.removeInstances(prefix)
//   streamer.update(eye, fogFar)        once per frame
//   streamer.invalidate()               replan on the next frame (settings or kinds changed)
//   instance.drawn                      whether the instance is drawn as a model right now
//   streamer.drawVersion                grows whenever the drawn instances changed
//
// Config (live values are read through functions every plan):
//   name, category        for logs, the load queue and GPU memory accounting
//   radii()               {preload, render}: variants are loaded for instances inside preload,
//                         instances drawn inside render (and never beyond the fog)
//   concurrency()         simultaneous model fetches
//   shows(kind)           whether instances of a kind are shown
//   still(instance)       optional: whether an instance keeps its still pose while playing
//   relight(instance, found)  optional: after link() placed a 'link' instance (found: locate's result or null),
//                         its new instanceLight, or undefined to keep it (streaming/spawn_streamer.js)
//
// Which instances are drawn is recomputed when the camera has moved
// streaming.requeue_distance yards (not every frame), looking only at the
// grid cells (GRID_CELL yards) within the preload radius, a slice per frame;
// variants whose drawn instances must be rewritten are then rewritten a few per
// frame within streaming.attach_budget_ms (one replan over 41 000 doodads took
// 6-12 ms in one frame). Loaded variants stay; the Residency releases them past
// the memory budget.

import { streamingBudget } from './streaming_budget.js';
import { dataIssues } from '../issues/data_issues.js';
import { Box3, InstancedBufferAttribute, InstancedMesh, Matrix4, Sphere, Vector3 } from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { MdxModel, MOTIONS } from '../mdx/mdx_model.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { LoadQueue } from './load_queue.js';

const MIN_CAPACITY = 16;
const HIDDEN = new Matrix4().makeScale(0, 0, 0);   // a culled instance's slot: nothing is rasterised
const LINK_BUDGET_MS = 0.5;   // linking instances to WMO groups, per frame and streamer
const SKELETON_INTERVAL_MS = 33;   // a skeleton is posed at most 30 times a second while playing
const GRID_CELL = 64;   // yards

export class ModelStreamer {
  constructor({ scene, loader, settings, shared, wmoLight, memory, residency, textures, particles, firstDraws,
    config }) {
    Object.assign(this, { scene, loader, settings, shared, wmoLight, memory, residency, textures, particles,
      firstDraws, config });
    this.held = new Set();          // instanced meshes with instances, not yet allowed their first draw
    this.moved = new Set();         // records whose drawn instances moved this frame (refreshBounds)
    this.queue = new LoadQueue(config.name, 1);
    this.instances = new Map();   // key -> {key, variant, kind, matrix, position (three.js axes), scale, light,
    //                                       distance, cell, drawn}
    this.grid = new Map();        // cell key -> instances in it (three.js x, z)
    this.redraw = new Set();      // ready variant records whose drawn instances must be rewritten
    this.models = new Map();      // variant key -> record
    this.building = [];
    this.lastPlan = null;
    this.eyeThree = new Vector3();
    this.reach = 0;
    this.planning = null;   // a plan in progress
    this.drawVersion = 0;
    this.readyVersion = 0;
  }

  invalidate() {
    this.lastPlan = null;
    this.planning = null;
  }

  update(eye, fogFar) {
    this.queue.setConcurrency(this.config.concurrency());
    // The frame's shared streaming budget (streaming_budget.js): planning or writing first, building with the rest.
    const budget = streamingBudget.grant();
    const started = performance.now();
    if (this.planning === null && this.needsPlan(eye, fogFar)) this.plan(eye, fogFar);
    if (this.planning !== null) this.continuePlan(budget / 2);
    else this.drawSome(budget / 2);
    this.releaseHeld();
    this.queue.pump();
    this.build(Math.max(budget - (performance.now() - started), 0));
    streamingBudget.spend(performance.now() - started);
  }

  needsPlan(eye, fogFar) {
    if (this.lastPlan === null || this.lastPlan.fogFar !== fogFar) return true;
    return Math.hypot(eye.x - this.lastPlan.x, eye.y - this.lastPlan.y, eye.z - this.lastPlan.z)
      >= this.settings.value('streaming.requeue_distance');
  }

  // --- Instances ---------------------------------------------------------------

  addInstance(key, variant, kind, matrix, scale, light, cull = null) {
    if (this.instances.has(key)) return;
    const position = new Vector3().setFromMatrixPosition(matrix);
    const cell = cellKey(Math.floor(position.x / GRID_CELL), Math.floor(position.z / GRID_CELL));
    const linked = cull === 'link';
    const instance = { key, variant, kind, matrix, position, scale, light, distance: Infinity, cell, drawn: false,
      cull: linked ? null : cull, linked, linkVersion: -1, hidden: false, slot: -1 };
    this.instances.set(key, instance);
    if (!this.grid.has(cell)) this.grid.set(cell, []);
    this.grid.get(cell).push(instance);
    this.lastPlan = null;
  }

  removeInstance(key) {
    const instance = this.instances.get(key);
    if (instance === undefined) return;
    this.instances.delete(key);
    const cell = this.grid.get(instance.cell);
    cell.splice(cell.indexOf(instance), 1);
    const record = this.models.get(instance.variant.key);
    if (record !== undefined) record.instances.delete(instance);
    this.lastPlan = null;
  }

  removeInstances(prefix) {
    for (const key of [...this.instances.keys()]) {
      if (key.startsWith(prefix)) this.removeInstance(key);
    }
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

  // A plan walks the cells near the eye a slice per frame; when it is through, every variant's
  // drawn instances are known and the changed ones are queued for rewriting.
  plan(eye, fogFar) {
    this.lastPlan = { x: eye.x, y: eye.y, z: eye.z, fogFar };
    worldToThree(eye.x, eye.y, eye.z, this.eyeThree);
    const { preload, render } = this.config.radii();
    this.planning = {
      preload,
      reach: Math.min(render, fogFar),
      cells: this.cellsNear(preload),
      shown: new Map(),     // kind -> bool, asked once per plan
      next: 0,
      visible: new Map(),   // record -> instances
    };
  }

  continuePlan(budgetMs) {
    const plan = this.planning;
    const started = performance.now();
    while (plan.next < plan.cells.length && performance.now() - started < budgetMs) {
      for (const instance of plan.cells[plan.next]) {
        if (!plan.shown.has(instance.kind)) plan.shown.set(instance.kind, this.config.shows(instance.kind));
        if (!plan.shown.get(instance.kind)) continue;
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
      if (record.state === 'queued') this.queue.setPriority(record.key, record.distance);
      if (record.state !== 'ready') continue;
      if (record.visible.length > 0 || record.shown > 0) this.redraw.add(record);
      this.residency.update(record.residencyKey, { wanted: record.distance <= plan.preload,
        distance: record.distance, lastUsed: record.lastUsed });
    }
  }

  // Rewrite queued variants' instances within the frame's budget (at least one per frame).
  drawSome(budgetMs) {
    const started = performance.now();
    let done = 0;
    for (const record of this.redraw) {
      if (done > 0 && performance.now() - started >= budgetMs) break;
      this.redraw.delete(record);
      if (record.state === 'ready' && this.models.get(record.key) === record) this.draw(record, this.reach);
      done += 1;
    }
  }

  want(instance) {
    const variant = instance.variant;
    let record = this.models.get(variant.key);
    if (record === undefined) {
      record = { key: variant.key, variant, residencyKey: `${this.config.name} ${variant.key}`, state: 'queued',
        model: null, meshes: [], capacity: 0, visible: [], drawn: [], instances: new Set(),
        distance: instance.distance, lastUsed: performance.now() };
      this.models.set(variant.key, record);
      this.queue.enqueue(variant.key, instance.distance, () => this.load(record));
    }
    record.instances.add(instance);
    return record;
  }

  // Write the drawn instances of a ready variant into its instanced meshes.
  draw(record, reach) {
    const radius = record.model.radius;
    const drawn = record.visible.filter((instance) => instance.distance - radius * instance.scale <= reach
      && this.instances.get(instance.key) === instance);
    this.setDrawn(record, drawn);
    if (drawn.length > record.capacity) this.grow(record, drawn.length);
    const model = record.model;
    // Each instance's row of the bones texture (rowOf): its motion and phase clock, or the still pose.
    const phaseFor = (instance) => rowOf(instance, model, this.stillOf(instance));
    model.usedClocks = new Set(drawn.map(phaseFor).filter((row) => row !== model.stillRow));
    for (const mesh of record.meshes) {
      const light = mesh.geometry.getAttribute('instanceLight');
      const phase = mesh.geometry.getAttribute('instancePhase');
      drawn.forEach((instance, index) => {
        instance.slot = index;
        mesh.setMatrixAt(index, instance.hidden ? HIDDEN : instance.matrix);
        light.setXYZW(index, ...instance.light);
        if (phase !== undefined) phase.setX(index, phaseFor(instance));
      });
      if (phase !== undefined) phase.needsUpdate = true;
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

  modelOf(variantKey) {
    const record = this.models.get(variantKey);
    return record !== undefined && record.state === 'ready' ? record.model : null;
  }

  moveInstance(key, matrix) {
    const instance = this.instances.get(key);
    if (instance === undefined) return;
    instance.matrix = matrix;
    instance.position.setFromMatrixPosition(matrix);
    const record = this.models.get(instance.variant.key);
    if (!instance.drawn || record === undefined || record.drawn[instance.slot] !== instance) return;
    for (const mesh of record.meshes) {
      mesh.setMatrixAt(instance.slot, instance.hidden ? HIDDEN : matrix);
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.moved.add(record);
  }

  // An instance's light (instanceLight), written in place into its slot when it changed.
  setLight(instance, light) {
    if (light.every((value, index) => value === instance.light[index])) return;
    instance.light = light;
    const record = this.models.get(instance.variant.key);
    if (!instance.drawn || record === undefined || record.drawn[instance.slot] !== instance) return;
    for (const mesh of record.meshes) {
      const attribute = mesh.geometry.getAttribute('instanceLight');
      attribute.setXYZW(instance.slot, ...light);
      attribute.needsUpdate = true;
    }
  }

  // An instance's motion ('walk', 'run' or null: standing), written in place into its row (rowOf).
  setMotion(key, motion) {
    const instance = this.instances.get(key);
    if (instance === undefined || instance.motion === motion) return;
    instance.motion = motion;
    this.writeRow(instance);
  }

  // An instance's stand or emote state ({name, mode} or undefined), as setMotion: a walker playing the emote of
  // a path point while it stops there (movement/npc_walkers.js).
  setState(key, state) {
    const instance = this.instances.get(key);
    if (instance === undefined || instance.state === state) return;
    instance.state = state;
    this.writeRow(instance);
  }

  writeRow(instance) {
    const record = this.models.get(instance.variant.key);
    if (!instance.drawn || record === undefined || record.drawn[instance.slot] !== instance) return;
    const row = rowOf(instance, record.model, this.stillOf(instance));
    if (row !== record.model.stillRow && record.model.usedClocks !== null) record.model.usedClocks.add(row);
    for (const mesh of record.meshes) {
      const phase = mesh.geometry.getAttribute('instancePhase');
      if (phase === undefined) continue;
      phase.setX(instance.slot, row);
      phase.needsUpdate = true;
    }
  }

  // Once per frame after instances moved: the instanced meshes' bounds around their instances again, so a
  // walker is not culled where its spawn's bounds end.
  refreshBounds() {
    for (const record of this.moved) {
      for (const mesh of record.meshes) mesh.boundingSphere = boundsOf(record.drawn, mesh.geometry);
    }
    this.moved.clear();
  }

  stillOf(instance) {
    return this.config.still ? this.config.still(instance) : false;
  }

  // The play key: every ready variant with something to move and drawn within `radius` yards moves (texture
  // animations, particles; mdx/mdx_model.js animate).
  // budget: {left: ms}, shared by the streamers this frame, for posing skeletons.
  animate(seconds, step, radius, budget, only = null) {   // only: a set of variant keys (playing one NPC)
    const skeletons = [];
    const now = performance.now();
    for (const [variant, record] of this.models) {
      if (only !== null && !only.has(variant)) continue;
      if (record.state !== 'ready' || record.shown === 0 || record.distance > radius) continue;
      const model = record.model;
      if (model.moves) model.animate(seconds, step);
      if (model.bones === null) continue;
      if (model.animation === null) {
        this.requestAnimation(record);
        continue;
      }
      if (now - model.lastAnimated >= SKELETON_INTERVAL_MS) skeletons.push(model);
    }
    // Skeletons within the frame's shared budget, the longest waiting first; the rest keep their last pose a frame
    // longer. Only the clocks drawn instances use are posed.
    skeletons.sort((a, b) => a.lastAnimated - b.lastAnimated);
    for (const model of skeletons) {
      if (budget.left <= 0) break;
      const started = performance.now();
      model.animateSkeleton(seconds, model.usedClocks);
      model.lastAnimated = now;
      budget.left -= performance.now() - started;
    }
  }

  // State rows made since the last frame (instances that sit, sleep, kneel, lie dead or hold an emote) posed at
  // their frozen pose, or at `seconds` once something played (mdx/mdx_model.js posePending). Cheap when none.
  poseStates(seconds) {
    for (const record of this.models.values()) {
      if (record.state !== 'ready' || record.model.frozenRows.size === 0 || record.model.bones === null) continue;
      if (record.model.animation === null) this.requestAnimation(record);
      else record.model.posePending(seconds);
    }
  }

  resetPoses() {
    for (const record of this.models.values()) if (record.state === 'ready') record.model.resetPose();
  }

  requestAnimation(record) {
    const model = record.model;
    if (model.animationRequested) return;
    model.animationRequested = true;
    this.loader.request('animation', { url: record.variant.url })
      .then((animation) => { model.animation = animation; }, () => {});
  }

  // locate(position) -> {wmo, groups} or null: the group a drawn 'link' instance stands in.
  link(locate, version) {
    const started = performance.now();
    for (const record of this.models.values()) {
      for (const instance of record.drawn) {
        if (!instance.linked || instance.linkVersion === version) continue;
        if (performance.now() - started > LINK_BUDGET_MS) return;
        instance.cull = locate(instance.position);
        instance.linkVersion = version;
        const light = this.config.relight === undefined ? undefined : this.config.relight(instance, instance.cull);
        if (light !== undefined) this.setLight(instance, light);
      }
    }
  }

  // Portal culling: isShown(instance) for every drawn instance with `cull`; a change rewrites only its slot.
  cull(isShown) {
    for (const record of this.models.values()) {
      if (record.state !== 'ready' || record.drawn.length === 0) continue;
      let changed = false;
      for (const instance of record.drawn) {
        // No group (outside, or a walker that came out of a building): shown, clearing an earlier hide.
        const hidden = instance.cull === null ? false
          : !isShown(instance.cull, instance.position, record.model.radius * instance.scale);
        if (hidden === instance.hidden) continue;
        instance.hidden = hidden;
        changed = true;
        for (const mesh of record.meshes) mesh.setMatrixAt(instance.slot, hidden ? HIDDEN : instance.matrix);
      }
      if (changed) for (const mesh of record.meshes) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  setDrawn(record, drawn) {
    for (const instance of record.drawn) instance.drawn = false;
    for (const instance of drawn) instance.drawn = true;
    record.drawn = drawn;
    this.drawVersion += 1;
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
    this.removeMeshes(record);
    record.meshes = record.model.parts.map((part) => {
      part.geometry.setAttribute('instanceLight', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
      if (part.skinned) {
        part.geometry.setAttribute('instancePhase', new InstancedBufferAttribute(new Float32Array(capacity), 1));
      }
      const mesh = new InstancedMesh(part.geometry, part.material, capacity);
      mesh.userData.bytes = geometryBytes(part.geometry) + capacity * 80;   // geometry, matrices and light
      mesh.renderOrder = part.renderOrder;
      mesh.matrixAutoUpdate = false;   // at the origin: the instance matrices are world matrices
      this.scene.add(mesh);
      return mesh;
    });
    record.capacity = capacity;
  }

  removeMeshes(record) {
    for (const mesh of record.meshes) {
      this.scene.remove(mesh);
      this.held.delete(mesh);
      mesh.dispose();
    }
    record.meshes = [];
  }

  // --- Loading -----------------------------------------------------------------

  async load(record) {
    record.state = 'loading';
    const data = await this.loader.request('model', { url: record.variant.url, rule: record.variant.rule || null }).catch((error) => {
      record.state = 'failed';
      dataIssues.note('model_failed', record.variant.url, { error: String(error) });
      throw error;
    });
    if (this.models.get(record.key) !== record) return;
    record.model = new MdxModel({ path: record.variant.url, data, textures: this.textures,
      shared: this.shared.uniforms, wmoLight: this.wmoLight, memory: this.memory, particles: this.particles,
      category: this.config.category, clocks: this.settings.value('render.play_clocks'),
      variant: record.variant });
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
    if (this.models.get(record.key) !== record) return;
    record.state = 'ready';
    this.readyVersion += 1;
    this.residency.add(record.residencyKey, { wanted: true, distance: record.distance, lastUsed: performance.now(),
      release: () => this.release(record) });
    this.redraw.add(record);
  }

  // Called by the Residency.
  release(record) {
    this.redraw.delete(record);
    this.setDrawn(record, []);
    this.removeMeshes(record);
    record.model.dispose();
    this.models.delete(record.key);
  }

  // A map switch: every variant goes (ready ones as the Residency would release them); loads and builds
  // still running are dropped, and their results ignored when they arrive.
  dispose() {
    for (const record of [...this.models.values()]) {
      if (record.state === 'ready') {
        this.residency.remove(record.residencyKey);
        this.release(record);
      } else {
        this.removeMeshes(record);
        if (record.model) record.model.dispose();
      }
      this.queue.drop(record.key);
    }
    this.models.clear();
    this.instances.clear();
    this.grid.clear();
    this.redraw.clear();
    this.held.clear();
    this.building = [];
    this.planning = null;
  }

  // Whether a variant failed to load (its instances need another way to show).
  failed(variantKey) {
    const record = this.models.get(variantKey);
    return record !== undefined && record.state === 'failed';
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

// An instance's row of its model's bones texture (mdx/mdx_model.js): the still row, or its motion's block
// (standing, walking, running) at its phase clock; standing with a stand or emote state, that state's block
// (Stand when the model lacks the animation).
export function rowOf(instance, model, still = false) {
  if (still) return model.stillRow;
  const phase = phaseOf(instance.key, model.clocks);
  if (!instance.motion && instance.state !== undefined) {
    const base = model.stateRow(instance.state);
    if (base !== null) return base + phase;
  }
  const block = instance.motion ? Math.max(0, MOTIONS.indexOf(instance.motion)) : 0;
  return block * model.clocks + phase;
}

// An instance's phase clock (0 .. clocks - 1), stable for its key, so a crowd is spread over the clocks.
export function phaseOf(key, clocks) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return (hash >>> 0) % Math.max(1, clocks);
}

function cellKey(x, z) {
  return `${x},${z}`;
}
