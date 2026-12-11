// Editing NPC waypoint paths node by node (step 4, path nodes): selecting a node and drawing new ones, in the 3D
// view and on the full-screen map (minimap/map_editing.js gives world points the same way). Picking a node up
// and putting it down are the carried stack's (edits/carry.js); every edit goes through the change set as the
// path's whole node list (paths/path_draft.js), so undo, redo, Save and the play lock work as for any edit.
//
//   const editor = new PathEditor({ changes, view, paths, placement, inspector, panels, entryCounts, report })
//       report(lines): command output lines (main.js: the command box)
//   editor.selected                 the selected node ({spawn, owner, key, point, index, world}) or null
//   editor.select(node | null)
//   editor.startNew() -> lines      N: a new node follows the pointer, to go in after the selected node; with no
//                                   node selected, after the focused NPC panel's path's last node, or (an NPC
//                                   without a path) a path is started at the NPC: its first node on the spawn
//                                   point and its movement type waypoints (2), one undo step
//   editor.drawing                  {owner, key, spawn, after (point), map} while a new node follows the pointer
//   editor.moveGhost([x, y, z] | null)   the new node's place (thin lines from the node before and to the one after)
//   editor.drop([x, y, z]) -> lines  the new node in, after `after` (one undo step); it becomes the selected node
//                                   and the next new node follows at once: every click drops one
//   editor.cancel()                 Enter (path.end) or Esc: drawing ends
//   editor.moveNode(node, [x, y, z]) -> lines   a node moved (dragged on the map): only its x, y, z change
//   editor.updateNode(node, {wait, orientation, script, position}, label) -> lines   one node's columns, one undo step
//   editor.setStop(node, ms) / setFacing(node, radians) / setEmote(node, emote | 0) -> lines
//   editor.deleteNode(node) -> lines   gone at once, "Point deleted - Ctrl+Z undoes" (no question: undo is the way
//                                   back); the path's last point takes the path (removePath)
//   editor.duplicateNode(node) -> lines   a copy (stop, facing, script) half way to the next point, on the floor there
//   editor.removePath(spawnId) -> lines   the NPC stands still and its own path goes, one undo step; a path its NPC
//                                   type shares stays (other spawns walk it): only the NPC stops walking it
//   editor.groundPath(spawnId) -> lines   every point onto the floor nearest its height, one undo step
//   editor.reversePath(spawnId) -> lines  the walking order turned round (the first point stays first), one undo step
//   editor.onSelect(listener)       listener(node | null) when the selected node changes (the Path tab, edits/selection.js)
//
// In 3D: a left click on a node selects it (a ring; edits/selection.js, as a spawn); nodes are drawn with the path
// view on (O), and the path of the NPC being edited (its panel focused, or one of its nodes selected) also with it
// off (path_view.js setOnly). N (path.new_node) starts drawing; while drawing the node follows the surface under
// the pointer (as the placement mode's preview), every left click drops one and drawing goes on; Enter or Esc ends
// it (every key and click through the keymap, input/keymap.js). Delete and Ctrl+D act on a selected node as on a
// spawn. A new node has wait 0, orientation 0 (alpha-core: do not turn), wander distance 0 and no script. An
// entry's shared path (creature_movement_template) says how many spawns walk it, and Save asks first
// (edits/edit_sync.js).

