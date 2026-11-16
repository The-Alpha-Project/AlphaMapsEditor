// The camera to a point of the current map known only by x and y (a right-click on the full-screen minimap):
// like .tel coords, camera.teleport_height yards above the floor there, keeping the facing. The floor is the
// highest surface straight down (a WMO roof or floor, else the terrain: WmoPortals.floorAt from above).
//
//   const teleport = new GroundTeleport({ view, settings })
//   teleport.go({x, y, map?}) -> Promise   the camera there at once; its height follows the floor as it streams in
//   teleport.goNear({x, y, z, map?})       as the inspector's Go button: NEAR_YARDS before the point along the
//                                          camera's facing, lifted, looking at it (a spawn picked on the minimap)
//   teleport.tel({x, y, z, facing, map?})  as .tel: camera.teleport_height above the point (a teleport location)
// map: another map's id (the full-screen map's Map menu); the current map when left out.
//
// The point is usually far away, so its ground is not loaded yet: the camera goes there at its current height
// (or above the far terrain, when that is drawn there), then each frame it is put on the floor found, until the
// fine terrain under it has been drawn for SETTLE_MS (buildings arriving after it may still raise the floor),
// GIVE_UP_MS have passed, or the camera is moved by the user.

import { Vector3 } from 'three';
import { tileKey, tileOf } from '../renderer/coordinates.js';
import { writeAddress } from './address.js';

const SETTLE_MS = 4000;
const GIVE_UP_MS = 30000;
const PROBE_Z = 4000;      // yards: the floor ray starts this high, above every map's highest point
const PROBE_REACH = 8000;
const MOVED = 0.01;        // yards or radians: the user moved the camera; stop following the floor
const NEAR_YARDS = 12;
const NEAR_LIFT = 0.35;    // of the distance above the point, as the Go button

export class GroundTeleport {
  constructor({ view, settings }) {
    Object.assign(this, { view, settings });
    this.probe = new Vector3();
    this.pending = null;
    this.tick = () => this.update();
  }

  async go({ x, y, map = this.view.map.id }) {
    const view = this.view;
    const camera = view.camera;
    const here = view.map.ids.includes(map);
    const floor = here ? this.floorAt(x, y) : null;
    const z = floor === null ? camera.world.z : floor + this.height();
    await view.teleport({ map, x, y, z, facing: camera.facing });
    writeAddress(view.map.id, camera);
    const started = performance.now();
    const wasPending = this.pending !== null;
    this.pending = { x, y, started, fineSince: null, placed: this.pose() };
    if (!wasPending) requestAnimationFrame(this.tick);
  }

  async goNear({ x, y, z, map = this.view.map.id }) {
    this.pending = null;
    const view = this.view;
    const camera = view.camera;
    const facing = camera.facing;
    const place = { x: x - Math.cos(facing) * NEAR_YARDS, y: y - Math.sin(facing) * NEAR_YARDS,
      z: z + 1 + NEAR_YARDS * NEAR_LIFT };
    await view.teleport({ map, ...place, facing });
    camera.pitch = Math.atan2(z + 1 - place.z, NEAR_YARDS);
    camera.place();
    writeAddress(view.map.id, camera);
  }

  async tel({ x, y, z, facing, map = this.view.map.id }) {
    this.pending = null;
    const view = this.view;
    await view.teleport({ map, x, y, z: z + this.height(), facing: facing ?? view.camera.facing });
    writeAddress(view.map.id, view.camera);
  }

  update() {
    const pending = this.pending;
    if (pending === null) return;
    const now = performance.now();
    const moved = this.pose();
    const last = pending.placed;
    const view = this.view;
    if (view.switching || Math.abs(moved.x - last.x) > MOVED || Math.abs(moved.y - last.y) > MOVED
      || Math.abs(moved.z - last.z) > MOVED || Math.abs(moved.facing - last.facing) > MOVED
      || Math.abs(moved.pitch - last.pitch) > MOVED || now - pending.started > GIVE_UP_MS) {
      this.pending = null;
      return;
    }
    if (pending.fineSince === null && this.fineDrawn(pending.x, pending.y)) pending.fineSince = now;
    const floor = this.floorAt(pending.x, pending.y);
    if (floor !== null) {
      const z = floor + this.height();
      if (Math.abs(z - view.camera.world.z) > MOVED) {
        view.camera.world.z = z;
        view.camera.place();
        writeAddress(view.map.id, view.camera);
      }
    }
    pending.placed = this.pose();
    if (pending.fineSince !== null && now - pending.fineSince > SETTLE_MS) {
      this.pending = null;
      return;
    }
    requestAnimationFrame(this.tick);
  }

  // The highest floor under (x, y) as loaded now, or null.
  floorAt(x, y) {
    const view = this.view;
    this.probe.set(-y, PROBE_Z, -x);   // game axes -> three.js
    return view.portalView.floorAt(this.probe, view.wmos.instances.values(), view.streamer, PROBE_REACH);
  }

  fineDrawn(x, y) {
    const { row, col } = tileOf(x, y);
    const record = this.view.streamer.fine.get(tileKey(row, col));
    return record !== undefined && record.state === 'attached';
  }

  pose() {
    const camera = this.view.camera;
    return { ...camera.world, facing: camera.facing, pitch: camera.pitch };
  }

  height() {
    return this.settings.value('camera.teleport_height');
  }
}
