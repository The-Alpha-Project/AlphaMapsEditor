// Owner of the terrain textures on the GPU: one texture array shared by all
// fine tiles, one layer per tileset texture (cache/textures, resized to
// size x size in the loader worker). Tiles acquire the textures they use and
// get layer numbers back; released textures stay as long as their layer is
// not needed for another, so moving back and forth does not refetch them.
//
// Layer 0 is a neutral grey for textures the extractor reported missing
// (and for any that fail to load).

import {
  DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType,
} from 'three';
import { textureBytes } from '../stats/gpu_memory.js';

const MISSING_LAYER = 0;
const GREY = 128;
const MAX_LAYERS = 1024;

export class TerrainTextures {
  // loader: LoaderPool; queue: LoadQueue for textures; memory: GpuMemory.
  constructor({ loader, queue, memory, baseUrl, size, layers }) {
    this.loader = loader;
    this.queue = queue;
    this.memory = memory;
    this.baseUrl = baseUrl;
    this.size = size;
    this.entries = new Map();   // path -> {layer, users, ready: Promise<void>}
    this.unused = new Map();    // path -> entry with no users, oldest first
    this.freeLayers = [];
    this.uniform = { value: null };   // materials share this; it follows a grown array
    this.allocate(layers);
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
      const { pixels } = await this.loader.request('texture', { url: `${this.baseUrl}/${path}`, size: this.size });
      this.writeLayer(entry.layer, pixels);
    } catch (error) {
      this.writeLayer(entry.layer, null);
      throw error;
    }
  }

  // A free layer, else the layer of the oldest unused texture that has finished loading
  // (one still loading would write into the layer later), else a larger array.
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
    if (this.freeLayers.length === 0) this.allocate(Math.min(this.texture.image.depth * 2, MAX_LAYERS));
    console.assert(this.freeLayers.length > 0, 'terrain texture array is full');
    return this.freeLayers.pop();
  }

  writeLayer(layer, pixels) {
    const layerBytes = this.size * this.size * 4;
    const data = this.texture.image.data;
    if (pixels === null) data.fill(GREY, layer * layerBytes, (layer + 1) * layerBytes);
    else data.set(pixels, layer * layerBytes);
    this.texture.addLayerUpdate(layer);
    this.texture.needsUpdate = true;
  }

  // A new, larger array keeps the layers already loaded (same numbers).
  allocate(layers) {
    const old = this.texture;
    const oldLayers = old === undefined ? 0 : old.image.depth;
    console.assert(layers > oldLayers, 'texture array can only grow', layers, oldLayers);
    const layerBytes = this.size * this.size * 4;
    const data = new Uint8Array(layerBytes * layers);
    if (old === undefined) data.fill(GREY, 0, layerBytes);
    else data.set(old.image.data);
    const texture = new DataArrayTexture(data, this.size, this.size, layers);
    texture.format = RGBAFormat;
    texture.type = UnsignedByteType;
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    texture.flipY = false;
    texture.needsUpdate = true;
    for (let layer = layers - 1; layer >= Math.max(oldLayers, 1); layer -= 1) this.freeLayers.push(layer);
    if (old !== undefined) {
      old.dispose();
      this.memory.remove('terrain textures', textureBytes(this.size, this.size, oldLayers));
    }
    this.memory.add('terrain textures', textureBytes(this.size, this.size, layers));
    this.texture = texture;
    this.uniform.value = texture;
  }

  get layerCount() {
    return this.texture.image.depth;
  }

  get loadedCount() {
    return this.entries.size;
  }
}
