// The row layout of the merged-mesh table the loader worker sends for a model
// (workers/loader_worker.js, loadModel) and the main thread reads
// (wmo/wmo_model.js). Offsets are bytes into the model's buffer; -1 = absent.

export const MESH_FIELDS = ['node', 'material', 'interior', 'lightmap', 'vertices', 'position', 'normal', 'uv',
  'uv1', 'mocv', 'indices', 'indexOffset', 'wide', 'pivot', 'group'];

export function meshRow(table, row) {
  const fields = {};
  MESH_FIELDS.forEach((field, column) => { fields[field] = table[row * MESH_FIELDS.length + column]; });
  return fields;
}

export function meshCount(table) {
  return table.length / MESH_FIELDS.length;
}

// A WMO doodad packed by the worker: translation (3), rotation (4), scale, colour RGBA 0..255 (4),
// interior (1 or 0), WMO-local and in glTF axes.
export const DOODAD_FLOATS = 13;
