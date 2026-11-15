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
//   texture  {url, size}                           RGBA pixels with their mip chain (size, size/2 ... 1)
//   wdl      {url}                                 far tile GLB (extractor/steps/wdl.py) and its minimap
//   image    {url}                                 an ImageBitmap for display (minimap tiles)
//   texture2d {url}                                a model texture as RGBA mip levels, scaled to its square size
//                                                  class (models/texture_sizes.js) for the texture pool
//   ktx2     {url}                                 a GPU-ready texture (extractor/steps/gpu_textures.py, KTX2):
//                                                  {format, width, height, levels}, the file's own levels as
//                                                  they are (DXT blocks or RGBA8), no decode, no mip generation
//   model    {url}                                 a model GLB (extractor/models), merged for drawing: per node,
//                                                  the primitives that share a material become one mesh; all
//                                                  arrays in one buffer, described by an Int32Array table and
//                                                  a JSON string (see loadModel)
//
// Positions and normals are turned from world axes (x north, y west, z up)
// into three.js axes (x east, y up, z south): (x, y, z) -> (-y, z, -x).

import { DOODAD_FLOATS, MESH_FIELDS } from '../models/mesh_table.js';
import { sizeClass } from '../models/texture_sizes.js';
import { animated, attachmentMatrices, geosetStill, groupMatrices, invert, nodePose, posedPivot, posePoints }
  from '../mdx/mdx_pose.js';
import { bindTracks, ownTrack, stillClock } from '../mdx/mdx_tracks.js';

const JOBS = {
  json: loadJson,
  terrain: loadTerrain,
  layout: loadLayout,
  texture: loadTexture,
  wdl: loadWdl,
  image: loadDisplayImage,
  texture2d: loadModelTexture,
  model: loadModel,
  animation: loadAnimation,
  ktx2: loadKtx2,
};

// Atlas images are data (alpha and shadow maps): no colour conversion, no premultiplying.
const DATA_IMAGE = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
// Colour images (model and terrain textures, minimaps) for mipLevels: decoded as the browser
// decodes for a canvas, so drawing and getImageData give their straight alpha back.
const COLOR_IMAGE = { colorSpaceConversion: 'none' };

