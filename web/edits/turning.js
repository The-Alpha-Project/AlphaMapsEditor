// Turning and nudging the selection from the keyboard (step 4, edit UI step 1), the same for NPCs and game objects
// (and nudging for path nodes), in the 3D view and the top view. Every change is one undo step through the owners
// that already make it (one way in): the inspector's turn (a game object's stored rotation turns with it), the
// position columns of edits/placement.js MOVED, the path editor's moveNode.
//
//   new Turning({ view, settings, selection, inspector, editor, placement, panels, changes, report })
//   turning.start() -> lines   R (turn.face): the selection turns to face the point under the pointer while it
//                              moves (a preview); a left click sets it (one undo step), Shift snaps to 15 degrees,
//                              Esc puts it back
//   turning.active
// Keys (input/keymap.js, kind 'step': Shift and Ctrl size the step, as in a number field):
//   turn.left, turn.right (",", ".")   15 degrees (Shift 90, Ctrl 1); left is anticlockwise seen from above
//   nudge.left/right/forward/back (Alt+arrows)   1 yard (Shift 10, Ctrl 0.1) along the screen: forward is the
//                              camera's facing (the top view: north), left and right across it; the height follows
//                              the floor nearest the old height (renderer/floor_near.js), so it stays on the floor
//   nudge.up, nudge.down (Alt+PageUp, Alt+PageDown)   the height alone
// Facing: alpha-core's orientation, radians anticlockwise from north (+x) towards west (+y).

