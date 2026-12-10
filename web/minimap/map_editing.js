// Editing on the full-screen map (M), the same edits as in 3D through the same owners (one way in): path nodes
// (paths/path_editor.js), the carried stack (edits/carry.js) and spawn moves (the change set's position columns,
// edits/placement.js MOVED).
//
//   registerMapEditing(layers, { view, changes, carry, editor, selection, menu, actions, settings, report })
//
// On the full-screen map only (the small minimap keeps its click-to-go), the same gestures as in 3D
// (edits/gestures.js):
//   click       on a node or a dot: selects it (edits/selection.js; a spawn's panel opens); elsewhere as before
//   drag        only the selected node or dot, once the pointer moved more than edit.drag_threshold_px: it moves
//               where it is let go (one undo step); a press on anything else never moves it
//   right-click the context menu (edits/context_actions.js), with "Teleport here" first
//   Ctrl+click  picks the node, NPC or game object under the pointer up (onto the carried stack)
//   Ctrl+right-click   puts the top of the stack down at the pointer
//   N           a new node follows the pointer after the selected node (or starts the focused NPC's path); a click
//               drops it, Shift+click drops it and goes on, Esc cancels (as in 3D)
// The height of a place on the map: the floor (the terrain, or a WMO floor) nearest a reference height: for a node
// the previous node's height in its path (its own for the first), for a spawn its own; so a node in a cave or a
// building does not jump to the surface. Where nothing is loaded there (the terrain and buildings stream around
// the camera) the reference height stays. The editing overlay (a live layer, not in the Show menu) rings the
// selected node and draws the node being drawn and a dragged item.

import { error } from '../commands/commands.js';
import { MOVED } from '../edits/placement.js';
import { keymap } from '../input/keymap.js';
import { floorNear } from '../renderer/floor_near.js';

const RING = '#ffffff';

