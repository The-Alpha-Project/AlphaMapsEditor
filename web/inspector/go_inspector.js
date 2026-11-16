// The game object inspector (step 4), read only: a right-click without a drag on a game object (camera/
// fly_camera.js onRightClick) opens a panel for it (panels/panel_manager.js; content inspector/go_sections.js) with
// what alpha-core holds for it, from GET /api/gameobjects/<spawn id> (app/spawns/routes.py), and outlines it
// (inspector/selection_outline.js). Nothing is written anywhere.
//
//   const inspector = new GoInspector({ view, panels, settings })
//   inspector.inspect(clientX, clientY)   a right-click: opens (or focuses) the panel of the game object there;
//                                         a click on nothing changes nothing
//   inspector.goTo(id)                    the camera a few yards from the object, looking at it (the Go button)
//   inspector.clear()                     every game object panel closed
//   inspector.selected                    the focused panel's object, {id, key}, or null
//   inspector.applySettings()
//
// One panel per object: several can be open at once (the panel manager stacks them), and a right-click on an
// object whose panel is open focuses that panel. Each open panel has its object's outline, at full strength for
// the focused panel and the one under the pointer, dimmed for the others. Panels stay open across a map switch;
// an outline shows whenever its object is on the current map and shown (found again a few times a second).
// Go: from the camera's side when the object is on this map and near, else in front of it by its orientation;
// on another map the map switches as .tel does; the page address follows.

import { writeAddress } from '../camera/address.js';
import { dataIssues } from '../issues/data_issues.js';
import { Box3, Vector3 } from 'three';
import { GoPicker } from './go_picker.js';
import { goSections, goTitle, tileSections } from './go_sections.js';
import { SelectionOutline } from './selection_outline.js';

const OUTLINE_CHECK_MS = 300;   // how often outlines not yet shown are looked for
const GO_MIN_YARDS = 4;         // the Go distance: the object's size x GO_SIZE_FACTOR, within these
const GO_MAX_YARDS = 150;
const GO_SIZE_FACTOR = 2.2;
const GO_NEAR_YARDS = 300;      // within this the camera keeps its side of the object
const GO_LIFT = 0.35;           // the camera this much of the distance above the object's centre

export class GoInspector {
  constructor({ view, panels, settings }) {
    Object.assign(this, { view, panels, settings });
    this.picker = new GoPicker();
    this.open = new Map();     // spawn id -> {id, key, map, detail, outline, hovered}
    view.onMapChange(() => { for (const item of this.open.values()) item.outline.hide(); });
    setInterval(() => this.findOutlines(), OUTLINE_CHECK_MS);
  }

  get selected() {
    const id = this.panels.focused === null ? null : idOf(this.panels.focused);
    return id === null || !this.open.has(id) ? null : { id, key: `g${id}` };
  }

  applySettings() {
    for (const item of this.open.values()) item.outline.applySettings();
  }

  inspect(clientX, clientY) {
    const rect = this.view.canvas.getBoundingClientRect();
    const ndc = { x: ((clientX - rect.left) / rect.width) * 2 - 1, y: -((clientY - rect.top) / rect.height) * 2 + 1 };
    const found = this.picker.pick(this.view, ndc);
    if (found === null) return null;
    const item = this.open.get(found.id);
    if (item !== undefined) {
      this.panels.focus(panelId(found.id));
      if (!item.outline.shown) item.outline.show(found.box);
      return found;
    }
    this.openPanel(found.id, found.box);
    return found;
  }

