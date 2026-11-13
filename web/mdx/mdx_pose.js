// An MDX model posed as the 0.5.3 client poses it (Engine/Source/Anim/Anim.cpp: TransformObjectView,
// PlaceObject, PlaceModelObject; Anim/Transform.cpp: TranslateView, RotateView, ScaleView;
// Model/ModelAnim.cpp: BuildPrimBone), from the nodes in the GLB's scene extras
// (extractor/models/mdx.py). One owner for posing; plain arrays, no three.js, so the loader worker
// poses each model off the main thread (workers/loader_worker.js) and the tracks never reach the page.
//
//   const pose = nodePose(nodes, clock)          Map(object id -> 16 numbers, column-major), glTF axes
//   const groups = groupMatrices(pose, matrixGroups)    per matrix group (bone object ids) a matrix
//   posePoints(array, width, vertexGroups, groups, direction)   in place: positions (width 3), pivots
//                                                                (width 4) or normals (direction true)
//   attachmentMatrices(nodes, pose)              {attachment id: 16 numbers}: where an item is attached
//   posedPivot(nodes, pose, objectId, pivot)     a node's pivot (model axes) at the pose, model axes
//
// The client's rules:
//   node    M = M_parent * T(pivot) * T(translation) * R(rotation) * S(scale) * T(-pivot), the tracks
//           evaluated at the clock (mdx/mdx_tracks.js); a node whose parent is not a node of the model
//           starts from the identity
//   vertex  the average of its matrix group's bone matrices, element by element (BuildPrimBone)
//   item    attached at its attachment node's matrix before the final T(-pivot) (PlaceModelObject)
// Not done here: billboarded bones (the material turns those vertices to the camera,
// mdx/mdx_material.js), the flags that drop a parent's translation, rotation or scale, and bone
// visibility tracks.
//
// Axes: the GLB is in glTF axes, (x, y, z)_gltf = (-y, z, -x)_model. A pivot or translation turns the same
// way; a quaternion's vector part too; a scale's components follow the axes: (sy, sz, sx).

import { evaluateTrack } from './mdx_tracks.js';

const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export function nodePose(nodes, clock) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const pose = new Map();
  const place = (node, depth) => {
    if (pose.has(node.id)) return pose.get(node.id);
    const parent = byId.get(node.parent);
    const parentMatrix = parent !== undefined && parent !== node && depth < 256 ? place(parent, depth + 1) : IDENTITY;
    const p = toGltf(node.pivot);
    const t = node.translation ? toGltf(evaluateTrack(withWidth(node.translation, 3), clock, [0, 0, 0])) : [0, 0, 0];
    const [qx, qy, qz, qw] = node.rotation ? evaluateTrack(withWidth(node.rotation, 4), clock, [0, 0, 0, 1])
      : [0, 0, 0, 1];
    const s = node.scale ? evaluateTrack(withWidth(node.scale, 3), clock, [1, 1, 1]) : [1, 1, 1];
    // T(pivot) T(t) R S T(-pivot): a rotation-scale block, and a translation p + t - (R S) p.
    const rs = rotationScale([-qy, qz, -qx, qw], [s[1], s[2], s[0]]);
    const local = [...rs];
    const rp = [rs[0] * p[0] + rs[4] * p[1] + rs[8] * p[2], rs[1] * p[0] + rs[5] * p[1] + rs[9] * p[2],
      rs[2] * p[0] + rs[6] * p[1] + rs[10] * p[2]];
    local[12] = p[0] + t[0] - rp[0];
    local[13] = p[1] + t[1] - rp[1];
    local[14] = p[2] + t[2] - rp[2];
    const matrix = multiply(parentMatrix, local);
    pose.set(node.id, matrix);
    return matrix;
  };
  for (const node of nodes) place(node, 0);
  return pose;
}

export function groupMatrices(pose, matrixGroups) {
  return matrixGroups.map((bones) => {
    const sum = new Array(16).fill(0);
    let count = 0;
    for (const id of bones) {
      const matrix = pose.get(id);
      if (matrix === undefined) continue;
      for (let i = 0; i < 16; i += 1) sum[i] += matrix[i];
      count += 1;
    }
    return count === 0 ? [...IDENTITY] : sum.map((value) => value / count);
  });
}

// In place: each vertex's first three components moved by its group's matrix (a direction only turned and
// normalised); any further components (a pivot's w) stay.
export function posePoints(array, width, vertexGroups, groups, direction = false) {
  const count = array.length / width;
  for (let v = 0; v < count; v += 1) {
    const m = groups[vertexGroups[v]] || IDENTITY;
    const i = v * width;
    const x = array[i];
    const y = array[i + 1];
    const z = array[i + 2];
    let nx = m[0] * x + m[4] * y + m[8] * z;
    let ny = m[1] * x + m[5] * y + m[9] * z;
    let nz = m[2] * x + m[6] * y + m[10] * z;
    if (direction) {
      const length = Math.hypot(nx, ny, nz) || 1;
      nx /= length; ny /= length; nz /= length;
    } else {
      nx += m[12]; ny += m[13]; nz += m[14];
    }
    array[i] = nx;
    array[i + 1] = ny;
    array[i + 2] = nz;
  }
}

export function attachmentMatrices(nodes, pose) {
  const found = {};
  for (const node of nodes) {
    if (node.kind !== 'attachment' || node.attachment < 0) continue;
    const p = toGltf(node.pivot);
    found[node.attachment] = multiply(pose.get(node.id), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, p[0], p[1], p[2], 1]);
  }
  return found;
}

export function posedPivot(pose, objectId, pivot) {
  const m = pose.get(objectId);
  if (m === undefined) return pivot;
  const [x, y, z] = toGltf(pivot);
  const gx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const gy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const gz = m[2] * x + m[6] * y + m[10] * z + m[14];
  return [-gz, -gx, gy];   // glTF -> model axes
}

// Whether any node moves at all (else the bind pose is the pose).
export function animated(nodes) {
  return nodes.some((node) => node.translation || node.rotation || node.scale);
}

function rotationScale([x, y, z, w], [sx, sy, sz]) {
  const length = Math.hypot(x, y, z, w) || 1;
  x /= length; y /= length; z /= length; w /= length;
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    0, 0, 0, 1,
  ];
}

function multiply(a, b) {
  const out = new Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[column * 4 + row] = a[row] * b[column * 4] + a[4 + row] * b[column * 4 + 1]
        + a[8 + row] * b[column * 4 + 2] + a[12 + row] * b[column * 4 + 3];
    }
  }
  return out;
}

function toGltf([x, y, z]) {
  return [-y, z, -x];
}

function withWidth(track, width) {
  if (track.width === undefined) track.width = width;
  return track;
}
