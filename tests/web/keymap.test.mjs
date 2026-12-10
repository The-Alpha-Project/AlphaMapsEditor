// The keymap (web/input/keymap.js): bindings as text, key and mouse matching, conflicts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { keymap, parse } from '../../web/input/keymap.js';

const key = (k, extra = {}) => ({ key: k, code: extra.code ?? '', ctrlKey: false, altKey: false, shiftKey: false,
  metaKey: false, target: { tagName: 'BODY' }, ...extra });

function settings(values) {
  const listeners = [];
  return { value: (name) => values[name], onChange: (fn) => listeners.push(fn), set(name, v) { values[name] = v; listeners.forEach((fn) => fn()); } };
}

test('parse: modifiers, keys, mouse, digits', () => {
  assert.deepEqual(parse('Ctrl+Shift+Z'), { ctrl: true, alt: false, shift: true, key: 'Z', mouse: null, digits: false });
  assert.equal(parse('Ctrl+LeftClick').mouse, 'LeftClick');
  assert.equal(parse('1-9').digits, true);
  assert.equal(parse('?').key, '?');
});

test('keys match as typed; Ctrl combinations by letter and Shift', () => {
  keymap.useSettings(settings({}));
  assert.equal(keymap.matches('view.map', key('m')), true);
  assert.equal(keymap.matches('view.map', key('M', { shiftKey: true })), false);
  assert.equal(keymap.matches('view.minimap', key('M', { shiftKey: true })), true);
  assert.equal(keymap.matches('help.keys', key('?', { shiftKey: true })), true);
  assert.equal(keymap.matches('edit.undo', key('z', { ctrlKey: true })), true);
  assert.equal(keymap.matches('edit.undo', key('Z', { ctrlKey: true, shiftKey: true })), false);
  assert.equal(keymap.matches('edit.redo_alt', key('Z', { ctrlKey: true, shiftKey: true })), true);
  assert.equal(keymap.matches('view.map', key('m', { ctrlKey: true })), false);
  assert.equal(keymap.matches('camera.speed', key('3', { code: 'Digit3' })), true);
  assert.equal(keymap.keyIs('field.step_up', key('ArrowUp', { shiftKey: true })), true);
  assert.equal(keymap.modifier('field.coarse', key('ArrowUp', { shiftKey: true })), true);
});

test('mouse bindings: button, gesture and exact modifiers', () => {
  keymap.useSettings(settings({}));
  const press = (button, extra = {}) => ({ button, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...extra });
  assert.equal(keymap.mouse('stack.pickup', press(0, { ctrlKey: true }), 'click'), true);
  assert.equal(keymap.mouse('stack.pickup', press(0), 'click'), false);
  assert.equal(keymap.mouse('select', press(0), 'click'), true);
  assert.equal(keymap.mouse('select', press(0, { ctrlKey: true }), 'click'), false);
  assert.equal(keymap.mouse('context.menu', press(2), 'click'), true);
  assert.equal(keymap.mouse('context.menu', press(2, { ctrlKey: true }), 'click'), false);
  assert.equal(keymap.mouse('drag.move', press(0), 'drag'), true);
  assert.equal(keymap.mouse('camera.look', press(2), 'drag'), true);
  assert.equal(keymap.mouse('camera.look', press(2), 'click'), false);
});

test('a rebinding is read live, and a conflict is told once', () => {
  const told = [];
  const s = settings({});
  keymap.onConflict = (a, b) => told.push([a.id, b.id]);
  keymap.useSettings(s);
  assert.deepEqual(keymap.conflicts(), [], 'the defaults do not conflict');
  s.set('keys.path_new_node', 'o');   // the paths key's
  assert.equal(keymap.matches('path.new_node', key('o')), true);
  assert.deepEqual(told, [['path.new_node', 'view.paths']]);
  s.set('keys.camera_speed', '1-9');   // anything else: told only once
  assert.equal(told.length, 1);
  s.set('keys.path_new_node', '');     // empty: back to the default
  assert.equal(keymap.binding('path.new_node'), 'n');
});

test('step keys: Shift and Ctrl are free, characters by their physical key, Alt as bound', () => {
  keymap.useSettings(settings({}));
  // "," on any layout and with Shift held (US "<", Swedish ";")
  assert.equal(keymap.matches('turn.left', key(',', { code: 'Comma' })), true);
  assert.equal(keymap.matches('turn.left', key(';', { code: 'Comma', shiftKey: true })), true);
  assert.equal(keymap.matches('turn.left', key(',', { code: 'Comma', ctrlKey: true })), true);
  assert.equal(keymap.matches('turn.left', key(',', { code: 'Comma', altKey: true })), false);
  assert.equal(keymap.matches('turn.right', key(':', { code: 'Period', shiftKey: true })), true);
  assert.equal(keymap.matches('nudge.left', key('ArrowLeft', { altKey: true })), true);
  assert.equal(keymap.matches('nudge.left', key('ArrowLeft', { altKey: true, shiftKey: true })), true);
  assert.equal(keymap.matches('nudge.left', key('ArrowLeft')), false);
  assert.equal(keymap.matches('nudge.up', key('PageUp', { altKey: true, ctrlKey: true })), true);
  assert.equal(keymap.matches('turn.face', key('r')), true);
  assert.equal(keymap.matches('view.top_cut_reset', key('Home')), true);
});

test('trigger runs an action as its key does', () => {
  let ran = 0;
  const off = keymap.on('view.stats', () => { ran += 1; return true; });
  assert.equal(keymap.trigger('view.stats'), true);
  assert.equal(ran, 1);
  off();
  assert.equal(keymap.trigger('view.stats'), false);
});

test('typing: inputs, text areas, dropdowns and editable text', () => {
  assert.equal(keymap.typing({ target: { tagName: 'INPUT' } }), true);
  assert.equal(keymap.typing({ target: { tagName: 'DIV', isContentEditable: true } }), true);
  assert.equal(keymap.typing({ target: { tagName: 'CANVAS' } }), false);
});
