// Geometry from a model the loader worker packed (workers/loader_worker.js,
// loadModel): typed-array views into its one buffer, so nothing is copied on
// the main thread. Shared by WMO and MDX models.
//
//   const { rows, meta } = unpackModel(data)          rows: [{row, fields}] per merged mesh
//   const geometry = packedGeometry(data, row, fields)

import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three';
import { meshCount, meshRow } from './mesh_table.js';

export function unpackModel(data) {
  const rows = [];
  for (let row = 0; row < meshCount(data.table); row += 1) rows.push({ row, fields: meshRow(data.table, row) });
  const meta = JSON.parse(data.meta);
  meta.textureAnimations = data.textureAnimations || [];   // MDX: tracks with typed keys (loader worker)
  return { rows, meta };
}

export function packedGeometry(data, row, fields) {
  const geometry = new BufferGeometry();
  const count = fields.vertices;
  const view = (Type, offset, width) => new Type(data.buffer, offset, count * width);
  geometry.setAttribute('position', new BufferAttribute(view(Float32Array, fields.position, 3), 3));
  if (fields.normal >= 0) geometry.setAttribute('normal', new BufferAttribute(view(Float32Array, fields.normal, 3), 3));
  if (fields.uv >= 0) geometry.setAttribute('uv', new BufferAttribute(view(Float32Array, fields.uv, 2), 2));
  if (fields.uv1 >= 0) geometry.setAttribute('uv1', new BufferAttribute(view(Float32Array, fields.uv1, 2), 2));
  // Billboards (mdx/mdx_material.js): per vertex the pivot it turns around, and 1, or zeros.
  if (fields.pivot >= 0) geometry.setAttribute('pivot', new BufferAttribute(view(Float32Array, fields.pivot, 4), 4));
  // MDX animated models: each vertex's matrix group across the model, for the play key (mdx/mdx_material.js).
  if (fields.group >= 0) geometry.setAttribute('group', new BufferAttribute(view(Float32Array, fields.group, 1), 1));
  if (fields.mocv >= 0) geometry.setAttribute('mocv', new BufferAttribute(view(Uint8Array, fields.mocv, 4), 4, true));
  const IndexType = fields.wide ? Uint32Array : Uint16Array;
  geometry.setIndex(new BufferAttribute(new IndexType(data.buffer, fields.indexOffset, fields.indices), 1));
  const b = data.bounds.subarray(row * 6, row * 6 + 6);
  geometry.boundingBox = new Box3(new Vector3(b[0], b[1], b[2]), new Vector3(b[3], b[4], b[5]));
  geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new Sphere());
  return geometry;
}
