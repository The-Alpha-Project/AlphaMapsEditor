// Placing a game object (step 4.5a), for Add and Copy: a half see-through preview of the template's model follows
// the mouse, standing on the surface under the cursor (the terrain, a building's floor or a doodad:
// renderer/line_of_sight.js surfaceHit). A left click places it: a new spawn in the change set (a temporary key,
// its '__exists' true and every column, one undo step), shown at once by edits/draft_view.js. Shift+click places
// and keeps going; Esc (before anything else) or the toolbar's mode ending stops. Nothing is written until Save.
//
//   const placement = new Placement({ view, changes, templates, panels })
//   placement.start({ hit, columns, name })   hit: the template (GET /api/gameobject-templates); columns: the new
//                                             spawn's columns but its map and position (template defaults for Add,
//                                             the copied spawn's for Copy); orientation null: facing the camera
//   placement.stop(), placement.active
//
// The preview is a spawn of its own in the store (PREVIEW_ID, `preview`: never picked, half see-through) moved in
// place each frame the mouse moved (SpawnStreamer.placeGameObject).

import { Vector2 } from 'three';

const OWNER = 'gameobject';
const PREVIEW_ID = -2000000000;
const REACH = 1000;           // yards from the camera a surface is looked for
const CLICK_TOLERANCE = 4;    // pixels a left click may move and still place

export class Placement {
  constructor({ view, changes, templates, panels }) {
    Object.assign(this, { view, changes, templates });
    this.current = null;   // {hit, columns, name, point, orientation}
    this.mouse = null;
    this.press = null;
    this.hint = null;
    const canvas = view.canvas;
    canvas.addEventListener('pointermove', (event) => { this.mouse = { x: event.clientX, y: event.clientY }; });
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button === 0 && this.current !== null) this.press = { x: event.clientX, y: event.clientY };
    });
    canvas.addEventListener('pointerup', (event) => {
      if (event.button !== 0 || this.current === null || this.press === null) return;
      const moved = Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y);
      this.press = null;
      if (moved > CLICK_TOLERANCE) return;
      this.mouse = { x: event.clientX, y: event.clientY };
      this.follow();
      this.place(event.shiftKey);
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

  start({ hit, columns, name }) {
    this.stop();
    this.templates.set(hit.entry, hit);
    this.current = { hit, columns, name, point: null, orientation: columns.spawn_orientation ?? null };
    const store = this.view.spawnStore;
    store.gameobjectDisplays.set(hit.display, hit.display_doc);
    store.gameobjects.set(PREVIEW_ID, { id: PREVIEW_ID, entry: hit.entry, exists: true, name: hit.name, type: hit.type,
      position: [0, 0, -100000], orientation: 0, rotation: [0, 0, 0, 1], rotation_stored: [0, 0, 0, 0],
      display: hit.display, scale: hit.size, state: columns.spawn_state ?? 1, ignored: false, preview: true });
    this.view.spawns.refreshGameObject(PREVIEW_ID);
    this.hint = document.createElement('p');
    this.hint.className = 'placement-hint';
    this.hint.textContent = `Placing ${name}: left-click places · Shift+click places and keeps going · Esc cancels`;
    document.body.append(this.hint);
  }

  stop() {
    if (this.current === null) return;
    this.current = null;
    this.view.spawnStore.gameobjects.delete(PREVIEW_ID);
    this.view.spawns.refreshGameObject(PREVIEW_ID);
    if (this.hint !== null) this.hint.remove();
    this.hint = null;
  }

  // The preview onto the surface under the mouse.
  follow() {
    const current = this.current;
    if (this.mouse === null) return;
    const rect = this.view.canvas.getBoundingClientRect();
    const ndc = new Vector2(((this.mouse.x - rect.left) / rect.width) * 2 - 1,
      -((this.mouse.y - rect.top) / rect.height) * 2 + 1);
    const camera = this.view.camera.camera;
    camera.updateMatrixWorld();
    const raycaster = this.view.lineOfSight.raycaster;
    raycaster.setFromCamera(ndc, camera);
    const origin = raycaster.ray.origin.clone();
    const direction = raycaster.ray.direction.clone();
    const hit = this.view.lineOfSight.surfaceHit(origin, direction, REACH);
    if (hit === null) return;
    // three.js (x, y, z) is world (-y, z, -x)
    const point = [-hit.point.z, -hit.point.x, hit.point.y];
    const eye = this.view.camera.world;
    const orientation = current.orientation ?? Math.atan2(eye.y - point[1], eye.x - point[0]);
    current.point = point;
    current.facing = ((orientation % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const preview = this.view.spawnStore.gameobjects.get(PREVIEW_ID);
    if (preview !== undefined) {
      preview.position = point;
      preview.orientation = current.facing;
    }
    this.view.spawns.placeGameObject(PREVIEW_ID, point, current.facing, current.hit.size);
  }

  // A new spawn where the preview stands: one undo step.
  place(keepGoing) {
    const current = this.current;
    if (current === null || current.point === null) return;
    const key = this.changes.newKey();
    const [x, y, z] = current.point;
    const columns = { ...current.columns, spawn_entry: current.hit.entry, spawn_map: this.view.map.id,
      spawn_positionX: round(x), spawn_positionY: round(y), spawn_positionZ: round(z),
      spawn_orientation: round(current.facing) };
    this.changes.edit([
      { owner: OWNER, key, field: '__exists', from: false, to: true },
      ...Object.entries(columns).map(([field, to]) => ({ owner: OWNER, key, field, from: null, to })),
    ], `add ${current.name}`);
    if (!keepGoing) this.stop();
  }
}

function round(value) {
  return Number(value.toFixed(4));
}
