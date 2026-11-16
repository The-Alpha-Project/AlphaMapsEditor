// The change set (web/edits/change_set.js) in Node: make test-web.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangeSet } from '../../web/edits/change_set.js';

const state = (from, to) => ({ owner: 'gameobject', key: 26242, field: 'spawn_state', from, to });

test('an edit is pending until undone, and comes back on redo', () => {
  const changes = new ChangeSet();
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

test('save is not built: it rejects and the draft stays', async () => {
  const changes = new ChangeSet();
  changes.edit([state(1, 0)], 'state');
  await assert.rejects(changes.save());
  assert.equal(changes.count, 1);
});
