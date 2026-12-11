// The draft in the 3D view (step 4.3): an edited game object is shown as the change set has it, at once, before
// it is saved. Owner of the mapping from a spawn's edited columns to the tile document's fields the spawn streamer
// places by.
//
//   const draft = new DraftView({ changes, view, templates })
//       templates: Map entry -> template hit (GET /api/gameobject-templates), for an edited entry's name, type,
//       size and display; an entry not in it is looked up once (searchTemplates by its number)
//   draft.hold(rows)        after a save: the saved values stay shown until the store has the saved spawn
//                           (edits/edit_sync.js calls release(id) and releaseEntry(entry) then)
//   draft.release(id), draft.releaseEntry(entry)
//   draft.effective(id, spawn) -> spawn as edited, or null when the draft deletes it (view.spawnDraft)
//   draft.adopt(temp, row)  after a save: a new spawn's saved row shown under its real id at once
//   draft.setMoving({kind, id, position} | null, rebuild = true)   a carried spawn being put down (edits/placement.js
//                           move mode) shows at `position` (half see-through for a game object); rebuild: built
//                           again now (start and Esc), not when the placement moves it in place itself
//
// A carried spawn (the page-only field '~carried', edits/carry.js) is not shown, but while it is being moved.
//
// New spawns (step 4.5a: a negative key whose '__exists' is true in the draft) are put into the spawn store under
// their temporary ids while they are on the current map (spawn_map), built from the template and the draft's
// columns, and taken out again when the draft no longer adds them (undo); a spawn the draft deletes is not shown.
//
// Columns to fields: spawn_positionX/Y/Z -> position, spawn_orientation -> orientation, spawn_rotation0..3 ->
// rotation_stored and the rotation sent (z and w from the orientation when both are 0, as alpha-core sends it,
// app/spawns/gameobjects/owner.py sent_rotation), spawn_state -> state, ignored -> ignored, spawn_entry -> entry
// with the template's name, type, size (scale) and display. Respawn times and spawn flags change nothing seen.
// A template's draft (owner 'gameobject_template', key the entry) shows on every loaded spawn of the entry:
// displayId (its display fetched once, GET /api/gameobject-displays/<id>), size (scale) and type (the sequence
// it plays); its other columns change nothing seen.

import { fetchDisplay, searchTemplates } from './edit_api.js';
import { NpcDraft } from './npc_draft.js';

const OWNER = 'gameobject';
const TEMPLATE = 'gameobject_template';
const TEMPLATE_SEEN = ['displayId', 'size', 'type'];
const ROW = '__exists';   // a row's existence in the draft (app/edits/service.py ROW_FIELD)
const CARRIED = '~carried';   // edits/carry.js
const POSITION = ['spawn_positionX', 'spawn_positionY', 'spawn_positionZ'];
const COLUMNS = ['spawn_positionX', 'spawn_positionY', 'spawn_positionZ', 'spawn_orientation', 'spawn_rotation0',
  'spawn_rotation1', 'spawn_rotation2', 'spawn_rotation3', 'spawn_state', 'ignored', 'spawn_entry'];

export class DraftView {
  constructor({ changes, view, templates }) {
    Object.assign(this, { changes, view, templates });
    this.shown = new Set();    // spawn ids shown edited (or held) last time
    this.shownEntries = new Set();   // entries whose template draft was shown last time
    this.held = new Map();     // spawn id -> {column: saved value}
    this.heldTemplates = new Map();   // entry -> {column: saved value}
    this.displays = new Set();        // display ids fetched or being fetched
    this.asked = new Set();    // entries looked up
    this.synthetic = new Set();   // temporary ids put into the spawn store
    view.spawnDraft = (id, spawn) => this.effective(id, spawn);
    // NPCs (NPC step B): their own mapping, edits/npc_draft.js
    this.moving = null;        // {kind, id, position}: the carried spawn being put down
    this.creatures = new NpcDraft({ changes, view, moving: () => this.moving });
    view.creatureDraft = (id, spawn) => this.creatures.effective(id, spawn);
    changes.onChange(() => this.apply());
  }

