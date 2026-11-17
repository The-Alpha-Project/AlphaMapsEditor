// One WMO model on the GPU, built from a decoded 'model' job: a template
// group (WMO-local, glTF axes = three.js axes) whose geometry, materials and
// textures every placed instance shares. The loader worker has already
// merged, per WMO group, the batches drawn with the same material into one
// mesh (the client draws them one after another anyway) and packed all
// arrays into one buffer; the geometries here are views into it. Building
// runs in slices (step()), so a model with hundreds of groups, like
// Stormwind, never takes a whole frame. Every group node keeps its box in
// userData.bounds, so the streamer can cull whole groups.
//
//   model = new WmoModel(...); while (!model.step(deadline)) {...}   then await model.ready
//   placed = model.instance(placement); while (!placed.step(deadline)) {...}   placed.group, placed.parts
//   placed.batches.update(budget)   once per frame after the groups' visibility is set (merged batches)
//   model.dispose()
//
// Merged batches (step 3.6, item 2): a material used by several groups is also drawn as one mesh per batch, a
// chunk of those groups lying near each other (at most MAX_BATCH_BYTES of vertex data, so its first upload
// fits the first-draw budget). The batch's vertices are the groups' meshes one after another; each placed copy
// has its own index buffer holding only its shown groups' triangles, rewritten when that set changes, so
// portal culling and culling per group work as before. Until a batch is first drawn (streaming.first_draw_mb,
// renderer/first_draw_budget.js) its groups' own meshes draw; then those are hidden and the batch draws. The
// groups' own meshes stay for raycasts (floors, wmo/wmo_portals.js). Stormwind: about 1 260 meshes in view
// from its gate, 428 materials, of which 60 are shared by several groups.

import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, Matrix4, Mesh, Quaternion, Sphere, Vector3 }
  from 'three';
import { DOODAD_FLOATS } from '../models/mesh_table.js';
import { packedGeometry, unpackModel } from '../models/packed_geometry.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { CLAMP } from '../renderer/texture_pool.js';
import { createWmoMaterial } from './wmo_material.js';
import { portalGroupsOf } from './wmo_portals.js';
import { dataIssues } from '../issues/data_issues.js';

const MAX_BATCH_BYTES = 2 * 1024 * 1024;   // vertex data per merged batch (its first upload, at most)
const BATCH_CELL = 64;                     // yards: groups are ordered by cell so a batch's groups lie together


export class WmoModel {
  // data: {buffer, table, bounds, meta (JSON string), doodads, doodadModel} from the loader worker.
  constructor({ path, data, textures, shared, wmoLight, liquidMaterials, memory }) {
    Object.assign(this, { path, textures, shared, wmoLight, liquidMaterials, memory });
    this.data = data;
    const { rows, meta } = unpackModel(data);
    this.meta = meta;
    this.portalGroups = portalGroupsOf(meta);   // group index -> {flags, portalStart, portalCount}
    this.meshesOfNode = new Map();  // node index -> mesh rows
    for (const entry of rows) {
      if (!this.meshesOfNode.has(entry.fields.node)) this.meshesOfNode.set(entry.fields.node, []);
      this.meshesOfNode.get(entry.fields.node).push(entry);
    }
    this.template = new Group();
    this.template.name = path;
    this.materials = new Map();     // key -> ShaderMaterial
    this.acquired = [];             // ModelTextures entries to release
    this.geometries = [];
    this.bytes = 0;
    this.pending = this.meta.roots.map((root) => ({ index: root, parent: this.template }));
    this.ready = null;              // set when building is done: resolves when every texture has loaded
    this.instances = 0;
    this.ownMeshes = [];            // {mesh, key, group}: group meshes drawn with this model's materials
    this.batches = null;            // merged batches, planned once the groups are built
    this.batchQueue = [];
    this.instanceGeometries = new Set();   // each placed copy's batch geometries (their own index buffers)
  }

  get meshes() {
    const meshes = [];
    this.template.traverse((object) => { if (object.isMesh) meshes.push(object); });
    return meshes;
  }

  // Build nodes until the deadline (performance.now()); true when the template is complete.
  step(deadline) {
    while (this.pending.length > 0) {
      const { index, parent } = this.pending.shift();
      parent.add(this.buildNode(index));
      if (performance.now() >= deadline) break;
    }
    if (this.pending.length > 0) return false;
    if (this.batches === null) this.planBatches();
    while (this.batchQueue.length > 0) {
      this.buildBatch(this.batchQueue.shift());
      if (performance.now() >= deadline) return false;
    }
    if (this.ready === null) this.finish();
    return true;
  }

