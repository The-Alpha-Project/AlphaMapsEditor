// Which liquid the camera is in, as the 0.5.3 client asks each frame (WorldClient/WorldScene.cpp:
// PrepareRenderLiquid; Common/DayNight.cpp reads it as SceneCamLiquidStatus). Owned by CameraLiquid:
//
//   const liquid = cameraLiquid.update(camera, terrain, wmos)   -> CAMERA_LIQUID.*
//
// The client's rules:
//   point   the camera, lowered to the lowest of the near plane's four corners (looking down from just
//           above the surface already counts as under it)
//   kinds   river and WMO water 0, ocean 1, magma 2, slime 3, none 15; river and ocean are "under water"
// Found here by looking straight up from that point at the liquid surfaces of the fine terrain tile under
// the camera and of the buildings around it: the nearest surface above the point gives its liquid. Each
// liquid mesh gets a 32 x 32 grid of its triangles on first use, so a test reads a few triangles.
// Terrain slime has no surface (the client draws none), so the camera is never in it.

import { Matrix4, Vector3 } from 'three';
import { tileKey, tileOf } from '../renderer/coordinates.js';
import { LIQUID_KINDS } from './liquid_material.js';

export const CAMERA_LIQUID = { river: 0, ocean: 1, magma: 2, slime: 3, none: 15 };
const REACH = 2000;   // yards: how far above the point a surface still counts
const GRID = 32;
const TERRAIN_KIND = { [LIQUID_KINDS.river]: 0, [LIQUID_KINDS.ocean]: 1, [LIQUID_KINDS.magma]: 2, [LIQUID_KINDS.slime]: 3 };
const WMO_KIND = { water: 0, magma: 2, slime: 3 };
const NEAR_CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];

export class CameraLiquid {
  constructor() {
    this.local = new Vector3();
    this.inverse = new Matrix4();
    this.point = new Vector3();
    this.corner = new Vector3();
    this.liquid = CAMERA_LIQUID.none;
  }

  // camera: three.js camera (world matrices current); terrain: TerrainStreamer; wmos: WmoStreamer.
  update(camera, terrain, wmos) {
    this.point.copy(camera.position);
    for (const [x, y] of NEAR_CORNERS) {
      this.point.y = Math.min(this.point.y, this.corner.set(x, y, -1).unproject(camera).y);
    }
    let nearest = REACH;
    let hit = null;
    for (const mesh of this.meshesAt(terrain, wmos)) {
      const above = this.surfaceAbove(mesh);
      if (above !== null && above < nearest) { nearest = above; hit = mesh; }
    }
    if (hit === null) {
      this.liquid = CAMERA_LIQUID.none;
    } else {
      const kind = hit.userData.liquidKind;
      this.liquid = typeof kind === 'string' ? WMO_KIND[kind] ?? CAMERA_LIQUID.none : TERRAIN_KIND[kind] ?? CAMERA_LIQUID.none;
    }
    return this.liquid;
  }

  // The nearest liquid surface over `point` (three.js world) within `reach` yards above it -> its height (three.js
  // y), or null. For walkers (movement/npc_walkers.js): one whose floor lies under a liquid swims at its surface.
  surfaceOver(point, terrain, wmos, reach) {
    this.point.copy(point);
    let nearest = Infinity;
    for (const mesh of this.meshesAt(terrain, wmos)) {
      const above = this.surfaceAbove(mesh);
      if (above !== null && above < nearest) nearest = above;
    }
    return nearest <= reach ? point.y + nearest : null;
  }

  // The liquid meshes around this.point: the fine terrain tile's and those of the buildings whose box holds it.
  meshesAt(terrain, wmos) {
    const meshes = [];
    const { row, col } = tileOf(-this.point.z, -this.point.x);
    const fine = terrain.fine.get(tileKey(row, col));
    if (fine !== undefined && fine.state === 'attached') {
      for (const mesh of fine.tile.liquids) meshes.push(mesh);
    }
    const world = { x: -this.point.z, y: -this.point.x };
    for (const instance of wmos.instances.values()) {
      if (instance.group === null) continue;
      const [low, high] = instance.placement.bounds;
      if (world.x < low[0] || world.x > high[0] || world.y < low[1] || world.y > high[1]) continue;
      instance.group.traverse((object) => { if (object.isMesh && object.userData.liquidKind !== undefined) meshes.push(object); });
    }
    return meshes;
  }