  setMoving(moving, rebuild = true) {
    const before = this.moving;
    this.moving = moving;
    if (!rebuild) return;
    for (const one of [before, moving]) {
      if (one === null) continue;
      if (one.kind === 'g') this.view.spawns.refreshGameObject(one.id);
      else this.view.spawns.refreshCreature(one.id);
    }
  }

  isMoving(id) {
    return this.moving !== null && this.moving.kind === 'g' && this.moving.id === id;
  }

  hold(rows) {
    for (const [key, columns] of Object.entries(rows[OWNER] || {})) {
      if (Number(key) >= 0) this.held.set(Number(key), { ...columns });
    }
    for (const [key, columns] of Object.entries(rows[TEMPLATE] || {})) {
      this.heldTemplates.set(Number(key), { ...columns });
    }
    this.apply();
  }

  release(id) {
    this.held.delete(id);
  }

  releaseEntry(entry) {
    this.heldTemplates.delete(entry);
  }

  // A saved new spawn under its real id, from its row, until the reload brings the stored one.
  adopt(temp, row) {
    const store = this.view.spawnStore;
    if (!this.view.map.ids.includes(row.spawn_map)) return;
    const stored = [row.spawn_rotation0, row.spawn_rotation1, row.spawn_rotation2, row.spawn_rotation3];
    const orientation = row.spawn_orientation;
    store.gameobjects.set(row.spawn_id, {
      id: row.spawn_id, entry: null, exists: true, name: '', type: 5,
      position: [row.spawn_positionX, row.spawn_positionY, row.spawn_positionZ], orientation,
      rotation: stored[2] === 0 && stored[3] === 0
        ? [stored[0], stored[1], Math.sin(orientation / 2), Math.cos(orientation / 2)] : stored,
      rotation_stored: stored, display: null, scale: 1, state: row.spawn_state, ignored: Boolean(row.ignored),
      ...this.template(row.spawn_entry, null),
    });
    this.view.spawns.refreshGameObject(row.spawn_id);
  }

  apply() {
    this.creatures.apply();
    this.applyNewRows();
    const now = new Set(this.held.keys());
    const entries = new Set(this.heldTemplates.keys());
    for (const field of this.changes.shown()) {
      if (field.owner === OWNER) now.add(field.key);
      if (field.owner === TEMPLATE && TEMPLATE_SEEN.includes(field.field)) entries.add(field.key);
    }
    if (entries.size > 0 || this.shownEntries.size > 0) {
      for (const [id, spawn] of this.view.spawnStore.gameobjects) {
        const entry = this.value(id, 'spawn_entry', spawn.entry);
        if (entries.has(entry) || this.shownEntries.has(entry)) now.add(id);
      }
    }
    for (const id of new Set([...now, ...this.shown])) this.view.spawns.refreshGameObject(id);
    this.shown = now;
    this.shownEntries = entries;
  }

  // The draft's new spawns into the store (on this map), and the ones it no longer adds out of it.
  applyNewRows() {
    const store = this.view.spawnStore;
    const adding = new Set();
    for (const field of this.changes.shown()) {
      if (field.owner === OWNER && field.key < 0 && field.field === ROW && field.value === true) adding.add(field.key);
    }
    for (const id of adding) {
      if (!this.view.map.ids.includes(this.value(id, 'spawn_map', -1))) continue;
      if (!store.gameobjects.has(id)) {
        store.gameobjects.set(id, { id, entry: null, exists: true, name: '', type: 5, position: [0, 0, 0],
          orientation: 0, rotation: [0, 0, 0, 1], rotation_stored: [0, 0, 0, 0], display: null, scale: 1, state: 1,
          ignored: false, temporary: true });
      }
      this.synthetic.add(id);
    }
    for (const id of [...this.synthetic]) {
      if (adding.has(id) && store.gameobjects.has(id)) continue;
      store.gameobjects.delete(id);
      this.synthetic.delete(id);
      this.view.spawns.refreshGameObject(id);
    }
  }