  // The merged batches: per material key the groups using it, ordered by cell, cut at MAX_BATCH_BYTES; a batch
  // of one group gains nothing and is left out.
  planBatches() {
    const byKey = new Map();
    for (const entry of this.ownMeshes) {
      if (!byKey.has(entry.key)) byKey.set(entry.key, []);
      byKey.get(entry.key).push(entry);
    }
    this.batches = [];
    for (const entries of byKey.values()) {
      if (entries.length < 2) continue;
      entries.sort((a, b) => a.cell - b.cell || a.group - b.group);
      let chunk = [];
      let bytes = 0;
      const close = () => {
        if (chunk.length >= 2) this.batches.push({ entries: chunk, bytes });
        chunk = [];
        bytes = 0;
      };
      for (const entry of entries) {
        const size = geometryBytes(entry.mesh.geometry);
        if (chunk.length > 0 && bytes + size > MAX_BATCH_BYTES) close();
        chunk.push(entry);
        bytes += size;
      }
      close();
    }
    this.batchQueue = [...this.batches];
  }

  // One batch's vertices (its groups' meshes one after another) and its full index, with each group's range.
  buildBatch(batch) {
    const first = batch.entries[0].mesh.geometry;
    const names = Object.keys(first.attributes);
    let vertices = 0;
    let indices = 0;
    for (const { mesh } of batch.entries) {
      vertices += mesh.geometry.getAttribute('position').count;
      indices += mesh.geometry.index.count;
    }
    const geometry = new BufferGeometry();
    for (const name of names) {
      const source = first.getAttribute(name);
      const array = new source.array.constructor(vertices * source.itemSize);
      let at = 0;
      for (const { mesh } of batch.entries) {
        const part = mesh.geometry.getAttribute(name);
        array.set(part.array.subarray(0, part.count * part.itemSize), at);
        at += part.count * part.itemSize;
      }
      geometry.setAttribute(name, new BufferAttribute(array, source.itemSize, source.normalized));
    }
    const index = new Uint32Array(indices);
    const ranges = new Map();   // group -> [start, count] in index
    let base = 0;
    let at = 0;
    for (const { mesh, group } of batch.entries) {
      const part = mesh.geometry.index.array;
      const count = mesh.geometry.index.count;
      for (let i = 0; i < count; i += 1) index[at + i] = part[i] + base;
      ranges.set(group, [at, count]);
      at += count;
      base += mesh.geometry.getAttribute('position').count;
    }
    batch.geometry = geometry;
    batch.index = index;
    batch.ranges = ranges;
    batch.material = batch.entries[0].mesh.material;
    this.geometries.push(geometry);
    this.bytes += geometryBytes(geometry);
  }

  finish() {
    this.memory.add('wmo', this.bytes);
    this.ready = Promise.all(this.acquired.map((texture) => this.textures.ready(texture)));
  }

  buildNode(index) {
    const node = this.meta.nodes[index];
    const group = new Group();
    group.name = node.name || `node ${index}`;
    if (node.translation) group.position.fromArray(node.translation);
    if (node.rotation) group.quaternion.fromArray(node.rotation);
    if (node.scale) group.scale.fromArray(node.scale);
    const extras = node.extras || {};
    if (extras.group !== undefined) group.userData.wmoGroup = extras.group;
    const rows = this.meshesOfNode.get(index) || [];
    if (rows.length > 0) {
      const bounds = new Box3();
      for (const { row, fields } of rows) {
        const geometry = this.geometry(row, fields);
        bounds.union(geometry.boundingBox);
        // a group without light (data issue wmo_group_without_light): materials of its own, for
        // render.light_unlit_wmo_groups (wmo/wmo_material.js noLight)
        const noLight = fields.interior === 1 && extras.group !== undefined
          && dataIssues.withoutLight(this.path, extras.group);
        const material = extras.liquid === undefined
          ? this.material(fields, noLight)
          : this.liquidMaterials.wmo(extras);
        const mesh = new Mesh(geometry, material);
        // The light map under a unit standing on this mesh (lights/entity_light.js, wmo/wmo_portals.js locateAt).
        if (fields.interior === 1 && fields.lightmap >= 0 && fields.uv1 >= 0) {
          mesh.userData.lightmap = this.meta.lightmaps[fields.lightmap];
        }
        if (extras.liquid === undefined && extras.group !== undefined) {
          const center = geometry.boundingBox.getCenter(new Vector3());
          const cell = Math.floor(center.x / BATCH_CELL) * 4096 + Math.floor(center.z / BATCH_CELL);
          this.ownMeshes.push({ mesh, key: this.materialKey(fields, noLight), group: extras.group, cell });
        }
        if (extras.liquid !== undefined) {
          mesh.renderOrder = 1;
          mesh.userData.liquidKind = extras.liquid;   // 'water', 'magma', 'slime' (liquid/camera_liquid.js)
        }
        group.add(mesh);
      }
      group.userData.bounds = { min: bounds.min.toArray(), max: bounds.max.toArray() };
    }
    for (const child of node.children || []) this.pending.push({ index: child, parent: group });
    return group;
  }

