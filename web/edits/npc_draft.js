// The draft of NPCs in the 3D view (NPC step B), beside the game objects' (edits/draft_view.js, which owns it): an
// edited NPC is shown as the change set has it, previews included, before it is saved.
//
//   const npcs = new NpcDraft({ changes, view })
//   npcs.apply()                      after every change of the draft (draft_view.js apply)
//   npcs.effective(id, spawn) -> spawn    as edited (view.creatureDraft)
//   npcs.equipmentUsers = (entry) -> [spawn ids]   which shown NPCs carry an equipment set (their open panels)
//   npcs.release(id)                  after a save: the stored spawn shows again
//   npcs.spawnEdits(id) -> {column: value}   the spawn's columns the draft edits (movement/npc_walkers.js draftOf:
//                                     what plays)
//   npcs.adopt(temp, real)            after a save: a new NPC shown under its real id until its tile comes again
// New NPCs (edit UI step 3: a negative key whose '__exists' is true in the draft) are put into the spawn store under
// their temporary ids while they are on the current map ('map'), as the look route builds them for the draft's
// columns (the stored spawn a new spawn's defaults), and taken out when the draft no longer adds them (undo); an NPC
// the draft deletes ('__exists' false) is not shown.
// A change of position or orientation alone moves the NPC's model in place (spawn_streamer.js placeCreature): it is
// not built again, so no marker shows while it is turned or moved.
//
// Owners and keys (edits/change_set.js): 'creature' (spawns_creatures, the spawn id), 'creature_addon' (the spawn
// id), 'creature_template' (the entry), 'creature_equipment' (the set's entry). Position, orientation and ignored
// apply here at once; what changes the look (entries, displays, scale, equipment, mount, stand, sheath and emote
// state) is asked of the server as the spawn's tile document would have it (POST /api/creatures/<id>/look,
// app/spawns/routes.py creature_look_document: the same rules as a saved spawn), kept per draft state, and the
// NPC is built again (streaming/spawn_streamer.js refreshCreature).

const SPAWN = 'creature';
const ADDON = 'creature_addon';
const TEMPLATE = 'creature_template';
const EQUIPMENT = 'creature_equipment';
const LOCAL = new Set(['position_x', 'position_y', 'position_z', 'orientation', 'ignored', 'spawntimesecsmin',
  'spawntimesecsmax', 'movement_type', 'wander_distance', 'health_percent', 'mana_percent', 'spawn_flags',
  'visibility_mod', '~carried']);
const CARRIED = '~carried';   // edits/carry.js: a carried NPC is not shown, but while it is being moved
const ROW = '__exists';       // a row's existence (app/edits/service.py ROW_FIELD)

export class NpcDraft {
  constructor({ changes, view, moving = () => null }) {
    Object.assign(this, { changes, view, moving });
    this.shown = new Set();      // spawn ids shown edited last time
    this.looks = new Map();      // spawn id -> {key, creature} the look of the draft state `key`
    this.asking = new Map();     // spawn id -> the key being asked
    this.equipmentUsers = () => [];
    this.built = new Map();      // spawn id -> {look, ignored}: what its model was last built with
    this.synthetic = new Map();  // temporary id -> the new NPC put into the store (its tile document)
    this.left = new Map();       // temporary id -> a new NPC as it last stood, once the draft no longer adds it (a
                                 // save: adopt)
    this.deleted = new Set();    // spawn ids the draft deletes
  }

  // Built again only when its look or ignored changed (or it has no model yet); else moved in place.
  show(id, lookKey) {
    const spawn = this.view.spawnStore.creatures.get(id);
    const shown = spawn === undefined ? null : this.effective(id, spawn);
    // a model not yet built from the draft was built from the stored spawn: no look of its own
    const built = this.built.get(id) ?? { look: 'null', ignored: spawn === undefined ? null : Boolean(spawn.ignored) };
    if (shown !== null && built !== undefined && built.look === lookKey && built.ignored === shown.ignored
      && this.view.spawns.models.instances.has(`c${id}`)) {
      this.view.spawns.placeCreature(id, shown.position, shown.orientation);
      return;
    }
    this.built.set(id, { look: lookKey, ignored: shown === null ? null : shown.ignored });
    this.view.spawns.refreshCreature(id);
  }

