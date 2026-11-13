// Owner of pooled textures on the GPU. Under ANGLE/Vulkan (the measured
// setup) creating a texture costs 3-5 ms and now and then 10-60 ms, even for
// a 256 x 256 image, while writing into one that exists costs under 0.1 ms.
// So images are not textures of their own: they are layers of pages, texture
// arrays allocated a page at a time, and a new image is written into a free
// layer with its whole mip chain (made by the loader worker).
//
// Memory: GpuMemory counts the layers in use (category 'texture pool'), so
// the Residency frees memory by freeing layers; the pages allocated in all
// are reported separately (allocatedBytes).
//
// A class is a square size, a wrap mode per axis and whether it has mipmaps;
// images are scaled to their class's square in the worker (uv is normalised,
// so the stretch does not show). A page holds about PAGE_BYTES; the classes
// most used get a page at start-up, others when first needed.
//
//   const slot = pool.allocate(size, wrapS, wrapT, mipmaps)   -> {texture, layer} (texture = the page)
//   pool.write(slot, levels)                                   levels: Uint8Array RGBA per mip level, now
//   await pool.upload(slot, levels)                            the same, queued: written by uploadSome()
//   pool.startFrame(); pool.uploadSome(budgetBytes)            once per frame: queued writes within the budget
//   pool.flush(camera)                                         once per frame, before rendering
//   pool.free(slot)
//
// Why a queue: many images arriving at once from the workers (14 MB within a few
// milliseconds on the flight past Goldshire) were written straight from the
// message handlers; past Chrome's command-buffer transfer memory one write then
// waits for the GPU process (WaitForToken in a trace), 10-47 ms in one
// texSubImage3D, measured, outside the frame's own work. The queue spends at most
// streaming.texture_upload_mb per frame, immediate writes included.
//
// ANGLE (Vulkan) queues a texture's uploads and applies them all at the
// texture's next use in a draw. Pages filled for seconds before anything on
// screen sampled them stalled the frame that first did by about 90 ms
// (measured, when the camera turned toward Stormwind). So flush() samples
// every page written this frame once, with a one-point draw into a 1 x 1
// target, and the uploads are applied a frame's worth at a time.

import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataArrayTexture, GLSL3, LinearFilter, LinearMipmapLinearFilter,
  OrthographicCamera, Points, RGBAFormat, RepeatWrapping, ShaderMaterial, UnsignedByteType, WebGLRenderTarget,
} from 'three';
import { textureBytes } from '../stats/gpu_memory.js';

export { sizeClass } from '../models/texture_sizes.js';

export const REPEAT = 10497;
export const CLAMP = 33071;
const WRAP = { [REPEAT]: RepeatWrapping, [CLAMP]: ClampToEdgeWrapping };
const PAGE_BYTES = 48 * 1024 * 1024;
const MAX_PAGE_LAYERS = 256;

