// Bytes this client has handed to the GPU, per category. WebGL cannot report
// GPU memory, so every owner that uploads a buffer or texture adds its size
// here and removes it on dispose. Mipmaps count as one third extra.

export class GpuMemory {
  constructor() {
    this.categories = new Map();  // name -> bytes
  }

  add(category, bytes) {
    this.categories.set(category, (this.categories.get(category) || 0) + bytes);
  }

  remove(category, bytes) {
    const left = (this.categories.get(category) || 0) - bytes;
    console.assert(left >= -1, `GPU memory for ${category} below zero`, left);
    this.categories.set(category, Math.max(left, 0));
  }

  get total() {
    let sum = 0;
    for (const bytes of this.categories.values()) sum += bytes;
    return sum;
  }
}

export function geometryBytes(geometry, shared = new Set()) {
  let bytes = geometry.index === null ? 0 : geometry.index.array.byteLength;
  for (const attribute of Object.values(geometry.attributes)) {
    if (!shared.has(attribute)) bytes += attribute.array.byteLength;
  }
  return bytes;
}

export function textureBytes(width, height, layers = 1, mipmaps = true) {
  const base = width * height * layers * 4;
  return mipmaps ? Math.round((base * 4) / 3) : base;
}
