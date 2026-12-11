// The change set (web/edits/change_set.js) in Node: make test-web.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangeSet } from '../../web/edits/change_set.js';

const state = (from, to) => ({ owner: 'gameobject', key: 26242, field: 'spawn_state', from, to });

test('an edit is pending until undone, and comes back on redo', () => {
  const changes = new ChangeSet({ saver: async () => ({ saved: {} }) });
  assert.equal(changes.canSave, false);
  changes.edit([state(1, 0)], 'state');
  assert.equal(changes.count, 1);
  assert.deepEqual(changes.pending(), [{ owner: 'gameobject', key: 26242, field: 'spawn_state', loaded: 1, value: 0 }]);
  assert.equal(changes.canSave, true);
  assert.equal(changes.undo(), true);
  assert.equal(changes.count, 0);
  assert.equal(changes.canRedo, true);
  assert.equal(changes.redo(), true);
  assert.deepEqual(changes.valueOf('gameobject', 26242, 'spawn_state'), { value: 0 });
});

test('the loaded value stays the first one, and editing back to it is not pending', () => {
  const changes = new ChangeSet();
  changes.edit([state(1, 0)], 'a');
  changes.edit([state(0, 2)], 'b');
  assert.equal(changes.pending()[0].loaded, 1);
  changes.edit([state(2, 1)], 'c');
  assert.equal(changes.count, 0);
  assert.equal(changes.canUndo, true);   // still undoable step by step
  changes.undo();
  assert.deepEqual(changes.valueOf('gameobject', 26242, 'spawn_state'), { value: 2 });
});

test('a new edit clears redo; a step of several fields undoes as one', () => {
  const changes = new ChangeSet();
  const x = { owner: 'gameobject', key: 1, field: 'spawn_positionX', from: 10, to: 12 };
  const y = { owner: 'gameobject', key: 1, field: 'spawn_positionY', from: 20, to: 21 };
  changes.edit([x, y], 'move');
  assert.equal(changes.count, 2);
  assert.equal(changes.undoLabel, 'move');
  changes.undo();
  assert.equal(changes.count, 0);
  changes.edit([state(1, 0)], 'state');
  assert.equal(changes.canRedo, false);
});

test('an edit that changes nothing is not a step; listeners hear every change', () => {
  const changes = new ChangeSet();
  let heard = 0;
  changes.onChange(() => { heard += 1; });
  changes.edit([state(1, 1)], 'nothing');
  assert.equal(changes.canUndo, false);
  changes.edit([state(1, 0)], 'state');
  changes.undo();
  changes.redo();
  assert.equal(heard, 3);
});

test('without a saver nothing can be saved', async () => {
  const changes = new ChangeSet();
  changes.edit([state(1, 0)], 'state');
  assert.equal(changes.canSave, false);
  await assert.rejects(changes.save());
  assert.equal(changes.count, 1);
});

test('a save takes the saved fields out of the draft and empties the stacks', async () => {
  let sent = null;
  const changes = new ChangeSet({ saver: async (pending) => { sent = pending; return { saved: { batch: 7 } }; } });
  changes.edit([state(1, 0)], 'state');
  const result = await changes.save();
  assert.equal(result.saved.batch, 7);
  assert.deepEqual(sent, [{ owner: 'gameobject', key: 26242, field: 'spawn_state', loaded: 1, value: 0 }]);
  assert.equal(changes.count, 0);
  assert.equal(changes.canUndo, false);
  assert.equal(changes.canRedo, false);
});

test('conflicts keep the draft; theirs drops the field, mine takes the current value as loaded', async () => {
  const conflict = { owner: 'gameobject', key: 26242, field: 'spawn_state', loaded: 1, current: 2, mine: 0 };
  const changes = new ChangeSet({ saver: async () => ({ conflicts: [conflict] }) });
  changes.edit([state(1, 0)], 'state');
  await changes.save();
  assert.equal(changes.count, 1);
  assert.equal(changes.conflicts.length, 1);
  changes.resolve(conflict, 'mine');
  assert.deepEqual(changes.pending()[0], { owner: 'gameobject', key: 26242, field: 'spawn_state', loaded: 2, value: 0 });
  assert.equal(changes.conflicts.length, 0);
  changes.setConflicts([conflict]);
  changes.resolve(conflict, 'theirs');
  assert.equal(changes.count, 0);
});

