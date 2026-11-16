// The draft in the 3D view (step 4.3): an edited game object is shown as the change set has it, at once, before
// it is saved. Owner of the mapping from a spawn's edited columns to the tile document's fields the spawn streamer
// places by.
//
//   const draft = new DraftView({ changes, view, templates })
//       templates: Map entry -> template hit (GET /api/gameobject-templates), for an edited entry's name, type,
//       size and display; an entry not in it is looked up once (searchTemplates by its number)
//   draft.hold(rows)        after a save: the saved values stay shown until the store has the saved spawn
//                           (edits/edit_sync.js calls release(id) then)
//   draft.release(id)
//   draft.effective(id, spawn) -> spawn as edited (also what view.spawnDraft answers)
//
// Columns to fields: spawn_positionX/Y/Z -> position, spawn_orientation -> orientation, spawn_rotation0..3 ->
// rotation_stored and the rotation sent (z and w from the orientation when both are 0, as alpha-core sends it,
// app/spawns/gameobjects/owner.py sent_rotation), spawn_state -> state, ignored -> ignored, spawn_entry -> entry
// with the template's name, type, size (scale) and display. Respawn times and spawn flags change nothing seen.

import { searchTemplates } from './edit_api.js';

const OWNER = 'gameobject';
const COLUMNS = ['spawn_positionX', 'spawn_positionY', 'spawn_positionZ', 'spawn_orientation', 'spawn_rotation0',
  'spawn_rotation1', 'spawn_rotation2', 'spawn_rotation3', 'spawn_state', 'ignored', 'spawn_entry'];

export class DraftView {
  constructor({ changes, view, templates }) {
    Object.assign(this, { changes, view, templates });
    this.shown = new Set();    // spawn ids shown edited (or held) last time
    this.held = new Map();     // spawn id -> {column: saved value}
    this.asked = new Set();    // entries looked up
    view.spawnDraft = (id, spawn) => this.effective(id, spawn);
    changes.onChange(() => this.apply());
  }

  hold(rows) {
    for (const [key, columns] of Object.entries(rows[OWNER] || {})) this.held.set(Number(key), { ...columns });
    this.apply();
  }

  release(id) {
    this.held.delete(id);
  }

  apply() {
    const now = new Set(this.held.keys());
    for (const field of this.changes.pending()) if (field.owner === OWNER) now.add(field.key);
    for (const id of new Set([...now, ...this.shown])) this.view.spawns.refreshGameObject(id);
    this.shown = now;
  }

  value(id, column, base) {
    const found = this.changes.valueOf(OWNER, id, column);
    if (found !== undefined) return found.value;
    const held = this.held.get(id);
    return held !== undefined && held[column] !== undefined ? held[column] : base;
  }

  effective(id, spawn) {
    const edited = COLUMNS.some((column) => this.changes.isPending(OWNER, id, column)) || this.held.has(id);
    if (!edited) return spawn;
    const position = [0, 1, 2].map((i) => this.value(id, `spawn_position${'XYZ'[i]}`, spawn.position[i]));
    const orientation = this.value(id, 'spawn_orientation', spawn.orientation);
    const base = spawn.rotation_stored || spawn.rotation;
    const stored = [0, 1, 2, 3].map((i) => this.value(id, `spawn_rotation${i}`, base[i]));
    const rotation = stored[2] === 0 && stored[3] === 0
      ? [stored[0], stored[1], Math.sin(orientation / 2), Math.cos(orientation / 2)] : stored;
    const next = { ...spawn, position, orientation, rotation, rotation_stored: stored,
      state: this.value(id, 'spawn_state', spawn.state),
      ignored: Boolean(this.value(id, 'ignored', spawn.ignored ? 1 : 0)) };
    const entry = this.value(id, 'spawn_entry', spawn.entry);
    if (entry !== spawn.entry) Object.assign(next, this.template(entry, spawn));
    return next;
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
