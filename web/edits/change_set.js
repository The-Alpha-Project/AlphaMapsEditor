// The one owner of edits (step 4): the draft of every pending change, with undo and redo. Every edit from any
// panel comes in here (one way in); panels never write anywhere themselves. Nothing reaches alpha-core before
// Save, and Save goes through the app's owners in one transaction (app/edits/service.py).
//
//   const changes = new ChangeSet({ saver, storage })
//       saver(pending) -> Promise<{saved: {batch, rows, affected}} | {conflicts: [...]}>   (edits/edit_api.js)
//       storage        {load() -> state | null, save(state)}: the draft kept across reloads (edits/draft_storage.js)
//   changes.edit([{owner, key, field, from, to}], label)   one undo step; owner: 'gameobject', ...; key: the
//                                       row's id (a spawn id); field: its column; from: the value before this edit
//   changes.undo(), changes.redo()      true when something was undone or redone
//   changes.canUndo, changes.canRedo, changes.canSave, changes.count   count: fields that differ from their loaded
//                                       value (a field edited back to it is not pending)
//   changes.pending() -> [{owner, key, field, loaded, value}]   loaded: the value when first edited (for the
//                                       conflict check at Save)
//   changes.valueOf(owner, key, field) -> {value} | undefined   the draft's value of a pending field
//   changes.isPending(owner, key, field)
//   changes.newKey() -> a temporary key (negative) for a row not saved yet (a new spawn, step 4.5a); a new row is
//   its '__exists' field false -> true and every column from null; it counts as one change
//   changes.undoLabel, changes.redoLabel    what the next undo or redo does, or null
//   changes.onChange(listener)          after every change of the draft, the stacks or the conflicts
//   changes.save() -> Promise<result>   all pending fields at once; saved fields leave the draft and both stacks
//                                       are emptied; on conflicts nothing leaves the draft and `conflicts` is set
//   changes.conflicts                   [{owner, key, field, loaded, current, mine, reason}] from the last save or
//                                       check (setConflicts)
//   changes.resolve(conflict, 'theirs' | 'mine')
//       theirs: the field leaves the draft (the database's value stands); mine: its loaded value becomes the
//       database's, so the next save writes it over theirs (only on this explicit choice). Both empty the stacks.
//   changes.snapshot(), changes.restore(state)   plain data for storage
//   changes.preview(fn)                 live editing: fn makes the same edit() calls a commit would; while it runs
//                                       they only set a preview (no undo step, never saved or stored), replacing
//                                       the previous preview; valueOf() and shown() see it, so the 3D view does
//   changes.endPreview()                the preview gone (Esc, or just before the edit is committed)
//   changes.shown() -> fields           pending() with the preview over it: what the views show
//
//   changes.addExpander(fn)             fn(changes, {preview}) -> more changes made with them, in the same undo step
//                                       (and the same preview): an edit that brings another along (paths/
//                                       path_follow.js: an NPC's own path moves with it); one level, never again
//   changes.lock(reason), changes.unlock(), changes.locked   no new edits while locked (reason: a line for the
//                                       user, e.g. while playing: "Press P to stop playing and edit"); edit() and
//                                       preview() do nothing then (edit returns false); undo, redo and save keep
//                                       working on the draft
//
// Page-only fields (a name starting with '~', LOCAL_PREFIX; e.g. '~carried', edits/carry.js): kept, undone, redone,
// stored and shown like the others, but never pending, counted or saved: they describe the page's own work.
//
// Plain data only (no DOM, no three.js), so it is tested in Node (tests/web/change_set.test.mjs).

const MAX_UNDO = 500;   // undo steps kept; older ones are dropped (their changes stay in the draft)
const ROW = '__exists';   // a row's existence (app/edits/service.py ROW_FIELD)
export const LOCAL_PREFIX = '~';   // a page-only field

export function isLocalField(field) {
  return field.startsWith(LOCAL_PREFIX);
}

