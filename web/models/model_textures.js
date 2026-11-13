// Owner of model textures (WMO and MDX): one entry per image URL and wrap
// mode, shared by every material that uses it, living as a layer of the
// TexturePool. The loader worker fetches the image, scales it to its square
// size class and makes the mip chain; the pool writes it into a free layer,
// queued, within the frame's upload budget (renderer/texture_pool.js).
// No texture is created per image (that costs 3-60 ms under ANGLE/Vulkan).
//
// A material refers to an entry's uniform objects, `map` (the pool page, a
// sampler2DArray) and `layer` (which layer), which are filled in when the
// image has loaded; models wait on ready(entry) before they show.
//
// An entry nobody uses any more stays cached; the Residency releases it (its
// layer goes back to the pool) when memory runs short; it counts as far away,
// so unused textures go before anything shown.
//
//   const entry = textures.acquire(url, wrapS, wrapT)    entry.map, entry.layer: uniforms for a material
//   await textures.ready(entry)
//   textures.release(entry)

import { CLAMP, REPEAT } from '../renderer/texture_pool.js';

export class ModelTextures {
  constructor({ loader, queue, memory, residency, pool }) {
    this.loader = loader;
    this.queue = queue;
    this.memory = memory;
    this.residency = residency;
    this.pool = pool;
    this.entries = new Map();   // key -> entry
  }

  get count() {
    return this.entries.size;
  }

  // Once per frame: start queued fetches (streaming.concurrency_models at a time).
  update(settings) {
    this.queue.setConcurrency(settings.value('streaming.concurrency_models'));
    this.queue.pump();
  }

  acquire(url, wrapS = REPEAT, wrapT = REPEAT, priority = 0) {
    const s = wrapS === CLAMP ? CLAMP : REPEAT;
    const t = wrapT === CLAMP ? CLAMP : REPEAT;
    const key = `${url}|${s}|${t}`;
    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = { key, wrapS: s, wrapT: t, map: { value: null }, layer: { value: 0 }, slot: null, users: 0,
        ready: null };
      entry.ready = new Promise((resolve) => {
        this.queue.enqueue(key, priority, () => this.load(url, entry).finally(resolve));
      });
      this.entries.set(key, entry);
    }
    if (entry.users === 0) this.residency.remove(`texture ${key}`);
    entry.users += 1;
    return entry;
  }

  ready(entry) {
    return entry.ready;
  }

  release(entry) {
    console.assert(this.entries.get(entry.key) === entry && entry.users > 0, 'released a texture not in use', entry.key);
    entry.users -= 1;
    if (entry.users > 0) return;
    this.residency.add(`texture ${entry.key}`, {
      wanted: false, distance: Infinity, lastUsed: performance.now(), release: () => this.dispose(entry),
    });
  }

  async load(url, entry) {
    const { levels, size } = await this.loader.request('texture2d', { url });
    if (this.entries.get(entry.key) !== entry) return;   // released and disposed while loading
    entry.slot = this.pool.allocate(size, entry.wrapS, entry.wrapT, true);
    await this.pool.upload(entry.slot, levels);   // written within the frame's upload budget
    if (this.entries.get(entry.key) !== entry || entry.slot === null) return;   // released meanwhile
    entry.map.value = entry.slot.texture;
    entry.layer.value = entry.slot.layer;
  }

  dispose(entry) {
    console.assert(entry.users === 0, 'disposing a texture in use', entry.key);
    this.entries.delete(entry.key);
    this.queue.drop(entry.key);
    if (entry.slot !== null) {
      this.pool.free(entry.slot);   // the pool counts the layer's memory
      entry.slot = null;
    }
  }
}