  // The draft's edits per owner: {spawn: {id: {column: value}}, addon, template: {entry: ...}, equipment}.
  edits() {
    const found = { [SPAWN]: new Map(), [ADDON]: new Map(), [TEMPLATE]: new Map(), [EQUIPMENT]: new Map() };
    for (const field of this.changes.shown()) {
      const byKey = found[field.owner];
      if (byKey === undefined || field.field === '__exists') continue;
      if (!byKey.has(field.key)) byKey.set(field.key, {});
      byKey.get(field.key)[field.field] = field.value;
    }
    return found;
  }

  entryOf(id, spawn, edits) {
    const own = edits[SPAWN].get(id) || {};
    for (let i = 1; i <= 4; i += 1) {
      const value = own[`spawn_entry${i}`] ?? (spawn.entries || [])[i - 1] ?? 0;
      if (value) return value;
    }
    return spawn.entry;
  }

  apply() {
    const edits = this.edits();
    const previous = this.current;
    this.current = edits;
    const store = this.view.spawnStore;
    this.applyRows(edits, previous);
    const now = new Set([...edits[SPAWN].keys(), ...edits[ADDON].keys()].filter((id) => store.creatures.has(id)));
    if (edits[TEMPLATE].size > 0) {
      for (const [id, spawn] of store.creatures) if (edits[TEMPLATE].has(this.entryOf(id, spawn, edits))) now.add(id);
    }
    for (const entry of edits[EQUIPMENT].keys()) for (const id of this.equipmentUsers(entry)) now.add(id);
    const before = this.shown;
    this.shown = now;   // effective() asks it while they are shown below
    for (const id of new Set([...now, ...before])) {
      if (!now.has(id)) {
        this.looks.delete(id);
        this.built.delete(id);
        this.view.spawns.refreshCreature(id);
        continue;
      }
      const body = this.bodyOf(id, store.creatures.get(id), edits);
      const key = JSON.stringify(body.look);
      const look = this.looks.get(id);
      if (body.look === null || (look !== undefined && look.key === key)) {
        this.show(id, key);
      } else {
        this.ask(id, key, body.look);
        this.show(id, look === undefined ? 'null' : look.key);   // the last look, moved meanwhile
      }
    }
  }

  // The draft's new NPCs into the store (on this map; each once its look is known), the ones it no longer adds out;
  // the ones it deletes hidden.
  applyRows(edits, previous) {
    const store = this.view.spawnStore;
    const adding = new Set();
    const deleted = new Set();
    for (const field of this.changes.shown()) {
      if (field.owner !== SPAWN || field.field !== ROW) continue;
      if (field.key < 0 && field.value === true) adding.add(field.key);
      if (field.key >= 0 && field.value === false) deleted.add(field.key);
    }
    for (const id of adding) {
      const own = edits[SPAWN].get(id) || {};
      if (this.synthetic.has(id) || !this.view.map.ids.includes(own.map)) continue;
      const body = this.bodyOf(id, { entries: [], entry: null }, edits);
      if (body.look === null) continue;
      const key = JSON.stringify(body.look);
      if (this.asking.get(id) === key) continue;
      this.asking.set(id, key);
      this.fetchLook(id, body.look).then((document) => {
        if (this.asking.get(id) !== key) return;
        this.asking.delete(id);
        if (document === null || this.synthetic.has(id)) return;
        const spawn = { ...document.creature, id, temporary: true };
        this.synthetic.set(id, spawn);
        store.creatures.set(id, spawn);
        this.looks.set(id, { key, creature: document.creature });
        this.apply();
      }, () => this.asking.delete(id));
    }
    for (const [id, spawn] of [...this.synthetic]) {
      if (adding.has(id)) continue;
      const own = (previous && previous[SPAWN].get(id)) || {};
      this.left.set(id, { ...spawn, position: ['position_x', 'position_y', 'position_z'].map((column, i) => own[column]
        ?? spawn.position[i]), orientation: own.orientation ?? spawn.orientation });
      this.synthetic.delete(id);
      store.creatures.delete(id);
      this.looks.delete(id);
      this.built.delete(id);
      this.view.spawns.refreshCreature(id);
    }
    const changed = [...deleted, ...this.deleted].filter((id) => deleted.has(id) !== this.deleted.has(id));
    this.deleted = deleted;
    for (const id of changed) this.view.spawns.refreshCreature(id);
  }

