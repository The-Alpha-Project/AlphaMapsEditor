// What happens around a save (step 4.3), and what other pages do when someone saved:
//   - saving: the change set's saver (saveChanges) with this page's client id; on success the saved values stay
//     shown (DraftView.hold) until the store has them, and the toolbar offers the batch's SQL patch and reverse
//     patch (onSaved); on conflicts the change set holds them and the conflict panel shows them
//   - the "edits" SSE topic (app/edits/service.py) carries the newest batch id: every page, the saving one too,
//     fetches each new batch and reloads what it touched on the current map (the tiles of its game objects,
//     before and after a move), then refreshes those objects and any open panel of them. No other syncing.
//   - a draft restored at load (edits/draft_storage.js) is checked against the database first; what changed meanwhile
//     comes up as conflicts instead of being saved over.
//
//   const sync = new EditSync({ changes, view, draft, inspector, seen, onSaved, entryCounts, confirm })
//       seen: the newest batch id heard before (the baseline sent on connect), or null
//       entryCounts: Map entry -> spawn count; confirm(text) -> boolean (window.confirm): a save with template or
//       quest list changes asks first, naming each entry and how many spawns it affects
//   sync.paths, sync.carry      the PathDraft and the Carry (set by main.js): a saved path stays shown (hold) until
//                               the movement tiles are fetched again, and a carried node's field follows its
//                               node's new number (Carry.renumber)
//   sync.save() -> {saved} | {conflicts} | {cancelled: true}
//   sync.save()                 Ctrl+S and the Save button
//   sync.onEditsVersion(id)     events.on('edits', ...)
//   sync.checkRestored()        once, after the view started

import { tileOf } from '../renderer/coordinates.js';
import { checkChanges, fetchBatch, saveChanges } from './edit_api.js';
import { LINK_KINDS, withDraftLink } from '../quests/quest_store.js';

const MAX_BATCHES = 50;   // batches fetched at once after a gap (a reconnect)

export class EditSync {
  constructor({ changes, view, draft, inspector, seen = null, onSaved = () => {}, entryCounts = new Map(),
    confirm = (text) => window.confirm(text) }) {
    Object.assign(this, { changes, view, draft, inspector, onSaved, entryCounts, confirm });
    this.client = `page-${Math.random().toString(36).slice(2, 10)}`;
    this.seen = seen;            // the newest batch handled; the first SSE event only sets it
    this.handled = new Set();
    changes.saver = (pending) => saveChanges(foldRows(pending), this.client);
  }

  async save() {
    const question = this.templateQuestion();
    if (question !== null && !this.confirm(question)) return { cancelled: true };
    const sentPaths = this.changes.pending().filter((field) => PATH_OWNERS.has(field.owner) && field.field === 'points');
    const result = await this.changes.save();
    if (result.saved !== undefined) {
      if (this.carry) this.carry.renumber(sentPaths);
      if (this.paths) this.paths.hold(realKeys(result.saved.rows));
      // New spawns: shown under their real ids at once, and an open panel follows (the reload brings the rest).
      for (const [temp, columns] of Object.entries(result.saved.rows.gameobject || {})) {
        const row = columns[ROW];
        if (Number(temp) < 0 && row && typeof row === 'object') {
          this.draft.adopt(Number(temp), row);
          this.inspector.rekey(Number(temp), row.spawn_id);
        }
      }
      for (const [temp, columns] of Object.entries(result.saved.rows.creature || {})) {
        const row = columns[ROW];
        if (Number(temp) < 0 && row && typeof row === 'object') {
          this.draft.creatures.adopt(Number(temp), row.spawn_id);
          this.inspector.rekey(Number(temp), row.spawn_id, 'c');
        }
      }
      this.draft.hold(result.saved.rows);
      this.onSaved(result.saved);
      await this.reload(result.saved.affected);
      this.handled.add(result.saved.batch);
    }
    return result;
  }

  onEditsVersion(version) {
    if (this.seen === null) { this.seen = version; return; }
    const from = Math.max(this.seen + 1, version - MAX_BATCHES + 1);
    this.seen = Math.max(this.seen, version);
    for (let id = from; id <= version; id += 1) {
      if (this.handled.has(id)) continue;
      this.handled.add(id);
      fetchBatch(id).then((batch) => this.reload(batch.affected), () => {});
    }
  }