import { error, info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';
import { floorNear } from '../renderer/floor_near.js';
import { MOVED } from './placement.js';

const TURN = 2 * Math.PI;
const SNAP = Math.PI / 12;        // 15 degrees
const DEGREES = { base: 15, coarse: 90, fine: 1 };
const YARDS = { base: 1, coarse: 10, fine: 0.1 };

export class Turning {
  constructor({ view, settings, selection, inspector, editor, placement, panels, changes, report }) {
    Object.assign(this, { view, settings, selection, inspector, editor, placement, changes, report });
    this.active = null;   // {key, name, before, angle}
    this.hint = null;
    this.press = null;
    const canvas = view.canvas;
    canvas.addEventListener('pointermove', (event) => this.aim(event));
    canvas.addEventListener('pointerdown', (event) => {
      this.press = this.active !== null && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener('pointerup', (event) => {
      const press = this.press;
      this.press = null;
      if (this.active === null || press === null || event.button !== 0) return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > settings.value('inspector.click_tolerance_px')) return;
      this.aim(event);
      this.commit();
    });
    panels.onEscape(() => {
      if (this.active === null) return false;
      this.cancel();
      return true;
    });
    keymap.on('turn.face', () => { this.report(this.start()); return true; });
    keymap.on('turn.left', (event) => this.turnBy(event, 1));
    keymap.on('turn.right', (event) => this.turnBy(event, -1));
    keymap.on('nudge.left', (event) => this.nudge(event, 0, -1, 0));
    keymap.on('nudge.right', (event) => this.nudge(event, 0, 1, 0));
    keymap.on('nudge.forward', (event) => this.nudge(event, 1, 0, 0));
    keymap.on('nudge.back', (event) => this.nudge(event, -1, 0, 0));
    keymap.on('nudge.up', (event) => this.nudge(event, 0, 0, 1));
    keymap.on('nudge.down', (event) => this.nudge(event, 0, 0, -1));
  }

  // The selected spawn ({key, place}) or error lines.
  spawn() {
    if (this.view.minimap !== undefined && this.view.minimap.full) return [];
    const target = this.selection.current();
    if (target === null) return [error('Select an NPC or a game object first: left-click it.')];
    if (target.kind === 'n') return [error('A path point has no facing to turn here; it is moved with Alt+arrows or by dragging.')];
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const place = this.inspector.placeOf(target.key);
    if (place === null) return [error('Its panel is still loading; try again in a moment.')];
    return { key: target.key, place };
  }

  start() {
    if (this.active !== null) return [];
    const found = this.spawn();
    if (Array.isArray(found)) return found;
    const name = this.inspector.nameOf(found.key);
    this.active = { key: found.key, name, before: found.place.orientation, angle: null };
    this.hint = document.createElement('p');
    this.hint.className = 'placement-hint';
    this.hint.textContent = `Turning ${name}: point where it should face · click sets it · Shift snaps to 15° · Esc `
      + 'puts it back';
    document.body.append(this.hint);
    return [];
  }

  aim(event) {
    const active = this.active;
    if (active === null) return;
    const point = this.placement.pointUnder(event.clientX, event.clientY);
    const place = this.inspector.placeOf(active.key);
    if (point === null || place === null) return;
    if (Math.hypot(point[0] - place.x, point[1] - place.y) < 0.05) return;   // on the spawn itself: no direction
    let angle = Math.atan2(point[1] - place.y, point[0] - place.x);
    if (event.shiftKey) angle = Math.round(angle / SNAP) * SNAP;
    active.angle = ((angle % TURN) + TURN) % TURN;
    this.changes.preview(() => this.inspector.turn(active.key, active.angle));
  }

  commit() {
    const active = this.active;
    this.stop();
    this.changes.endPreview();
    if (active.angle === null) return;
    this.inspector.turn(active.key, active.angle);
    this.report([info(`${active.name} faces ${Math.round((active.angle * 180) / Math.PI)}°.`)]);
  }

  cancel() {
    this.stop();
    this.changes.endPreview();
  }

  stop() {
    this.active = null;
    if (this.hint !== null) this.hint.remove();
    this.hint = null;
  }

  size(event, sizes) {
    if (keymap.modifier('field.coarse', event)) return sizes.coarse;
    if (keymap.modifier('field.fine', event)) return sizes.fine;
    return sizes.base;
  }

  turnBy(event, sign) {
    if (this.active !== null) return true;
    const found = this.spawn();
    if (Array.isArray(found)) { this.report(found); return found.length > 0; }
    const radians = (sign * this.size(event, DEGREES) * Math.PI) / 180;
    this.inspector.turn(found.key, found.place.orientation + radians);
    return true;
  }

  // forward, right: steps along the screen; up: the height alone.
  nudge(event, forward, right, up) {
    if (this.view.minimap !== undefined && this.view.minimap.full) return false;
    const target = this.selection.current();
    if (target === null) { this.report([error('Select an NPC, a game object or a path point first: left-click it.')]); return true; }
    if (this.changes.locked !== null) { this.report([error(`${this.changes.locked}.`)]); return true; }
    const yards = this.size(event, YARDS);
    const camera = this.view.camera;
    const facing = camera.top !== null ? camera.top.angle : camera.facing;   // the top view: its up, as turned
    const dx = (Math.cos(facing) * forward + Math.sin(facing) * right) * yards;
    const dy = (Math.sin(facing) * forward - Math.cos(facing) * right) * yards;
    const moved = (x, y, z) => {
      if (up !== 0) return [x, y, z + up * yards];
      return [x + dx, y + dy, floorNear(this.view, x + dx, y + dy, z)];
    };
    if (target.kind === 'n') {
      const [x, y, z] = target.node.world;
      this.report(this.editor.moveNode(target.node, moved(x, y, z)));
      return true;
    }
    const place = this.inspector.placeOf(target.key);
    if (place === null) { this.report([error('Its panel is still loading; try again in a moment.')]); return true; }
    const next = moved(place.x, place.y, place.z);
    const { owner, columns } = MOVED[target.kind];
    const from = [place.x, place.y, place.z];
    this.changes.edit(columns.map((field, i) => ({ owner, key: target.id, field, from: from[i],
      to: Number(next[i].toFixed(4)) })), `nudge ${this.inspector.nameOf(target.key)}`);
    return true;
  }
}
