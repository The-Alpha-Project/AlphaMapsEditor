// Carrying spawns (.pickup and .place): a stack, last in, first out. .pickup takes the focused panel's spawn (a
// game object or an NPC) off the world; .place puts the last one picked up down again where the mouse points
// (edits/placement.js move mode), keeping every other value it has: it is the same spawn (the same id), moved.
//
//   const carry = new Carry({ changes, view, inspector, placement, panels })
//   carry.pickUp() -> [command output lines]       the focused panel's spawn onto the stack (its panel closes)
//   carry.place() -> [command output lines]        the top of the stack follows the mouse; a click puts it down,
//                                                  Shift+click puts it down and takes the next; Esc keeps it carried
//   carry.pickUpAt(x, y), carry.placeAt(x, y)      the mouse's way (Ctrl+left-click, Ctrl+right-click; main.js):
//                                                  the spawn under the pointer picked up; the top of the stack put
//                                                  down at once on the surface under the pointer
//   carry.stack() -> [{kind, id, seq, map, name}]  bottom first; carry.count; carry.isCarried(kind, id)
//   carry.onChange(listener)                       after the stack changed (the toolbar's counter, the minimap)
//
// The stack lives in the change set (one way in) as the page-only field '~carried' ([seq, map, name], or null) on
// the spawn's own owner ('gameobject' or 'creature'): picking up and putting down are undo steps like any edit,
// the stack survives a reload with the draft, and nothing of it is ever saved (edits/change_set.js LOCAL_PREFIX).
// A carried spawn is not shown (edits/draft_view.js, edits/npc_draft.js; the minimap leaves its dot out); in the
// database it stays where it was until it is put down and saved: putting it down edits its position (and keeps
// its orientation), one undo step with the '~carried' field going back to null.
// A spawn is put down on the map it was picked up on (moving between maps needs the map columns editable).

import { error, info } from '../commands/commands.js';

export const CARRIED = '~carried';
const OWNERS = { g: 'gameobject', c: 'creature' };
const KIND_OF = { gameobject: 'g', creature: 'c' };
const NOUN = { g: 'game object', c: 'NPC' };

export class Carry {
  constructor({ changes, view, inspector, placement, panels }) {
    Object.assign(this, { changes, view, inspector, placement, panels });
    this.listeners = [];
    this.signature = '';
    changes.onChange(() => {
      const signature = this.stack().map((item) => `${item.kind}${item.id}`).join(',');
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
      if (field.field !== CARRIED || !Array.isArray(field.value) || KIND_OF[field.owner] === undefined) continue;
      const [seq, map, name] = field.value;
      found.push({ kind: KIND_OF[field.owner], id: field.key, seq, map, name });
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

  pickUp() {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const selected = this.inspector.selected;
    if (selected === null) return [error('Nothing to pick up: focus a panel first (right-click a spawn).')];
    if (this.placement.active) return [error('Finish placing first (click, or Esc).')];
    return this.take(selected.kind, selected.id);
  }

  pickUpAt(clientX, clientY) {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    if (this.placement.active) return [error('Finish placing first (click, or Esc).')];
    const rect = this.view.canvas.getBoundingClientRect();
    const found = this.inspector.picker.pick(this.view, { x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1 });
    if (found === null) return [error('Nothing to pick up under the pointer.')];
    return this.take(found.key[0], Number(found.key.slice(1)));
  }

  take(kind, id) {
    const key = `${kind}${id}`;
    if (this.isCarried(kind, id)) return [error(`${NOUN[kind]} ${id} is already carried.`)];
    const name = `${this.nameOf(key) || NOUN[kind]} ${id}`;
    const seq = this.stack().reduce((high, item) => Math.max(high, item.seq), 0) + 1;
    this.changes.edit([{ owner: OWNERS[kind], key: id, field: CARRIED, from: null,
      to: [seq, this.view.map.id, name] }], `pick up ${name}`);
    this.panels.close(`spawn:${key}`);
    return [info(`Picked up ${name}. Carrying ${this.count}; .place or Ctrl+right-click puts it down.`)];
  }

  place() {
    const top = this.top();
    if (Array.isArray(top)) return top;   // why it cannot be put down
    this.placement.startMove({ kind: top.kind, id: top.id, name: top.name, seq: top.seq,
      next: () => this.place() });
    return [info(`Placing ${top.name}: click puts it down, Shift+click takes the next, Esc keeps it carried.`)];
  }

  placeAt(clientX, clientY) {
    const top = this.top();
    if (Array.isArray(top)) return top;   // why it cannot be put down
    const placed = this.placement.putDownAt({ kind: top.kind, id: top.id, name: top.name, seq: top.seq },
      clientX, clientY);
    if (!placed) return [error('No ground under the pointer to put it down on.')];
    const left = this.count;
    return [info(`Put down ${top.name}.${left === 0 ? ' Nothing left carried.' : ` Carrying ${left}.`}`)];
  }

  // The top of the stack when it can be put down here, or the command output lines saying why not (an array).
  top() {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const top = this.stack().at(-1);
    if (top === undefined) return [error('Nothing is carried: .pickup (or Ctrl+left-click) picks a spawn up.')];
    if (!this.view.map.ids.includes(top.map)) {
      return [error(`${top.name} was picked up on map ${top.map}: go there to put it down.`)];
    }
    const spawns = top.kind === 'g' ? this.view.spawnStore.gameobjects : this.view.spawnStore.creatures;
    if (!spawns.has(top.id)) return [error(`${top.name} is not loaded yet: go nearer to where it was picked up.`)];
    return { ...top };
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
    help: 'pick up the focused panel\'s spawn (game object or NPC) onto the carried stack',
    run: async () => carry.pickUp(),
  });
  commands.register('place', {
    usage: '.place',
    help: 'put down the last spawn picked up where the mouse points (click; Shift+click: the next; Esc: keep it)',
    run: async () => carry.place(),
  });
}
