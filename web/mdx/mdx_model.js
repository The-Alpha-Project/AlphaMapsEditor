// One MDX model on the GPU (a doodad: tree, fence, rock), built from a
// decoded 'model' job: a list of parts, each a geometry (the geoset's layers
// merged per material by the worker) with its material. The DoodadStreamer
// draws every part as one InstancedMesh for all placements of the model.
// Built in slices like a WMO; textures are TexturePool layers.
//
//   model = new MdxModel(...); while (!model.step(deadline)) {...}; await model.ready
//   model.parts -> [{geometry, material, renderOrder}], model.radius (yards, unscaled)
//   model.dispose()

import { packedGeometry, unpackModel } from '../models/packed_geometry.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { createMdxMaterial } from './mdx_material.js';

export class MdxModel {
  constructor({ path, data, textures, shared, wmoLight, memory }) {
    Object.assign(this, { path, data, textures, shared, wmoLight, memory });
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
      const geometry = packedGeometry(this.data, row, fields);
      this.bytes += geometryBytes(geometry);
      // A geoset's later layers draw over its earlier ones (the material's extras.layer).
      const gltf = this.meta.materials[fields.material];
      const layer = (gltf.extras && gltf.extras.layer) || 0;
      this.parts.push({ geometry, material: this.material(fields.material), renderOrder: layer });
      if (performance.now() >= deadline) break;
    }
    if (this.pending.length > 0) return false;
    if (this.ready === null) {
      this.memory.add('doodads', this.bytes);
      this.ready = Promise.all(this.acquired.map((entry) => this.textures.ready(entry)));
    }
    return true;
  }

  material(index) {
    let material = this.materials.get(index);
    if (material !== undefined) return material;
    const gltf = this.meta.materials[index];
    const textureInfo = gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorTexture;
    let map = null;
    if (textureInfo !== undefined) {
      const source = this.meta.textures[textureInfo.index];
      map = this.textures.acquire(source.url, source.wrapS, source.wrapT);
      this.acquired.push(map);
    }
    material = createMdxMaterial(this.shared, this.wmoLight, gltf, map);
    this.materials.set(index, material);
    return material;
  }

  dispose() {
    for (const part of this.parts) part.geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    for (const entry of this.acquired) this.textures.release(entry);
    if (this.ready !== null) this.memory.remove('doodads', this.bytes);
    this.parts = [];
    this.materials.clear();
    this.acquired = [];
  }
}
