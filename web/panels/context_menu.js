// The context menu (step 4, edit UI step 1): a small floating list at the pointer, one at a time, for the 3D view
// and the full-screen map alike. Its items come from whoever opens it (edits/context_actions.js); each names its
// key, so the menu also teaches the keys. A click on an item runs it and closes the menu; Esc (the panel
// manager's layers, panels/panel_manager.js onEscape), a click elsewhere, the wheel or a resize close it.
// Up and Down move between the items, Enter runs the highlighted one.
//
//   const menu = new ContextMenu({ panels })
//   menu.show(clientX, clientY, { title, items: [{ label, key, run, danger, disabled, title }] | 'separator' })
//   menu.close(), menu.open

export class ContextMenu {
  constructor({ panels }) {
    this.element = null;
    this.items = [];
    this.at = -1;
    panels.onEscape(() => {
      if (this.element === null) return false;
      this.close();
      return true;
    });
    const outside = (event) => {
      if (this.element !== null && !this.element.contains(event.target)) this.close();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('wheel', outside, true);
    window.addEventListener('resize', () => this.close());
    window.addEventListener('keydown', (event) => this.onKey(event), true);
  }

  get open() {
    return this.element !== null;
  }

  show(clientX, clientY, { title = null, items }) {
    this.close();
    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.setAttribute('role', 'menu');
    if (title !== null) {
      const head = document.createElement('div');
      head.className = 'context-menu-title';
      head.textContent = title;
      menu.append(head);
    }
    this.items = [];
    for (const item of items) {
      if (item === 'separator') {
        if (menu.lastChild !== null && !menu.lastChild.classList.contains('context-menu-separator')) {
          const line = document.createElement('hr');
          line.className = 'context-menu-separator';
          menu.append(line);
        }
        continue;
      }
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `context-menu-item${item.danger ? ' danger' : ''}`;
      row.setAttribute('role', 'menuitem');
      row.disabled = item.disabled === true;
      if (item.title) row.title = item.title;
      const label = document.createElement('span');
      label.textContent = item.checked ? `✓ ${item.label}` : item.label;
      if (item.checked) row.setAttribute('aria-checked', 'true');
      row.append(label);
      if (item.key) {
        const key = document.createElement('span');
        key.className = 'context-menu-key';
        key.textContent = item.key;
        row.append(key);
      }
      row.addEventListener('click', () => this.run(item));
      row.addEventListener('pointerenter', () => this.highlight(this.items.indexOf(item)));
      menu.append(row);
      this.items.push(Object.assign(item, { row }));
    }
    document.body.append(menu);
    this.element = menu;
    const right = window.innerWidth - menu.offsetWidth - 6;
    const bottom = window.innerHeight - menu.offsetHeight - 6;
    menu.style.left = `${Math.max(6, Math.min(clientX + 2, right))}px`;
    menu.style.top = `${Math.max(6, Math.min(clientY + 2, bottom))}px`;
    this.at = -1;
  }

  run(item) {
    if (item.disabled) return;
    this.close();
    Promise.resolve().then(() => item.run());
  }

  highlight(index) {
    this.items.forEach((item, i) => item.row.classList.toggle('active', i === index));
    this.at = index;
  }

  onKey(event) {
    if (this.element === null) return;
    const usable = this.items.map((item, i) => (item.disabled ? -1 : i)).filter((i) => i >= 0);
    if (usable.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const now = usable.indexOf(this.at);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = usable[(now + step + usable.length) % usable.length] ?? usable[0];
      this.highlight(next);
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (event.key === 'Enter' && this.at >= 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.run(this.items[this.at]);
    }
  }

  close() {
    if (this.element === null) return;
    this.element.remove();
    this.element = null;
    this.items = [];
    this.at = -1;
  }
}
