// Whether anything lies between the camera and a far point in a direction (step 3.9: the glare of the sun and
// the moon), as the client's CWorld::Intersect asks with WQF_terrain | WQF_mapobjCollision | WQF_doodadRender
// (DNGlare::IsVisible, WorldClient/MapRender.cpp): the terrain, the buildings and the doodads, not units.
//
//   const sight = new LineOfSight({ terrain, wmos, doodads, tiles })
//   sight.blocked(origin, direction, reach) -> boolean   three.js axes; reach in yards
//   sight.pickBlocked(origin, direction, reach, skip) -> boolean   the same for picking (inspector/go_picker.js),
//       with the terrain blocking only where the ray goes into it from above, through its drawn face: in a cave
//       under a mountain everything is below the ground and nothing there is hidden by it, and from below the
//       terrain is not drawn (one-sided). A step over a terrain hole (no ground under it: a
//       cave mouth) starts the side anew. skip: a placed building's unique_id left out (the picked WMO itself).
//
//   terrain    stepped along the ray (2 yards, growing with distance) with the height under each step
//              (TerrainStreamer.groundBelow); stops once the ray is above the highest terrain of the map's tiles
//   buildings  the groups of drawn WMO instances whose sphere the ray crosses, their meshes raycast
//   doodads    drawn doodad instances whose sphere the ray crosses, their model's parts raycast
// Costs a few milliseconds at most; the sky asks only every few frames, and only while the glare could show.

import { DoubleSide, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Sphere, Vector3 } from 'three';
import { tileKey, tileOf } from './coordinates.js';

const PROBE_HEIGHT = 2000;   // yards above, for the height under a step
const FIRST_STEP = 2;
const STEP_GROWTH = 0.04;   // 2 yards near, about 22 yards at 500

export class LineOfSight {
  constructor({ terrain, wmos, doodads, tiles }) {
    Object.assign(this, { terrain, wmos, doodads });
    this.tiles = tiles;     // tile key -> {minZ, maxZ}: a step above its tile's highest point needs no lookup
    this.top = -Infinity;   // the highest terrain of the map (three.js y)
    for (const tile of tiles.values()) this.top = Math.max(this.top, tile.maxZ);
    this.origin = new Vector3();
    this.downward = new Vector3(0, -1, 0);
    this.raycaster = new Raycaster();
    this.down = new Raycaster();
    this.down.far = PROBE_HEIGHT * 2;
    this.point = new Vector3();
    this.sphere = new Sphere();
    this.probe = new Mesh(undefined, new MeshBasicMaterial({ side: DoubleSide }));
    this.inverse = new Matrix4();
  }

  blocked(origin, direction, reach) {
    return this.terrainBlocks(origin, direction, reach) || this.buildingsBlock(origin, direction, reach)
      || this.doodadsBlock(origin, direction, reach);
  }

  pickBlocked(origin, direction, reach, skip = null) {
    return this.terrainCrossed(origin, direction, reach) || this.buildingsBlock(origin, direction, reach, skip)
      || this.doodadsBlock(origin, direction, reach);
  }

  terrainCrossed(origin, direction, reach) {
    let side = null;   // true above the ground, false below, null not known yet (or over a hole)
    let distance = 0;
    for (let steps = 0; steps < 2000; steps += 1) {
      this.point.copy(origin).addScaledVector(direction, Math.min(distance, reach));
      const { row, col } = tileOf(-this.point.z, -this.point.x);   // three.js -> world x, y
      const tile = this.tiles.get(tileKey(row, col));
      let above = null;
      if (tile === undefined || this.point.y > tile.maxZ) above = true;
      else {
        this.down.set(this.origin.set(this.point.x, this.point.y + PROBE_HEIGHT, this.point.z), this.downward);
        const hit = this.terrain.groundBelow(this.down);
        if (hit !== undefined) above = this.point.y >= hit.point.y;
      }
      if (side === true && above === false) return true;   // into the ground through its face (drawn one-sided)
      side = above;
      if (distance >= reach) return false;
      distance += FIRST_STEP + distance * STEP_GROWTH;
    }
    return false;
  }

  terrainBlocks(origin, direction, reach) {
    let distance = FIRST_STEP;
    for (let steps = 0; distance <= reach && steps < 2000; steps += 1) {
      this.point.copy(origin).addScaledVector(direction, distance);
      distance += FIRST_STEP + distance * STEP_GROWTH;
      if (this.point.y > this.top) return false;   // above every hill from here on (the ray climbs)
      const { row, col } = tileOf(-this.point.z, -this.point.x);   // three.js -> world x, y
      const tile = this.tiles.get(tileKey(row, col));
      if (tile === undefined || this.point.y > tile.maxZ) continue;
      this.down.set(this.origin.set(this.point.x, this.point.y + PROBE_HEIGHT, this.point.z), this.downward);
      const hit = this.terrain.groundBelow(this.down);
      if (hit !== undefined && hit.point.y > this.point.y) return true;
    }
    return false;
  }

  buildingsBlock(origin, direction, reach, skip = null) {
    this.raycaster.set(origin, direction);
    this.raycaster.far = reach;
    const ray = this.raycaster.ray;
    for (const instance of this.wmos.instances.values()) {
      if (instance.group === null || !instance.group.visible || !instance.parts) continue;
      if (skip !== null && instance.placement.unique_id === skip) continue;
      for (const part of instance.parts) {
        if (!ray.intersectsSphere(part.sphere)) continue;
        for (const mesh of part.object.children) {
          if (mesh.isMesh && mesh.userData.liquidKind === undefined
            && this.raycaster.intersectObject(mesh, false).length > 0) return true;
        }
      }
    }
    return false;
  }

  doodadsBlock(origin, direction, reach) {
    this.raycaster.set(origin, direction);
    this.raycaster.far = reach;
    const ray = this.raycaster.ray;
    for (const record of this.doodads.models.models.values()) {
      if (record.state !== 'ready' || record.drawn.length === 0) continue;
      const model = record.model;
      for (const instance of record.drawn) {
        if (instance.hidden) continue;
        this.sphere.set(instance.position, model.radius * instance.scale);
        if (instance.position.distanceTo(origin) - this.sphere.radius > reach || !ray.intersectsSphere(this.sphere)) continue;
        this.probe.matrixWorld.copy(instance.matrix);
        for (const part of model.parts) {
          if (part.geometry.getAttribute('position') === undefined || part.geometry.index === null) continue;
          this.probe.geometry = part.geometry;
          if (this.raycaster.intersectObject(this.probe, false).length > 0) return true;
        }
      }
    }
    return false;
  }
}
