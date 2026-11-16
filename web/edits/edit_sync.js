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
//   sync.save() -> {saved} | {conflicts} | {cancelled: true}
//   sync.save()                 Ctrl+S and the Save button
//   sync.onEditsVersion(id)     events.on('edits', ...)
//   sync.checkRestored()        once, after the view started

import { tileOf } from '../renderer/coordinates.js';
import { checkChanges, fetchBatch, saveChanges } from './edit_api.js';

const MAX_BATCHES = 50;   // batches fetched at once after a gap (a reconnect)

export class EditSync {
  constructor({ changes, view, draft, inspector, seen = null, onSaved = () => {}, entryCounts = new Map(),
    confirm = (text) => window.confirm(text) }) {
    Object.assign(this, { changes, view, draft, inspector, onSaved, entryCounts, confirm });
    this.client = `page-${Math.random().toString(36).slice(2, 10)}`;
    this.seen = seen;            // the newest batch handled; the first SSE event only sets it
    this.handled = new Set();
    changes.saver = (pending) => saveChanges(pending, this.client);
  }

  async save() {
    const question = this.templateQuestion();
    if (question !== null && !this.confirm(question)) return { cancelled: true };
    const result = await this.changes.save();
    if (result.saved !== undefined) {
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

  // The confirmation a template change needs: each entry and how many spawns it affects; null when none.
  templateQuestion() {
    const entries = new Map();
    for (const field of this.changes.pending()) {
      if (field.owner !== 'gameobject_template' && field.owner !== 'gameobject_quests') continue;
      if (!entries.has(field.key)) entries.set(field.key, new Set());
      entries.get(field.key).add(field.field);
    }
    if (entries.size === 0) return null;
    const lines = [...entries].map(([entry, fields]) => {
      const count = this.entryCounts.get(entry);
      return `Template ${entry} (${[...fields].join(', ')}): affects ${count === undefined ? 'an unknown number of'
        : count} spawn${count === 1 ? '' : 's'}.`;
    });
    return `Save template changes?\n\n${lines.join('\n')}\n\nEvery spawn of these entries changes.`;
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
  }
}
