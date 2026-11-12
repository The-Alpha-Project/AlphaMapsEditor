// Web Worker: fetches files from /cache/ and decodes them into typed arrays
// and ImageBitmaps, so the main thread only uploads to the GPU. No three.js
// here. Every job answers {id, result} or {id, error}; buffers and bitmaps
// are transferred, not copied.
//
// Jobs:
//   json     {url}                                 parsed JSON
//   terrain  {base, liquidBase, map, row, col, liquid}
//                                                  fine tile: mesh, texture list, one RGBA atlas (alpha maps
//                                                  of layers 1-3 in R G B, shadow map in A) and liquid
//                                                  surfaces (libs/terrain: mesh.py, layout.py, liquid.py)
//   layout   {url}                                 layout.bin: texture and atlas uv for every tile
//   texture  {url, size}                           RGBA pixels, resized to size x size
//   wdl      {url}                                 far tile GLB (extractor/steps/wdl.py) and its minimap
//   image    {url}                                 an ImageBitmap for display (minimap tiles)
//
// Positions and normals are turned from world axes (x north, y west, z up)
// into three.js axes (x east, y up, z south): (x, y, z) -> (-y, z, -x).

const JOBS = {
  json: loadJson,
  terrain: loadTerrain,
  layout: loadLayout,
  texture: loadTexture,
  wdl: loadWdl,
  image: loadDisplayImage,
};

// Atlas images are data (alpha and shadow maps): no colour conversion, no premultiplying.
const DATA_IMAGE = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };

