// One fine terrain tile on the GPU: the terrain mesh and its liquid surfaces,
// built from a decoded 'terrain' job (workers/loader_worker.js). Owns its
// geometry, atlas textures and per-tile material; the layout uv buffers, the
// texture array and the liquid materials belong to others and are shared.

import {
  Box3, BufferAttribute, BufferGeometry, DataTexture, Group, IntType, LinearFilter, Mesh, RGBAFormat, Sphere,
  Vector3,
} from 'three';
import { TILE_SIZE, worldToThree } from '../renderer/coordinates.js';
import { geometryBytes, textureBytes } from '../stats/gpu_memory.js';
import { createTerrainMaterial } from './terrain_material.js';

const SHARED_ATTRIBUTES = ['textureUv', 'atlasUv'];

export class FineTile {
  // data: the job result; layout: {textureUv, atlasUv} BufferAttributes; layerOf: texture layer per tile texture.
  constructor({ data, layout, shared, textures, layerOf, liquidMaterials, memory }) {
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

    this.atlas = atlasTexture(data.atlas);
    this.bytes += textureBytes(data.atlas.width, data.atlas.height, 1, false);
    this.material = createTerrainMaterial(shared, textures, this.atlas, layerOf);
    this.terrain = new Mesh(terrainGeometry(data.mesh, layout), this.material);
    this.terrain.matrixAutoUpdate = false;
    this.bytes += geometryBytes(this.terrain.geometry, new Set(Object.values(layout)));
    this.group.add(this.terrain);

    this.liquids = data.liquid.map((surface) => {
      const mesh = new Mesh(liquidGeometry(surface), liquidMaterials.get(surface.kind));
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
    this.atlas.dispose();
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
  geometry.setIndex(new BufferAttribute(surface.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

// The atlas is data: no flip (uv v runs from the top row), no mipmaps (blocks would bleed).
function atlasTexture(atlas) {
  const texture = new DataTexture(atlas.pixels, atlas.width, atlas.height, RGBAFormat);
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
