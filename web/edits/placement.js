// Placing a game object (step 4.5a) or an NPC (edit UI step 3), for Add and Copy: a half see-through preview of
// its model follows the mouse, standing on the surface under the cursor (the terrain, a building's floor or a
// doodad: renderer/line_of_sight.js surfaceHit). A left click places it: a new spawn in the change set (a
// temporary key, its '__exists' true and every column, one undo step), shown at once by edits/draft_view.js (an
// NPC by edits/npc_draft.js). Shift+click places and keeps going; Esc (before anything else) or the toolbar's mode
// ending stops. Nothing is written until Save.
//
//   const placement = new Placement({ view, changes, templates, panels })
//   placement.start({ kind, hit, columns, name, note })   kind 'g' (default) or 'c'. hit: a game object's
//                                             template (GET /api/gameobject-templates), or an NPC's
//                                             {entry, creature, displays}: its look as a tile document has it
//                                             (POST /api/creatures/<negative id>/look); columns: the new spawn's
//                                             columns but its map and position (the new spawn's defaults for Add,
//                                             the copied spawn's for Copy); orientation null: facing the camera;
//                                             note: said after the hint (what a copy leaves out); rows: more
//                                             rows of the new spawn, keyed by its key ([{owner, columns: {column:
//                                             [from, to]}}]: a copied NPC's own looks), in the same undo step
//   placement.startMove({ kind, id, name, seq, next })   move mode (.place, edits/carry.js): the carried spawn
//                                             itself ('g' game object or 'c' NPC) follows the mouse, half see-through
//                                             for a game object, keeping its orientation; a click puts it down (its
//                                             position columns and '~carried' back to null: one undo step);
//                                             Shift+click puts it down and calls next(); Esc keeps it carried
//   placement.putDownAt({ kind, id, name, seq }, clientX, clientY) -> boolean   the same move at once, on the
//                                             surface under that point (Ctrl+right-click); false: no surface there
//   placement.startMove({ kind, id, name, drag: true }), placement.dragTo(clientX, clientY), placement.endDrag()
//                                             a selected spawn dragged (edits/gestures.js): the same following
//                                             of the surface, put down at the release (its position, one undo step)
//   placement.placeAt({ kind, hit, columns, name }, [x, y, z])   a new spawn there at once (the context menu)
//   placement.onPlaced(kind, id)              after a new spawn is placed and the mode ended
//   placement.stop(), placement.active
//
// The preview is a spawn of its own in the store (PREVIEW_ID, `preview`: never picked, half see-through) moved in
// place each frame the mouse moved (SpawnStreamer.placeGameObject).

import { Vector2 } from 'three';
import { keymap } from '../input/keymap.js';

// a new spawn's owner and its entry, map, position and orientation columns, per kind
const NEW = {
  g: { owner: 'gameobject', entry: 'spawn_entry', map: 'spawn_map', position: ['spawn_positionX', 'spawn_positionY',
    'spawn_positionZ'], orientation: 'spawn_orientation', orientationOf: (columns) => columns.spawn_orientation },
  c: { owner: 'creature', entry: 'spawn_entry1', map: 'map', position: ['position_x', 'position_y', 'position_z'],
    orientation: 'orientation', orientationOf: (columns) => columns.orientation },
};
const CARRIED = '~carried';   // edits/carry.js
// a moved spawn's owner and position columns, per kind
export const MOVED = {
  g: { owner: 'gameobject', columns: ['spawn_positionX', 'spawn_positionY', 'spawn_positionZ'] },
  c: { owner: 'creature', columns: ['position_x', 'position_y', 'position_z'] },
};
const PREVIEW_ID = -2000000000;
const REACH = 1000;           // yards from the camera a surface is looked for
const CLICK_TOLERANCE = 4;    // pixels a left click may move and still place

