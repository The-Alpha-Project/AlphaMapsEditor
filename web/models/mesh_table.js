// The row layout of the merged-mesh table the loader worker sends for a model
// (workers/loader_worker.js, loadModel) and the main thread reads
// (wmo/wmo_model.js). Offsets are bytes into the model's buffer; -1 = absent.

export const MESH_FIELDS = ['node', 'material', 'interior', 'lightmap', 'vertices', 'position', 'normal', 'uv',
  'uv1', 'mocv', 'indices', 'indexOffset', 'wide'];

export function meshRow(table, row) {
  const fields = {};
  MESH_FIELDS.forEach((field, column) => { fields[field] = table[row * MESH_FIELDS.length + column]; });
  return fields;
}

export function meshCount(table) {
  return table.length / MESH_FIELDS.length;
}