export class TexturePool {
  constructor(renderer, memory) {
    this.renderer = renderer;
    this.memory = memory;
    this.classes = new Map();   // key -> {size, wrapS, wrapT, mipmaps, layers, pages: [{texture, free: []}]}
    this.allocatedBytes = 0;
    const gl = renderer.getContext();
    this.maxLayers = Math.min(MAX_PAGE_LAYERS, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS));
    this.written = new Set();   // pages written since the last flush
    this.queue = [];            // queued uploads: {slot, levels, bytes, resolve}
    this.frameBytes = 0;        // written this frame
    this.sampler = samplerPoint();
  }

  // At start-up: compile and use the flush program once, so its first use is not mid-flight.
  warmUp() {
    const previous = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.sampler.target);
    this.renderer.render(this.sampler.point, this.sampler.camera);
    this.renderer.setRenderTarget(previous);
  }

  flush() {
    if (this.written.size === 0) return;
    const previous = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.sampler.target);
    for (const page of this.written) {
      this.sampler.material.uniforms.uPage.value = page;
      this.renderer.render(this.sampler.point, this.sampler.camera);
    }
    this.renderer.setRenderTarget(previous);
    this.written.clear();
  }

  get pageCount() {
    let count = 0;
    for (const entry of this.classes.values()) count += entry.pages.length;
    return count;
  }

  // At start-up: pages for the classes expected to be used, each touched once so the browser clears
  // it now. WebGL hands out textures zeroed, and Chrome clears a texture lazily at its first use:
  // 70-120 ms of stall per 48 MB page when that first use came mid-flight (measured).
  // classes: [size, wrapS, wrapT, mipmaps, pages]. Returns the milliseconds spent.
  reserve(classes) {
    const started = performance.now();
    for (const [size, wrapS, wrapT, mipmaps, count] of classes) {
      const entry = this.classOf(size, wrapS, wrapT, mipmaps);
      for (let page = 0; page < count; page += 1) this.touch(this.addPage(entry), entry);
    }
    this.renderer.getContext().finish();
    return performance.now() - started;
  }

  // One texel per level of the page's first layer, so the browser clears the page now.
  touch(page, entry) {
    const gl = this.renderer.getContext();
    this.renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, this.renderer.properties.get(page.texture).__webglTexture);
    const texel = new Uint8Array(4);
    const levels = entry.mipmaps ? Math.log2(entry.size) + 1 : 1;
    for (let level = 0; level < levels; level += 1) {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, texel);
    }
  }

  allocate(size, wrapS = REPEAT, wrapT = REPEAT, mipmaps = true) {
    const entry = this.classOf(size, wrapS, wrapT, mipmaps);
    let page = entry.pages.find((candidate) => candidate.free.length > 0);
    if (page === undefined) page = this.addPage(entry);
    const bytes = textureBytes(size, size, 1, mipmaps);
    this.memory.add('texture pool', bytes);
    return { texture: page.texture, page, layer: page.free.pop(), size, mipmaps, bytes };
  }

  free(slot) {
    slot.freed = true;   // a queued upload for it is skipped
    console.assert(!slot.page.free.includes(slot.layer), 'texture pool layer freed twice', slot.layer);
    slot.page.free.push(slot.layer);
    this.memory.remove('texture pool', slot.bytes);
  }

  // Queue a write; it resolves once uploadSome() has written it (or skipped it: the slot was freed).
  upload(slot, levels) {
    const bytes = levels.reduce((sum, level) => sum + level.byteLength, 0);
    return new Promise((resolve) => this.queue.push({ slot, levels, bytes, resolve }));
  }

  startFrame() {
    this.frameBytes = 0;
  }

  // Write queued uploads, oldest first, while this frame has written less than budgetBytes (always one).
  uploadSome(budgetBytes) {
    let done = 0;
    while (this.queue.length > 0 && (done === 0 || this.frameBytes < budgetBytes)) {
      const job = this.queue.shift();
      if (!job.slot.freed) this.write(job.slot, job.levels);
      job.resolve();
      done += 1;
    }
  }

  get queuedUploads() {
    return this.queue.length;
  }

  // One layer, every level, straight into the page (bound through three.js's state, so its cache stays right).
  write(slot, levels) {
    const gl = this.renderer.getContext();
    const handle = this.renderer.properties.get(slot.texture).__webglTexture;
    this.renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const count = slot.mipmaps ? levels.length : 1;
    for (let level = 0; level < count; level += 1) {
      const side = Math.max(1, slot.size >> level);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, slot.layer, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE,
        levels[level]);
    }
    this.written.add(slot.texture);
    this.frameBytes += levels.reduce((sum, level, index) => sum + (index < count ? level.byteLength : 0), 0);
  }

  classOf(size, wrapS, wrapT, mipmaps) {
    const key = `${size}|${wrapS}|${wrapT}|${mipmaps}`;
    let entry = this.classes.get(key);
    if (entry === undefined) {
      const bytes = textureBytes(size, size, 1, mipmaps);
      const layers = Math.max(4, Math.min(this.maxLayers, Math.floor(PAGE_BYTES / bytes)));
      entry = { key, size, wrapS, wrapT, mipmaps, layers, pages: [] };
      this.classes.set(key, entry);
    }
    return entry;
  }

  addPage(entry) {
    const texture = new DataArrayTexture(null, entry.size, entry.size, entry.layers);
    texture.format = RGBAFormat;
    texture.type = UnsignedByteType;
    texture.wrapS = WRAP[entry.wrapS] || RepeatWrapping;
    texture.wrapT = WRAP[entry.wrapT] || RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = entry.mipmaps ? LinearMipmapLinearFilter : LinearFilter;
    // Storage for every level, but no generateMipmap pass over the empty page (that is what stalled):
    // three.js takes the level count from mipmaps.length; the levels' contents come from the worker.
    texture.generateMipmaps = false;
    texture.mipmaps = entry.mipmaps ? mipPlaceholders(entry.size) : [];
    texture.anisotropy = entry.mipmaps ? 4 : 1;
    texture.flipY = false;
    texture.needsUpdate = true;
    this.renderer.initTexture(texture);
    const free = [];
    for (let layer = entry.layers - 1; layer >= 0; layer -= 1) free.push(layer);
    const page = { texture, free };
    entry.pages.push(page);
    this.allocatedBytes += textureBytes(entry.size, entry.size, entry.layers, entry.mipmaps);
    return page;
  }
}

function mipPlaceholders(size) {
  const levels = [];
  for (let side = size; side >= 1; side = Math.floor(side / 2)) levels.push({ width: side, height: side });
  return levels;
}

// A one-point draw that samples a page, so its queued uploads are applied now.
function samplerPoint() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(3), 3));
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    uniforms: { uPage: { value: null } },
    vertexShader: 'void main() { gl_Position = vec4(0.0, 0.0, 0.0, 1.0); gl_PointSize = 1.0; }',
    fragmentShader: 'precision highp sampler2DArray; uniform sampler2DArray uPage; out vec4 color; '
      + 'void main() { color = texture(uPage, vec3(0.5, 0.5, 0.0)); }',
  });
  const point = new Points(geometry, material);
  point.frustumCulled = false;
  return { point, material, camera: new OrthographicCamera(), target: new WebGLRenderTarget(1, 1) };
}