  // After a save: the new NPC under its real id at once (its tile, fetched again, then brings the stored one).
  adopt(temp, real) {
    const spawn = this.left.get(temp);
    this.left.delete(temp);
    if (spawn === undefined) return;
    this.view.spawnStore.creatures.set(real, { ...spawn, id: real, temporary: false });
    this.view.spawns.refreshCreature(real);
  }

  fetchLook(id, look) {
    return fetch(`/api/creatures/${id}/look`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(look) }).then((response) => (response.ok ? response.json() : null));
  }

  // What the server needs for the look (null: nothing that changes it), from the draft.
  bodyOf(id, spawn, edits) {
    const own = edits[SPAWN].get(id) || {};
    const lookSpawn = Object.fromEntries(Object.entries(own).filter(([column]) => !LOCAL.has(column)));
    const addon = edits[ADDON].get(id) || {};
    const template = edits[TEMPLATE].get(this.entryOf(id, spawn, edits)) || {};
    const equipment = Object.fromEntries(edits[EQUIPMENT]);
    const empty = (object) => Object.keys(object).length === 0;
    if (empty(lookSpawn) && empty(addon) && empty(template) && empty(equipment)) return { look: null };
    return { look: { spawn: lookSpawn, addon, template, equipment } };
  }

  ask(id, key, look) {
    if (this.asking.get(id) === key) return;
    this.asking.set(id, key);
    this.fetchLook(id, look)
      .then((document) => {
        if (this.asking.get(id) !== key) return;   // a newer draft state was asked meanwhile
        this.asking.delete(id);
        if (document === null || !this.shown.has(id)) return;
        for (const [display, doc] of Object.entries(document.creature_displays)) {
          this.view.spawnStore.creatureDisplays.set(Number(display), doc);
        }
        this.looks.set(id, { key, creature: document.creature });
        this.show(id, key);
      }, () => this.asking.delete(id));
  }

  effective(id, spawn) {
    if (this.deleted.has(id)) return null;   // deleted in the draft
    if (!this.shown.has(id)) return spawn;
    const look = this.looks.get(id);
    const own = (this.current && this.current[SPAWN].get(id)) || {};
    const base = look === undefined ? spawn : { ...spawn, ...look.creature };
    const value = (column, fallback) => (own[column] !== undefined ? own[column] : fallback);
    const moving = this.moving();
    const here = moving !== null && moving.kind === 'c' && moving.id === id;
    if (!here && Array.isArray(own[CARRIED])) return null;
    return { ...base,
      position: here ? [...moving.position] : [value('position_x', spawn.position[0]),
        value('position_y', spawn.position[1]), value('position_z', spawn.position[2])],
      orientation: value('orientation', spawn.orientation),
      ignored: Boolean(value('ignored', spawn.ignored ? 1 : 0)) };
  }

  spawnEdits(id) {
    return (this.current && this.current[SPAWN].get(id)) || {};
  }

  release(id) {
    this.looks.delete(id);
    this.built.delete(id);
  }
}