self.addEventListener('message', (event) => {
  const { id, job, args } = event.data;
  const handler = JOBS[job];
  if (handler === undefined) {
    self.postMessage({ id, error: `unknown job ${job}` });
    return;
  }
  handler(args).then(
    ({ result, transfer }) => self.postMessage({ id, result }, transfer),
    (error) => self.postMessage({ id, error: String(error.message || error) }),
  );
});

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`);
  return response;
}

async function loadJson({ url }) {
  const response = await fetchOk(url);
  return { result: await response.json(), transfer: [] };
}

async function loadImage(url) {
  const blob = await (await fetchOk(url)).blob();
  return createImageBitmap(blob, DATA_IMAGE);
}

async function loadDisplayImage({ url }) {
  const blob = await (await fetchOk(url)).blob();
  const bitmap = await createImageBitmap(blob);
  return { result: bitmap, transfer: [bitmap] };
}

// --- Fine terrain -----------------------------------------------------------

const MESH_MAGIC = 'AMTM';
const LIQUID_MAGIC = 'AMTQ';

async function loadTerrain({ base, liquidBase, map, row, col, liquid }) {
  const stem = `${base}/${map}/${row}_${col}`;
  const [meshBuffer, info, alpha, shadow, liquidBuffer] = await Promise.all([
    fetchOk(`${stem}.mesh`).then((response) => response.arrayBuffer()),
    fetchOk(`${stem}.json`).then((response) => response.json()),
    loadImage(`${stem}.alpha.png`),
    loadImage(`${stem}.shadow.png`),
    liquid
      ? fetchOk(`${liquidBase}/${map}/${row}_${col}.liquid`).then((response) => response.arrayBuffer())
      : Promise.resolve(null),
  ]);
  const mesh = decodeMesh(meshBuffer);
  const surfaces = liquidBuffer === null ? [] : decodeLiquid(liquidBuffer);
  const atlas = combineAtlas(alpha, shadow);
  const transfer = [mesh.positions.buffer, mesh.normals.buffer, mesh.layers.buffer, mesh.indices.buffer,
    atlas.pixels.buffer];
  for (const surface of surfaces) transfer.push(surface.positions.buffer, surface.indices.buffer);
  return {
    result: { row, col, mesh, textures: info.textures, missing: info.missing, atlas, liquid: surfaces },
    transfer,
  };
}

// Both atlases are opaque PNGs, so reading them back from a canvas is exact. The GPU gets plain
// RGBA bytes: uploading the ImageBitmaps as RGB and R8 textures read back as zeros.
function combineAtlas(alpha, shadow) {
  console.assert(alpha.width === shadow.width && alpha.height === shadow.height, 'atlas sizes differ');
  const { width, height } = alpha;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(alpha, 0, 0);
  const pixels = new Uint8Array(context.getImageData(0, 0, width, height).data.buffer);
  context.drawImage(shadow, 0, 0);
  const shadowPixels = context.getImageData(0, 0, width, height).data;
  for (let at = 3; at < pixels.length; at += 4) pixels[at] = shadowPixels[at - 3];
  alpha.close();
  shadow.close();
  return { pixels, width, height };
}

// libs/terrain/mesh.py: 64-byte header, then positions f32x3, normals i8x3, layers u8x4, indices u16.
function decodeMesh(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== MESH_MAGIC || view.getUint32(4, true) !== 1) throw new Error(`not a terrain mesh: ${magic}`);
  const vertexCount = view.getUint32(12, true);
  const indexCount = view.getUint32(16, true);
  const minZ = view.getFloat32(24, true);
  const maxZ = view.getFloat32(28, true);
  const origin = { x: view.getFloat64(32, true), y: view.getFloat64(40, true) };
  const positionsAt = view.getUint32(48, true);
  const normalsAt = view.getUint32(52, true);
  const layersAt = view.getUint32(56, true);
  const indicesAt = view.getUint32(60, true);
  return {
    vertexCount,
    origin,
    minZ,
    maxZ,
    positions: positionsToThree(new Float32Array(buffer, positionsAt, vertexCount * 3)),
    normals: normalsToThree(new Int8Array(buffer, normalsAt, vertexCount * 3)),
    layers: new Uint8Array(buffer.slice(layersAt, layersAt + vertexCount * 4)),
    indices: new Uint16Array(buffer.slice(indicesAt, indicesAt + indexCount * 2)),
  };
}

// libs/terrain/liquid.py: 32-byte header, 16 bytes per section, then per section positions and indices.
function decodeLiquid(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== LIQUID_MAGIC || view.getUint32(4, true) !== 1) throw new Error(`not a liquid file: ${magic}`);
  const count = view.getUint32(12, true);
  const surfaces = [];
  for (let index = 0; index < count; index += 1) {
    const at = 32 + 16 * index;
    const kind = view.getUint32(at, true);
    const vertexCount = view.getUint32(at + 4, true);
    const indexCount = view.getUint32(at + 8, true);
    const offset = view.getUint32(at + 12, true);
    const indicesAt = offset + vertexCount * 12;
    surfaces.push({
      kind,
      positions: positionsToThree(new Float32Array(buffer, offset, vertexCount * 3)),
      indices: new Uint16Array(buffer.slice(indicesAt, indicesAt + indexCount * 2)),
    });
  }
  return surfaces;
}

function positionsToThree(world) {
  const three = new Float32Array(world.length);
  for (let at = 0; at < world.length; at += 3) {
    three[at] = -world[at + 1];
    three[at + 1] = world[at + 2];
    three[at + 2] = -world[at];
  }
  return three;
}

function normalsToThree(world) {
  const three = new Int8Array(world.length);
  for (let at = 0; at < world.length; at += 3) {
    three[at] = -world[at + 1];
    three[at + 1] = world[at + 2];
    three[at + 2] = -world[at];
  }
  return three;
}

// libs/terrain/layout.py: 16-byte header, texture uv f32x2 per vertex, then atlas uv f32x2.
async function loadLayout({ url }) {
  const buffer = await (await fetchOk(url)).arrayBuffer();
  const view = new DataView(buffer);
  const vertexCount = view.getUint32(8, true);
  const textureUv = new Float32Array(buffer.slice(16, 16 + vertexCount * 8));
  const atlasUv = new Float32Array(buffer.slice(16 + vertexCount * 8, 16 + vertexCount * 16));
  return { result: { vertexCount, textureUv, atlasUv }, transfer: [textureUv.buffer, atlasUv.buffer] };
}

// --- Terrain textures -------------------------------------------------------

async function loadTexture({ url, size }) {
  const blob = await (await fetchOk(url)).blob();
  const bitmap = await createImageBitmap(blob, {
    ...DATA_IMAGE, resizeWidth: size, resizeHeight: size, resizeQuality: 'high',
  });
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pixels = new Uint8Array(context.getImageData(0, 0, size, size).data.buffer);
  return { result: { pixels, size }, transfer: [pixels.buffer] };
}

// --- Far terrain (WDL) ------------------------------------------------------

const GLB_MAGIC = 0x46546c67;     // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMPONENTS = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

// One node, one mesh, one primitive (extractor/steps/wdl.py); positions already in glTF axes.
async function loadWdl({ url }) {
  const buffer = await (await fetchOk(url)).arrayBuffer();
  const { json, binary } = splitGlb(buffer);
  const node = json.nodes[0];
  const primitive = json.meshes[node.mesh].primitives[0];
  const read = (index) => accessorArray(json, binary, index);
  const positions = read(primitive.attributes.POSITION);
  const normals = read(primitive.attributes.NORMAL);
  const uv = read(primitive.attributes.TEXCOORD_0);
  const indices = read(primitive.indices);
  const material = json.materials[primitive.material];
  const textureInfo = material.pbrMetallicRoughness.baseColorTexture;
  let image = null;
  if (textureInfo !== undefined) {
    const source = json.images[json.textures[textureInfo.index].source];
    image = await loadImage(new URL(source.uri, new URL(url, self.location.href)).href);
  }
  const color = material.pbrMetallicRoughness.baseColorFactor || [1, 1, 1, 1];
  const transfer = [positions.buffer, normals.buffer, uv.buffer, indices.buffer];
  if (image !== null) transfer.push(image);
  return {
    result: { translation: node.translation, extras: node.extras, positions, normals, uv, indices, image, color },
    transfer,
  };
}

function splitGlb(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a GLB');
  let json = null;
  let binary = null;
  let at = 12;
  for (let chunk = 0; chunk < 2 && at < buffer.byteLength; chunk += 1) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const body = buffer.slice(at + 8, at + 8 + length);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(body));
    if (type === CHUNK_BIN) binary = body;
    at += 8 + length;
  }
  if (json === null || binary === null) throw new Error('GLB without JSON or BIN chunk');
  return { json, binary };
}

// A fresh, tightly packed copy of one accessor (the WDL GLBs use no strides or sparse data).
function accessorArray(json, binary, index) {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const Type = COMPONENTS[accessor.componentType];
  const length = accessor.count * WIDTH[accessor.type];
  const start = (view.byteOffset || 0) + (accessor.byteOffset || 0);
  if (view.byteStride !== undefined && view.byteStride !== Type.BYTES_PER_ELEMENT * WIDTH[accessor.type]) {
    throw new Error(`accessor ${index}: interleaved data is not expected in a WDL tile`);
  }
  return new Type(binary.slice(start, start + length * Type.BYTES_PER_ELEMENT));
}
