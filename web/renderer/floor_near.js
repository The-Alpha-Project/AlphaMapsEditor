// The floor at a place nearest a height (step 4): the terrain's surface and every WMO surface straight below a high
// point there, from what is loaded. For the full-screen map's edits (minimap/map_editing.js) and the top view's
// height cut (camera/top_view.js): so a place in a cave or a building does not jump to the surface.
//
//   floorNear(view, x, y, reference) -> z   world axes; none loaded there: the reference
//   floorBelow(view, x, y, height) -> z     the highest surface at (or just above) the height: the floor under it
//   floorsAt(view, x, y) -> [z]             every surface there

import { Raycaster, Vector3 } from 'three';
import { worldToThree } from './coordinates.js';

const PROBE = 3000;           // yards above a place the floor search starts

// Every surface height straight below a high point at (x, y): the terrain's and each WMO's (world z).
export function floorsAt(view, x, y) {
  const heights = [];
  const raycaster = new Raycaster(worldToThree(x, y, PROBE, new Vector3()), new Vector3(0, -1, 0), 0, PROBE * 2);
  const ground = view.streamer.groundBelow(raycaster);
  if (ground !== undefined) heights.push(ground.point.y);
  for (const instance of view.wmos.instances.values()) {
    if (instance.group === null || !instance.parts) continue;
    for (const part of instance.parts) {
      if (!raycaster.ray.intersectsSphere(part.sphere)) continue;
      for (const mesh of part.object.children) {
        if (!mesh.isMesh || mesh.userData.liquidKind !== undefined) continue;
        for (const hit of raycaster.intersectObject(mesh, false)) heights.push(hit.point.y);
      }
    }
  }
  return heights;
}

export function floorNear(view, x, y, reference) {
  const heights = floorsAt(view, x, y);
  if (heights.length === 0) return reference;
  return heights.reduce((best, h) => (Math.abs(h - reference) < Math.abs(best - reference) ? h : best));
}

// The floor under a height: the highest surface at most `slack` yards above it (one stood on), else the nearest.
export function floorBelow(view, x, y, height, slack = 0.5) {
  const heights = floorsAt(view, x, y).filter((h) => h <= height + slack);
  return heights.length === 0 ? floorNear(view, x, y, height) : Math.max(...heights);
}