  openPanel(id, box = null) {
    const spawn = this.view.spawnStore.gameobjects.get(id);
    const outline = new SelectionOutline(this.view.scene, this.settings);
    const item = { id, key: `g${id}`, map: this.view.map.id, detail: null, outline, hovered: false };
    this.open.set(id, item);
    if (box !== null) outline.show(box);
    const panel = this.panels.open(panelId(id), {
      title: goTitle(spawn, id),
      onClose: () => this.closed(id),
      onFocus: () => this.emphasise(),
      onHover: (hovered) => { item.hovered = hovered; this.emphasise(); },
    });
    this.emphasise();
    panel.showMessage('Loading…');
    fetch(`/api/gameobjects/${id}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        return body;
      })
      .then((detail) => {
        if (this.open.get(id) !== item) return;   // closed meanwhile
        item.detail = detail;
        item.map = detail.map;
        panel.setTitle(goTitle(detail.template, id));
        panel.show(goSections(detail, { issues: issuesOf(detail), onGo: (button) => this.goTo(id).catch((error) => {
          button.textContent = 'Failed';
          button.title = String(error.message || error);
        }) }));
      })
      .catch((error) => {
        if (this.open.get(id) !== item) return;
        panel.showMessage(`Could not read game object ${id}: ${error.message || error}`, 'error',
          spawn === undefined ? [] : tileSections(spawn));
      });
    return panel;
  }

  clear() {
    for (const id of [...this.open.keys()]) this.panels.close(panelId(id));
  }

  closed(id) {
    const item = this.open.get(id);
    if (item === undefined) return;
    this.open.delete(id);
    item.outline.dispose();
    this.emphasise();
  }

  // Full strength for the focused panel's object and the hovered one, dimmed for the others.
  emphasise() {
    const focused = this.panels.focused === null ? null : idOf(this.panels.focused);
    for (const item of this.open.values()) item.outline.setStrong(item.id === focused || item.hovered);
  }

  findOutlines() {
    for (const item of this.open.values()) {
      if (item.outline.shown || !this.view.map.ids.includes(item.map)) continue;
      const box = this.picker.boxOf(this.view, item.key);
      if (box !== null) item.outline.show(box);
    }
  }

  // --- Go ----------------------------------------------------------------------------------

  async goTo(id) {
    const item = this.open.get(id);
    if (item === undefined || item.detail === null) return;
    const detail = item.detail;
    const here = this.view.map.ids.includes(detail.map);
    const { centre, size } = this.targetOf(item, here);
    const distance = Math.min(Math.max(size * GO_SIZE_FACTOR, GO_MIN_YARDS), GO_MAX_YARDS);
    const camera = this.view.camera;
    let dx = camera.world.x - centre.x;
    let dy = camera.world.y - centre.y;
    const flat = Math.hypot(dx, dy);
    if (!here || flat < 0.01 || Math.hypot(flat, camera.world.z - centre.z) > GO_NEAR_YARDS) {
      dx = Math.cos(detail.orientation);   // in front of it: facing 0 is north (+x), pi/2 west (+y)
      dy = Math.sin(detail.orientation);
    }
    const length = Math.hypot(dx, dy);
    const place = { x: centre.x + (dx / length) * distance, y: centre.y + (dy / length) * distance,
      z: centre.z + distance * GO_LIFT };
    const facing = Math.atan2(centre.y - place.y, centre.x - place.x);
    await this.view.teleport({ map: detail.map, ...place, facing });
    camera.pitch = Math.atan2(centre.z - place.z, distance);
    camera.place();
    writeAddress(detail.map, camera);
  }

  // The object's centre (world axes) and size in yards: from its shown box when it is on this map, else its spawn
  // point lifted a little.
  targetOf(item, here) {
    const box = here ? this.picker.boxOf(this.view, item.key) : null;
    if (box === null) {
      const [x, y, z] = item.detail.position;
      return { centre: { x, y, z: z + 1 }, size: 1.5 };
    }
    const world = new Box3(box.min, box.max).applyMatrix4(box.matrix);
    const middle = world.getCenter(new Vector3());
    const extent = world.getSize(new Vector3());
    // three.js (x, y, z) is world (-y, z, -x)
    return { centre: { x: -middle.z, y: -middle.x, z: middle.y }, size: Math.max(extent.x, extent.y, extent.z) };
  }
}

function panelId(id) {
  return `go:${id}`;
}

function idOf(panel) {
  return panel.startsWith('go:') ? Number(panel.slice(3)) : null;
}

// What this page noted about the object: cases keyed by its spawn, and its model's load or animation problems.
function issuesOf(detail) {
  const key = `g${detail.id}`;
  const model = detail.display !== null && detail.display.model !== null ? detail.display.model : null;
  return dataIssues.list().filter((found) => found.key === key || (model !== null && String(found.key).includes(model)));
}
