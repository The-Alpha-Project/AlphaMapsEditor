// The one owner of edits (step 4): the draft of every pending change, with undo and redo. Every edit from any
// panel comes in here (one way in); panels never write anywhere themselves. Nothing reaches alpha-core before
// Save, and Save goes through the app's owners in one transaction (not built yet: docs/ARKITEKTUR.md, step 4,
// "Saving").
//
//   const changes = new ChangeSet()
//   changes.edit([{owner, key, field, from, to}], label)   one undo step; owner: 'gameobject', ...; key: the
//                                       row's id (a spawn id); from: the field's value before this edit
//   changes.undo(), changes.redo()      true when something was undone or redone
//   changes.canUndo, changes.canRedo, changes.canSave, changes.count   count: fields that differ from their loaded
//                                       value (a field edited back to it is not pending)
//   changes.pending() -> [{owner, key, field, loaded, value}]   loaded: the value when first edited (for the
//                                       conflict check at Save)
//   changes.valueOf(owner, key, field) -> {value} | undefined   the draft's value of a pending field
//   changes.undoLabel, changes.redoLabel    what the next undo or redo does, or null
//   changes.onChange(listener)          after every change of the draft or the stacks
//   changes.save() -> Promise           not built yet: rejects, and the draft stays
//
// Plain data only (no DOM, no three.js), so it is tested in Node (tests/web/change_set.test.mjs).

const MAX_UNDO = 500;   // undo steps kept; older ones are dropped (their changes stay in the draft)

export class ChangeSet {
  constructor() {
    this.fields = new Map();   // 'owner|key|field' -> {owner, key, field, loaded, value}: pending ones only
    this.loaded = new Map();   // 'owner|key|field' -> its value when first edited, kept while it is in the stacks
    this.undoStack = [];       // [{label, changes: [{owner, key, field, from, to}]}]
    this.redoStack = [];
    this.listeners = [];
    this.saving = false;
  }

  get count() {
    return this.fields.size;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  get canSave() {
    return this.fields.size > 0 && !this.saving;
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

  edit(changes, label) {
    const real = changes.filter((change) => !same(change.from, change.to));
    if (real.length === 0) return;
    for (const change of real) this.set(change, change.to);
    this.undoStack.push({ label, changes: real.map((change) => ({ ...change })) });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.changed();
  }

  undo() {
    const step = this.undoStack.pop();
    if (step === undefined) return false;
    for (const change of [...step.changes].reverse()) this.set(change, change.from);
    this.redoStack.push(step);
    this.changed();
    return true;
  }

  redo() {
    const step = this.redoStack.pop();
    if (step === undefined) return false;
    for (const change of step.changes) this.set(change, change.to);
    this.undoStack.push(step);
    this.changed();
    return true;
  }

  pending() {
    return [...this.fields.values()].map((field) => ({ ...field }));
  }

  valueOf(owner, key, field) {
    const found = this.fields.get(fieldKey(owner, key, field));
    return found === undefined ? undefined : { value: found.value };
  }

  save() {
    return Promise.reject(new Error('Saving is not built yet: changes stay in the draft'));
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
    for (const listener of this.listeners) listener(this);
  }
}

function fieldKey(owner, key, field) {
  return `${owner}|${key}|${field}`;
}

function same(a, b) {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}
