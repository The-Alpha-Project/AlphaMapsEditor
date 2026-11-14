// An MDX model posed as the 0.5.3 client poses it (Engine/Source/Anim/Anim.cpp: TransformObjectView,
// PlaceObject, PlaceModelObject; Anim/Transform.cpp: TranslateView, RotateView, ScaleView;
// Model/ModelAnim.cpp: BuildPrimBone), from the nodes in the GLB's scene extras
// (extractor/models/mdx.py). One owner for posing; plain arrays, no three.js, so the loader worker
// poses each model off the main thread (workers/loader_worker.js) and the tracks never reach the page.
//
//   const pose = nodePose(nodes, clock, hidden)  Map(object id -> 16 numbers, column-major), glTF axes;
//                                                hidden: the geosets hidden at the clock (geosetStill)
//   const { alpha, color } = geosetStill(extras, clock)    a geoset's alpha and colour at the clock
//   const groups = groupMatrices(pose, matrixGroups)    per matrix group (bone object ids) a matrix
//   writeSkin(pose, matrixGroups, inverse, pixels, at)  per group its matrix times its still inverse, the top three
//                                                rows written as 3 RGBA texels from `at` (a bones texture row)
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
//   geoset  alpha and colour from its tracks, else the static values, clamped to 0..1; alpha 0 hides it
//           and the bones of that geoset (with their subtree) are not placed: they keep the bind pose
//           here, where the client keeps their last matrices (Anim/Transform.cpp: CalcGeosetColor,
//           CAnimBoneObj::IsVisible; Anim.cpp: PrepareObjectHierarchyViews)
//   billboard  a billboarded bone's rotation is replaced by one facing the camera, so its vertices keep their
//           bind-pose offset around the posed pivot (posePoints with billboard pivots), and the material turns
//           them (mdx/mdx_material.js)
// Not done here: the flags that drop a parent's translation, rotation or scale.
//
// Axes: the GLB is in glTF axes, (x, y, z)_gltf = (-y, z, -x)_model. A pivot or translation turns the same
// way; a quaternion's vector part too; a scale's components follow the axes: (sy, sz, sx).

import { evaluateTrack } from './mdx_tracks.js';

const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export function nodePose(nodes, clock, hidden = null) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const pose = new Map();
  const unplaced = new Set();   // bones of hidden geosets and everything below them
  const place = (node, depth) => {
    if (pose.has(node.id)) return pose.get(node.id);
    const parent = byId.get(node.parent);
    const parentMatrix = parent !== undefined && parent !== node && depth < 256 ? place(parent, depth + 1) : IDENTITY;
    if ((parent !== undefined && unplaced.has(parent.id))
      || (hidden !== null && node.kind === 'bone' && node.geoset >= 0 && hidden.has(node.geoset))) {
      unplaced.add(node.id);
      pose.set(node.id, [...IDENTITY]);
      return pose.get(node.id);
    }
    const p = toGltf(node.pivot);
    const t = node.translation ? toGltf(evaluateTrack(node.translation, clock, [0, 0, 0])) : [0, 0, 0];
    const [qx, qy, qz, qw] = node.rotation ? evaluateTrack(node.rotation, clock, [0, 0, 0, 1])
      : [0, 0, 0, 1];
    const s = node.scale ? evaluateTrack(node.scale, clock, [1, 1, 1]) : [1, 1, 1];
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

export function geosetStill(extras, clock) {
  const clamp = (value) => Math.min(Math.max(value, 0), 1);
  let alpha = extras.alpha === undefined ? 1 : extras.alpha;
  let color = extras.color || [1, 1, 1];
  if (extras.alpha_track) alpha = evaluateTrack(extras.alpha_track, clock, [alpha])[0];
  if (extras.color_track) color = evaluateTrack(extras.color_track, clock, color);
  return { alpha: clamp(alpha), color: color.map(clamp) };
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

// The play key's bones (mdx/mdx_model.js poseRow): per matrix group the average of its bones' matrices
// (groupMatrices) times the group's still inverse (16 numbers each in `inverse`), whose rows 0-2 go to `pixels`
// as three RGBA texels per group from float index `at`. One loop, no arrays per group.
export function writeSkin(pose, matrixGroups, inverse, pixels, at) {
  const g = new Float64Array(16);
  for (let index = 0; index < matrixGroups.length; index += 1) {
    g.fill(0);
    let count = 0;
    for (const id of matrixGroups[index]) {
      const matrix = pose.get(id);
      if (matrix === undefined) continue;
      for (let i = 0; i < 16; i += 1) g[i] += matrix[i];
      count += 1;
    }
    if (count === 0) { g[0] = 1; g[5] = 1; g[10] = 1; g[15] = 1; } else if (count > 1) {
      for (let i = 0; i < 16; i += 1) g[i] /= count;
    }
    const s = index * 16;
    const out = at + index * 12;
    for (let row = 0; row < 3; row += 1) {
      for (let column = 0; column < 4; column += 1) {
        const c = s + column * 4;
        pixels[out + row * 4 + column] = g[row] * inverse[c] + g[4 + row] * inverse[c + 1]
          + g[8 + row] * inverse[c + 2] + g[12 + row] * inverse[c + 3];
      }
    }
  }
}

// In place: each vertex's first three components moved by its group's matrix (a direction only turned and
// normalised); any further components (a pivot's w) stay. billboard: the bind-pose pivots (4 per vertex):
// a vertex with one (w > 0.5) keeps its offset from it around the posed pivot instead.
export function posePoints(array, width, vertexGroups, groups, direction = false, billboard = null) {
  const count = array.length / width;
  for (let v = 0; v < count; v += 1) {
    if (billboard !== null && billboard[v * 4 + 3] > 0.5 && !direction) {
      const m = groups[vertexGroups[v]] || IDENTITY;
      const px = billboard[v * 4]; const py = billboard[v * 4 + 1]; const pz = billboard[v * 4 + 2];
      const i = v * width;
      const ox = array[i] - px; const oy = array[i + 1] - py; const oz = array[i + 2] - pz;
      array[i] = m[0] * px + m[4] * py + m[8] * pz + m[12] + ox;
      array[i + 1] = m[1] * px + m[5] * py + m[9] * pz + m[13] + oy;
      array[i + 2] = m[2] * px + m[6] * py + m[10] * pz + m[14] + oz;
      continue;
    }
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

// The inverse of a 4 x 4 matrix (column-major); the identity when it has none.
export function invert(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10; const b01 = a00 * a12 - a02 * a10; const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11; const b04 = a01 * a13 - a03 * a11; const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30; const b07 = a20 * a32 - a22 * a30; const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31; const b10 = a21 * a33 - a23 * a31; const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return [...IDENTITY];
  const d = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * d, (a02 * b10 - a01 * b11 - a03 * b09) * d,
    (a31 * b05 - a32 * b04 + a33 * b03) * d, (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d, (a00 * b11 - a02 * b08 + a03 * b07) * d,
    (a32 * b02 - a30 * b05 - a33 * b01) * d, (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d,
    (a30 * b04 - a31 * b02 + a33 * b00) * d, (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d,
    (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ];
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