  geometry(row, fields) {
    const geometry = packedGeometry(this.data, row, fields);
    this.geometries.push(geometry);
    this.bytes += geometryBytes(geometry);
    return geometry;
  }

  // The doodads the client shows for a placement: set 0 (the global set) and the placement's set.
  // Each: {model (GLB path), matrix (WMO-local, three.js axes), color [r, g, b, a] 0..255,
  // interior: lit as inside (referenced by an interior group) or by the sun}.
  doodads(doodadSet) {
    const sets = this.meta.doodadSets;
    const chosen = [sets[0], doodadSet > 0 ? sets[doodadSet] : undefined].filter((set) => set !== undefined);
    const values = this.data.doodads;
    const result = [];
    for (const set of chosen) {
      for (let index = set.start; index < set.start + set.count && index < this.data.doodadModel.length; index += 1) {
        const model = this.data.doodadModel[index];
        if (model < 0) continue;
        const v = values.subarray(index * DOODAD_FLOATS, (index + 1) * DOODAD_FLOATS);
        const matrix = new Matrix4().compose(new Vector3(v[0], v[1], v[2]), new Quaternion(v[3], v[4], v[5], v[6]),
          new Vector3(v[7], v[7], v[7]));
        result.push({ model: this.meta.doodadModels[model], matrix, color: [v[8], v[9], v[10], v[11]],
          interior: v[12] > 0.5, index, groups: (this.meta.doodadGroups || [])[index] || [],
          inside: this.groupsContaining(v[0], v[1], v[2]) });
      }
    }
    return result;
  }

  // The groups whose box holds a point (WMO-local, glTF axes): an editor rule for portal culling, see
  // wmo/wmo_portals.js (doodads listed under a room they do not hang in).
  groupsContaining(x, y, z) {
    if (this.groupBoxes === undefined) {
      this.groupBoxes = [];
      this.template.traverse((node) => {
        if (node.userData.wmoGroup !== undefined && node.userData.bounds !== undefined) {
          this.groupBoxes.push({ group: node.userData.wmoGroup, ...node.userData.bounds });
        }
      });
    }
    return this.groupBoxes.filter(({ min, max }) => x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1]
      && z >= min[2] && z <= max[2]).map(({ group }) => group);
  }

  materialKey(fields, noLight = false) {
    return `${fields.material}|${fields.interior}|${fields.lightmap}|${fields.uv1 >= 0}|${fields.mocv >= 0}${
      noLight ? '|nolight' : ''}`;
  }

  material(fields, noLight = false) {
    const key = this.materialKey(fields, noLight);
    let material = this.materials.get(key);
    if (material !== undefined) return material;
    const gltf = this.meta.materials[fields.material];
    const textureInfo = gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorTexture;
    let map = null;
    if (textureInfo !== undefined) {
      const source = this.meta.textures[textureInfo.index];
      map = this.acquire(source.url, source.wrapS, source.wrapT);
    }
    const interior = fields.interior === 1;
    const lightmap = interior && fields.lightmap >= 0
      ? this.acquire(this.meta.lightmaps[fields.lightmap], CLAMP, CLAMP) : null;
    material = createWmoMaterial(this.shared, this.wmoLight, gltf, {
      map, lightmap, interior, hasUv1: fields.uv1 >= 0, hasMocv: fields.mocv >= 0, ambient: this.meta.ambient,
      noLight,
    });
    this.materials.set(key, material);
    return material;
  }

  acquire(url, wrapS, wrapT) {
    const entry = this.textures.acquire(url, wrapS, wrapT);
    this.acquired.push(entry);
    return entry;
  }

  // A placed copy sharing geometry, materials and textures with the template, built in slices
  // like the template (a city has thousands of objects): call step(deadline) until it returns true,
  // then use group and parts (the world sphere of every WMO group, for culling whole groups).
  instance(placement) {
    const group = new Group();
    group.name = `${this.path} ${placement.unique_id}`;
    group.position.fromArray(placement.translation);
    group.quaternion.fromArray(placement.rotation);
    group.scale.setScalar(placement.scale);
    group.matrixAutoUpdate = false;
    group.updateMatrix();
    const pending = this.template.children.map((child) => [child, group]);
    const parts = [];
    const copies = new Map();   // template object -> its copy in this placement
    this.instances += 1;
    const placed = { group, parts, batches: null, step: null };
    placed.step = (deadline) => {
      while (pending.length > 0) {
        const [source, parent] = pending.shift();
        const copy = source.clone(false);   // a Mesh copy shares geometry and material
        copy.matrixAutoUpdate = false;
        copy.updateMatrix();
        parent.add(copy);
        copies.set(source, copy);
        for (const child of source.children) pending.push([child, copy]);
        if (performance.now() >= deadline) return false;
      }
      placed.batches = new PlacedBatches(this, group, copies);
      group.updateMatrixWorld(true);
      // Placed once and never moved: the scene's per-frame matrix walk skips the whole subtree.
      group.matrixWorldAutoUpdate = false;
      group.traverse((object) => {
        const bounds = object.userData.bounds;
        if (bounds === undefined) return;
        const box = new Box3(new Vector3().fromArray(bounds.min), new Vector3().fromArray(bounds.max));
        let bytes = 0;   // the group's geometry, for the first-draw budget
        for (const child of object.children) if (child.isMesh) bytes += geometryBytes(child.geometry);
        parts.push({ object, bytes, sphere: box.applyMatrix4(object.matrixWorld).getBoundingSphere(new Sphere()) });
      });
      return true;
    };
    return placed;
  }

  dispose() {
    for (const geometry of this.instanceGeometries) geometry.dispose();
    this.instanceGeometries.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    for (const entry of this.acquired) this.textures.release(entry);
    if (this.ready !== null) this.memory.remove('wmo', this.bytes);
    this.geometries = [];
    this.materials.clear();
    this.acquired = [];
  }
}