  // The confirmation a shared row's change needs (a template, an entry's quest lists, an NPC equipment set): each
  // one and how many spawns it affects (entryCounts, 'owner|key'); null when none.
  templateQuestion() {
    const rows = new Map();
    for (const field of this.changes.pending()) {
      if (!SHARED[field.owner]) continue;
      const id = `${field.owner}|${field.key}`;
      if (!rows.has(id)) rows.set(id, { owner: field.owner, key: field.key, fields: new Set() });
      rows.get(id).fields.add(field.field);
    }
    if (rows.size === 0) return null;
    const quests = [...rows.values()].filter((row) => row.owner === QUEST);
    const others = [...rows.entries()].filter(([, row]) => row.owner !== QUEST);
    const lines = others.map(([id, { owner, key, fields }]) => {
      const count = this.entryCounts.get(id);
      return `${SHARED[owner]} ${key} (${[...fields].join(', ')}): affects ${count === undefined
        ? 'an unknown number of' : count} spawn${count === 1 ? '' : 's'}.`;
    });
    // a quest's settings are the quest's own: everywhere it is used (quests/quest_sections.js)
    const links = this.changes.pending().filter((field) => LINK_KINDS[field.owner] !== undefined);
    const questLines = quests.map(({ key, fields }) => {
      const doc = this.quests ? this.quests.get(key) : null;
      const givers = (list) => (list.length === 0 ? 'nothing' : list.map((g) => g.name || g.entry).join(', '));
      // what starts and ends it once this save is done: the draft's links over the saved ones
      const after = (list, column) => links.filter((field) => field.field === column).reduce((all, field) => {
        const kind = LINK_KINDS[field.owner];
        return withDraftLink(all, { kind, entry: Number(field.key), has: field.value.includes(key),
          name: this.quests.typeNames.get(`${kind}|${field.key}`) });
      }, list);
      return `Quest "${doc?.title ?? key}" (${[...fields].join(', ')}): the quest's own settings, for everyone `
        + `everywhere it is used${doc ? ` (started by ${givers(after(doc.starters, 'starts'))}; ended by `
        + `${givers(after(doc.enders, 'ends'))})` : ''}.`;
    });
    const parts = [];
    if (lines.length > 0) parts.push(`${lines.join('\n')}\n\nEvery spawn using them changes.`);
    if (questLines.length > 0) parts.push(`${questLines.join('\n')}\n\nThey show after alpha-core restarts.`);
    return `Save changes to shared rows?\n\n${parts.join('\n\n')}`;
  }

  async checkRestored() {
    const pending = this.changes.pending();
    if (pending.length === 0) return;
    this.changes.setConflicts(await checkChanges(pending));
  }

  // Reload what a batch touched, on this map: the tiles of its spawns (before and after a move) and of the loaded
  // spawns of its entries (a template or quest list change), then each object as stored and any open panel.
  async reload(affected) {
    const touched = affected.gameobject || {};
    const entries = touched.entries || [];
    const store = this.view.spawnStore;
    const keys = new Set(touched.keys || []);
    const tiles = new Map();
    for (const [map, row, col] of touched.tiles || []) {
      if (this.view.map.ids.includes(map)) tiles.set(`${map}:${row}_${col}`, [map, row, col]);
    }
    if (entries.length > 0) {
      for (const [id, spawn] of store.gameobjects) {
        if (!entries.includes(spawn.entry)) continue;
        keys.add(id);
        const { row, col } = tileOf(spawn.position[0], spawn.position[1]);
        tiles.set(`${this.view.map.id}:${row}_${col}`, [this.view.map.id, row, col]);
      }
    }
    const found = new Map();
    await Promise.all([...tiles.values()].map(async ([map, row, col]) => {
      const response = await fetch(`/api/spawns/${map}/${row}_${col}`);
      if (!response.ok) return;
      const document = await response.json();
      for (const [id, display] of Object.entries(document.gameobject_displays)) {
        store.gameobjectDisplays.set(Number(id), display);
      }
      for (const spawn of document.gameobjects) if (keys.has(spawn.id)) found.set(spawn.id, spawn);
    }));
    for (const id of keys) {
      if (found.has(id)) store.gameobjects.set(id, found.get(id));
      else if (tiles.size > 0) store.gameobjects.delete(id);   // moved out of the loaded tiles or gone
      this.draft.release(id);
      this.view.spawns.refreshGameObject(id);
    }
    for (const entry of entries) this.draft.releaseEntry(entry);
    this.inspector.reload([...keys], entries);
    if (affected.creature) await this.reloadCreatures(affected.creature);
    if (affected.creature_path) await this.reloadPaths(affected.creature_path);
    if (affected.quest && this.quests) this.quests.refresh(affected.quest.entries || []);
  }

  // Waypoint paths a batch touched: the loaded movement tiles fetched again, then the held saved paths go.
  async reloadPaths(touched) {
    await this.view.movementStore.refresh();
    if (!this.paths) return;
    for (const key of touched.keys || []) this.paths.release('creature_movement', key);
    for (const entry of touched.entries || []) this.paths.release('creature_movement_template', entry);
  }

