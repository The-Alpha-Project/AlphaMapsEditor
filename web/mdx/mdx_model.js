// One MDX model variant on the GPU (a doodad, an NPC or a game object), built
// from a decoded 'model' job: a list of parts, each a geometry (the geoset's
// layers merged per material by the worker) with its material. A ModelStreamer
// draws every part as one InstancedMesh for all instances of the variant.
// Built in slices like a WMO; textures are TexturePool layers.
//
// A variant is the model with what a display sets (app/lookups/owner.py):
//   textures   {replaceable id: url}: the textures the client puts on the
//              model's replaceable slots (creature skins 11-13, a humanoid's
//              baked texture 1 and hair 6). A slot without one stays untextured,
//              as for doodads and game objects, which the client never fills.
//   geosets    a Set of the geosets (selection groups) to show, or null for all:
//              a humanoid base model holds every hair style and clothing variant.
//
//   model = new MdxModel(...); while (!model.step(deadline)) {...}; await model.ready
//   model.parts -> [{geometry, material, renderOrder}], model.radius (yards, unscaled)
//   model.dispose()

import { packedGeometry, unpackModel } from '../models/packed_geometry.js';
import { CLAMP } from '../renderer/texture_pool.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { createMdxMaterial } from './mdx_material.js';

export class MdxModel {
  constructor({ path, data, textures, shared, wmoLight, memory, category = 'doodads', variant = null }) {
    Object.assign(this, { path, data, textures, shared, wmoLight, memory, category });
    this.replaceable = (variant && variant.textures) || {};
    this.geosets = (variant && variant.geosets) || null;
    const { rows, meta } = unpackModel(data);
    this.meta = meta;
    this.pending = rows;
    this.radius = meta.radius || 1;
    this.parts = [];
    this.materials = new Map();
    this.acquired = [];
    this.bytes = 0;
    this.ready = null;
  }

  step(deadline) {
    while (this.pending.length > 0) {
      const { row, fields } = this.pending.shift();
      if (!this.shows(fields.node)) continue;
      const geometry = packedGeometry(this.data, row, fields);
      this.bytes += geometryBytes(geometry);
      // A geoset's later layers draw over its earlier ones (the material's extras.layer).
      const gltf = this.meta.materials[fields.material];
      const layer = (gltf.extras && gltf.extras.layer) || 0;
      const billboard = (this.meta.nodes[fields.node].extras || {}).billboard || null;
      this.parts.push({ geometry, material: this.material(fields.material, billboard), renderOrder: layer });
      if (performance.now() >= deadline) break;
    }
    if (this.pending.length > 0) return false;
    if (this.ready === null) {
      this.memory.add(this.category, this.bytes);
      this.ready = Promise.all(this.acquired.map((entry) => this.textures.ready(entry)));
    }
    return true;
  }

  // Whether the variant shows the geoset of this GLB node.
  shows(node) {
    if (this.geosets === null) return true;
    const extras = this.meta.nodes[node].extras || {};
    return this.geosets.has(extras.selection_group || 0);
  }

  // billboard: the part's pivot (GLB node extras), or null; a billboarded part gets its own material.
  material(index, billboard = null) {
    const key = billboard === null ? `${index}` : `${index}|${billboard.join(',')}`;
    let material = this.materials.get(key);
    if (material !== undefined) return material;
    const gltf = this.meta.materials[index];
    const textureInfo = gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorTexture;
    const replaceable = gltf.extras && gltf.extras.replaceable;
    let map = null;
    if (textureInfo !== undefined) {
      const source = this.meta.textures[textureInfo.index];
      map = this.textures.acquire(source.url, source.wrapS, source.wrapT);
    } else if (replaceable !== undefined && this.replaceable[replaceable] !== undefined) {
      // The client's replaceable textures are clamped (TEXS flags 0 in all but four, surveyed).
      map = this.textures.acquire(this.replaceable[replaceable], CLAMP, CLAMP);
    }
    if (map !== null) this.acquired.push(map);
    material = createMdxMaterial(this.shared, this.wmoLight, gltf, map, billboard);
    this.materials.set(key, material);
    return material;
  }

  dispose() {
    for (const part of this.parts) part.geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    for (const entry of this.acquired) this.textures.release(entry);
    if (this.ready !== null) this.memory.remove(this.category, this.bytes);
    this.parts = [];
    this.materials.clear();
    this.acquired = [];
  }
}
