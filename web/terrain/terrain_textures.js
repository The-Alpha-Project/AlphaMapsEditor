// Owner of the terrain textures on the GPU: one texture array shared by all
// fine tiles, one layer per tileset texture (cache/textures), allocated once
// at start-up with room for every terrain texture 0.5.3 has (319), so it
// never grows mid-flight. Tiles acquire the textures they use and get layer
// numbers back; released textures stay as long as their layer is not needed.
//
// A new texture is uploaded as one layer with its whole mip chain, made by
// the loader worker, straight through WebGL (texSubImage3D per level, bound
// through three.js's own state so its cache stays right). three.js would
// instead regenerate the mipmaps of every layer for each new one: 12 ms per
// texture on the measured GPU, the largest hitch in flight.
//
// Layer 0 is a neutral grey for textures the extractor reported missing
// (and for any that fail to load).

import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';
import { textureBytes } from '../stats/gpu_memory.js';

const MISSING_LAYER = 0;
const GREY = 128;
export const TERRAIN_TEXTURE_LAYERS = 384;   // every 0.5.3 terrain texture (319) plus the grey layer, rounded up

export class TerrainTextures {
  // loader: LoaderPool; queue: LoadQueue for textures; renderer: the WebGLRenderer (for raw uploads).
  constructor({ loader, queue, memory, renderer, baseUrl, size }) {
    this.loader = loader;
    this.queue = queue;
    this.memory = memory;
    this.renderer = renderer;
    this.baseUrl = baseUrl;
    this.size = size;
    this.entries = new Map();   // path -> {layer, users, loaded, ready: Promise<void>}
    this.unused = new Map();    // path -> entry with no users, oldest first
    this.freeLayers = [];
    for (let layer = TERRAIN_TEXTURE_LAYERS - 1; layer > MISSING_LAYER; layer -= 1) this.freeLayers.push(layer);
    this.texture = this.allocate();
    this.uniform = { value: this.texture };
    this.writeLayer(MISSING_LAYER, greyLevels(size));
  }

  // The tile's texture list -> layer per texture, once all are on the GPU.
  async acquire(paths, missing, priority) {
    const missingSet = new Set(missing);
    const waits = paths.map((path) => (missingSet.has(path) ? null : this.use(path, priority)));
    await Promise.all(waits.map((entry) => (entry === null ? null : entry.ready)));
    return waits.map((entry) => (entry === null ? MISSING_LAYER : entry.layer));
  }

  release(paths, missing) {
    const missingSet = new Set(missing);
    for (const path of paths) {
      if (missingSet.has(path)) continue;
      const entry = this.entries.get(path);
      console.assert(entry !== undefined && entry.users > 0, 'released a texture not in use', path);
      entry.users -= 1;
      if (entry.users === 0) this.unused.set(path, entry);
    }
  }

  use(path, priority) {
    let entry = this.entries.get(path);
    if (entry !== undefined) {
      entry.users += 1;
      this.unused.delete(path);
      this.queue.setPriority(path, priority);
      return entry;
    }
    entry = { layer: this.takeLayer(), users: 1, loaded: false, ready: null };
    entry.ready = new Promise((resolve) => {
      this.queue.enqueue(path, priority, () => this.load(path, entry).finally(() => {
        entry.loaded = true;
        resolve();
      }));
    });
    this.entries.set(path, entry);
    return entry;
  }

  async load(path, entry) {
    try {
      const { levels } = await this.loader.request('texture', { url: `${this.baseUrl}/${path}`, size: this.size });
      this.writeLayer(entry.layer, levels);
    } catch (error) {
      this.writeLayer(entry.layer, greyLevels(this.size));
      throw error;
    }
  }

  // A free layer, else the layer of the oldest unused texture that has finished loading
  // (one still loading would write into the layer later).
  takeLayer() {
    if (this.freeLayers.length === 0) {
      for (const [path, entry] of this.unused) {
        if (!entry.loaded) continue;
        this.unused.delete(path);
        this.entries.delete(path);
        this.freeLayers.push(entry.layer);
        break;
      }
    }
    console.assert(this.freeLayers.length > 0, 'terrain texture array is full');
    return this.freeLayers.pop();
  }

  // One layer, every mip level, straight into the array three.js allocated.
  writeLayer(layer, levels) {
    const gl = this.renderer.getContext();
    const handle = this.renderer.properties.get(this.texture).__webglTexture;
    this.renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    // Through three.js's state, which caches these: set behind its back, its cache went stale and a later
    // canvas texture (a path label) was uploaded without its flip, upside down.
    const state = this.renderer.state;
    state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    levels.forEach((pixels, level) => {
      const side = this.size >> level;
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    });
  }

  // Storage for every layer and mip level, allocated by three.js once; never uploaded through it again.
  allocate() {
    const texture = new DataArrayTexture(null, this.size, this.size, TERRAIN_TEXTURE_LAYERS);
    texture.format = RGBAFormat;
    texture.type = UnsignedByteType;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    // Storage for every level without a generateMipmap pass: three.js counts levels from mipmaps.length.
    texture.generateMipmaps = false;
    texture.mipmaps = [];
    for (let side = this.size; side >= 1; side = Math.floor(side / 2)) texture.mipmaps.push({ width: side, height: side });
    texture.anisotropy = 4;
    texture.flipY = false;
    texture.needsUpdate = true;
    this.renderer.initTexture(texture);
    this.memory.add('terrain textures', textureBytes(this.size, this.size, TERRAIN_TEXTURE_LAYERS));
    return texture;
  }

  get layerCount() {
    return TERRAIN_TEXTURE_LAYERS;
  }

  get loadedCount() {
    return this.entries.size;
  }
}

function greyLevels(size) {
  const levels = [];
  for (let side = size; side >= 1; side = Math.floor(side / 2)) levels.push(new Uint8Array(side * side * 4).fill(GREY));
  return levels;
}
