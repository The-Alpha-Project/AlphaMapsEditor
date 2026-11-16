// The draft kept across page reloads (decided 2026-11-16): the change set's snapshot (pending fields with their
// loaded values, the undo and redo stacks) in this browser's localStorage, written on every change. On load the
// draft comes back and is checked against the database first (edits/edit_sync.js), so a stale draft opens as
// conflicts instead of being saved over newer data. Per browser, not per user; a blocked storage only loses this.
//
//   const storage = new DraftStorage(key)
//   storage.load() -> state | null, storage.save(state)

export class DraftStorage {
  constructor(key = 'alphamapsedit.draft') {
    this.key = key;
  }

  load() {
    try {
      const text = window.localStorage.getItem(this.key);
      return text === null ? null : JSON.parse(text);
    } catch {
      return null;
    }
  }

  save(state) {
    try {
      if (state.fields.length === 0 && state.undo.length === 0 && state.redo.length === 0) {
        window.localStorage.removeItem(this.key);
      } else {
        window.localStorage.setItem(this.key, JSON.stringify(state));
      }
    } catch {
      // private window or full storage: the draft lives only in this page
    }
  }
}
