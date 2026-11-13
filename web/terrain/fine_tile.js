// One fine terrain tile on the GPU: the terrain mesh and its liquid surfaces,
// built from a decoded 'terrain' job (workers/loader_worker.js). Owns its
// geometry, its atlas layer in the TexturePool and its material; the layout
// uv buffers, the texture array and the liquid materials are shared.

import { Box3, BufferAttribute, BufferGeometry, Group, IntType, Mesh, Sphere, Vector3 } from 'three';
import { CLAMP } from '../renderer/texture_pool.js';
import { TILE_SIZE, worldToThree } from '../renderer/coordinates.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { createTerrainMaterial } from './terrain_material.js';

const SHARED_ATTRIBUTES = ['textureUv', 'atlasUv'];

export class FineTile {
  // data: the job result; layout: {textureUv, atlasUv} BufferAttributes; layerOf: texture layer per tile texture.
  constructor({ data, layout, shared, textures, layerOf, liquidMaterials, memory, pool }) {
    this.row = data.row;
    this.col = data.col;
    this.textures = data.textures;
    this.missing = data.missing;
    this.memory = memory;
    this.bytes = 0;
    this.group = new Group();
    this.group.name = `terrain ${data.row}_${data.col}`;
    worldToThree(data.mesh.origin.x, data.mesh.origin.y, 0, this.group.position);
    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();

    this.pool = pool;
    // The atlas is data: no mipmaps (blocks would bleed), clamped; a pool layer, not a texture of its own.
    this.atlas = pool.allocate(data.atlas.width, CLAMP, CLAMP, false);
    pool.write(this.atlas, [data.atlas.pixels]);
    this.material = createTerrainMaterial(shared, textures, this.atlas, layerOf);
    this.terrain = new Mesh(terrainGeometry(data.mesh, layout), this.material);
    this.terrain.matrixAutoUpdate = false;
    this.bytes += geometryBytes(this.terrain.geometry, new Set(Object.values(layout)));
    this.group.add(this.terrain);

    // The client draws no terrain slime (liquid/liquid_material.js): such surfaces get no mesh.
    this.liquids = data.liquid.filter((surface) => liquidMaterials.terrain(surface.kind) !== null).map((surface) => {
      const mesh = new Mesh(liquidGeometry(surface), liquidMaterials.terrain(surface.kind));
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = 1;
      this.bytes += geometryBytes(mesh.geometry);
      this.group.add(mesh);
      return mesh;
    });
    // Never moves: compute the world matrices once, then the scene's per-frame walk skips the
    // tile (three.js leaves an object's own matrixWorld alone once matrixWorldAutoUpdate is off).
    this.group.updateMatrixWorld(true);
    this.group.matrixWorldAutoUpdate = false;
    this.memory.add('fine terrain', this.bytes);
  }

  dispose() {
    // The shared layout buffers must not go with this geometry: three.js deletes
    // the GPU buffers of every attribute a disposed geometry holds.
    for (const name of SHARED_ATTRIBUTES) this.terrain.geometry.deleteAttribute(name);
    this.terrain.geometry.dispose();
    this.material.dispose();
    this.pool.free(this.atlas);
    for (const mesh of this.liquids) mesh.geometry.dispose();
    this.memory.remove('fine terrain', this.bytes);
  }
}

function terrainGeometry(mesh, layout) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(mesh.normals, 3, true));
  const layers = new BufferAttribute(mesh.layers, 4);
  layers.gpuType = IntType;
  geometry.setAttribute('layers', layers);
  geometry.setAttribute('textureUv', layout.textureUv);
  geometry.setAttribute('atlasUv', layout.atlasUv);
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  // Tile-local three.js axes: x = -y_local, z = -x_local, both 0..-533; y the height.
  geometry.boundingBox = new Box3(new Vector3(-TILE_SIZE, mesh.minZ, -TILE_SIZE), new Vector3(0, mesh.maxZ, 0));
  geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
  return geometry;
}

function liquidGeometry(surface) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(surface.positions, 3));
  geometry.setAttribute('liquidValue', new BufferAttribute(surface.values, 2));   // depth, or magma s and t
  geometry.setIndex(new BufferAttribute(surface.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}