  templateValue(entry, column) {
    const found = this.changes.valueOf(TEMPLATE, entry, column);
    if (found !== undefined) return found;
    const held = this.heldTemplates.get(entry);
    return held !== undefined && held[column] !== undefined ? { value: held[column] } : undefined;
  }

  // The template's draft on a spawn: its display, size and type as edited.
  templateDraft(entry, spawn) {
    const changed = {};
    const display = this.templateValue(entry, 'displayId');
    if (display !== undefined && display.value !== spawn.display) {
      const known = this.view.spawnStore.gameobjectDisplays.has(display.value);
      if (!known && !this.displays.has(display.value)) {
        this.displays.add(display.value);
        fetchDisplay(display.value).then((doc) => {
          this.view.spawnStore.gameobjectDisplays.set(display.value, doc);
          this.apply();
        }, () => {});
      }
      if (known) changed.display = display.value;
    }
    const size = this.templateValue(entry, 'size');
    if (size !== undefined) changed.scale = size.value;
    const type = this.templateValue(entry, 'type');
    if (type !== undefined) changed.type = type.value;
    return changed;
  }

  value(id, column, base) {
    const at = POSITION.indexOf(column);
    if (at >= 0 && this.isMoving(id)) return this.moving.position[at];
    const found = this.changes.valueOf(OWNER, id, column);
    if (found !== undefined) return found.value;
    const held = this.held.get(id);
    return held !== undefined && held[column] !== undefined ? held[column] : base;
  }

  effective(id, spawn) {
    if (id >= 0 && this.changes.valueOf(OWNER, id, ROW)?.value === false) return null;   // deleted in the draft
    const moving = this.isMoving(id);
    if (!moving && Array.isArray(this.changes.valueOf(OWNER, id, CARRIED)?.value)) return null;   // carried
    // edited in the draft, or previewed while being edited (edits/change_set.js valueOf sees both)
    const edited = moving || COLUMNS.some((column) => this.changes.valueOf(OWNER, id, column) !== undefined) || this.held.has(id);
    const entry = this.value(id, 'spawn_entry', spawn.entry);
    const fromTemplate = this.templateDraft(entry, spawn);
    if (!edited) return Object.keys(fromTemplate).length === 0 ? spawn : { ...spawn, ...fromTemplate };
    const position = [0, 1, 2].map((i) => this.value(id, `spawn_position${'XYZ'[i]}`, spawn.position[i]));
    const orientation = this.value(id, 'spawn_orientation', spawn.orientation);
    const base = spawn.rotation_stored || spawn.rotation;
    const stored = [0, 1, 2, 3].map((i) => this.value(id, `spawn_rotation${i}`, base[i]));
    const rotation = stored[2] === 0 && stored[3] === 0
      ? [stored[0], stored[1], Math.sin(orientation / 2), Math.cos(orientation / 2)] : stored;
    const next = { ...spawn, position, orientation, rotation, rotation_stored: stored,
      state: this.value(id, 'spawn_state', spawn.state),
      ignored: Boolean(this.value(id, 'ignored', spawn.ignored ? 1 : 0)) };
    if (entry !== spawn.entry) Object.assign(next, this.template(entry, spawn));
    if (spawn.temporary && next.display === null) return null;   // its template is still being looked up
    return { ...next, ...fromTemplate, ...(moving ? { preview: true } : {}) };
  }

  template(entry, spawn) {
    const hit = this.templates.get(entry);
    if (hit === undefined) {
      if (!this.asked.has(entry)) {
        this.asked.add(entry);
        searchTemplates(String(entry)).then((hits) => {
          for (const found of hits) this.templates.set(found.entry, found);
          if (this.templates.has(entry)) this.apply();
        }, () => {});
      }
      return { entry };
    }
    this.view.spawnStore.gameobjectDisplays.set(hit.display, hit.display_doc);
    return { entry, exists: true, name: hit.name, type: hit.type, display: hit.display, scale: hit.size };
  }
}