export function registerMapEditing(layers, { view, changes, carry, editor, selection, menu, actions, settings, report }) {
  const state = { drag: null, pointer: null, press: null };
  const full = () => layers.view !== null && layers.view.full;
  const dragPx = () => settings.value('edit.drag_threshold_px') ?? 6;   // 6: before migration 042
  const clickPx = () => settings.value('inspector.click_tolerance_px');
  // a map hit as a selection target
  const targetOf = (hit) => (hit.node ? { kind: 'n', node: hit.node }
    : { kind: hit.kind, id: hit.id, key: `${hit.kind}${hit.id}` });

  // What lies under the pointer that can be edited: a node ({node}) or a spawn ({kind, id, point}).
  const editable = (event) => {
    for (const { value } of layers.hitsAt(event)) {
      if (value && value.edit && value.edit.owner !== undefined) return { node: value.edit };
      if (value && (value.kind === 'creature' || value.kind === 'gameobject') && value.id !== undefined) {
        return { kind: value.kind === 'creature' ? 'c' : 'g', id: value.id, point: value };
      }
    }
    return null;
  };

  const placeAt = (event, reference) => {
    const { x, y } = layers.worldAt(event);
    return [x, y, floorNear(view, x, y, reference)];
  };

  // The node before `node` in its path (its height is the reference), else the node itself.
  const previousHeight = (node) => {
    const path = editor.paths.pathOf(node.spawn);
    const points = path === null ? [] : path.points;
    const index = points.findIndex((item) => item[0] === node.point);
    const before = index > 0 ? points[index - 1] : points[index];
    return before === undefined ? node.world[2] : before[3];
  };

  const spawnHeight = (kind, id, fallback) => {
    const { owner, columns } = MOVED[kind];
    const draft = changes.valueOf(owner, id, columns[2]);
    return draft === undefined ? fallback : draft.value;
  };

  // Every click and drag through the keymap (input/keymap.js): path.drop / path.drop_more while drawing,
  // stack.pickup, stack.place, map.drag and map.select on an item.
  const dropping = (event) => editor.drawing !== null
    && (keymap.mouse('path.drop', event, 'click') || keymap.mouse('path.drop_more', event, 'click'));
  const onDown = (event) => {
    if (!full() || layers.ownControl(event.target)) return;
    const placing = keymap.mouse('stack.place', event, 'click') && event.button !== 2;   // right: the context menu's
    if (dropping(event) || keymap.mouse('stack.pickup', event, 'click') || placing) {   // a click: not the map's drag
      state.press = { x: event.clientX, y: event.clientY };
      event.stopPropagation();
      return;
    }
    if (!keymap.mouse('map.drag', event, 'drag') && !keymap.mouse('map.select', event, 'click')) return;
    const hit = editable(event);
    if (hit === null) return;
    const canDrag = keymap.mouse('map.drag', event, 'drag') && selection.isSelected(targetOf(hit));
    state.drag = { hit, x: event.clientX, y: event.clientY, moved: false, canDrag };
    event.stopPropagation();   // not the map's own drag
  };

  const onMove = (event) => {
    if (!full()) return;
    state.pointer = { x: event.clientX, y: event.clientY, event };
    if (state.drag !== null && state.drag.canDrag
      && Math.hypot(event.clientX - state.drag.x, event.clientY - state.drag.y) > dragPx()) {
      state.drag.moved = true;
    }
    if (editor.drawing !== null) {
      const reference = editor.selected !== null ? editor.selected.world[2] : view.camera.world.z;
      editor.mapGhost = placeAt(event, reference);
    }
  };

  const onUp = (event) => {
    if (!full()) return;
    const drag = state.drag;
    state.drag = null;
    const press = state.press;
    state.press = null;
    if (drag !== null) {
      event.stopPropagation();
      if (drag.moved) {
        report(moveTo(drag.hit, event));
      } else if (keymap.mouse('map.select', event, 'click')
        && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= clickPx()) {
        selection.select(targetOf(drag.hit));
      }
      return;
    }
    if (press === null || Math.hypot(event.clientX - press.x, event.clientY - press.y) > clickPx()) return;
    event.stopPropagation();
    if (dropping(event)) {
      const reference = editor.selected !== null ? editor.selected.world[2] : view.camera.world.z;
      report(editor.drop(placeAt(event, reference), keymap.mouse('path.drop_more', event, 'click')));
      editor.mapGhost = null;
      return;
    }
    if (keymap.mouse('stack.pickup', event, 'click')) {
      const hit = editable(event);
      if (hit === null) report([error('Nothing to pick up under the pointer.')]);
      else report(hit.node ? carry.takeNode(hit.node) : carry.takeSpawn(hit.kind, hit.id));
    } else if (keymap.mouse('stack.place', event, 'click')) {
      placeTop(event);
    }
  };

  const moveTo = (hit, event) => {
    if (hit.node) return editor.moveNode(hit.node, placeAt(event, previousHeight(hit.node)));
    if (changes.locked !== null) return [error(`${changes.locked}.`)];
    const { owner, columns } = MOVED[hit.kind];
    const point = placeAt(event, spawnHeight(hit.kind, hit.id, hit.point.z));
    const base = [hit.point.x, hit.point.y, hit.point.z];
    changes.edit(columns.map((field, i) => {
      const before = changes.valueOf(owner, hit.id, field);
      return { owner, key: hit.id, field, from: before === undefined ? base[i] : before.value, to: Number(point[i].toFixed(4)) };
    }), `move ${hit.kind === 'c' ? 'NPC' : 'game object'} ${hit.id}`);
    return [];
  };

  const onContext = (event) => {
    if (!full() || layers.ownControl(event.target)) return;
    if (keymap.mouse('stack.place', event, 'click')) {
      event.preventDefault();
      event.stopPropagation();
      placeTop(event);
      return;
    }
    if (!keymap.mouse('context.menu', event, 'click')) return;
    event.preventDefault();
    event.stopPropagation();
    const hit = editable(event);
    const target = hit === null ? null : targetOf(hit);
    if (target !== null) selection.select(target);
    const local = layers.local(event);
    // exactly the clicked spot, on the floor there (on a spawn too: its Focus goes to the spawn itself)
    const teleport = [{ label: 'Teleport here', run: () => layers.go(local, null, { exact: true }) }, 'separator'];
    menu.show(event.clientX, event.clientY, actions.menuFor(target, placeAt(event, view.camera.world.z), teleport));
  };

  const placeTop = (event) => {
    const top = carry.stack().at(-1);
    let reference = view.camera.world.z;
    if (top !== undefined && top.kind === 'n') {
      const node = { spawn: top.id, point: top.point, world: [0, 0, view.camera.world.z] };
      const all = editor.paths.allNodes(top.owner, top.key);
      const index = all.findIndex((item) => item[0] === top.point);
      if (index >= 0) node.world = all[index].slice(1, 4);
      reference = index > 0 ? all[index - 1][3] : node.world[2];
    } else if (top !== undefined) {
      const store = top.kind === 'g' ? view.spawnStore.gameobjects : view.spawnStore.creatures;
      const spawn = store.get(top.id);
      reference = spawnHeight(top.kind, top.id, spawn === undefined ? reference : spawn.position[2]);
    }
    report(carry.putDownAtPoint(placeAt(event, reference)));
  };

  keymap.on('path.new_node', () => {
    if (!full()) return false;   // the 3D view's (paths/path_editor.js)
    report(editor.startNew());
    if (state.pointer !== null && editor.drawing !== null) onMove(state.pointer.event);
    return true;
  });

  layers.register({ id: 'edit.overlay', group: 'Work', label: 'Editing', menu: false, live: true, order: 100,
    attach: (mapView) => {
      const container = mapView.container;
      container.addEventListener('pointerdown', onDown, true);
      // Leaflet pans the map from mousedown (which follows pointerdown): not while an edit has the press
      container.addEventListener('mousedown', (event) => {
        if (state.drag !== null || state.press !== null) event.stopPropagation();
      }, true);
      container.addEventListener('pointermove', onMove, true);
      container.addEventListener('pointerup', onUp, true);
      container.addEventListener('contextmenu', onContext, true);
    },
    draw: (frame) => drawOverlay(frame, editor, state, layers) });
}