  // NPCs a batch touched (NPC step B): the loaded tiles of its spawns, of the loaded spawns of its entries, and
  // for an equipment set every loaded NPC tile (which spawns carry a set is the server's); then each as stored,
  // and any open panel. An NPC added comes with its tile, one deleted as gone (edit UI step 3).
  async reloadCreatures(touched) {
    const store = this.view.spawnStore;
    const keys = new Set(touched.keys || []);
    const entries = touched.entries || [];
    const all = (touched.equipment || []).length > 0;
    const gone = new Set(touched.gone || []);
    const tiles = new Map();
    for (const [map, row, col] of touched.tiles || []) {
      if (this.view.map.ids.includes(map)) tiles.set(`${row}_${col}`, [row, col]);
    }
    for (const [id, spawn] of store.creatures) {
      if (!(all || keys.has(id) || entries.includes(spawn.entry))) continue;
      keys.add(id);
      const { row, col } = tileOf(spawn.position[0], spawn.position[1]);
      tiles.set(`${row}_${col}`, [row, col]);
    }
    const found = new Map();
    await Promise.all([...tiles.values()].map(async ([row, col]) => {
      const response = await fetch(`/api/spawns/${this.view.map.id}/${row}_${col}`);
      if (!response.ok) return;
      const document = await response.json();
      for (const [id, display] of Object.entries(document.creature_displays)) {
        store.creatureDisplays.set(Number(id), display);
      }
      for (const spawn of document.creatures) if (keys.has(spawn.id)) found.set(spawn.id, spawn);
    }));
    for (const id of keys) {
      if (found.has(id)) store.creatures.set(id, found.get(id));
      else if (gone.has(id)) store.creatures.delete(id);
      this.draft.creatures.release(id);
      this.view.spawns.refreshCreature(id);
    }
    this.inspector.reloadKeys([...keys].filter((id) => !gone.has(id)).map((id) => `c${id}`), entries,
      (touched.equipment || []));
  }
}

// What the server takes (app/edits/service.py): a new spawn (a negative key) as one change of its existence,
// false -> {column: value} with every column it has; a deleted one as its existence alone, true -> false. Columns
// of a new spawn no longer to be added, and other columns of a spawn to be deleted, are left out.
const ROW = '__exists';
// Owners of rows shared by many spawns, and what to call them in the save's confirmation.
const SHARED = { gameobject_template: 'Template', gameobject_quests: 'Quests of entry',
  creature_template: 'NPC template', creature_quests: 'Quests of NPC entry', creature_equipment: 'Equipment set',
  creature_movement_template: 'Shared path of NPC entry', quest_template: 'Quest' };
const QUEST = 'quest_template';
const PATH_OWNERS = new Set(['creature_movement', 'creature_movement_template']);

// Owners whose rows are added and deleted whole (a spawn); and the rows a spawn deleted takes along (its addon,
// sent as its own delete; its path as an empty list, kept). A new NPC's own rows (its addon, its own path) go under
// its temporary key, as plain fields: the server writes them after it, with its real id (app/edits/service.py);
// dropped when the NPC is no longer added.
const ROW_OWNERS = new Set(['gameobject', 'creature', 'creature_addon']);
const SPAWN_ROWS = { creature_addon: 'creature', creature_movement: 'creature' };

// The saved rows with a new NPC's own rows (its addon, its path) under the real id it got, not its temporary key.
function realKeys(rows) {
  const real = new Map();
  for (const [temp, columns] of Object.entries(rows.creature || {})) {
    const row = columns[ROW];
    if (Number(temp) < 0 && row && typeof row === 'object') real.set(temp, String(row.spawn_id));
  }
  if (real.size === 0) return rows;
  const out = { ...rows };
  for (const owner of Object.keys(SPAWN_ROWS)) {
    if (rows[owner]) out[owner] = Object.fromEntries(Object.entries(rows[owner]).map(([key, columns]) => [real.get(key) ?? key, columns]));
  }
  return out;
}

export function foldRows(pending) {
  const rows = new Map();   // 'owner|key' -> {exists, columns}
  const out = [];
  const deleted = new Set(pending.filter((field) => field.field === ROW && field.value === false && field.key >= 0)
    .map((field) => `${field.owner}|${field.key}`));
  const added = new Set(pending.filter((field) => field.field === ROW && field.value === true && field.key < 0)
    .map((field) => `${field.owner}|${field.key}`));
  for (const field of pending) {
    const parent = SPAWN_ROWS[field.owner];
    if (parent !== undefined && field.key < 0) {   // a new spawn's own row
      if (added.has(`${parent}|${field.key}`) && field.field !== ROW) out.push(field);
      continue;
    }
    if (!ROW_OWNERS.has(field.owner)) { out.push(field); continue; }
    // the addon of a spawn deleted: only its own delete (an edit would make a row for a spawn that is gone)
    const spawn = SPAWN_ROWS[field.owner];
    if (spawn !== undefined && deleted.has(`${spawn}|${field.key}`) && field.field !== ROW) continue;
    const id = `${field.owner}|${field.key}`;
    if (!rows.has(id)) rows.set(id, { owner: field.owner, key: field.key, exists: undefined, columns: [] });
    const row = rows.get(id);
    if (field.field === ROW) row.exists = field;
    else row.columns.push(field);
  }
  for (const row of rows.values()) {
    if (row.key < 0) {
      if (row.exists === undefined || row.exists.value !== true) continue;
      out.push({ owner: row.owner, key: row.key, field: ROW, loaded: false,
        value: Object.fromEntries(row.columns.map((field) => [field.field, field.value])) });
    } else if (row.exists !== undefined && row.exists.value === false) {
      out.push({ owner: row.owner, key: row.key, field: ROW, loaded: true, value: false });
    } else {
      out.push(...row.columns);
    }
  }
  return out;
}