export class Placement {
  constructor({ view, changes, templates, panels, draft = null }) {
    Object.assign(this, { view, changes, templates, draft });
    this.current = null;   // {hit, columns, name, point, orientation}
    this.onPlaced = null;  // (kind, key) after a new spawn is placed and the mode ended (not while Shift+click goes on)
    this.mouse = null;
    this.press = null;
    this.hint = null;
    const canvas = view.canvas;
    canvas.addEventListener('pointermove', (event) => { this.mouse = { x: event.clientX, y: event.clientY }; });
    // place.drop and place.drop_more: the keymap's mouse bindings (input/keymap.js; LeftClick, Shift+LeftClick)
    const placing = (event) => keymap.mouse('place.drop', event, 'click') || keymap.mouse('place.drop_more', event, 'click');
    canvas.addEventListener('pointerdown', (event) => {
      this.press = this.current !== null && placing(event) ? { x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener('pointerup', (event) => {
      if (this.current === null || this.press === null || !placing(event)) return;
      const moved = Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y);
      this.press = null;
      if (moved > CLICK_TOLERANCE) return;
      this.mouse = { x: event.clientX, y: event.clientY };
      this.follow();
      this.place(keymap.mouse('place.drop_more', event, 'click'));
    });
    panels.onEscape(() => {
      if (this.current === null) return false;
      this.stop();
      return true;
    });
    const tick = () => { if (this.current !== null) this.follow(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  get active() {
    return this.current !== null;
  }

  start({ kind = 'g', hit, columns, name, note = '', rows = [] }) {
    this.stop();
    if (this.changes.locked !== null) return;   // playing: no new edits (edits/change_set.js lock)
    this.current = { kind, hit, columns, name, rows, point: null,
      orientation: NEW[kind].orientationOf(columns) ?? null };
    const store = this.view.spawnStore;
    if (kind === 'c') {
      for (const [display, doc] of Object.entries(hit.displays)) store.creatureDisplays.set(Number(display), doc);
      store.creatures.set(PREVIEW_ID, { ...hit.creature, id: PREVIEW_ID, position: [0, 0, -100000], orientation: 0,
        ignored: false, preview: true });
      this.view.spawns.refreshCreature(PREVIEW_ID);
    } else {
      this.templates.set(hit.entry, hit);
      store.gameobjectDisplays.set(hit.display, hit.display_doc);
      store.gameobjects.set(PREVIEW_ID, { id: PREVIEW_ID, entry: hit.entry, exists: true, name: hit.name,
        type: hit.type, position: [0, 0, -100000], orientation: 0, rotation: [0, 0, 0, 1],
        rotation_stored: [0, 0, 0, 0], display: hit.display, scale: hit.size, state: columns.spawn_state ?? 1,
        ignored: false, preview: true });
      this.view.spawns.refreshGameObject(PREVIEW_ID);
    }
    this.hint = document.createElement('p');
    this.hint.className = 'placement-hint';
    this.hint.textContent = `Placing ${name}: left-click places · Shift+click places and keeps going · Esc cancels`
      + (note ? ` · ${note}` : '');
    document.body.append(this.hint);
  }

  // A carried spawn follows the mouse (edits/draft_view.js shows it at draft.moving's place meanwhile).
  startMove({ kind, id, name, seq, next = null, drag = false }) {
    this.stop();
    if (this.changes.locked !== null) return;
    const store = kind === 'g' ? this.view.spawnStore.gameobjects : this.view.spawnStore.creatures;
    const stored = store.get(id);
    const spawn = (kind === 'g' ? this.view.spawns.draft : this.view.spawns.creatureDraft)(id, stored) || stored;
    this.current = { move: { kind, id, seq, next, scale: spawn.scale ?? 1, drag }, name, point: null,
      orientation: spawn.orientation };
    this.draft.setMoving({ kind, id, position: [...spawn.position] });
    if (drag) return;   // a drag (edits/gestures.js): the mouse button is held, no hint
    this.hint = document.createElement('p');
    this.hint.className = 'placement-hint';
    this.hint.textContent = `Placing ${name}: left-click puts it down · Shift+click puts it down and takes the next `
      + '· Esc keeps it carried';
    document.body.append(this.hint);
  }

  putDownAt(move, clientX, clientY) {
    this.startMove(move);
    if (this.current === null) return false;
    this.mouse = { x: clientX, y: clientY };
    this.follow();
    if (this.current === null || this.current.point === null) {
      this.stop();
      return false;
    }
    this.putDown(this.current, false);
    return true;
  }

  stop() {
    if (this.current === null) return;
    const moving = this.current.move;
    this.current = null;
    if (this.hint !== null) this.hint.remove();
    this.hint = null;
    if (moving !== undefined) {
      this.draft.setMoving(null);
      return;
    }
    const store = this.view.spawnStore;
    if (store.creatures.delete(PREVIEW_ID)) this.view.spawns.refreshCreature(PREVIEW_ID);
    if (store.gameobjects.delete(PREVIEW_ID)) this.view.spawns.refreshGameObject(PREVIEW_ID);
  }

  // The preview onto the surface under the mouse.
  follow() {
    const current = this.current;
    if (current.move !== undefined && !current.move.drag && !Array.isArray(this.changes.valueOf(MOVED[current.move.kind].owner,
      current.move.id, CARRIED)?.value)) {
      this.stop();   // no longer carried (its pick-up was undone meanwhile)
      return;
    }
    if (this.mouse === null) return;
    const point = this.pointUnder(this.mouse.x, this.mouse.y);
    if (point === null) return;
    const eye = this.view.camera.world;
    const orientation = current.orientation ?? Math.atan2(eye.y - point[1], eye.x - point[0]);
    current.point = point;
    current.facing = ((orientation % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (current.move !== undefined) {
      const { kind, id, scale } = current.move;
      this.draft.setMoving({ kind, id, position: point }, false);
      if (kind === 'g') this.view.spawns.placeGameObject(id, point, current.facing, scale);
      else this.view.spawns.placeCreature(id, point, current.facing);
      return;
    }
    const npc = current.kind === 'c';
    const preview = (npc ? this.view.spawnStore.creatures : this.view.spawnStore.gameobjects).get(PREVIEW_ID);
    if (preview !== undefined) {
      preview.position = point;
      preview.orientation = current.facing;
    }
    if (npc) this.view.spawns.placeCreature(PREVIEW_ID, point, current.facing);
    else this.view.spawns.placeGameObject(PREVIEW_ID, point, current.facing, current.hit.size);
  }

  // A new spawn where the preview stands: one undo step.
  place(keepGoing) {
    const current = this.current;
    if (current === null || current.point === null) return;
    if (current.move !== undefined) {
      this.putDown(current, keepGoing);
      return;
    }
    const key = this.changes.newKey();
    const kind = NEW[current.kind];
    const columns = { ...current.columns, [kind.entry]: current.hit.entry, [kind.map]: this.view.map.id,
      [kind.orientation]: round(current.facing) };
    kind.position.forEach((column, i) => { columns[column] = round(current.point[i]); });
    this.changes.edit([
      { owner: kind.owner, key, field: '__exists', from: false, to: true },
      ...Object.entries(columns).map(([field, to]) => ({ owner: kind.owner, key, field, from: null, to })),
      ...current.rows.flatMap(({ owner, columns: more }) => Object.entries(more)
        .map(([field, [from, to]]) => ({ owner, key, field, from, to }))),
    ], `add ${current.name}`);
    if (!keepGoing) {
      const placed = current.kind;
      this.stop();
      if (this.onPlaced) this.onPlaced(placed, key);   // main.js: the new spawn selected, its panel open
    }
  }

  // The surface under a point of the view (the terrain, a building's floor or a doodad) in world axes, or null.
  // Also the path editor's and the carried nodes' (paths/path_editor.js, edits/carry.js).
  pointUnder(clientX, clientY) {
    const rect = this.view.canvas.getBoundingClientRect();
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const camera = this.view.camera.camera;
    camera.updateMatrixWorld();
    const raycaster = this.view.lineOfSight.raycaster;
    raycaster.setFromCamera(ndc, camera);
    const origin = raycaster.ray.origin.clone();
    const direction = raycaster.ray.direction.clone();
    const hit = this.view.lineOfSight.surfaceHit(origin, direction, REACH);
    if (hit === null) return null;
    return [-hit.point.z, -hit.point.x, hit.point.y];   // three.js (x, y, z) is world (-y, z, -x)
  }

  // A carried spawn put down at a world point at once (the full-screen map's Ctrl+right-click, minimap/
  // map_editing.js): the same edit as a click in move mode.
  putDownAtPoint(move, point) {
    this.startMove(move);
    if (this.current === null) return false;
    this.current.point = point;
    this.current.facing = this.current.orientation ?? 0;
    this.putDown(this.current, false);
    return true;
  }

  // The moved spawn down where the preview stands: one undo step (it shows there at once).
  putDown(current, keepGoing) {
    const { kind, id, next } = current.move;
    const { owner, columns } = MOVED[kind];
    const store = kind === 'g' ? this.view.spawnStore.gameobjects : this.view.spawnStore.creatures;
    const stored = store.get(id);
    const carried = this.changes.valueOf(owner, id, CARRIED);
    const edits = current.move.drag ? []
      : [{ owner, key: id, field: CARRIED, from: carried === undefined ? null : carried.value, to: null }];
    columns.forEach((column, i) => {
      const before = this.changes.valueOf(owner, id, column);
      edits.push({ owner, key: id, field: column, from: before === undefined ? stored.position[i] : before.value,
        to: round(current.point[i]) });
    });
    this.current = null;   // stop() would hide it again: the edit shows it where it was put down
    if (this.hint !== null) this.hint.remove();
    this.hint = null;
    this.draft.setMoving(null, false);
    this.changes.edit(edits, `${current.move.drag ? 'move' : 'put down'} ${current.name}`);
    if (keepGoing && next !== null) next();
  }

  // A drag of a selected spawn (edits/gestures.js): it follows the pointer while the button is held (startMove
  // with drag), and is put down where it stands at the release: one undo step of its position. False: no
  // surface was ever under the pointer, nothing changed.
  dragTo(clientX, clientY) {
    if (this.current === null || this.current.move === undefined || !this.current.move.drag) return;
    this.mouse = { x: clientX, y: clientY };
    this.follow();
  }

  endDrag() {
    const current = this.current;
    if (current === null || current.move === undefined || !current.move.drag) return false;
    if (current.point === null) { this.stop(); return false; }
    this.putDown(current, false);
    return true;
  }

  // A new spawn at a world point at once (the context menu's "Add an NPC here", "Add a game object here"): one
  // undo step, the same edit as a click in the placement mode, facing the camera.
  placeAt({ kind = 'g', hit, columns, name }, point) {
    this.start({ kind, hit, columns, name });
    if (this.current === null) return null;
    const eye = this.view.camera.world;
    this.current.point = point;
    this.current.facing = (Math.atan2(eye.y - point[1], eye.x - point[0]) + 2 * Math.PI) % (2 * Math.PI);
    const key = this.changes.newKey();   // the key place() gives it
    this.place(false);
    return key;
  }
}

function round(value) {
  return Number(value.toFixed(4));
}
