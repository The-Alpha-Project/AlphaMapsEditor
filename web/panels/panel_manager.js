// The one owner of the page's floating panels (step 4: game object panels; later NPCs, paths, quests). A panel
// type only supplies its title and sections (plain data, drawn by panels/panel_sections.js); the frame, the title
// bar with collapse and close, focus, layout and styling are all here.
//
// Panels dock in one column on the right side of the screen, below the minimap: the minimap keeps its corner,
// and the column starts under it (or at the top when the minimap is hidden by the user). The column is
// ui.panel_width_px wide (live). Several panels stack in it without covering each other, the newest on top; the
// focused one takes what it needs up to the column's height less the others' shrunk height (SHRUNK each), and the
// others share the rest (their content scrolls). At most ui.max_panels are open: opening one more closes the oldest unfocused one.
// Detaching a panel into a window of its own is for later; its place is here.
//
//   const panels = new PanelManager(settings, { dock, minimap })   dock: an empty element; minimap: its element
//   const panel = panels.open(id, { title, onClose, onFocus, onHover })
//       the panel with this id, made or (when open) brought back, and focused
//       onClose()          after it closed;   onFocus(focused) when it gains or loses focus
//       onHover(hovered)   while the pointer is over it
//   panel.show(sections, { locked })  panel.showMessage(text, kind, sections?)  panel.setTitle(text)   (after a
//       " · ": grey, "Marshal Dughan · NPC 80334")
//   panel.setCollapsed(collapsed), panel.focus(), panel.close()
//   panels.get(id), panels.close(id), panels.focused (id or null), panels.blur() (none focused), panels.applySettings()
//   panels.onEscape(handler)   handler(event) -> true when it took the Esc: asked first, newest first (placement
//                              mode and dialogs, step 4.5a), before anything inside a panel
//
// Esc works in layers: inside a value being edited it closes an open result list first, then cancels the edit
// (panels/panel_sections.js); an edit open in the focused panel while the keyboard is elsewhere is cancelled
// the same way; only when nothing inside the focused panel is active does Esc close it (onClose runs). Not while
// the full-screen minimap is open (its Esc closes it) or another form field has the keyboard.

import { escapeInside, renderMessage, renderSections } from './panel_sections.js';
import { keymap } from '../input/keymap.js';

const GAP_PX = 8;
const SHRUNK = '7.5rem';   // the height an unfocused panel shrinks to (styles.css .dock-panel min-height)

export class PanelManager {
  constructor(settings, { dock, minimap }) {
    Object.assign(this, { settings, dock, minimap });
    this.panels = new Map();   // id -> Panel, in the order opened
    this.focused = null;
    this.escapes = [];
    dock.classList.add('panel-dock');
    this.applySettings();
    // The minimap changes size (minimap.size_px) and is hidden, shown or made full-screen by style and class.
    new ResizeObserver(() => this.layout()).observe(minimap);
    new MutationObserver(() => this.layout()).observe(minimap, { attributes: true, attributeFilter: ['style', 'class'] });
    window.addEventListener('resize', () => this.layout());
    // Capture: before the minimap's own Esc leaves full screen, so that Esc does not close a panel too.
    window.addEventListener('keydown', (event) => this.onKey(event), { capture: true });
  }

  applySettings() {
    this.dock.style.width = `${this.settings.value('ui.panel_width_px')}px`;
    this.layout();
  }

  layout() {
    const style = this.minimap.style;
    const full = this.minimap.classList.contains('minimap-full');
    const shown = !full && style.visibility !== 'hidden' && !this.minimap.hidden;
    const top = shown ? this.minimap.getBoundingClientRect().bottom + GAP_PX : GAP_PX;
    this.dock.style.top = `${Math.round(top)}px`;
  }

  // The focused panel leaves room for the others at their shrunk height.
  arrange() {
    const others = [...this.panels.values()].filter((panel) => panel.id !== this.focused);
    const room = others.map((panel) => (panel.collapsed ? '2.4rem' : SHRUNK));
    for (const panel of this.panels.values()) {
      panel.element.style.maxHeight = panel.id === this.focused && room.length > 0
        ? `calc(100% - ${room.map((height) => `${height} - ${GAP_PX}px`).join(' - ')})` : '';
    }
  }

  get(id) {
    return this.panels.get(id);
  }

  open(id, { title, onClose = null, onFocus = null, onHover = null }) {
    let panel = this.panels.get(id);
    if (panel === undefined) {
      this.makeRoom();
      panel = new Panel(this, id, { onClose, onFocus, onHover });
      this.panels.set(id, panel);
      this.dock.prepend(panel.element);
    }
    panel.setTitle(title);
    this.focus(id);
    return panel;
  }