function drawOverlay(frame, editor, state, layers) {
  if (!frame.full) return;
  const context = frame.context;
  const selected = editor.selected;
  if (selected !== null) {
    const [sx, sy] = frame.toScreen(selected.world[0], selected.world[1]);
    context.strokeStyle = RING;
    context.lineWidth = 2;
    context.beginPath();
    context.arc(sx, sy, 8, 0, Math.PI * 2);
    context.stroke();
  }
  if (editor.drawing !== null && editor.mapGhost) {
    const { before, after } = editor.neighbours();
    const at = frame.toScreen(editor.mapGhost[0], editor.mapGhost[1]);
    context.strokeStyle = RING;
    context.lineWidth = 1.5;
    context.setLineDash([4, 3]);
    context.beginPath();
    if (before !== null) { context.moveTo(...frame.toScreen(before[0], before[1])); context.lineTo(...at); }
    if (after !== null) { context.moveTo(...at); context.lineTo(...frame.toScreen(after[0], after[1])); }
    context.stroke();
    context.setLineDash([]);
    context.fillStyle = RING;
    context.beginPath();
    context.arc(at[0], at[1], 4, 0, Math.PI * 2);
    context.fill();
  }
  if (state.drag !== null && state.drag.moved && state.pointer !== null) {
    const { x, y } = layers.worldAt(state.pointer.event);
    const [sx, sy] = frame.toScreen(x, y);
    context.strokeStyle = RING;
    context.lineWidth = 2;
    context.setLineDash([3, 3]);
    context.beginPath();
    context.arc(sx, sy, 7, 0, Math.PI * 2);
    context.stroke();
    context.setLineDash([]);
  }
}

export { floorNear };
