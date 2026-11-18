// F = focus (step 4, UI part 2): the camera turns to the selection and orbits around it, slowly, until the
// selection changes or the camera is flown away (moved or turned by anything else: the movement keys, the look
// drag, Go, a teleport).
//
//   new CameraFocus({ view, inspector, paths, settings, report })
//       paths: the PathEditor (paths/path_editor.js), for a selected path node; report(lines): command output
//   focus.active    {key, distance, height, angle} while orbiting, else null
//
// The selection: a selected path node first (a deliberate pick in the path view or on the map), else the focused
// panel's spawn (NPC or game object: its box's centre, as the Go button aims, inspector/spawn_inspector.js
// targetOf), followed every frame (a walking NPC is orbited as it walks). The orbit keeps the camera's distance
// (within FOCUS_MIN and FOCUS_MAX yards; Go's distance when it was farther) and height above the target, turning
// camera.focus_orbit_speed degrees a second. With nothing selected F says so. The key: the keymap's camera.focus.

import { info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';

const FOCUS_MIN = 4;
const FOCUS_MAX = 40;
const NODE_HEIGHT = 1;        // yards above a path node its centre is taken
const MOVED = 0.01;           // yards or radians: the camera was moved by something else
const MAX_PITCH = Math.PI / 2 - 0.01;

export class CameraFocus {
  constructor({ view, inspector, paths, settings, report = () => {} }) {
    Object.assign(this, { view, inspector, paths, settings, report });
    this.active = null;
    this.placed = null;   // where the orbit put the camera last
    this.last = null;
    keymap.on('camera.focus', () => {
      this.report(this.start());
      return true;
    });
    // A movement key pressed (even tapped) or the look drag begun: flown away
    window.addEventListener('keydown', (event) => {
      if (this.active === null || keymap.typing(event) || event.code.startsWith('Shift')) return;
      if (keymap.heldCodes().has(event.code)) this.stop();
    });
    const tick = (now) => {
      const seconds = this.last === null ? 0 : Math.min((now - this.last) / 1000, 0.25);
      this.last = now;
      this.tick(seconds);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // The selection's key and centre (world axes), or null.
  target() {
    const node = this.paths.selected;
    if (node !== null) {
      const [x, y, z] = node.world;
      return { key: `node|${node.owner}|${node.key}|${node.point}`, centre: { x, y, z: z + NODE_HEIGHT }, size: 2 };
    }
    const selected = this.inspector.selected;
    if (selected === null) return null;
    const item = this.inspector.open.get(selected.key);
    if (item === undefined || item.detail === null || !this.view.map.ids.includes(item.map)) return null;
    const { centre, size } = this.inspector.targetOf(item, true);
    return { key: selected.key, centre, size };
  }

  start() {
    const target = this.target();
    if (target === null) {
      return [info('Focus: nothing selected. Focus a panel (right-click a spawn) or select a path node, then press '
        + `${keymap.binding('camera.focus')}.`)];
    }
    const camera = this.view.camera;
    const { centre } = target;
    const flat = Math.hypot(camera.world.x - centre.x, camera.world.y - centre.y);
    const near = Math.max(FOCUS_MIN, Math.min(target.size * 2.2, FOCUS_MAX));
    const distance = Math.min(Math.max(flat, FOCUS_MIN), Math.max(near, Math.min(flat, FOCUS_MAX)));
    const height = Math.min(Math.max(camera.world.z - centre.z, -distance * 0.5), distance * 1.5);
    const angle = flat < 0.01 ? camera.facing + Math.PI : Math.atan2(camera.world.y - centre.y, camera.world.x - centre.x);
    this.active = { key: target.key, distance, height, angle };
    this.placed = null;
    this.orbit(target.centre);
    return [info(`Focus on ${target.key.startsWith('node|') ? 'the selected path node' : `${target.key[0] === 'c' ? 'NPC'
      : 'game object'} ${target.key.slice(1)}`}: orbiting; move the camera or change the selection to stop.`)];
  }

  stop() {
    this.active = null;
    this.placed = null;
  }

  tick(seconds) {
    if (this.active === null) return;
    const camera = this.view.camera;
    if (camera.looking && camera.press !== null && camera.press.dragging) {
      this.stop();
      return;
    }
    const placed = this.placed;
    if (placed !== null && (Math.hypot(camera.world.x - placed.x, camera.world.y - placed.y, camera.world.z - placed.z) > MOVED
      || Math.abs(camera.facing - placed.facing) > MOVED || Math.abs(camera.pitch - placed.pitch) > MOVED)) {
      this.stop();   // flown away
      return;
    }
    const target = this.target();
    if (target === null || target.key !== this.active.key) {
      this.stop();   // the selection changed
      return;
    }
    this.active.angle += (Number(this.settings.value('camera.focus_orbit_speed') ?? 12) * Math.PI / 180) * seconds;
    this.orbit(target.centre);
  }

  orbit(centre) {
    const { distance, height, angle } = this.active;
    const camera = this.view.camera;
    camera.world.x = centre.x + Math.cos(angle) * distance;
    camera.world.y = centre.y + Math.sin(angle) * distance;
    camera.world.z = centre.z + height;
    camera.facing = Math.atan2(centre.y - camera.world.y, centre.x - camera.world.x);
    camera.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, Math.atan2(-height, distance)));
    camera.place();
    this.placed = { x: camera.world.x, y: camera.world.y, z: camera.world.z, facing: camera.facing, pitch: camera.pitch };
  }
}