import { error, info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';
import { PATH_OWNERS, POINTS, newPoint, sharedUsers } from './path_draft.js';

const CLICK_TOLERANCE = 4;   // pixels a left click may move
const WAYPOINTS = 2;
const STANDS_STILL = 0;
const round = (value) => Number(value.toFixed(4));

export class PathEditor {
  constructor({ changes, view, paths, placement, inspector, panels, entryCounts = new Map(), report = () => {} }) {
    Object.assign(this, { changes, view, paths, placement, inspector, entryCounts, report });
    this.selected = null;
    this.drawing = null;
    this.listeners = [];
    this.floorNear = null;   // (x, y, z) -> the floor's height near there, or null (main.js: renderer floorNear)
    this.press = null;
    this.seenVersion = -1;
    const canvas = view.canvas;
    canvas.addEventListener('pointermove', (event) => {
      if (this.drawing === null || this.mapOpen()) return;
      this.moveGhost(this.placement.pointUnder(event.clientX, event.clientY));
    });
    // Clicks and N through the keymap (input/keymap.js): path.drop / path.drop_more while drawing, path.new_node.
    // Selecting a node is the selection's (edits/selection.js: a left-click, the same as for spawns).
    const ours = (event) => this.drawing !== null
      && (keymap.mouse('path.drop', event, 'click') || keymap.mouse('path.drop_more', event, 'click'));
    canvas.addEventListener('pointerdown', (event) => {
      this.press = ours(event) ? { x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener('pointerup', (event) => {
      if (this.press === null || this.placement.active || !ours(event)) return;
      const moved = Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y);
      this.press = null;
      if (moved > CLICK_TOLERANCE) return;
      const point = this.placement.pointUnder(event.clientX, event.clientY);
      this.report(point === null ? [error('No ground under the pointer for the new node.')] : this.drop(point));
    });
    keymap.on('path.end', () => {
      if (this.drawing === null) return false;
      this.cancel();
      return true;
    });
    // Delete and Ctrl+D: the spawn inspector's when a spawn is selected; a node's here (one gesture for both). A
    // selected node's NPC panel is focused, but inspector.selected is null then: the keys are the node's.
    const onNode = (run) => () => {
      if (this.selected === null || this.drawing !== null) return false;
      if (document.querySelector('.dialog-backdrop') !== null) return false;
      this.report(run(this.selected));
      return true;
    };
    keymap.on('spawn.delete', onNode((node) => this.deleteNode(node)));
    keymap.on('spawn.copy', onNode((node) => this.duplicateNode(node)));
    keymap.on('path.new_node', () => {
      if (this.mapOpen()) return false;   // the full-screen map's own (minimap/map_editing.js)
      this.report(this.startNew());
      return true;
    });
    panels.onEscape(() => {
      if (this.drawing !== null) { this.cancel(); return true; }
      if (this.selected !== null && !this.mapOpen()) { this.select(null); return true; }
      return false;
    });
    const tick = () => {
      this.follow();
      const focused = this.inspector.selected;
      const only = this.selected !== null ? this.selected.spawn
        : focused !== null && focused.kind === 'c' ? focused.id : null;
      if (this.view.paths !== undefined) this.view.paths.setOnly(only);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  mapOpen() {
    return this.view.minimap !== undefined && this.view.minimap.full;
  }

  // The selected node found again after the draft changed (it may have moved, or gone).
  follow() {
    if (this.paths.version === this.seenVersion) return;
    this.seenVersion = this.paths.version;
    if (this.selected === null) return;
    const node = this.findNode(this.selected.owner, this.selected.key, this.selected.spawn, this.selected.point);
    this.selected = node;
    this.view.paths.setSelected(node);
    if (node === null && this.drawing !== null) this.cancel();
    for (const listener of this.listeners) listener(node);
  }

  onSelect(listener) {
    this.listeners.push(listener);
  }

  findNode(owner, key, spawn, point) {
    const path = this.paths.pathOf(spawn);
    if (path === null || path.owner !== owner || path.key !== key) return null;
    const index = path.points.findIndex((node) => node[0] === point);
    if (index < 0) return null;
    const [, x, y, z] = path.points[index];
    return { spawn, owner, key, point, index, world: [x, y, z], path };
  }

  select(node) {
    this.selected = node;
    this.view.paths.setSelected(node);
    for (const listener of this.listeners) listener(node);
  }

  startNew() {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    if (this.drawing !== null) return [];
    let node = this.selected;
    const lines = [];
    if (node === null) {
      const focused = this.inspector.selected;
      if (focused === null || focused.kind !== 'c') {
        return [error('Select a path node first (the path view, O: click a node), or focus an NPC\'s panel.')];
      }
      const path = this.paths.pathOf(focused.id);
      if (path === null) {
        const started = this.startPath(focused.id);
        if (Array.isArray(started)) return started;
        node = started;
        lines.push(info(`Started a path for NPC ${focused.id} at its spawn point (movement type: waypoints).`));
      } else {
        if (path.owner === null) return [error('This NPC walks a special path (creature_movement_special): read only.')];
        const [point, x, y, z] = path.points.at(-1);
        node = { spawn: focused.id, owner: path.owner, key: path.key, point, index: path.points.length - 1,
          world: [x, y, z], path };
      }
      this.select(node);
    }
    if (node.owner === null) return [error('A special path (creature_movement_special) is read only.')];
    const map = this.view.map.id;
    this.drawing = { owner: node.owner, key: node.key, spawn: node.spawn, after: node.point, map };
    lines.push(info('New points: each click drops one after the other; Enter or Esc ends.'));
    return this.withShared(node.owner, node.key, lines);
  }

  // A path started for an NPC without one, its first node on the spawn point: the node, or error lines.
  startPath(spawnId) {
    const stored = this.view.spawnStore.creatures.get(spawnId);
    if (stored === undefined) return [error(`NPC ${spawnId} is not loaded.`)];
    const shown = this.view.spawns.creatureDraft(spawnId, stored) || stored;
    const [x, y, z] = shown.position;
    const point = newPoint([]);
    const first = [point, x, y, z, 0, 0, 0, 0];
    const type = this.changes.valueOf('creature', spawnId, 'movement_type');
    const before = type === undefined ? stored.movement_type : type.value;
    const edits = [{ owner: PATH_OWNERS.guid, key: spawnId, field: POINTS, from: [], to: [first] }];
    if (before !== WAYPOINTS) edits.push({ owner: 'creature', key: spawnId, field: 'movement_type', from: before, to: WAYPOINTS });
    if (!this.changes.edit(edits, `start the path of NPC ${spawnId}`)) return [error('The path could not be started.')];
    return { spawn: spawnId, owner: PATH_OWNERS.guid, key: spawnId, point, index: 0, world: [x, y, z] };
  }

  withShared(owner, key, lines) {
    if (owner !== PATH_OWNERS.entry) return lines;
    const known = this.entryCounts.get(`${owner}|${key}`);
    sharedUsers(owner, key, this.entryCounts).catch(() => {});
    lines.push(info(`This is entry ${key}'s shared path: it affects ${known === undefined ? 'every spawn that walks it'
      : `${known} spawn${known === 1 ? '' : 's'}`}; Save asks first.`));
    return lines;
  }

  // The shown nodes before and after the new one's place.
  neighbours() {
    const path = this.paths.pathOf(this.drawing.spawn);
    if (path === null) return { before: null, after: null };
    const index = path.points.findIndex((node) => node[0] === this.drawing.after);
    const at = (i) => (i >= 0 && i < path.points.length ? path.points[i].slice(1, 4) : null);
    return { before: at(index), after: index < 0 ? null : at(index + 1) };
  }

  moveGhost(point) {
    if (this.drawing === null || point === null) { this.view.paths.setGhost(null); return; }
    const { before, after } = this.neighbours();
    const segments = [];
    if (before !== null) segments.push([before, point]);
    if (after !== null) segments.push([point, after]);
    this.view.paths.setGhost(segments);
  }

  drop([x, y, z]) {
    const drawing = this.drawing;
    if (drawing === null) return [];
    if (!this.view.map.ids.includes(drawing.map)) {
      this.cancel();
      return [error('The path is on another map: a node goes only on its own path\'s map.')];
    }
    const nodes = this.paths.allNodes(drawing.owner, drawing.key);
    const index = nodes.findIndex((node) => node[0] === drawing.after);
    if (index < 0) { this.cancel(); return [error('The node to add after is gone.')]; }
    const point = newPoint(nodes);
    const next = [...nodes.slice(0, index + 1), [point, round(x), round(y), round(z), 0, 0, 0, 0], ...nodes.slice(index + 1)];
    if (!this.changes.edit([{ owner: drawing.owner, key: drawing.key, field: POINTS, from: nodes, to: next }],
      `add a node to the path of NPC ${drawing.spawn}`)) {
      this.cancel();
      return [error(this.changes.locked !== null ? `${this.changes.locked}.` : 'The node could not be added.')];
    }
    this.follow();
    this.select(this.findNode(drawing.owner, drawing.key, drawing.spawn, point));
    drawing.after = point;
    this.moveGhost(null);
    return [];
  }

  cancel() {
    this.drawing = null;
    this.view.paths.setGhost(null);
  }

  moveNode(node, [x, y, z]) {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    if (node.owner === null) return [error('A special path (creature_movement_special) is read only.')];
    const nodes = this.paths.allNodes(node.owner, node.key);
    const next = nodes.map((item) => (item[0] === node.point ? [item[0], round(x), round(y), round(z), ...item.slice(4)]
      : item));
    this.changes.edit([{ owner: node.owner, key: node.key, field: POINTS, from: nodes, to: next }],
      `move node ${node.index + 1} of NPC ${node.spawn}'s path`);
    return this.withShared(node.owner, node.key, []);
  }

  // --- One node's columns, and the node itself ------------------------------------------------------------

  editable(node) {
    if (this.changes.locked !== null) return `${this.changes.locked}.`;
    if (node.owner === null) return 'A special path (creature_movement_special) is read only.';
    return null;
  }

  // patch: {position: [x, y, z], orientation, wait (ms), script (a script id, {emote} or 0)}
  updateNode(node, patch, label) {
    const refused = this.editable(node);
    if (refused !== null) return [error(refused)];
    const nodes = this.paths.allNodes(node.owner, node.key);
    const next = nodes.map((item) => {
      if (item[0] !== node.point) return item;
      const copy = [...item];
      if (patch.position !== undefined) [copy[1], copy[2], copy[3]] = patch.position.map(round);
      if (patch.orientation !== undefined) copy[4] = round(patch.orientation);
      if (patch.wait !== undefined) copy[5] = Math.max(0, Math.round(patch.wait));
      if (patch.script !== undefined) copy[7] = patch.script;
      return copy;
    });
    if (!this.changes.edit([{ owner: node.owner, key: node.key, field: POINTS, from: nodes, to: next }],
      `${label} (point ${node.index + 1} of NPC ${node.spawn}'s path)`)) return [error('The point could not be changed.')];
    return this.withShared(node.owner, node.key, []);
  }

  setStop(node, ms) {
    return this.updateNode(node, { wait: ms }, ms > 0 ? 'stop' : 'no stop');
  }

  setFacing(node, radians) {
    return this.updateNode(node, { orientation: radians }, 'facing while stopped');
  }

  // emote: an Emotes.dbc id (the editor's emote script, written on save: app/spawns/creatures/paths.py), 0: none
  setEmote(node, emote) {
    return this.updateNode(node, { script: emote ? { emote } : 0 }, emote ? 'emote at the point' : 'no emote');
  }

  deleteNode(node) {
    const refused = this.editable(node);
    if (refused !== null) return [error(refused)];
    const nodes = this.paths.allNodes(node.owner, node.key);
    if (nodes.length <= 1) return this.removePath(node.spawn);
    const next = nodes.filter((item) => item[0] !== node.point);
    if (!this.changes.edit([{ owner: node.owner, key: node.key, field: POINTS, from: nodes, to: next }],
      `delete point ${node.index + 1} of NPC ${node.spawn}'s path`)) return [error('The point could not be deleted.')];
    this.select(null);
    return this.withShared(node.owner, node.key, [info('Point deleted - Ctrl+Z undoes.')]);
  }

  duplicateNode(node) {
    const refused = this.editable(node);
    if (refused !== null) return [error(refused)];
    const nodes = this.paths.allNodes(node.owner, node.key);
    const index = nodes.findIndex((item) => item[0] === node.point);
    if (index < 0) return [error('The point is gone.')];
    const here = nodes[index];
    const after = nodes.length > 1 ? nodes[(index + 1) % nodes.length] : null;
    let [x, y, z] = here.slice(1, 4);
    if (after !== null) [x, y, z] = [0, 1, 2].map((i) => (here[1 + i] + after[1 + i]) / 2);
    else x += 2;
    const floor = this.floorNear === null ? null : this.floorNear(x, y, z);
    if (floor !== null && floor !== undefined) z = floor;
    const point = newPoint(nodes);
    const copy = [point, round(x), round(y), round(z), ...here.slice(4)];
    const next = [...nodes.slice(0, index + 1), copy, ...nodes.slice(index + 1)];
    if (!this.changes.edit([{ owner: node.owner, key: node.key, field: POINTS, from: nodes, to: next }],
      `duplicate point ${node.index + 1} of NPC ${node.spawn}'s path`)) return [error('The point could not be copied.')];
    this.follow();
    this.select(this.findNode(node.owner, node.key, node.spawn, point));
    return this.withShared(node.owner, node.key, []);
  }

  // The NPC's path to edit as a whole (its own or its type's), or error lines.
  wholePath(spawnId) {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const path = this.paths.pathOf(spawnId);
    if (path === null || path.points.length === 0) return [error(`NPC ${spawnId} has no path.`)];
    if (path.owner === null) return [error('A special path (creature_movement_special) is read only.')];
    return path;
  }

  // Every point onto the floor nearest its own height (the terrain and the buildings straight below it, from
  // what is loaded: renderer/floor_near.js), one undo step. Points with no floor loaded stay.
  groundPath(spawnId) {
    const path = this.wholePath(spawnId);
    if (Array.isArray(path)) return path;
    const nodes = this.paths.allNodes(path.owner, path.key);
    let moved = 0;
    let most = 0;
    const next = nodes.map((item) => {
      const floor = this.floorNear === null ? null : this.floorNear(item[1], item[2], item[3]);
      if (floor === null || floor === undefined || Math.abs(floor - item[3]) < 0.05) return item;
      moved += 1;
      most = Math.max(most, Math.abs(floor - item[3]));
      return [item[0], item[1], item[2], round(floor), ...item.slice(4)];
    });
    if (moved === 0) return [info('Every point is on the ground already.')];
    if (!this.changes.edit([{ owner: path.owner, key: path.key, field: POINTS, from: nodes, to: next }],
      `put the points of NPC ${spawnId}'s path on the ground`)) return [error('The points could not be moved.')];
    return this.withShared(path.owner, path.key, [info(`${moved} point${moved === 1 ? '' : 's'} put on the ground `
      + `(the most by ${most.toFixed(1)} yd) - Ctrl+Z undoes.`)]);
  }

  // The walking order turned round: the first point stays first, the rest come in reverse (each point keeps its
  // stop, facing and script), one undo step.
  reversePath(spawnId) {
    const path = this.wholePath(spawnId);
    if (Array.isArray(path)) return path;
    const nodes = this.paths.allNodes(path.owner, path.key);
    if (nodes.length < 3) return [info('A path of two points walks the same both ways.')];
    const next = [nodes[0], ...nodes.slice(1).reverse()];
    if (!this.changes.edit([{ owner: path.owner, key: path.key, field: POINTS, from: nodes, to: next }],
      `reverse NPC ${spawnId}'s path`)) return [error('The path could not be reversed.')];
    return this.withShared(path.owner, path.key, [info(`NPC ${spawnId} walks its path the other way round - Ctrl+Z undoes.`)]);
  }

  removePath(spawnId) {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const stored = this.view.spawnStore.creatures.get(spawnId);
    const type = this.changes.valueOf('creature', spawnId, 'movement_type');
    const before = type === undefined ? stored?.movement_type ?? WAYPOINTS : type.value;
    const path = this.paths.pathOf(spawnId);
    const edits = [];
    const lines = [];
    if (path !== null && path.owner === PATH_OWNERS.guid) {
      const nodes = this.paths.allNodes(path.owner, path.key);
      if (nodes.length > 0) edits.push({ owner: path.owner, key: path.key, field: POINTS, from: nodes, to: [] });
    } else if (path !== null) {
      lines.push(info(path.owner === null ? 'Its special path stays (read only); it no longer walks it.'
        : `The path stays: it belongs to its NPC type (entry ${path.key}) and other spawns may walk it; this NPC no `
          + 'longer walks it.'));
    }
    if (before !== STANDS_STILL) {
      edits.push({ owner: 'creature', key: spawnId, field: 'movement_type', from: before, to: STANDS_STILL });
    }
    if (edits.length === 0) return [info(`NPC ${spawnId} has no path and stands still already.`)];
    if (!this.changes.edit(edits, `remove the path of NPC ${spawnId}`)) return [error('The path could not be removed.')];
    if (this.selected !== null && this.selected.spawn === spawnId) this.select(null);
    return [info(`NPC ${spawnId} stands still; its path is removed - Ctrl+Z undoes.`), ...lines];
  }
}
