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
//   model.dispose()

import { Box3, Group, Matrix4, Mesh, Quaternion, Sphere, Vector3 } from 'three';
import { DOODAD_FLOATS } from '../models/mesh_table.js';
import { packedGeometry, unpackModel } from '../models/packed_geometry.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { CLAMP } from '../renderer/texture_pool.js';
import { createWmoMaterial } from './wmo_material.js';
import { portalGroupsOf } from './wmo_portals.js';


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
    if (this.ready === null) this.finish();
    return true;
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
        const material = extras.liquid === undefined
          ? this.material(fields)
          : this.liquidMaterials.wmo(extras);
        const mesh = new Mesh(geometry, material);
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

  material(fields) {
    const key = `${fields.material}|${fields.interior}|${fields.lightmap}|${fields.uv1 >= 0}|${fields.mocv >= 0}`;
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
    this.instances += 1;
    const step = (deadline) => {
      while (pending.length > 0) {
        const [source, parent] = pending.shift();
        const copy = source.clone(false);   // a Mesh copy shares geometry and material
        copy.matrixAutoUpdate = false;
        copy.updateMatrix();
        parent.add(copy);
        for (const child of source.children) pending.push([child, copy]);
        if (performance.now() >= deadline) return false;
      }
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
    return { group, parts, step };
  }

  dispose() {
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    for (const entry of this.acquired) this.textures.release(entry);
    if (this.ready !== null) this.memory.remove('wmo', this.bytes);
    this.geometries = [];
    this.materials.clear();
    this.acquired = [];
  }
}
