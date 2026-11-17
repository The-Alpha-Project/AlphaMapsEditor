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
//   editor.drop([x, y, z], keepGoing) -> lines   the new node in, after `after` (one undo step); it becomes the
//                                   selected node; keepGoing (Shift+click): the next new node follows at once
//   editor.cancel()                 Esc: no new node
//   editor.moveNode(node, [x, y, z]) -> lines   a node moved (dragged on the map): only its x, y, z change
//
// In 3D: with the path view on (O), a left click on a node selects it (a ring), elsewhere it clears the selection;
// N (path.new_node) starts drawing; while drawing the node follows the surface under the pointer (as the placement
// mode's preview), a left click drops it, Shift+click drops it and goes on, Esc cancels (every key and click through
// the keymap, input/keymap.js). A new node has wait 0,
// orientation 0 (alpha-core: do not turn), wander distance 0 and no script. An entry's shared path (creature_
// movement_template) says how many spawns walk it, and Save asks first (edits/edit_sync.js).

import { error, info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';
import { PATH_OWNERS, POINTS, newPoint, sharedUsers } from './path_draft.js';

const CLICK_TOLERANCE = 4;   // pixels a left click may move
const WAYPOINTS = 2;

export class PathEditor {
  constructor({ changes, view, paths, placement, inspector, panels, entryCounts = new Map(), report = () => {} }) {
    Object.assign(this, { changes, view, paths, placement, inspector, entryCounts, report });
    this.selected = null;
    this.drawing = null;
    this.press = null;
    this.seenVersion = -1;
    const canvas = view.canvas;
    canvas.addEventListener('pointermove', (event) => {
      if (this.drawing === null || this.mapOpen()) return;
      this.moveGhost(this.placement.pointUnder(event.clientX, event.clientY));
    });
    // Clicks and N through the keymap (input/keymap.js): path.drop / path.drop_more while drawing, path.select
    // otherwise (the path view on), path.new_node.
    const ours = (event) => (this.drawing !== null
      ? keymap.mouse('path.drop', event, 'click') || keymap.mouse('path.drop_more', event, 'click')
      : keymap.mouse('path.select', event, 'click'));
    canvas.addEventListener('pointerdown', (event) => {
      this.press = ours(event) ? { x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener('pointerup', (event) => {
      if (this.press === null || this.placement.active || !ours(event)) return;
      const moved = Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y);
      this.press = null;
      if (moved > CLICK_TOLERANCE) return;
      if (this.drawing !== null) {
        const point = this.placement.pointUnder(event.clientX, event.clientY);
        const more = keymap.mouse('path.drop_more', event, 'click');
        this.report(point === null ? [error('No ground under the pointer for the new node.')] : this.drop(point, more));
        return;
      }
      if (!this.view.paths.shown) return;
      this.select(this.view.paths.nodeAt(event.clientX, event.clientY, this.view.camera.camera, canvas));
    });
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
    const tick = () => { this.follow(); requestAnimationFrame(tick); };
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
    lines.push(info('New node: it follows the pointer; click drops it, Shift+click drops it and adds the next, Esc '
      + 'cancels.'));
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

  drop([x, y, z], keepGoing) {
    const drawing = this.drawing;
    if (drawing === null) return [];
    if (!this.view.map.ids.includes(drawing.map)) {
      this.cancel();
      return [error('The path is on another map: a node goes only on its own path\'s map.')];
    }
    const nodes = this.paths.allNodes(drawing.owner, drawing.key);
    const index = nodes.findIndex((node) => node[0] === drawing.after);
    if (index < 0) { this.cancel(); return [error('The node to add after is gone.')]; }
    const round = (value) => Number(value.toFixed(4));
    const point = newPoint(nodes);
    const next = [...nodes.slice(0, index + 1), [point, round(x), round(y), round(z), 0, 0, 0, 0], ...nodes.slice(index + 1)];
    if (!this.changes.edit([{ owner: drawing.owner, key: drawing.key, field: POINTS, from: nodes, to: next }],
      `add a node to the path of NPC ${drawing.spawn}`)) {
      this.cancel();
      return [error(this.changes.locked !== null ? `${this.changes.locked}.` : 'The node could not be added.')];
    }
    this.follow();
    this.select(this.findNode(drawing.owner, drawing.key, drawing.spawn, point));
    if (keepGoing) {
      drawing.after = point;
      this.moveGhost(null);
    } else {
      this.cancel();
    }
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
    const round = (value) => Number(value.toFixed(4));
    const next = nodes.map((item) => (item[0] === node.point ? [item[0], round(x), round(y), round(z), ...item.slice(4)]
      : item));
    this.changes.edit([{ owner: node.owner, key: node.key, field: POINTS, from: nodes, to: next }],
      `move node ${node.index + 1} of NPC ${node.spawn}'s path`);
    return this.withShared(node.owner, node.key, []);
  }
}