// One placement's merged batches (see the top): per batch a mesh sharing the model's batch vertices, with an index
// buffer of its own holding the triangles of the batch's groups shown now.
class PlacedBatches {
  constructor(model, root, copies) {
    this.list = [];
    const nodeOfGroup = new Map();
    for (const [source, copy] of copies) {
      if (source.userData.wmoGroup !== undefined) nodeOfGroup.set(source.userData.wmoGroup, copy);
    }
    for (const batch of model.batches) {
      const geometry = new BufferGeometry();
      for (const [name, attribute] of Object.entries(batch.geometry.attributes)) geometry.setAttribute(name, attribute);
      const index = new BufferAttribute(new Uint32Array(batch.index.length), 1);
      index.setUsage(DynamicDrawUsage);
      geometry.setIndex(index);
      geometry.setDrawRange(0, 0);
      model.instanceGeometries.add(geometry);
      const mesh = new Mesh(geometry, batch.material);
      mesh.frustumCulled = false;   // its groups are culled one by one (wmo_streamer.js), as before
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      root.add(mesh);
      const groups = batch.entries.map(({ group, mesh: own }) => ({ group, node: nodeOfGroup.get(group),
        own: copies.get(own) }));
      this.list.push({ batch, mesh, groups, active: false, shown: new Uint8Array(groups.length), dirty: true });
    }
  }

  // Once per frame after the groups' visibility is set: a batch takes over from its groups' meshes once the
  // first-draw budget lets its vertices up; its index is rewritten when the set of shown groups changed.
  update(budget) {
    for (const entry of this.list) {
      let changed = entry.dirty;
      let any = false;
      entry.groups.forEach(({ node }, i) => {
        const shown = node !== undefined && node.visible && node.parent.visible ? 1 : 0;
        if (shown !== entry.shown[i]) { entry.shown[i] = shown; changed = true; }
        if (shown) any = true;
      });
      if (!entry.active) {
        if (!any || !budget.allow(entry.batch, entry.batch.bytes)) continue;
        entry.active = true;
        for (const { own } of entry.groups) if (own !== undefined) own.visible = false;
        changed = true;
      }
      if (changed) this.rewrite(entry);
    }
  }

  rewrite(entry) {
    const { batch, mesh } = entry;
    const target = mesh.geometry.index;
    let count = 0;
    entry.groups.forEach(({ group }, i) => {
      if (!entry.shown[i]) return;
      const [start, length] = batch.ranges.get(group);
      target.array.set(batch.index.subarray(start, start + length), count);
      count += length;
    });
    entry.dirty = false;
    mesh.geometry.setDrawRange(0, count);
    mesh.visible = count > 0;
    if (count === 0) return;
    target.clearUpdateRanges();
    target.addUpdateRange(0, count);
    target.needsUpdate = true;
  }
}
