// Owner of model textures on the GPU (WMO and, later, MDX): one three.js
// Texture per image URL and wrap mode, shared by every model that uses it.
// Images are fetched, decoded and given their mip chain by the loader workers;
// the GPU only receives finished levels (no mipmap generation). A texture nobody
// uses any more stays cached; the Residency releases it when memory runs
// short (it counts as far away, so unused textures go before anything shown).
//
//   const texture = textures.acquire(url, wrapS, wrapT)   texture now, image when loaded
//   textures.release(texture)

import {
  ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, MirroredRepeatWrapping, RGBAFormat,
  RepeatWrapping, UnsignedByteType,
} from 'three';
import { textureBytes } from '../stats/gpu_memory.js';

const WRAP = { 33071: ClampToEdgeWrapping, 33648: MirroredRepeatWrapping, 10497: RepeatWrapping };

export class ModelTextures {
  constructor({ loader, queue, memory, residency }) {
    this.loader = loader;
    this.queue = queue;
    this.memory = memory;
    this.residency = residency;
    this.entries = new Map();   // key -> {texture, users, bytes, ready: Promise}
  }

  get count() {
    return this.entries.size;
  }

  // Once per frame: start queued fetches (streaming.concurrency_models at a time).
  update(settings) {
    this.queue.setConcurrency(settings.value('streaming.concurrency_models'));
    this.queue.pump();
  }

  // A Texture right away; it is uploaded once its image has loaded (wait on ready(texture)).
  acquire(url, wrapS = 10497, wrapT = 10497, priority = 0) {
    const key = `${url}|${wrapS}|${wrapT}`;
    let entry = this.entries.get(key);
    if (entry === undefined) {
      const texture = new DataTexture(null, 1, 1, RGBAFormat, UnsignedByteType);
      texture.flipY = false;
      texture.generateMipmaps = false;   // the worker made the levels
      texture.wrapS = WRAP[wrapS] || RepeatWrapping;
      texture.wrapT = WRAP[wrapT] || RepeatWrapping;
      texture.minFilter = LinearMipmapLinearFilter;
      texture.magFilter = LinearFilter;
      texture.anisotropy = 4;
      texture.userData.key = key;
      entry = { texture, users: 0, bytes: 0, ready: null };
      entry.ready = new Promise((resolve) => {
        this.queue.enqueue(key, priority, () => this.load(url, entry).finally(resolve));
      });
      this.entries.set(key, entry);
    }
    if (entry.users === 0) this.residency.remove(`texture ${key}`);
    entry.users += 1;
    return entry.texture;
  }

  ready(texture) {
    return this.entries.get(texture.userData.key).ready;
  }

  release(texture) {
    const key = texture.userData.key;
    const entry = this.entries.get(key);
    console.assert(entry !== undefined && entry.users > 0, 'released a texture not in use', key);
    entry.users -= 1;
    if (entry.users > 0) return;
    this.residency.add(`texture ${key}`, {
      wanted: false, distance: Infinity, lastUsed: performance.now(), release: () => this.dispose(key),
    });
  }

  async load(url, entry) {
    const { levels } = await this.loader.request('texture2d', { url });
    if (this.entries.get(entry.texture.userData.key) !== entry) return;   // released and disposed while loading
    const texture = entry.texture;
    texture.image = { data: levels[0].data, width: levels[0].width, height: levels[0].height };
    texture.mipmaps = levels;
    texture.needsUpdate = true;
    entry.bytes = textureBytes(levels[0].width, levels[0].height);
    this.memory.add('model textures', entry.bytes);
  }

  dispose(key) {
    const entry = this.entries.get(key);
    console.assert(entry !== undefined && entry.users === 0, 'disposing a texture in use', key);
    this.entries.delete(key);
    this.queue.drop(key);
    entry.texture.dispose();
    this.memory.remove('model textures', entry.bytes);
  }
}
