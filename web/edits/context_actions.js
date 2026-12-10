// What the context menu offers (step 4, edit UI step 1), for what lies under the pointer: a spawn (an NPC or a game
// object), a path node, or the ground (a world point); the same in the 3D view and on the full-screen map. Every item
// runs through the owner that already does it (one way in): the selection, the inspector's Copy and Delete, the
// carried stack, the path editor, F, the turn mode, the Add panel. Each item names its key from the keymap.
//
//   const actions = new ContextActions({ view, selection, inspector, editor, carry, focus, turning, adder,
//     teleport, report })
//   actions.menuFor(target, point, extra = []) -> { title, items }   target: from Selection.pick (or the map), or
//       null for the ground; point: the world point under the pointer ([x, y, z]) or null; extra: items first
//       (the map's "Teleport here")

import { copyText } from '../panels/panel_sections.js';
import { error, info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';

export class ContextActions {
  constructor(tools) {
    Object.assign(this, tools);
  }

  menuFor(target, point, extra = []) {
    const locked = this.inspector.changes !== null && this.inspector.changes.locked !== null;
    const why = locked ? this.inspector.changes.locked : null;
    if (target === null) return this.groundMenu(point, extra, why);
    if (target.kind === 'n') return this.nodeMenu(target, extra, why);
    return this.spawnMenu(target, extra, why);
  }

  // As a keyboard labels it: a letter in capitals, Shift written out for a capital binding ('M': Shift+M).
  key(id) {
    const binding = keymap.binding(id).replace('LeftClick', 'click').replace('RightClick', 'right-click');
    if (/^[a-z]$/.test(binding)) return binding.toUpperCase();
    if (/^[A-Z]$/.test(binding)) return `Shift+${binding}`;
    return binding;
  }

  spawnMenu(target, extra, locked) {
    const { kind, id, key } = target;
    const npc = kind === 'c';
    const edit = (item) => ({ ...item, disabled: locked !== null, title: locked ?? item.title });
    const loaded = async (run) => {
      const item = await this.inspector.loaded(key);
      if (item !== null) run(item);
    };
    const items = [
      ...extra,
      { label: 'Focus', key: this.key('camera.focus'), run: () => this.report(this.focus.go()) },
      edit({ label: 'Turn to face…', key: this.key('turn.face'), run: () => loaded(() => this.report(this.turning.start())) }),
      edit({ label: 'Duplicate', key: this.key('spawn.copy'), run: () => loaded(() => this.inspector.copySpawn(id, kind)) }),
      edit({ label: 'Pick up', key: this.key('stack.pickup'), run: () => this.report(this.carry.takeSpawn(kind, id)) }),
      ...(npc ? [id < 0 ? { label: 'Give it a path…', key: this.key('path.new_node'), disabled: true,
        title: 'Save the new NPC first: a path is kept by its spawn id.', run: () => {} }
        : edit({ label: this.editor.paths.pathOf(id) === null ? 'Give it a path…' : 'Add path points…',
          key: this.key('path.new_node'), run: () => loaded(() => this.report(this.editor.startNew())) })] : []),
      'separator',
      { label: 'Copy id', run: () => this.copy(String(id), `${npc ? 'NPC' : 'Game object'} spawn id ${id} copied.`) },
      { label: 'Copy .tel line', run: () => this.copyTel(this.inspector.placeOf(key)) },
      'separator',
      edit({ label: 'Delete…', key: this.key('spawn.delete'), danger: true,
        run: () => loaded(() => this.inspector.deleteSpawn(id, kind)) }),
    ];
    const kindName = npc ? 'NPC' : 'game object';
    const label = this.selection.label(target);   // its name, or "NPC 80326" before its panel has loaded
    return { title: label.startsWith(kindName) ? label : `${label} · ${kindName}`, items };
  }

  nodeMenu(target, extra, locked) {
    const node = target.node;
    const edit = (item) => ({ ...item, disabled: locked !== null, title: locked ?? item.title });
    return {
      title: `Point ${node.index + 1} · path of NPC ${node.spawn}`,
      items: [
        ...extra,
        { label: 'Focus', key: this.key('camera.focus'), run: () => this.report(this.focus.go()) },
        edit({ label: 'Add a point after it…', key: this.key('path.new_node'), run: () => this.report(this.editor.startNew()) }),
        edit({ label: 'Pick up', key: this.key('stack.pickup'), run: () => this.report(this.carry.takeNode(node)) }),
        'separator',
        { label: 'Copy .tel line', run: () => this.copyTel({ x: node.world[0], y: node.world[1], z: node.world[2] }) },
      ],
    };
  }

  groundMenu(point, extra, locked) {
    const edit = (item) => ({ ...item, disabled: locked !== null, title: locked ?? item.title });
    const top = this.carry.stack().at(-1);
    const at = point === null ? null : { x: point[0], y: point[1], z: point[2] };
    const where = at === null ? 'Here' : `Here · ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, ${at.z.toFixed(1)}`;
    const items = [...extra];
    if (point !== null) {
      items.push(edit({ label: 'Add an NPC here…', run: () => this.adder.open({ at: point, kind: 'c' }) }));
      items.push(edit({ label: 'Add a game object here…', run: () => this.adder.open({ at: point, kind: 'g' }) }));
      if (top !== undefined) {
        items.push(edit({ label: `Put down ${top.name}`, key: this.key('stack.place'),
          run: () => this.report(this.carry.putDownAtPoint(point)) }));
      }
      items.push('separator');
      items.push({ label: 'Fly the camera here', run: () => this.teleport.goNear({ ...at, map: this.view.map.id }) });
      items.push({ label: 'Copy .tel line', run: () => this.copyTel(at) });
    }
    if (items.length === 0) items.push({ label: 'Nothing under the pointer', disabled: true, run: () => {} });
    return { title: where, items };
  }

  copyTel(place) {
    if (place === null) { this.report([error('Its place is not known yet.')]); return; }
    const facing = place.orientation === undefined ? '' : ` ${Number(place.orientation).toFixed(3)}`;
    const line = `.tel coords ${this.view.map.id} ${place.x.toFixed(3)} ${place.y.toFixed(3)} ${place.z.toFixed(3)}${facing}`;
    this.copy(line, `Copied: ${line}`);
  }

  copy(text, said) {
    copyText(text).then(() => this.report([info(said)]), () => this.report([error('The browser refused the copy.')]));
  }
}