export class ChangeSet {
  constructor({ saver = null, storage = null } = {}) {
    this.saver = saver;
    this.storage = storage;
    this.fields = new Map();   // 'owner|key|field' -> {owner, key, field, loaded, value}: pending ones only
    this.loaded = new Map();   // 'owner|key|field' -> its value when first edited, kept while it is in the stacks
    this.undoStack = [];       // [{label, changes: [{owner, key, field, from, to}]}]
    this.redoStack = [];
    this.conflicts = [];
    this.listeners = [];
    this.saving = false;
    this.previews = new Map();   // 'owner|key|field' -> {owner, key, field, value}: the live edit's preview
    this.previewing = false;
    this.locked = null;   // why new edits are refused, or null
    this.expanders = [];   // addExpander
  }

  lock(reason) {
    if (this.locked === reason) return;
    this.locked = reason;
    this.previews.clear();
    this.notify();
  }

  unlock() {
    if (this.locked === null) return;
    this.locked = null;
    this.notify();
  }

  // Pending fields; a new row (a negative key) counts once, and only while it is to be added.
  get count() {
    let count = 0;
    const rows = new Set();
    for (const field of this.fields.values()) {
      if (isLocalField(field.field)) continue;
      if (field.key >= 0) count += 1;
      else if (field.field === ROW && field.value === true) rows.add(`${field.owner}|${field.key}`);
    }
    return count + rows.size;
  }

  newKey() {
    let low = 0;
    for (const id of this.loaded.keys()) low = Math.min(low, Number(id.split('|')[1]));
    return low - 1;
  }

  get canUndo() {
    return this.undoStack.length > 0 && !this.saving;
  }

  get canRedo() {
    return this.redoStack.length > 0 && !this.saving;
  }

  get canSave() {
    return this.pending().length > 0 && !this.saving && this.saver !== null;
  }

  get undoLabel() {
    return this.undoStack.length > 0 ? this.undoStack.at(-1).label : null;
  }

