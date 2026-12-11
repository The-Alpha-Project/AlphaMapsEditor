// F = focus (step 4, UI part 2): the camera in front of the selection, looking straight at it (its face, for an
// NPC), once; nothing moves afterwards.
//
//   new CameraFocus({ view, inspector, paths, report })
//       paths: the PathEditor (paths/path_editor.js), for a selected path node; report(lines): command output
//   focus.go() -> lines             what F does (the keymap's camera.focus); in the top view: the view centred on it
//   focus.selection() -> {centre, size, angle, kind} | null   the selection's centre (world axes), for the top view
//
// The selection: a selected path node first (a deliberate pick in the path view or on the map), else the focused
// panel's spawn (NPC or game object). A spawn is looked at from in front, along its orientation as the draft has
// it, from the Go button's distance for its size and a little above (its box's centre: SpawnInspector.targetOf);
// a path node, which mostly has no facing of its own, from the side the camera is on. With nothing selected F says
// how to select.

import { info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';

const MIN_YARDS = 4;          // the Go button's distance: the object's size x SIZE_FACTOR, within these
const MAX_YARDS = 60;
const SIZE_FACTOR = 2.2;
const LIFT = 0.2;             // the camera this much of the distance above the centre
const NODE_HEIGHT = 1;        // yards above a path node its centre is taken
const NODE_YARDS = 8;
const MAX_PITCH = Math.PI / 2 - 0.01;

export class CameraFocus {
  constructor({ view, inspector, paths, report = () => {} }) {
    Object.assign(this, { view, inspector, paths, report });
    keymap.on('camera.focus', () => {
      this.report(this.go());
      return true;
    });
  }

  selection() {
    const camera = this.view.camera;
    const node = this.paths.selected;
    if (node !== null) {
      const [x, y, z] = node.world;
      const from = Math.atan2(camera.world.y - y, camera.world.x - x);
      return { centre: { x, y, z: z + NODE_HEIGHT }, size: 2, angle: Number.isFinite(from) ? from : camera.facing + Math.PI,
        distance: NODE_YARDS, kind: 'node', label: 'the selected path node' };
    }
    const selected = this.inspector.selected;
    const item = selected === null ? undefined : this.inspector.open.get(selected.key);
    if (item === undefined || item.detail === null || !this.view.map.ids.includes(item.map)) return null;
    const { centre, size } = this.inspector.targetOf(item, true);
    const { orientation } = this.inspector.kindPlace(item);
    return { centre, size, angle: orientation, distance: Math.min(Math.max(size * SIZE_FACTOR, MIN_YARDS), MAX_YARDS),
      kind: item.kind, label: `${item.kind === 'c' ? 'NPC' : 'game object'} ${item.id}` };
  }

  go() {
    const target = this.selection();
    const selected = this.inspector.selected;
    const item = selected === null ? undefined : this.inspector.open.get(selected.key);
    if (target === null && item !== undefined && item.detail !== null && this.paths.selected === null) {
      // on another map: there first (the panel's old Go, merged into Focus)
      this.inspector.goTo(item.key).catch((error) => this.report([info(`Focus failed: ${error.message || error}`)]));
      return [info(`Focus: to ${item.kind === 'c' ? 'NPC' : 'game object'} ${item.id} on map ${item.map}.`)];
    }
    if (target === null) {
      return [info('Focus: nothing selected. Click a spawn or a path node (paths show with O), then press '
        + `${keymap.binding('camera.focus')}.`)];
    }
    const camera = this.view.camera;
    if (camera.top !== null) {   // the top view: centred on it (and the wheel zooms about it)
      camera.top.x = target.centre.x;
      camera.top.y = target.centre.y;
      camera.top.anchored = true;
      camera.place();
      return [info(`Top view centred on ${target.label}.`)];
    }
    this.look(target.centre, target.angle, target.distance);
    this.anchor = { centre: target.centre, placed: this.snapshot() };   // the 3D zoom moves towards it (camera_zoom.js)
    return [info(`Focus on ${target.label}${target.kind === 'node' ? '' : ', from in front'}.`)];
  }

  // Where the camera is, to tell whether something else moved it since (the anchor then no longer holds).
  snapshot() {
    const c = this.view.camera;
    return { x: c.world.x, y: c.world.y, z: c.world.z, facing: c.facing, pitch: c.pitch };
  }

  // The selection F looked at, while the camera has not been moved by anything else since (the 3D zoom keeps it).
  anchored() {
    if (!this.anchor || this.view.camera.top !== null) return null;
    const now = this.snapshot();
    const then = this.anchor.placed;
    const same = Math.hypot(now.x - then.x, now.y - then.y, now.z - then.z) < 0.01
      && Math.abs(now.facing - then.facing) < 1e-4 && Math.abs(now.pitch - then.pitch) < 1e-4;
    return same ? this.anchor.centre : null;
  }

  // The camera `distance` yards from `centre` in the direction `angle` (world radians), a little above, looking at it.
  look(centre, angle, distance) {
    const camera = this.view.camera;
    const lift = distance * LIFT;
    camera.world.x = centre.x + Math.cos(angle) * distance;
    camera.world.y = centre.y + Math.sin(angle) * distance;
    camera.world.z = centre.z + lift;
    camera.facing = Math.atan2(centre.y - camera.world.y, centre.x - camera.world.x);
    camera.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, Math.atan2(-lift, distance)));
    camera.place();
  }
}