  makeRoom() {
    const limit = this.settings.value('ui.max_panels');
    for (const id of [...this.panels.keys()]) {
      if (this.panels.size < limit) return;
      if (id !== this.focused) this.close(id);
    }
  }

  // scroll: false for a press inside the panel (scrolling then would move what is being clicked).
  focus(id, { scroll = true } = {}) {
    const panel = this.panels.get(id);
    if (panel === undefined || this.focused === id) {
      if (panel !== undefined && scroll) panel.element.scrollIntoView({ block: 'nearest' });
      return;
    }
    const before = this.panels.get(this.focused);
    this.focused = id;
    if (before !== undefined) before.setFocused(false);
    panel.setFocused(true);
    if (panel.collapsed) panel.setCollapsed(false);
    this.arrange();
    if (scroll) panel.element.scrollIntoView({ block: 'nearest' });
  }

  // No panel focused (a click on nothing in the view: the selection cleared, the panels stay open).
  blur() {
    const before = this.panels.get(this.focused);
    if (before === undefined) return;
    this.focused = null;
    before.setFocused(false);
    this.arrange();
  }

  close(id) {
    const panel = this.panels.get(id);
    if (panel === undefined) return;
    this.panels.delete(id);
    panel.element.remove();
    if (this.focused === id) {
      this.focused = null;
      const next = [...this.panels.keys()].at(-1);   // the one opened last before it
      if (next !== undefined) this.focus(next);
    }
    this.arrange();
    if (panel.handlers.onClose !== null) panel.handlers.onClose();
  }

  onEscape(handler) {
    this.escapes.push(handler);
  }

  onKey(event) {
    if (!keymap.matches('escape', event)) return;   // the keymap's binding (input/keymap.js); the layers are here
    for (const handler of [...this.escapes].reverse()) {
      if (handler(event)) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    }
    if (this.focused === null) return;
    const tag = event.target && event.target.tagName;
    if (event.target && event.target.closest && event.target.closest('.inline-editor')) return;   // its own Esc
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (this.minimap.classList.contains('minimap-full')) return;
    const panel = this.panels.get(this.focused);
    if (escapeInside(panel.body)) { event.preventDefault(); return; }
    this.close(this.focused);
  }
}

class Panel {
  constructor(manager, id, handlers) {
    Object.assign(this, { manager, id, handlers });
    this.element = document.createElement('section');
    this.element.className = 'dock-panel';
    const bar = document.createElement('header');
    bar.className = 'dock-panel-bar';
    this.titleElement = document.createElement('h2');
    this.collapseButton = button('▾', 'Collapse', () => this.setCollapsed(!this.collapsed));
    const closeButton = button('×', 'Close (Esc)', () => this.close());
    bar.append(this.titleElement, this.collapseButton, closeButton);
    this.body = document.createElement('div');
    this.body.className = 'dock-panel-body';
    this.element.append(bar, this.body);
    this.collapsed = false;
    this.element.addEventListener('pointerdown', () => manager.focus(id, { scroll: false }));
    this.element.addEventListener('pointerenter', () => this.hover(true));
    this.element.addEventListener('pointerleave', () => this.hover(false));
  }

  show(sections, options = {}) {
    this.body.replaceChildren(...renderSections(sections, options));
  }

  showMessage(text, kind = 'muted', sections = []) {
    this.body.replaceChildren(renderMessage(text, kind), ...renderSections(sections));
  }

  // "Name · kind and id": what follows the first " · " shows in grey (the name stands out).
  setTitle(text) {
    const cut = text.indexOf(' · ');
    if (cut < 0) {
      this.titleElement.textContent = text;
    } else {
      const sub = document.createElement('span');
      sub.className = 'dock-panel-sub';
      sub.textContent = text.slice(cut);
      this.titleElement.replaceChildren(document.createTextNode(text.slice(0, cut)), sub);
    }
    this.titleElement.title = text;
  }

  setCollapsed(collapsed) {
    this.collapsed = collapsed;
    this.body.hidden = collapsed;
    this.element.classList.toggle('collapsed', collapsed);
    this.collapseButton.textContent = collapsed ? '▸' : '▾';
    this.collapseButton.title = collapsed ? 'Expand' : 'Collapse';
    this.collapseButton.setAttribute('aria-label', this.collapseButton.title);
    this.manager.arrange();
  }

  setFocused(focused) {
    this.element.classList.toggle('focused', focused);
    if (this.handlers.onFocus !== null) this.handlers.onFocus(focused);
  }

  hover(hovered) {
    if (this.handlers.onHover !== null) this.handlers.onHover(hovered);
  }

  focus() {
    this.manager.focus(this.id);
  }

  close() {
    this.manager.close(this.id);
  }
}

function button(text, label, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  element.title = label;
  element.setAttribute('aria-label', label);
  element.addEventListener('click', action);
  return element;
}
