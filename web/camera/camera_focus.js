// F = focus (step 4, UI part 2): the camera in front of the selection, looking straight at it (its face, for an
// NPC), once; nothing moves afterwards.
//
//   new CameraFocus({ view, inspector, paths, report })
//       paths: the PathEditor (paths/path_editor.js), for a selected path node; report(lines): command output
//   focus.go() -> lines             what F does (the keymap's camera.focus)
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

  go() {
    const camera = this.view.camera;
    const node = this.paths.selected;
    if (node !== null) {
      const [x, y, z] = node.world;
      const centre = { x, y, z: z + NODE_HEIGHT };
      const from = Math.atan2(camera.world.y - y, camera.world.x - x);
      this.look(centre, Number.isFinite(from) ? from : camera.facing + Math.PI, NODE_YARDS);
      return [info('Focus on the selected path node.')];
    }
    const selected = this.inspector.selected;
    const item = selected === null ? undefined : this.inspector.open.get(selected.key);
    if (item === undefined || item.detail === null || !this.view.map.ids.includes(item.map)) {
      return [info('Focus: nothing selected. Focus a panel (right-click a spawn) or select a path node, then press '
        + `${keymap.binding('camera.focus')}.`)];
    }
    const { centre, size } = this.inspector.targetOf(item, true);
    const { orientation } = this.inspector.kindPlace(item);
    this.look(centre, orientation, Math.min(Math.max(size * SIZE_FACTOR, MIN_YARDS), MAX_YARDS));
    return [info(`Focus on ${item.kind === 'c' ? 'NPC' : 'game object'} ${item.id}, from in front.`)];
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
