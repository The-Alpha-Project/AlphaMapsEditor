// Carrying spawns and path nodes (.pickup and .place, Ctrl+left- and Ctrl+right-click): a stack, last in, first
// out. A spawn (a game object or an NPC) or a node of an NPC's waypoint path is taken off the world and put down
// again elsewhere, keeping every other value it has: it is the same spawn (the same id) or the same node (its
// place in its path's order, its wait, orientation and the rest), moved.
//
//   const carry = new Carry({ changes, view, inspector, placement, panels, paths, entryCounts })
//       paths: the PathDraft (paths/path_draft.js); entryCounts: the save's confirmation counts (shared paths)
//   carry.pickUp() -> [command output lines]       the focused panel's spawn onto the stack (its panel closes)
//   carry.place() -> [command output lines]        the top of the stack follows the mouse; a click puts it down,
//                                                  Shift+click puts it down and takes the next; Esc keeps it carried
//                                                  (a node: Ctrl+right-click puts it down at once)
//   carry.pickUpAt(x, y), carry.placeAt(x, y)      the mouse's way (Ctrl+left-click, Ctrl+right-click; main.js):
//                                                  a path node under the pointer (the path view on), else the
//                                                  spawn under it, picked up; the top of the stack put down at
//                                                  once on the surface under the pointer
//   carry.takeNode(node), carry.takeSpawn(kind, id)   picked up (the full-screen map too: minimap/map_editing.js)
//   carry.putDownAtPoint([x, y, z]) -> lines       the top put down at a world point (the map)
//   carry.stack() -> [item]                        bottom first: {kind 'g' | 'c' | 'n', owner, key, field, id,
//                                                  seq, map, name, point (a node's)}; carry.count;
//                                                  carry.isCarried(kind, id) (spawns)
//   carry.onChange(listener)                       after the stack changed (the toolbar's counter, the minimap)
//
// The stack lives in the change set (one way in) as page-only fields ([seq, map, name], or null): '~carried' on a
// spawn's own owner ('gameobject' or 'creature'), '~carried:<point>' on a path's owner ('creature_movement' or
// 'creature_movement_template', paths/path_draft.js). Picking up and putting down are undo steps like any edit,
// the stack survives a reload with the draft, play must be off (the change set's lock), and nothing of it is ever
// saved (edits/change_set.js LOCAL_PREFIX). A carried spawn or node is not shown; in the database it stays where
// it was until it is put down and saved (a node stays in its path's list: its neighbours are joined only on the
// page). Putting a spawn down edits its position (and keeps its orientation); putting a node down edits its
// path's node list, only that node's x, y, z; either is one undo step with the carried field going back to null.
// Something is put down on the map it was picked up on.

import { error, info } from '../commands/commands.js';
import { CARRIED_NODE, POINTS, sharedUsers } from '../paths/path_draft.js';

export const CARRIED = '~carried';
const OWNERS = { g: 'gameobject', c: 'creature' };
const KIND_OF = { gameobject: 'g', creature: 'c' };
const PATH_OWNERS = new Set(['creature_movement', 'creature_movement_template']);
const NOUN = { g: 'game object', c: 'NPC', n: 'path node' };

