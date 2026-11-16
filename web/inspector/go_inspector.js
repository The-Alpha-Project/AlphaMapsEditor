// The game object inspector (step 4), read only: a right-click without a drag on a game object (camera/
// fly_camera.js onRightClick) opens a panel for it (panels/panel_manager.js; content inspector/go_sections.js) with
// what alpha-core holds for it, from GET /api/gameobjects/<spawn id> (app/spawns/routes.py), and outlines it
// (inspector/selection_outline.js). Nothing is written anywhere.
//
//   const inspector = new GoInspector({ view, panels, settings, changes, templates, entryCounts })
//       changes    the change set (edits/change_set.js): every edit made in a panel goes there, nothing else
//       templates  Map entry -> template hit, shared with edits/draft_view.js
//       entryCounts  Map entry -> its spawn count, for the confirmation before a template change is saved
//   inspector.inspect(clientX, clientY)   a right-click: opens (or focuses) the panel of the game object there;
//                                         a click on nothing changes nothing
//   inspector.goTo(id)                    the camera a few yards from the object, looking at it (the Go button)
//   inspector.clear()                     every game object panel closed
//   inspector.reload(ids, entries)        the open panels of these spawns, or of these entries, fetched again
//   inspector.selected                    the focused panel's object, {id, key}, or null
//   inspector.applySettings()
//
// One panel per object: several can be open at once (the panel manager stacks them), and a right-click on an
// object whose panel is open focuses that panel. Each open panel has its object's outline, at full strength for
// the focused panel and the one under the pointer, dimmed for the others. Panels stay open across a map switch;
// an outline shows whenever its object is on the current map and shown (found again a few times a second).
// Go: from the camera's side when the object is on this map and near, else in front of it by its orientation;
// on another map the map switches as .tel does; the page address follows.
// Adding, copying, deleting (step 4.5a): a panel can show a spawn not saved yet (a negative key: its detail from
// GET /api/gameobject-templates/<entry>/new-spawn, the draft holds its columns); Copy (the panel's action or
// Ctrl+D on the focused panel) starts the placement with the spawn's draft columns; Delete (the action or the
// Delete key) asks first, naming what refers to the spawn (GET /api/gameobjects/<id>/references), and offers
// "Ignore instead" (alpha-core's soft delete); a reference in a MyISAM table leaves only that. After a save a
// new spawn's panel moves to its real id (rekey). The tools come with setTools({ placement, dialogs }).
// Editing (step 4.3): a panel's editable rows (inspector/go_sections.js) go through editorFor, which turns them
// into change set steps; the panel shows the draft's values. An orientation edit also turns the stored rotation
// (spawn_rotation0..3) by the same angle around the up axis when it is set; when its z and w are 0, alpha-core
// sends the rotation made from the orientation, so the orientation alone is changed.

import { writeAddress } from '../camera/address.js';
import { searchReferences, searchTemplates } from '../edits/edit_api.js';
import { dataIssues } from '../issues/data_issues.js';
import { Box3, Vector3 } from 'three';
import { GoPicker } from './go_picker.js';
import { goSections, goTitle, tileSections } from './go_sections.js';
import { SelectionOutline } from './selection_outline.js';

const OUTLINE_CHECK_MS = 300;   // how often the open outlines are placed again (found, moved by an edit)
const GO_MIN_YARDS = 4;         // the Go distance: the object's size x GO_SIZE_FACTOR, within these
const GO_MAX_YARDS = 150;
const GO_SIZE_FACTOR = 2.2;
const GO_NEAR_YARDS = 300;      // within this the camera keeps its side of the object
const GO_LIFT = 0.35;           // the camera this much of the distance above the object's centre
const OWNER = 'gameobject';
const COPIED = ['spawn_entry', 'spawn_orientation', 'spawn_rotation0', 'spawn_rotation1', 'spawn_rotation2',
  'spawn_rotation3', 'spawn_spawntimemin', 'spawn_spawntimemax', 'spawn_animprogress', 'spawn_state', 'spawn_flags',
  'spawn_visibility_mod', 'ignored'];
const TURN = 2 * Math.PI;

