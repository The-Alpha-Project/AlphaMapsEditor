// The cheat sheet (step 4, UI part 1): every key and mouse binding of the keymap (input/keymap.js), grouped by
// area, with the setting that changes it; conflicts marked. Opened by the keymap's help.keys ("?"), closed by Esc
// (the panel manager's layers), its ×, or "?" again.
//
//   new CheatSheet({ panels })   panels: the PanelManager (its Esc comes first)

import { keymap } from './keymap.js';

export class CheatSheet {
  constructor({ panels }) {
    this.element = null;
    keymap.on('help.keys', () => { this.toggle(); return true; });
    panels.onEscape(() => {
      if (this.element === null) return false;
      this.close();
      return true;
    });
  }

  toggle() {
    if (this.element !== null) this.close();
    else this.open();
  }

  close() {
    if (this.element !== null) this.element.remove();
    this.element = null;
  }

  open() {
    const conflicts = keymap.conflicts();
    const clashing = new Set(conflicts.flatMap(([a, b]) => [a.id, b.id]));
    const root = document.createElement('section');
    root.className = 'cheat-sheet';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Keys and mouse');
    const head = document.createElement('header');
    const title = document.createElement('h2');
    title.textContent = 'Keys and mouse';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.title = 'Close (Esc)';
    close.addEventListener('click', () => this.close());
    head.append(title, close);
    root.append(head);
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'Every binding is a setting (Status and settings: the "keys" group and the older key '
      + 'settings named here). No key acts while you type in a field, the command box or a search box.';
    root.append(note);
    if (conflicts.length > 0) {
      const warn = document.createElement('p');
      warn.className = 'cheat-conflict';
      warn.textContent = `Conflicts: ${conflicts.map(([a, b]) => `${a.binding} is both "${a.label}" and "${b.label}"`)
        .join('; ')}.`;
      root.append(warn);
    }
    const grid = document.createElement('div');
    grid.className = 'cheat-grid';
    const areas = new Map();
    for (const action of keymap.actions()) {
      if (!areas.has(action.area)) areas.set(action.area, []);
      areas.get(action.area).push(action);
    }
    for (const [area, actions] of areas) {
      const block = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = area;
      const list = document.createElement('dl');
      for (const action of actions) {
        const key = document.createElement('dt');
        const kbd = document.createElement('kbd');
        kbd.textContent = action.binding;
        key.append(kbd);
        if (clashing.has(action.id)) key.classList.add('cheat-clash');
        const what = document.createElement('dd');
        what.textContent = action.label;
        what.title = `Setting ${action.setting}`;
        list.append(key, what);
      }
      block.append(heading, list);
      grid.append(block);
    }
    root.append(grid);
    document.body.append(root);
    this.element = root;
  }
}

// The bindings as command output lines (.help), grouped by area.
export function keyLines() {
  const lines = ['Keys and mouse (? shows them all; each is a setting):'];
  let area = null;
  for (const action of keymap.actions()) {
    if (action.area !== area) {
      area = action.area;
      lines.push(`  ${area}:`);
    }
    lines.push(`    ${action.binding} - ${action.label}`);
  }
  return lines;
}