export class Carry {
  constructor({ changes, view, inspector, placement, panels, paths, entryCounts = new Map() }) {
    Object.assign(this, { changes, view, inspector, placement, panels, paths, entryCounts });
    this.listeners = [];
    this.signature = '';
    changes.onChange(() => {
      const signature = this.stack().map((item) => `${item.owner}|${item.key}|${item.field}`).join(',');
      if (signature === this.signature) return;
      this.signature = signature;
      for (const listener of this.listeners) listener(this);
    });
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  stack() {
    const found = [];
    for (const field of this.changes.shown()) {
      if (!Array.isArray(field.value)) continue;
      if (field.field === CARRIED && KIND_OF[field.owner] !== undefined) {
        const [seq, map, name] = field.value;
        found.push({ kind: KIND_OF[field.owner], owner: field.owner, key: field.key, field: field.field, id: field.key,
          seq, map, name });
      } else if (PATH_OWNERS.has(field.owner) && field.field.startsWith(CARRIED_NODE)) {
        const [seq, map, name, spawn] = field.value;
        found.push({ kind: 'n', owner: field.owner, key: field.key, field: field.field, id: spawn, seq, map, name,
          point: Number(field.field.slice(CARRIED_NODE.length)) });
      }
    }
    return found.sort((a, b) => a.seq - b.seq);
  }

  get count() {
    return this.stack().length;
  }

  isCarried(kind, id) {
    const found = this.changes.valueOf(OWNERS[kind], id, CARRIED);
    return found !== undefined && Array.isArray(found.value);
  }

  refused() {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    if (this.placement.active) return [error('Finish placing first (click, or Esc).')];
    return null;
  }

  pickUp() {
    const why = this.refused();
    if (why !== null) return why;
    const selected = this.inspector.selected;
    if (selected === null) return [error('Nothing to pick up: focus a panel first (right-click a spawn).')];
    return this.takeSpawn(selected.kind, selected.id);
  }

  pickUpAt(clientX, clientY) {
    const why = this.refused();
    if (why !== null) return why;
    const node = this.view.paths.nodeAt(clientX, clientY, this.view.camera.camera, this.view.canvas);
    if (node !== null) return this.takeNode(node);
    const rect = this.view.canvas.getBoundingClientRect();
    const found = this.inspector.picker.pick(this.view, { x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1 });
    if (found === null) return [error('Nothing to pick up under the pointer.')];
    return this.takeSpawn(found.key[0], Number(found.key.slice(1)));
  }

  nextSeq() {
    return this.stack().reduce((high, item) => Math.max(high, item.seq), 0) + 1;
  }

  takeSpawn(kind, id) {
    const why = this.refused();
    if (why !== null) return why;
    const key = `${kind}${id}`;
    if (this.isCarried(kind, id)) return [error(`${NOUN[kind]} ${id} is already carried.`)];
    const name = `${this.nameOf(key) || NOUN[kind]} ${id}`;
    this.changes.edit([{ owner: OWNERS[kind], key: id, field: CARRIED, from: null,
      to: [this.nextSeq(), this.view.map.id, name] }], `pick up ${name}`);
    this.panels.close(`spawn:${key}`);
    return [info(`Picked up ${name}. Carrying ${this.count}; .place or Ctrl+right-click puts it down.`)];
  }

  // node: as the path view and the map give it ({spawn, owner, key, point, index, path}).
  takeNode(node) {
    const why = this.refused();
    if (why !== null) return why;
    if (node.owner === null) return [error('A special path (creature_movement_special) is read only.')];
    const field = `${CARRIED_NODE}${node.point}`;
    const name = `node ${node.index + 1} of ${this.nameOf(`c${node.spawn}`) || 'NPC'} ${node.spawn}'s path`;
    this.changes.edit([{ owner: node.owner, key: node.key, field, from: null,
      to: [this.nextSeq(), this.view.map.id, name, node.spawn] }], `pick up ${name}`);
    const lines = [info(`Picked up ${name}. Carrying ${this.count}; Ctrl+right-click puts it down.`)];
    return this.withShared(node.owner, node.key, lines);
  }

  // An entry's shared path: the line says how many spawns walk it (and the save will ask).
  withShared(owner, key, lines) {
    const known = this.entryCounts.get(`${owner}|${key}`);
    if (owner === 'creature_movement_template') {
      sharedUsers(owner, key, this.entryCounts).catch(() => {});
      lines.push(info(`This is entry ${key}'s shared path: it affects ${known === undefined ? 'every spawn that walks it'
        : `${known} spawn${known === 1 ? '' : 's'}`}; Save asks first.`));
    }
    return lines;
  }

  place() {
    const top = this.top();
    if (Array.isArray(top)) return top;   // why it cannot be put down
    if (top.kind === 'n') return [error(`${top.name} is on top: Ctrl+right-click puts a node down where you point.`)];
    this.placement.startMove({ kind: top.kind, id: top.id, name: top.name, seq: top.seq,
      next: () => this.place() });
    return [info(`Placing ${top.name}: click puts it down, Shift+click takes the next, Esc keeps it carried.`)];
  }

  placeAt(clientX, clientY) {
    const top = this.top();
    if (Array.isArray(top)) return top;   // why it cannot be put down
    if (top.kind === 'n') {
      const point = this.placement.pointUnder(clientX, clientY);
      if (point === null) return [error('No ground under the pointer to put it down on.')];
      return this.putDownNode(top, point);
    }
    const placed = this.placement.putDownAt({ kind: top.kind, id: top.id, name: top.name, seq: top.seq },
      clientX, clientY);
    if (!placed) return [error('No ground under the pointer to put it down on.')];
    return this.putDownLines(top);
  }

  putDownAtPoint(point) {
    const top = this.top();
    if (Array.isArray(top)) return top;
    if (top.kind === 'n') return this.putDownNode(top, point);
    this.placement.putDownAtPoint({ kind: top.kind, id: top.id, name: top.name, seq: top.seq }, point);
    return this.putDownLines(top);
  }

  putDownLines(top) {
    const left = this.count;
    return [info(`Put down ${top.name}.${left === 0 ? ' Nothing left carried.' : ` Carrying ${left}.`}`)];
  }

  // A node back in its path, where it is in the order, at a new place: only its x, y, z change.
  putDownNode(item, [x, y, z]) {
    const nodes = this.paths.allNodes(item.owner, item.key);
    if (!nodes.some((node) => node[0] === item.point)) {
      return [error(`${item.name} is no longer in its path (the path was changed meanwhile).`)];
    }
    const round = (value) => Number(value.toFixed(4));
    const next = nodes.map((node) => (node[0] === item.point ? [node[0], round(x), round(y), round(z), ...node.slice(4)]
      : node));
    const carried = this.changes.valueOf(item.owner, item.key, item.field);
    this.changes.edit([
      { owner: item.owner, key: item.key, field: POINTS, from: nodes, to: next },
      { owner: item.owner, key: item.key, field: item.field, from: carried === undefined ? null : carried.value, to: null },
    ], `put down ${item.name}`);
    return this.putDownLines(item);
  }

  // The top of the stack when it can be put down here, or the command output lines saying why not (an array).
  top() {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const top = this.stack().at(-1);
    if (top === undefined) return [error('Nothing is carried: .pickup (or Ctrl+left-click) picks a spawn up.')];
    if (!this.view.map.ids.includes(top.map)) {
      return [error(`${top.name} was picked up on map ${top.map}: go there to put it down (a ${NOUN[top.kind]} stays on `
        + 'its own map).')];
    }
    if (top.kind === 'n') return { ...top };
    const spawns = top.kind === 'g' ? this.view.spawnStore.gameobjects : this.view.spawnStore.creatures;
    if (!spawns.has(top.id)) return [error(`${top.name} is not loaded yet: go nearer to where it was picked up.`)];
    return { ...top };
  }

  // After a save numbered saved paths' nodes 1..n in their order: a carried node's field follows its node's new
  // number. sent: the saved path values ({owner, key, value}) as they were sent.
  renumber(sent) {
    for (const { owner, key, value } of sent) {
      // in two passes, so no node takes a name another still has
      const moves = [];
      for (const item of this.stack()) {
        if (item.kind !== 'n' || item.owner !== owner || item.key !== key) continue;
        const index = value.findIndex((node) => node[0] === item.point);
        if (index >= 0 && index + 1 !== item.point) moves.push({ from: item.field, to: `${CARRIED_NODE}${index + 1}` });
      }
      moves.forEach((move, i) => this.changes.renameLocal(owner, key, move.from, `${CARRIED_NODE}moving${i}`));
      moves.forEach((move, i) => this.changes.renameLocal(owner, key, `${CARRIED_NODE}moving${i}`, move.to));
    }
  }

  nameOf(key) {
    const item = this.inspector.open.get(key);
    if (item === undefined || item.detail === null) {
      const store = key[0] === 'g' ? this.view.spawnStore.gameobjects : this.view.spawnStore.creatures;
      const spawn = store.get(Number(key.slice(1)));
      return spawn === undefined || !spawn.name ? null : spawn.name;
    }
    if (item.kind === 'g') return item.detail.template === null ? null : item.detail.template.name;
    const template = item.detail.values && item.detail.values.template;
    return template ? template.name : null;
  }
}

export function registerCarryCommands(commands, carry) {
  commands.register('pickup', {
    usage: '.pickup',
    help: 'pick up the focused panel\'s spawn (game object or NPC) onto the carried stack (a path node: Ctrl+left-click it)',
    run: async () => carry.pickUp(),
  });
  commands.register('place', {
    usage: '.place',
    help: 'put down the last spawn picked up where the mouse points (click; Shift+click: the next; Esc: keep it)',
    run: async () => carry.place(),
  });
}