self.addEventListener('message', (event) => {
  const { id, job, args } = event.data;
  const handler = JOBS[job];
  if (handler === undefined) {
    self.postMessage({ id, error: `unknown job ${job}` });
    return;
  }
  handler(args).then(
    ({ result, transfer }) => self.postMessage({ id, result }, transfer),
    (error) => self.postMessage({ id, error: `${String(error.message || error)} (${job} ${(args && args.url) || ''})` }),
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

// Raw mip levels rather than an ImageBitmap: the upload is then a plain texSubImage2D per
// level, with no cross-process image copy and no mipmap generation on the GPU mid-flight.
async function loadModelTexture({ url }) {
  const blob = await (await fetchOk(url)).blob();
  const source = await createImageBitmap(blob, COLOR_IMAGE);
  const size = sizeClass(source.width, source.height);
  const levels = (await mipLevels(source, size, size)).map((level) => level.data);
  source.close();
  return { result: { levels, size }, transfer: levels.map((level) => level.buffer) };
}

// KTX2 as libs/ktx2/ktx2.py writes it: one 2D image, levels listed largest first in the level index.
const KTX2_FORMATS = { 131: 'BC1', 133: 'BC1A', 135: 'BC2', 137: 'BC3', 37: 'RGBA8' };
const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

async function loadKtx2({ url }) {
  const buffer = await (await fetchOk(url)).arrayBuffer();
  const view = new DataView(buffer);
  if (KTX2_IDENTIFIER.some((byte, index) => view.getUint8(index) !== byte)) throw new Error('not a KTX2 file');
  const format = KTX2_FORMATS[view.getUint32(12, true)];
  if (format === undefined) throw new Error(`KTX2 format ${view.getUint32(12, true)} is not read`);
  const width = view.getUint32(20, true);
  const height = view.getUint32(24, true);
  const count = Math.max(1, view.getUint32(40, true));
  const levels = [];
  for (let level = 0; level < count; level += 1) {
    const at = 80 + level * 24;
    const offset = Number(view.getBigUint64(at, true));
    const length = Number(view.getBigUint64(at + 8, true));
    levels.push(new Uint8Array(buffer, offset, length));
  }
  return { result: { format, width, height, levels }, transfer: [buffer] };
}

// {width, height, data} from the full size down to 1 x 1, straight (not premultiplied) RGBA:
// each level is drawn from the one before with high-quality smoothing and read back with
// getImageData, which returns straight alpha in every browser. (Resizing with
// createImageBitmap(bitmap, {premultiplyAlpha: 'none', resizeWidth, ...}) inside this module
// worker lost the alpha in Firefox 140 / Waterfox 6.6: a spider web texture, 82 % fully
// transparent, came back with no transparent texel at all; Chromium kept it.)
async function mipLevels(source, width, height) {
  const levels = [];
  let previous = source;
  for (let level = 0; level < 16; level += 1) {
    const w = Math.max(1, width >> level);
    const h = Math.max(1, height >> level);
    const canvas = new OffscreenCanvas(w, h);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(previous, 0, 0, w, h);
    levels.push({ width: w, height: h, data: new Uint8Array(context.getImageData(0, 0, w, h).data.buffer) });
    previous = canvas;
    if (w === 1 && h === 1) break;
  }
  return levels;
}

// --- Models (extractor/models: WMO and MDX GLBs) ---------------------------

const ATTRIBUTE_NAMES = { POSITION: 'position', NORMAL: 'normal', TEXCOORD_0: 'uv', TEXCOORD_1: 'uv1',
  _MOCV: 'mocv', _PIVOT: 'pivot', _GROUP: 'group' };

// Model GLBs are merged here, off the main thread: per node, the primitives
// drawn with the same material (and light: interior with its light map, or
// exterior) become one mesh. Everything goes back as one ArrayBuffer, one
// Int32Array table (a row per mesh, MESH_FIELDS), one Float32Array of bounds
// (6 per mesh) and one JSON string: the main thread then unpacks a handful of
// objects instead of tens of thousands (Stormwind took 26-28 ms to receive as
// one object per primitive). The scene's doodad list is left out until the
// doodads need it (step 3.4).
async function loadModel({ url, rule = null }) {
  const buffer = await (await fetchOk(url)).arrayBuffer();
  const { json, binary } = splitGlb(buffer);
  const base = new URL(url, self.location.href);
  const lightmaps = [];
  const groups = [];   // {node, lightmap, primitives}
  const scene = json.scenes[json.scene || 0];
  const sceneExtras = scene.extras || {};
  modelTracks(json, binary);
  // MDX: the frozen pose (mdx/mdx_pose.js), the start of the Stand sequence (else of the first), posed here so
  // the tracks never reach the page: each geoset's alpha and colour at that moment (alpha 0 hides it and its
  // bones), the merged arrays posed before packing, attachment points and emitter positions in the meta.
  const mdxNodes = sceneExtras.nodes || [];
  // rule: a game object's sequence choice (mdx/mdx_tracks.js goSequence), else null.
  const clock = stillClock({ sequences: sceneExtras.sequences, globalSequences: sceneExtras.global_sequences }, rule);
  // A skinned model's animated geosets (alpha or colour tracks) each get a column of the bones texture, their
  // colour and alpha per row while playing (mdx/mdx_model.js geosetColumns); they are built even when hidden at
  // the frozen pose, which their still row hides (alpha 0 is not drawn). Others are hidden here as before.
  const playable = mdxNodes.length > 0 && animated(mdxNodes);
  const hiddenGeosets = new Set();   // not built
  const stillHidden = new Set();     // invisible at the frozen pose: their bones are not placed (nodePose)
  let geosetColumns = 0;
  for (const node of json.nodes || []) {
    const extras = node.extras;
    if (!extras || extras.geoset === undefined || (extras.alpha_track === undefined && extras.color_track === undefined
      && extras.alpha === undefined)) continue;
    const still = geosetStill(extras, clock);
    extras.still_alpha = still.alpha;
    extras.still_color = still.color;
    const tracked = extras.alpha_track !== undefined || extras.color_track !== undefined;
    if (Math.trunc(still.alpha * 255) <= 0) stillHidden.add(extras.geoset);
    if (playable && tracked && (extras.matrix_groups || []).length > 0) {
      extras.geoset_column = geosetColumns;
      extras.geoset_fades = fades(extras.alpha_track);
      geosetColumns += 1;
    } else if (Math.trunc(still.alpha * 255) <= 0) {
      hiddenGeosets.add(extras.geoset);
    }
  }
  (json.nodes || []).forEach((node, index) => {
    if (node.mesh === undefined || (node.extras && (node.extras.hidden
      || (node.extras.geoset !== undefined && hiddenGeosets.has(node.extras.geoset))))) return;
    const byKey = new Map();
    for (const primitive of json.meshes[node.mesh].primitives) {
      const extras = primitive.extras || {};
      let lightmap = -1;
      if (extras.lightmap !== undefined) {
        const lightmapUrl = new URL(extras.lightmap, base).href;
        lightmap = lightmaps.indexOf(lightmapUrl);
        if (lightmap === -1) lightmap = lightmaps.push(lightmapUrl) - 1;
      }
      const attributes = primitive.attributes;
      const key = [primitive.material, extras.light === 'interior', lightmap, 'TEXCOORD_1' in attributes,
        '_MOCV' in attributes, '_PIVOT' in attributes].join('|');
      if (!byKey.has(key)) byKey.set(key, { node: index, lightmap, primitives: [] });
      byKey.get(key).primitives.push(primitive);
    }
    groups.push(...byKey.values());
  });
  const pose = mdxNodes.length > 0 ? nodePose(mdxNodes, clock, stillHidden) : null;
  // Animated models keep each vertex's matrix group, numbered across the model (groupOffsets), and the inverse
  // of every group's still matrix, so the play key skins the posed vertices (mdx/mdx_material.js SKINNED).
  const skinned = pose !== null && animated(mdxNodes);
  const groupOffsets = new Map();
  let groupCount = 0;
  if (skinned) {
    (json.nodes || []).forEach((node, index) => {
      const matrixGroups = (node.extras || {}).matrix_groups;
      if (!matrixGroups || matrixGroups.length === 0) return;
      groupOffsets.set(index, groupCount);
      groupCount += matrixGroups.length;
    });
  }
  // Each particle emitter also gets a group of its own node, after the matrix groups, so its particles follow
  // the node while playing (particles/particle_material.js SKINNED).
  const emitterGroups = skinned ? (sceneExtras.emitters || []).map(() => { groupCount += 1; return groupCount - 1; }) : [];
  const stillInverse = new Float32Array(groupCount * 16);
  (sceneExtras.emitters || []).forEach((emitter, index) => {
    if (emitterGroups[index] === undefined) return;
    const matrix = pose.get(emitter.id);
    stillInverse.set(matrix ? invert(matrix) : IDENTITY_16, emitterGroups[index] * 16);
  });
  const poser = skinned ? (node, arrays) => {
    const matrixGroups = ((json.nodes[node] || {}).extras || {}).matrix_groups;
    if (!matrixGroups || matrixGroups.length === 0 || !arrays._GROUP) return false;
    const matrices = groupMatrices(pose, matrixGroups);
    const offset = groupOffsets.get(node);
    matrices.forEach((matrix, group) => stillInverse.set(invert(matrix), (offset + group) * 16));
    posePoints(arrays.POSITION, 3, arrays._GROUP, matrices, false, arrays._PIVOT);
    if (arrays.NORMAL) posePoints(arrays.NORMAL, 3, arrays._GROUP, matrices, true);
    if (arrays._PIVOT) posePoints(arrays._PIVOT, 4, arrays._GROUP, matrices);
    for (let v = 0; v < arrays._GROUP.length; v += 1) arrays._GROUP[v] += offset;   // numbered across the model
    return true;
  } : null;
  const packed = packMeshes(json, binary, groups, poser);
  const doodads = packDoodads(sceneExtras.doodads || []);
  const meta = {
    nodes: (json.nodes || []).map((node) => ({ name: node.name, children: node.children, extras: withoutTracks(node.extras),
      translation: node.translation, rotation: node.rotation, scale: node.scale })),
    roots: scene.nodes,
    ambient: sceneExtras.ambient || null,
    radius: sceneExtras.radius || 0,
    boundsMin: sceneExtras.bounds_min || null,
    boundsMax: sceneExtras.bounds_max || null,
    doodadSets: sceneExtras.doodad_sets || [],
    doodadModels: doodads.models,
    doodadGroups: (sceneExtras.doodads || []).map((doodad) => doodad.groups || []),   // MODR, per doodad
    materials: json.materials || [],
    textures: (json.textures || []).map((texture) => {
      const sampler = texture.sampler === undefined ? {} : json.samplers[texture.sampler];
      return { url: new URL(json.images[texture.source].uri, base).href,
        wrapS: sampler.wrapS || 10497, wrapT: sampler.wrapT || 10497 };
    }),
    lightmaps,
    portals: sceneExtras.portals || null,   // WMO portals (extractor/models/wmo.py)
    geosetColumns,                                      // MDX: animated geosets' columns (mdx/mdx_model.js)
    sequences: sceneExtras.sequences || [],             // MDX: [name, start, end]
    globalSequences: sceneExtras.global_sequences || [],
    // MDX particle emitters (extractor/models/mdx.py), their texture URIs resolved.
    emitters: (sceneExtras.emitters || []).map((emitter, index) => ({ ...emitter,
      position: pose !== null && poser !== null ? posedPivot(pose, emitter.id, emitter.position) : emitter.position,
      texture: new URL(emitter.texture, base).href, group: emitterGroups[index] ?? -1 })),
    attachments: pose !== null ? attachmentMatrices(mdxNodes, pose) : {},   // MDX: attachment id -> 16 numbers
    groupCount,   // MDX: matrix groups across the model (0: nothing to skin)
  };
  // Texture animations go as objects (their keys typed arrays of their own), not in the JSON meta.
  const textureAnimations = (sceneExtras.texture_animations || []).map((animation) => Object.fromEntries(
    Object.entries(animation).map(([name, track]) => [name, ownTrack(track)])));
  return {
    result: { buffer: packed.buffer, table: packed.table, bounds: packed.bounds, meta: JSON.stringify(meta),
      doodads: doodads.values, doodadModel: doodads.model, stillInverse, textureAnimations },
    transfer: [packed.buffer, packed.table.buffer, packed.bounds.buffer, doodads.values.buffer, doodads.model.buffer,
      stillInverse.buffer],
  };
}

// The tracks an MDX model needs to play (mdx/mdx_model.js, asked for the first time it plays): its nodes,
// sequences, global sequences and matrix groups across the model (in the loadModel numbering). Kept out of the
// 'model' job so the page never parses them for models that only stand still.
async function loadAnimation({ url }) {
  const buffer = await (await fetchOk(url)).arrayBuffer();
  const { json, binary } = splitGlb(buffer);
  const keys = modelTracks(json, binary);
  const sceneExtras = (json.scenes[json.scene || 0] || {}).extras || {};
  const groups = [];
  for (const node of json.nodes || []) {
    const matrixGroups = (node.extras || {}).matrix_groups;
    if (matrixGroups && matrixGroups.length > 0) groups.push(...matrixGroups);
  }
  for (const emitter of sceneExtras.emitters || []) groups.push([emitter.id]);   // as loadModel numbers them
  // The animated geosets in loadModel's column order (the same rule), with their tracks.
  const playable = (sceneExtras.nodes || []).length > 0 && animated(sceneExtras.nodes);
  const geosets = [];
  for (const node of json.nodes || []) {
    const extras = node.extras;
    if (!playable || !extras || extras.geoset === undefined || (extras.matrix_groups || []).length === 0
      || (extras.alpha_track === undefined && extras.color_track === undefined)) continue;
    geosets.push({ alpha: extras.alpha, color: extras.color, alpha_track: extras.alpha_track,
      color_track: extras.color_track });
  }
  // Every node's tracks are views of `keys`: one buffer moves to the page.
  return { result: { nodes: sceneExtras.nodes || [], sequences: sceneExtras.sequences || [],
    globalSequences: sceneExtras.global_sequences || [], groups, geosets },
  transfer: keys === null ? [] : [keys.buffer] };
}

// An MDX model's packed track keys (extractor/models/mdx.py _Tracks: the scene extras' "tracks" accessor), bound
// to every track (mdx/mdx_tracks.js bindTracks); null for a model without tracks.
function modelTracks(json, binary) {
  const index = ((json.scenes[json.scene || 0] || {}).extras || {}).tracks;
  if (index === undefined) return null;
  const keys = accessorArray(json, binary, index);
  bindTracks(json, keys);
  return keys;
}

// Whether an alpha track fades (a value between 0 and 1, or interpolated between different values) rather than
// only switching a geoset on and off: a fading geoset's opaque layers blend (mdx/mdx_material.js).
function fades(track) {
  if (track === undefined) return false;
  let low = Infinity;
  let high = -Infinity;
  for (let index = 0; index < track.count; index += 1) {
    const value = track.keys[track.offset + index * track.stride + 1];
    if (value > 0.001 && value < 0.999) return true;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return track.interpolation !== 0 && high - low > 0.001;
}

// A glTF node's extras without its geoset tracks (the worker uses them; the page does not).
function withoutTracks(extras) {
  if (!extras || (extras.alpha_track === undefined && extras.color_track === undefined)) return extras;
  const { alpha_track: alpha, color_track: color, ...rest } = extras;
  return rest;
}

const IDENTITY_16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// DOODAD_FLOATS per doodad (models/mesh_table.js). A doodad no group references (lit null) is not
// drawn, as in the client: its model index is -1.

function packDoodads(doodads) {
  const models = [];
  const index = new Map();
  const values = new Float32Array(doodads.length * DOODAD_FLOATS);
  const model = new Int32Array(doodads.length);
  doodads.forEach((doodad, number) => {
    if (!doodad.exists || doodad.lit === null || doodad.lit === undefined) {
      model[number] = -1;
    } else {
      if (!index.has(doodad.model)) index.set(doodad.model, models.push(doodad.model) - 1);
      model[number] = index.get(doodad.model);
    }
    values.set([...doodad.translation, ...doodad.rotation, doodad.scale, ...doodad.color,
      doodad.lit === 'interior' ? 1 : 0], number * DOODAD_FLOATS);
  });
  return { models, values, model };
}

// Merged arrays of every mesh, 4-byte aligned, in one buffer; offsets in bytes, -1 = absent.
// poser(node, arrays): optional, poses a node's merged arrays in place (MDX frozen pose); true if it did.
function packMeshes(json, binary, groups, poser = null) {
  const table = new Int32Array(groups.length * MESH_FIELDS.length);
  const bounds = new Float32Array(groups.length * 6);
  const pieces = [];
  let size = 0;
  const place = (array) => {
    const offset = size;
    pieces.push([offset, array]);
    size += array.byteLength + (-array.byteLength & 3);
    return offset;
  };
  groups.forEach(({ node, lightmap, primitives }, row) => {
    const first = primitives[0];
    const vertices = primitives.reduce((sum, item) => sum + json.accessors[item.attributes.POSITION].count, 0);
    const arrays = {};
    for (const name of ['POSITION', 'NORMAL', 'TEXCOORD_0', 'TEXCOORD_1', '_MOCV', '_PIVOT', '_GROUP']) {
      arrays[name] = name in first.attributes ? mergeAttribute(json, binary, primitives, name) : null;
    }
    const posed = poser !== null && poser(node, arrays);
    const at = (name) => (arrays[name] !== null ? place(arrays[name]) : -1);
    const { indices, wide } = mergeIndices(json, binary, primitives, vertices);
    const fields = {
      node, material: first.material, interior: (first.extras || {}).light === 'interior' ? 1 : 0,
      lightmap, vertices,
      position: at('POSITION'), normal: at('NORMAL'), uv: at('TEXCOORD_0'), uv1: at('TEXCOORD_1'),
      mocv: at('_MOCV'), indices: indices.length, indexOffset: place(indices), wide: wide ? 1 : 0,
      pivot: at('_PIVOT'),
      group: posed ? at('_GROUP') : -1,   // MDX: each vertex's matrix group across the model, for the play key
    };
    MESH_FIELDS.forEach((field, column) => { table[row * MESH_FIELDS.length + column] = fields[field]; });
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    if (posed) {
      const p = arrays.POSITION;
      for (let i = 0; i < p.length; i += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          box[axis] = Math.min(box[axis], p[i + axis]);
          box[axis + 3] = Math.max(box[axis + 3], p[i + axis]);
        }
      }
    } else {
      for (const primitive of primitives) {
        const accessor = json.accessors[primitive.attributes.POSITION];
        for (let axis = 0; axis < 3; axis += 1) {
          box[axis] = Math.min(box[axis], accessor.min[axis]);
          box[axis + 3] = Math.max(box[axis + 3], accessor.max[axis]);
        }
      }
    }
    bounds.set(box, row * 6);
  });
  const buffer = new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer);
  for (const [offset, array] of pieces) bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
  return { buffer, table, bounds };
}

function mergeAttribute(json, binary, primitives, name) {
  const first = json.accessors[primitives[0].attributes[name]];
  const Type = COMPONENTS[first.componentType];
  const width = WIDTH[first.type];
  const total = primitives.reduce((sum, item) => sum + json.accessors[item.attributes[name]].count, 0);
  const merged = new Type(total * width);
  let at = 0;
  for (const primitive of primitives) {
    const source = accessorArray(json, binary, primitive.attributes[name]);
    merged.set(source, at);
    at += source.length;
  }
  return merged;
}

function mergeIndices(json, binary, primitives, vertices) {
  const wide = vertices > 0xFFFF;
  const total = primitives.reduce((sum, item) => sum + json.accessors[item.indices].count, 0);
  const indices = wide ? new Uint32Array(total) : new Uint16Array(total);
  let at = 0;
  let base = 0;
  for (const primitive of primitives) {
    const source = accessorArray(json, binary, primitive.indices);
    for (let index = 0; index < source.length; index += 1) indices[at + index] = source[index] + base;
    at += source.length;
    base += json.accessors[primitive.attributes.POSITION].count;
  }
  return { indices, wide };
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

// libs/terrain/liquid.py (format 2): 32-byte header, 16 bytes per section, then per section positions,
// two values per vertex (depth, or magma s and t) and indices.
function decodeLiquid(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== LIQUID_MAGIC || view.getUint32(4, true) !== 2) throw new Error(`not a format 2 liquid file: ${magic}`);
  const count = view.getUint32(12, true);
  const surfaces = [];
  for (let index = 0; index < count; index += 1) {
    const at = 32 + 16 * index;
    const kind = view.getUint32(at, true);
    const vertexCount = view.getUint32(at + 4, true);
    const indexCount = view.getUint32(at + 8, true);
    const offset = view.getUint32(at + 12, true);
    const valuesAt = offset + vertexCount * 12;
    const indicesAt = offset + vertexCount * 20;
    surfaces.push({
      kind,
      positions: positionsToThree(new Float32Array(buffer, offset, vertexCount * 3)),
      values: new Float32Array(buffer.slice(valuesAt, valuesAt + vertexCount * 8)),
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

// The mip chain is made here, so the main thread uploads one layer of the terrain texture
// array without three.js regenerating mipmaps for every layer (12 ms per new texture, measured).
async function loadTexture({ url, size }) {
  const blob = await (await fetchOk(url)).blob();
  const source = await createImageBitmap(blob, COLOR_IMAGE);
  const levels = (await mipLevels(source, size, size)).map((level) => level.data);
  source.close();
  return { result: { levels, size }, transfer: levels.map((level) => level.buffer) };
}

// --- Far terrain (WDL) ------------------------------------------------------

const GLB_MAGIC = 0x46546c67;     // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMPONENTS = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
};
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
  // The minimap as mip levels at its square size class, for the texture pool.
  let image = null;
  if (textureInfo !== undefined) {
    const source = json.images[json.textures[textureInfo.index].source];
    const minimapUrl = new URL(source.uri, new URL(url, self.location.href)).href;
    const bitmap = await createImageBitmap(await (await fetchOk(minimapUrl)).blob(), COLOR_IMAGE);
    const size = sizeClass(bitmap.width, bitmap.height);
    image = { size, levels: (await mipLevels(bitmap, size, size)).map((level) => level.data) };
    bitmap.close();
  }
  const color = material.pbrMetallicRoughness.baseColorFactor || [1, 1, 1, 1];
  const transfer = [positions.buffer, normals.buffer, uv.buffer, indices.buffer];
  if (image !== null) transfer.push(...image.levels.map((level) => level.buffer));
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
  if (json === null) throw new Error('GLB without a JSON chunk');
  // A model with no geometry (particle emitters only, e.g. FreeStandingTorch02) has no BIN chunk.
  return { json, binary: binary === null ? new ArrayBuffer(0) : binary };
}

// A fresh, tightly packed copy of one accessor (libs/gltf writes no strides or sparse data).
function accessorArray(json, binary, index) {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const Type = COMPONENTS[accessor.componentType];
  const length = accessor.count * WIDTH[accessor.type];
  const start = (view.byteOffset || 0) + (accessor.byteOffset || 0);
  if (view.byteStride !== undefined && view.byteStride !== Type.BYTES_PER_ELEMENT * WIDTH[accessor.type]) {
    throw new Error(`accessor ${index}: libs/gltf never interleaves, and this view does`);
  }
  return new Type(binary.slice(start, start + length * Type.BYTES_PER_ELEMENT));
}