test('the draft and its stacks survive a snapshot and a restore (a page reload)', () => {
  let stored = null;
  const changes = new ChangeSet({ storage: { save: (state) => { stored = JSON.parse(JSON.stringify(state)); } } });
  changes.edit([state(1, 0)], 'state');
  changes.edit([state(0, 2)], 'again');
  changes.undo();
  const again = new ChangeSet();
  assert.equal(again.restore(stored), true);
  assert.deepEqual(again.valueOf('gameobject', 26242, 'spawn_state'), { value: 0 });
  assert.equal(again.undoLabel, 'state');
  assert.equal(again.redoLabel, 'again');
  again.redo();
  assert.deepEqual(again.valueOf('gameobject', 26242, 'spawn_state'), { value: 2 });
});

test('a new row has a temporary key, counts once, and leaves the count when undone', () => {
  const changes = new ChangeSet();
  const key = changes.newKey();
  assert.equal(key, -1);
  changes.edit([
    { owner: 'gameobject', key, field: '__exists', from: false, to: true },
    { owner: 'gameobject', key, field: 'spawn_entry', from: null, to: 3658 },
    { owner: 'gameobject', key, field: 'spawn_positionX', from: null, to: -9462 },
  ], 'add');
  assert.equal(changes.count, 1);
  assert.equal(changes.newKey(), -2);
  changes.edit([{ owner: 'gameobject', key: 26242, field: '__exists', from: true, to: false }], 'delete');
  assert.equal(changes.count, 2);
  changes.edit([{ owner: 'gameobject', key, field: '__exists', from: true, to: false }], 'delete the new one');
  assert.equal(changes.count, 1);   // the new row is no longer added; its columns do not count
  changes.undo();
  changes.undo();
  changes.undo();
  assert.equal(changes.count, 0);
});

test('a live preview is seen, never saved or stored, and the commit is one undo step', () => {
  const stored = [];
  const changes = new ChangeSet({ storage: { load: () => null, save: (state) => stored.push(state) } });
  const x = (from, to) => ({ owner: 'gameobject', key: 26242, field: 'spawn_positionX', from, to });
  let heard = 0;
  changes.onChange(() => { heard += 1; });
  for (const typed of [-9460, -9461, -9462]) changes.preview(() => changes.edit([x(-9459, typed)], 'move'));
  assert.deepEqual(changes.valueOf('gameobject', 26242, 'spawn_positionX'), { value: -9462 });
  assert.equal(changes.shown().length, 1);
  assert.equal(changes.pending().length, 0);
  assert.equal(changes.count, 0);
  assert.equal(changes.canUndo, false);
  assert.equal(stored.length, 0);
  assert.equal(heard, 3);   // every preview reaches the views
  changes.endPreview();     // Esc: back to the value before the edit
  assert.equal(changes.valueOf('gameobject', 26242, 'spawn_positionX'), undefined);
  changes.preview(() => changes.edit([x(-9459, -9470)], 'move'));
  changes.endPreview();     // the edit ends: preview out, the commit in
  changes.edit([x(-9459, -9470)], 'move');
  assert.equal(changes.count, 1);
  assert.equal(changes.undoStack.length, 1);
  assert.equal(stored.length, 1);
  changes.undo();
  assert.equal(changes.valueOf('gameobject', 26242, 'spawn_positionX'), undefined);
});

test('a preview replaces the last one, and is computed from the draft without it', () => {
  const changes = new ChangeSet();
  const turn = (to) => ({ owner: 'gameobject', key: 1, field: 'spawn_orientation', from: 0, to });
  const seen = [];
  for (const to of [1, 2]) {
    changes.preview(() => {
      seen.push(changes.valueOf('gameobject', 1, 'spawn_orientation'));
      changes.edit([turn(to), ...(to === 1 ? [{ owner: 'gameobject', key: 1, field: 'spawn_state', from: 1, to: 0 }] : [])], 'x');
    });
  }
  assert.deepEqual(seen, [undefined, undefined]);
  assert.equal(changes.valueOf('gameobject', 1, 'spawn_state'), undefined);   // the first preview's field is gone
  assert.deepEqual(changes.valueOf('gameobject', 1, 'spawn_orientation'), { value: 2 });
});