export class GoInspector {
  constructor({ view, panels, settings, changes = null, templates = new Map(), entryCounts = new Map() }) {
    Object.assign(this, { view, panels, settings, changes, templates, entryCounts });
    this.labels = new Map();   // 'kind|id' -> name, from the reference searches
    this.placement = null;
    this.dialogs = null;
    window.addEventListener('keydown', (event) => this.onKey(event));
    if (changes !== null) changes.onChange(() => this.showAll());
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
    this.load(item, panel, spawn);
    return panel;
  }

  setTools({ placement, dialogs }) {
    Object.assign(this, { placement, dialogs });
  }

  // A new spawn (negative id) has no row yet: its template's detail, the draft holds its columns.
  detailUrl(id) {
    if (id >= 0) return `/api/gameobjects/${id}`;
    const entry = this.draftValue({ id }, 'spawn_entry', 0);
    const map = this.draftValue({ id }, 'spawn_map', this.view.map.id);
    return `/api/gameobject-templates/${entry}/new-spawn?map=${map}&id=${id}`;
  }

  load(item, panel, spawn) {
    const id = item.id;
    return fetch(this.detailUrl(id))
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
        this.show(item);
      })
      .catch((error) => {
        if (this.open.get(id) !== item) return;
        panel.showMessage(`Could not read game object ${id}: ${error.message || error}`, 'error',
          spawn === undefined ? [] : tileSections(spawn));
      });
  }

  show(item) {
    const panel = this.panels.get(panelId(item.id));
    if (panel === undefined || item.detail === null) return;
    if (panel.body.querySelector('.inline-editor') !== null) return;   // not under an editor in use
    const scroll = panel.body.scrollTop;
    panel.show(goSections(item.detail, {
      issues: issuesOf(item.detail),
      onGo: (button) => this.goTo(item.id).catch((error) => {
        button.textContent = 'Failed';
        button.title = String(error.message || error);
      }),
      edit: this.changes === null ? null : this.editorFor(item),
      onCopy: this.placement === null ? null : () => this.copySpawn(item.id),
      onDelete: this.dialogs === null ? null : () => this.deleteSpawn(item.id),
    }));
    panel.body.scrollTop = scroll;
  }

  showAll() {
    for (const item of this.open.values()) this.show(item);
  }

  // The open panels of these spawns, or of spawns of these entries, fetched again (after a save).
  reload(ids, entries = []) {
    const wanted = new Set(ids);
    for (const item of this.open.values()) if (item.detail !== null && entries.includes(item.detail.entry)) wanted.add(item.id);
    for (const id of wanted) {
      const item = this.open.get(id);
      const panel = this.panels.get(panelId(id));
      if (item !== undefined && panel !== undefined) this.load(item, panel, this.view.spawnStore.gameobjects.get(id));
    }
  }

  // The panel's way into the change set: values are the draft's, else the loaded detail's. Owners: the spawn
  // ('gameobject', key the spawn id), its template ('gameobject_template', key the entry) and the entry's quest
  // lists ('gameobject_quests'). The entry's spawn count is kept for the template confirmation (entryCounts).
  editorFor(item) {
    const id = item.id;
    const detail = item.detail;
    const base = baseColumns(detail);
    if (detail.template !== null) this.entryCounts.set(detail.entry, detail.template.spawn_count);
    const name = detail.template === null ? 'game object' : detail.template.name;
    const current = (owner, key, column, fallback) => {
      const found = this.changes.valueOf(owner, key, column);
      return found === undefined ? fallback : found.value;
    };
    const spawnValue = (column) => current(OWNER, id, column, base[column]);
    const set = (owner, key, values, label) => {
      const fallback = (column) => (owner === OWNER ? base[column] : this.loadedOf(owner, key, column, detail));
      this.changes.edit(Object.entries(values).map(([column, to]) => ({
        owner, key, field: column, from: current(owner, key, column, fallback(column)), to })),
      `${label} of ${owner === OWNER ? `${name} ${id}` : `template ${key}`}`);
    };
    return {
      field: (owner, key, column, fallback) => ({
        value: current(owner, key, column, fallback),
        pending: this.changes.isPending(owner, key, column),
        was: Array.isArray(fallback) ? fallback.join(' ') : String(fallback),
      }),
      set,
      turn: (radians) => {
        const next = ((radians % TURN) + TURN) % TURN;
        const stored = [0, 1, 2, 3].map((i) => spawnValue(`spawn_rotation${i}`));
        if (stored[2] === 0 && stored[3] === 0) { set(OWNER, id, { spawn_orientation: next }, 'turn'); return; }
        const [x, y, z, w] = turnAroundUp(stored, next - spawnValue('spawn_orientation'));
        set(OWNER, id, { spawn_orientation: next, spawn_rotation0: x, spawn_rotation1: y, spawn_rotation2: z,
          spawn_rotation3: w }, 'turn');
      },
      search: async (kind, text) => (await searchReferences(kind, text)).map((hit) => {
        this.labels.set(`${kind}|${hit.id}`, hit.label);
        return { value: hit.id, label: `${hit.id} ${hit.label}` };
      }),
      label: (kind, refId) => this.labels.get(`${kind}|${refId}`),
      searchEntry: async (text) => (await searchTemplates(text)).map((hit) => {
        this.templates.set(hit.entry, hit);
        return { value: hit.entry, label: `${hit.entry} ${hit.name} · ${hit.type_name}` };
      }),
      entryName: (entry) => (this.templates.has(entry) ? this.templates.get(entry).name : ''),
    };
  }

  // The loaded value of a template or quest column, from the detail of a panel showing that entry.
  loadedOf(owner, key, column, detail) {
    const t = detail.template;
    if (owner === 'gameobject_quests') {
      return detail.quests[column].map((link) => link.quest).sort((a, b) => a - b);
    }
    const columns = { name: t.name, type: t.type, displayId: t.display, faction: t.faction, flags: t.flags,
      size: t.size, mingold: t.min_gold, maxgold: t.max_gold, script_name: t.script_name };
    for (const item of t.data) columns[`data${item.index}`] = item.value;
    return columns[column];
  }

  clear() {
    for (const id of [...this.open.keys()]) this.panels.close(panelId(id));
  }

  // After a save: a new spawn's panel under its real id.
  rekey(temp, real) {
    if (!this.open.has(temp)) return;
    this.panels.close(panelId(temp));
    this.openPanel(real);
  }

  onKey(event) {
    if (this.changes === null || event.altKey) return;
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (document.querySelector('.dialog-backdrop') !== null) return;
    const id = this.selected === null ? null : this.selected.id;
    if (id === null) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
      event.preventDefault();   // not the browser's bookmark
      this.copySpawn(id);
    } else if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      this.deleteSpawn(id);
    }
  }

  // Copy: the placement with this spawn's columns as the draft has them (but its map and place).
  async copySpawn(id) {
    const item = this.open.get(id);
    if (item === undefined || item.detail === null || this.placement === null) return;
    const edit = this.editorFor(item);
    const value = (column) => edit.field(OWNER, id, column, baseColumns(item.detail)[column]).value;
    const entry = value('spawn_entry');
    let hit = this.templates.get(entry);
    if (hit === undefined) hit = (await searchTemplates(String(entry))).find((found) => found.entry === entry);
    if (hit === undefined) return;
    const columns = {};
    for (const column of COPIED) columns[column] = value(column);
    this.placement.start({ hit, columns, name: `copy of ${hit.name}` });
  }

  // Delete: asked first; references in MyISAM tables refuse it ("Ignore instead" stays).
  async deleteSpawn(id) {
    const item = this.open.get(id);
    if (item === undefined || item.detail === null || this.dialogs === null) return;
    const name = item.detail.template === null ? 'game object' : item.detail.template.name;
    const references = id < 0 ? [] : await (await fetch(`/api/gameobjects/${id}/references`)).json();
    const blocking = references.filter((ref) => ref.blocks);
    const items = references.map((ref) => `${ref.table} (${ref.engine}) ${ref.row}: ${ref.why}`);
    const ignore = { label: 'Ignore instead', value: 'ignore', kind: 'primary' };
    const cancel = { label: 'Cancel', value: 'cancel' };
    const answer = await this.dialogs.ask(blocking.length > 0 ? {
      title: `${name} ${id} cannot be deleted`,
      message: 'A MyISAM table refers to it; those tables cannot take part in the save\'s transaction, and the reference '
        + 'would point at nothing. Ignore it instead (alpha-core\'s soft delete: the server does not spawn it).',
      items, buttons: [ignore, cancel],
    } : {
      title: `Delete ${name} ${id}?`,
      message: (id < 0 ? 'It is not saved yet: it leaves the draft.' : 'It is removed from the world database when you '
        + 'save; Undo brings it back before that.') + (references.length > 0 ? '\nThese keep referring to its id:' : ''),
      items, buttons: [{ label: 'Delete', value: 'delete', kind: 'danger' }, ...(id < 0 ? [] : [ignore]), cancel],
    });
    if (answer === 'delete') {
      this.changes.edit([{ owner: OWNER, key: id, field: '__exists', from: true, to: false }], `delete ${name} ${id}`);
      this.panels.close(panelId(id));
    } else if (answer === 'ignore') {
      this.editorFor(item).set(OWNER, id, { ignored: 1 }, 'ignore');
    }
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

  // Every open outline placed again where its object is shown now (also after an edit moved it).
  findOutlines() {
    for (const item of this.open.values()) {
      if (!this.view.map.ids.includes(item.map)) continue;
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
      const orientation = this.draftValue(item, 'spawn_orientation', detail.orientation);
      dx = Math.cos(orientation);   // in front of it: facing 0 is north (+x), pi/2 west (+y)
      dy = Math.sin(orientation);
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

  draftValue(item, column, base) {
    const found = this.changes === null ? undefined : this.changes.valueOf(OWNER, item.id, column);
    return found === undefined ? base : found.value;
  }

  // The object's centre (world axes) and size in yards: from its shown box when it is on this map, else its spawn
  // point lifted a little.
  targetOf(item, here) {
    const box = here ? this.picker.boxOf(this.view, item.key) : null;
    if (box === null) {
      const [x, y, z] = ['X', 'Y', 'Z'].map((axis, i) => this.draftValue(item, `spawn_position${axis}`,
        item.detail.position[i]));
      return { centre: { x, y, z: z + 1 }, size: 1.5 };
    }
    const world = new Box3(box.min, box.max).applyMatrix4(box.matrix);
    const middle = world.getCenter(new Vector3());
    const extent = world.getSize(new Vector3());
    // three.js (x, y, z) is world (-y, z, -x)
    return { centre: { x: -middle.z, y: -middle.x, z: middle.y }, size: Math.max(extent.x, extent.y, extent.z) };
  }
}

// The loaded values of the editable columns, as the database stores them (app/spawns/gameobjects/owner.py).
function baseColumns(detail) {
  const [x, y, z] = detail.position;
  const [r0, r1, r2, r3] = detail.rotation.stored;
  return {
    spawn_positionX: x, spawn_positionY: y, spawn_positionZ: z, spawn_orientation: detail.orientation,
    spawn_rotation0: r0, spawn_rotation1: r1, spawn_rotation2: r2, spawn_rotation3: r3,
    spawn_spawntimemin: detail.spawn.respawn_min, spawn_spawntimemax: detail.spawn.respawn_max,
    spawn_state: detail.spawn.state, spawn_flags: detail.spawn.flags, ignored: detail.spawn.ignored ? 1 : 0,
    spawn_entry: detail.entry, spawn_animprogress: detail.spawn.anim_progress,
    spawn_visibility_mod: detail.spawn.visibility_mod,
  };
}

// The quaternion (x, y, z, w; world axes) turned by `angle` around the world's up axis: q_up(angle) * q.
function turnAroundUp([x, y, z, w], angle) {
  const s = Math.sin(angle / 2);
  const c = Math.cos(angle / 2);
  return [c * x - s * y, c * y + s * x, c * z + s * w, c * w - s * z].map((v) => Number(v.toFixed(6)));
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
