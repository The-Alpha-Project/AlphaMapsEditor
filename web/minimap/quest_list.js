// The quests of a spawn, listed when its quest mark on the minimap is clicked (minimap/minimap_layers.js): the
// NPC or game object, the quests it starts and those it ends (id and title; ignored ones marked), from
// GET /api/quest-links/<creature|gameobject>/<entry> through the spawn owner. Read only. "Go there" moves the
// camera to the spawn as the Go button does; Esc, the close button or a press elsewhere closes the list.
//
//   const list = new QuestList(layers)
//   list.show(item, clientX, clientY)   item: the hover item of a quest mark ({name, detail, color, go, quests})
//   list.close()

import { keymap } from '../input/keymap.js';

export class QuestList {
  constructor(layers) {
    this.layers = layers;
    this.element = null;
    this.onOutside = (event) => { if (this.element && !this.element.contains(event.target)) this.close(); };
    this.onKey = (event) => {
      if (!keymap.matches('escape', event) || this.element === null) return;
      this.close();
      event.stopImmediatePropagation();
      event.preventDefault();
    };
  }

  close() {
    if (this.element === null) return;
    this.element.remove();
    this.element = null;
    document.removeEventListener('pointerdown', this.onOutside, true);
    window.removeEventListener('keydown', this.onKey, true);
  }

  async show(item, clientX, clientY) {
    this.close();
    const point = item.quests;
    const element = document.createElement('section');
    element.className = 'minimap-quests';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-label', `Quests of ${item.name}`);
    const header = document.createElement('header');
    const swatch = document.createElement('span');
    swatch.className = 'minimap-swatch';
    swatch.style.background = item.color;
    const title = document.createElement('strong');
    title.textContent = item.name;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.title = 'Close (Esc)';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => this.close());
    header.append(swatch, title, close);
    const ids = document.createElement('div');
    ids.className = 'minimap-quests-ids';
    ids.textContent = `${point.kind === 'creature' ? 'NPC' : 'Game object'} · entry ${point.entry} · spawn ${point.id}`;
    const body = document.createElement('div');
    body.textContent = 'Loading…';
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'minimap-quests-go';
    go.textContent = 'Go there';
    go.addEventListener('click', () => {
      this.close();
      this.layers.go(null, item);
    });
    element.append(header, ids, body, go);
    document.body.append(element);
    this.element = element;
    this.place(clientX, clientY);
    document.addEventListener('pointerdown', this.onOutside, true);
    window.addEventListener('keydown', this.onKey, true);
    try {
      const response = await fetch(`/api/quest-links/${point.kind}/${point.entry}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const links = await response.json();
      if (this.element !== element) return;
      body.replaceChildren(section('Starts', links.starts), section('Ends', links.ends));
    } catch (error) {
      if (this.element === element) body.textContent = `Could not load the quests (${error.message}).`;
    }
    if (this.element === element) this.place(clientX, clientY);
  }

  // Beside the pointer, inside the window.
  place(clientX, clientY) {
    const element = this.element;
    const left = Math.min(clientX + 12, window.innerWidth - element.offsetWidth - 8);
    const top = Math.min(clientY + 12, window.innerHeight - element.offsetHeight - 8);
    element.style.left = `${Math.max(8, left)}px`;
    element.style.top = `${Math.max(8, top)}px`;
  }
}

function section(title, quests) {
  const part = document.createElement('div');
  part.className = 'minimap-quests-section';
  const heading = document.createElement('div');
  heading.className = 'minimap-menu-heading';
  heading.textContent = `${title} (${quests.length})`;
  part.append(heading);
  if (quests.length === 0) {
    const none = document.createElement('div');
    none.className = 'minimap-quests-none';
    none.textContent = 'none';
    part.append(none);
  }
  for (const quest of quests) {
    const row = document.createElement('div');
    row.className = 'minimap-quests-row';
    row.classList.toggle('ignored', quest.ignored);
    const id = document.createElement('span');
    id.className = 'minimap-quests-id';
    id.textContent = String(quest.quest);
    const name = document.createElement('span');
    name.textContent = quest.title === null ? '(no such quest)' : quest.title;
    row.append(id, name);
    if (quest.ignored) {
      const note = document.createElement('span');
      note.className = 'minimap-quests-note';
      note.textContent = 'ignored';
      row.append(note);
    }
    part.append(row);
  }
  return part;
}