  // How far above the point (world yards) the mesh's surface is, or null when it is not above it.
  surfaceAbove(mesh) {
    const grid = mesh.userData.liquidGrid || (mesh.userData.liquidGrid = triangleGrid(mesh.geometry));
    this.inverse.copy(mesh.matrixWorld).invert();
    const p = this.local.copy(this.point).applyMatrix4(this.inverse);
    const cx = Math.floor((p.x - grid.minX) / grid.sizeX * GRID);
    const cz = Math.floor((p.z - grid.minZ) / grid.sizeZ * GRID);
    if (cx < 0 || cz < 0 || cx >= GRID || cz >= GRID) return null;
    const position = mesh.geometry.getAttribute('position').array;
    const index = mesh.geometry.index.array;
    let best = null;
    for (const triangle of grid.cells[cz * GRID + cx]) {
      const a = index[triangle * 3] * 3;
      const b = index[triangle * 3 + 1] * 3;
      const c = index[triangle * 3 + 2] * 3;
      const height = heightIn(p.x, p.z, position, a, b, c);
      if (height !== null && height >= p.y && (best === null || height < best)) best = height;
    }
    if (best === null) return null;
    const scale = mesh.matrixWorld.elements[5];   // the y axis scale: liquids are never turned off the vertical
    return (best - p.y) * scale;
  }
}

// Triangles bucketed by the cells of their box on the ground (local x, z).
function triangleGrid(geometry) {
  const position = geometry.getAttribute('position').array;
  const index = geometry.index.array;
  let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity;
  for (let v = 0; v < position.length; v += 3) {
    minX = Math.min(minX, position[v]); maxX = Math.max(maxX, position[v]);
    minZ = Math.min(minZ, position[v + 2]); maxZ = Math.max(maxZ, position[v + 2]);
  }
  const sizeX = Math.max(maxX - minX, 1e-6);
  const sizeZ = Math.max(maxZ - minZ, 1e-6);
  const cells = Array.from({ length: GRID * GRID }, () => []);
  const cell = (value, min, size) => Math.min(GRID - 1, Math.max(0, Math.floor((value - min) / size * GRID)));
  for (let t = 0; t < index.length / 3; t += 1) {
    const xs = [0, 1, 2].map((k) => position[index[t * 3 + k] * 3]);
    const zs = [0, 1, 2].map((k) => position[index[t * 3 + k] * 3 + 2]);
    for (let x = cell(Math.min(...xs), minX, sizeX); x <= cell(Math.max(...xs), minX, sizeX); x += 1) {
      for (let z = cell(Math.min(...zs), minZ, sizeZ); z <= cell(Math.max(...zs), minZ, sizeZ); z += 1) {
        cells[z * GRID + x].push(t);
      }
    }
  }
  return { minX, minZ, sizeX, sizeZ, cells };
}

// The height of the triangle (vertex offsets a, b, c) at local x, z, or null outside it.
function heightIn(x, z, p, a, b, c) {
  const d = (p[b + 2] - p[c + 2]) * (p[a] - p[c]) + (p[c] - p[b]) * (p[a + 2] - p[c + 2]);
  if (Math.abs(d) < 1e-9) return null;
  const u = ((p[b + 2] - p[c + 2]) * (x - p[c]) + (p[c] - p[b]) * (z - p[c + 2])) / d;
  const v = ((p[c + 2] - p[a + 2]) * (x - p[c]) + (p[a] - p[c]) * (z - p[c + 2])) / d;
  const w = 1 - u - v;
  if (u < -1e-6 || v < -1e-6 || w < -1e-6) return null;
  return u * p[a + 1] + v * p[b + 1] + w * p[c + 1];
}

export function underWater(liquid) {
  return liquid === CAMERA_LIQUID.river || liquid === CAMERA_LIQUID.ocean;
}