  get redoLabel() {
    return this.redoStack.length > 0 ? this.redoStack.at(-1).label : null;
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  addExpander(fn) {
    this.expanders.push(fn);
  }

  // The changes with what the expanders bring along (fields the edit itself sets are not overwritten).
  expand(changes) {
    if (this.expanders.length === 0) return changes;
    const own = new Set(changes.map((change) => fieldKey(change.owner, change.key, change.field)));
    const more = [];
    for (const fn of this.expanders) {
      for (const change of fn(changes, { preview: this.previewing }) || []) {
        const id = fieldKey(change.owner, change.key, change.field);
        if (!own.has(id)) { own.add(id); more.push(change); }
      }
    }
    return more.length === 0 ? changes : [...changes, ...more];
  }

  edit(input, label) {
    if (this.saving || this.locked !== null) return false;
    const changes = this.expand(input);
    if (this.previewing) {
      for (const change of changes) {
        this.previews.set(fieldKey(change.owner, change.key, change.field), { owner: change.owner, key: change.key,
          field: change.field, value: change.to });
      }
      return true;
    }
    const real = changes.filter((change) => !same(change.from, change.to));
    if (real.length === 0) return true;
    for (const change of real) this.set(change, change.to);
    this.undoStack.push({ label, changes: real.map((change) => ({ ...change })) });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.changed();
    return true;
  }

  undo() {
    if (this.saving) return false;
    const step = this.undoStack.pop();
    if (step === undefined) return false;
    for (const change of [...step.changes].reverse()) this.set(change, change.from);
    this.redoStack.push(step);
    this.changed();
    return true;
  }

  redo() {
    if (this.saving) return false;
    const step = this.redoStack.pop();
    if (step === undefined) return false;
    for (const change of step.changes) this.set(change, change.to);
    this.undoStack.push(step);
    this.changed();
    return true;
  }

  pending() {
    return [...this.fields.values()].filter((field) => !isLocalField(field.field)).map((field) => ({ ...field }));
  }

  shown() {
    const all = new Map(this.fields);
    for (const [id, preview] of this.previews) all.set(id, { ...(all.get(id) || {}), ...preview });
    return [...all.values()].map((field) => ({ ...field }));
  }

  valueOf(owner, key, field) {
    const id = fieldKey(owner, key, field);
    const found = this.previews.get(id) || this.fields.get(id);
    return found === undefined ? undefined : { value: found.value };
  }

  preview(fn) {
    if (this.saving || this.locked !== null) return;
    this.previews.clear();   // the commit computes from the draft without the last preview
    this.previewing = true;
    try {
      fn();
    } finally {
      this.previewing = false;
    }
    this.notify();
  }

  endPreview() {
    if (this.previews.size === 0) return;
    this.previews.clear();
    this.notify();
  }

  isPending(owner, key, field) {
    return this.fields.has(fieldKey(owner, key, field));
  }

  async save() {
    if (!this.canSave) throw new Error(this.saver === null ? 'saving is not available' : 'nothing to save');
    const sent = this.pending();
    this.saving = true;
    this.changed();
    try {
      const result = await this.saver(sent);
      if (result.conflicts !== undefined) {
        this.conflicts = result.conflicts;
      } else {
        for (const field of sent) {
          const id = fieldKey(field.owner, field.key, field.field);
          const now = this.fields.get(id);
          if (now !== undefined && same(now.value, field.value)) this.fields.delete(id);
        }
        this.loaded = new Map([...this.loaded].filter(([id]) => this.fields.has(id)));
        this.undoStack = [];
        this.redoStack = [];
        this.conflicts = [];
      }
      return result;
    } finally {
      this.saving = false;
      this.changed();
    }
  }

  setConflicts(conflicts) {
    this.conflicts = conflicts;
    this.changed();
  }

  resolve(conflict, choice) {
    const id = fieldKey(conflict.owner, conflict.key, conflict.field);
    if (choice === 'theirs') {
      this.fields.delete(id);
      this.loaded.delete(id);
    } else {
      const found = this.fields.get(id);
      if (found !== undefined) found.loaded = conflict.current;
      this.loaded.set(id, conflict.current);
    }
    this.undoStack = [];
    this.redoStack = [];
    this.conflicts = this.conflicts.filter((other) => fieldKey(other.owner, other.key, other.field) !== id);
    this.changed();
  }

  // A page-only field renamed in place (no undo step; e.g. a carried node's '~carried:<point>' after a save
  // numbered its path's nodes anew, edits/carry.js). The stacks are empty then.
  renameLocal(owner, key, from, to) {
    const id = fieldKey(owner, key, from);
    const found = this.fields.get(id);
    if (found === undefined || !isLocalField(from) || !isLocalField(to)) return;
    this.fields.delete(id);
    this.loaded.delete(id);
    const next = fieldKey(owner, key, to);
    this.fields.set(next, { ...found, field: to });
    this.loaded.set(next, found.loaded);
    this.changed();
  }

  snapshot() {
    return { version: 1, fields: [...this.fields.values()].map((field) => ({ ...field })), loaded: [...this.loaded], undo: this.undoStack, redo: this.redoStack };
  }

  restore(state) {
    if (state === null || state.version !== 1) return false;
    this.fields = new Map(state.fields.map((field) => [fieldKey(field.owner, field.key, field.field), field]));
    this.loaded = new Map(state.loaded);
    this.undoStack = state.undo;
    this.redoStack = state.redo;
    this.changed();
    return true;
  }

  // --- inside ---------------------------------------------------------------------------------

  set({ owner, key, field, from }, value) {
    const id = fieldKey(owner, key, field);
    if (!this.loaded.has(id)) this.loaded.set(id, from);
    const loaded = this.loaded.get(id);
    if (same(value, loaded)) this.fields.delete(id);
    else this.fields.set(id, { owner, key, field, loaded, value });
  }

  changed() {
    if (this.storage !== null) this.storage.save(this.snapshot());
    this.notify();
  }

  notify() {
    for (const listener of this.listeners) listener(this);
  }
}

function fieldKey(owner, key, field) {
  return `${owner}|${key}|${field}`;
}

// Numbers, texts and lists (a quest list; a path: a list of nodes, each a list) are the values; lists are the
// same when their items are, all the way down.
function same(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => same(item, b[i]));
  }
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}