test('page-only fields (~carried) are undone and stored, but never pending, counted or saved', async () => {
  const stored = [];
  let sent = null;
  const changes = new ChangeSet({ storage: { save: (state) => stored.push(state) },
    saver: async (pending) => { sent = pending; return { saved: { batch: 1, rows: {}, affected: [] } }; } });
  const pick = { owner: 'creature', key: 79865, field: '~carried', from: null, to: [1, 0, 'Wolf 79865'] };
  changes.edit([pick], 'pick up');
  assert.equal(changes.count, 0);
  assert.equal(changes.canSave, false);
  assert.deepEqual(changes.pending(), []);
  assert.equal(changes.shown().length, 1);
  assert.deepEqual(changes.valueOf('creature', 79865, '~carried'), { value: [1, 0, 'Wolf 79865'] });
  assert.equal(stored.at(-1).fields.length, 1);   // kept across a reload
  changes.edit([{ owner: 'creature', key: 79865, field: 'position_x', from: 1, to: 2 }], 'move');
  assert.equal(changes.count, 1);
  await changes.save();
  assert.deepEqual(sent.map((field) => field.field), ['position_x']);
  assert.deepEqual(changes.valueOf('creature', 79865, '~carried'), { value: [1, 0, 'Wolf 79865'] });   // still carried
  changes.edit([{ ...pick, from: pick.to, to: null }], 'put down');
  assert.equal(changes.valueOf('creature', 79865, '~carried'), undefined);
  changes.undo();
  assert.deepEqual(changes.valueOf('creature', 79865, '~carried'), { value: [1, 0, 'Wolf 79865'] });
  const restored = new ChangeSet();
  restored.restore(stored.at(-1));
  assert.deepEqual(restored.valueOf('creature', 79865, '~carried'), { value: [1, 0, 'Wolf 79865'] });
});

test('locked (playing): no new edits or previews, but undo, redo and save work on the draft', async () => {
  let sent = null;
  const changes = new ChangeSet({ saver: async (pending) => { sent = pending; return { saved: { batch: 1, rows: {}, affected: [] } }; } });
  const x = (from, to) => ({ owner: 'gameobject', key: 1, field: 'spawn_positionX', from, to });
  assert.equal(changes.edit([x(0, 1)], 'move'), true);
  assert.equal(changes.edit([x(1, 2)], 'move'), true);
  let heard = 0;
  changes.onChange(() => { heard += 1; });
  changes.lock('Press P to stop playing and edit');
  assert.equal(heard, 1);
  assert.equal(changes.locked, 'Press P to stop playing and edit');
  assert.equal(changes.edit([x(2, 3)], 'move'), false);
  changes.preview(() => changes.edit([x(2, 4)], 'move'));
  assert.deepEqual(changes.valueOf('gameobject', 1, 'spawn_positionX'), { value: 2 });
  assert.equal(changes.undo(), true);
  assert.deepEqual(changes.valueOf('gameobject', 1, 'spawn_positionX'), { value: 1 });
  assert.equal(changes.redo(), true);
  await changes.save();
  assert.deepEqual(sent.map((field) => field.value), [2]);
  changes.unlock();
  assert.equal(changes.locked, null);
  assert.equal(changes.edit([x(2, 3)], 'move'), true);
});

test('an expander brings more changes into the same undo step and the same preview, never over the edit\'s own', () => {
  const changes = new ChangeSet({ saver: async () => ({ saved: {} }) });
  const seen = [];
  changes.addExpander((list, { preview }) => {
    seen.push(preview);
    const move = list.find((change) => change.field === 'position_x');
    if (move === undefined) return [];
    return [{ owner: 'creature_movement', key: 7, field: 'points', from: [[1, 0]], to: [[1, move.to - move.from]] },
      { owner: 'creature', key: 7, field: 'position_x', from: 0, to: 999 }];   // the edit's own field: ignored
  });
  changes.preview(() => changes.edit([{ owner: 'creature', key: 7, field: 'position_x', from: 0, to: 2 }], 'move'));
  assert.deepEqual(changes.valueOf('creature_movement', 7, 'points'), { value: [[1, 2]] });
  changes.endPreview();
  changes.edit([{ owner: 'creature', key: 7, field: 'position_x', from: 0, to: 3 }], 'move');
  assert.deepEqual(seen, [true, false]);
  assert.deepEqual(changes.valueOf('creature', 7, 'position_x'), { value: 3 });
  assert.deepEqual(changes.valueOf('creature_movement', 7, 'points'), { value: [[1, 3]] });
  assert.equal(changes.undo(), true);   // one step: both back
  assert.equal(changes.count, 0);
});
