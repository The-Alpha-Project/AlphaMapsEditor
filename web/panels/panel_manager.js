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
//   panel.show({ kind, head, tabs }, { locked })   a panel with tabs (the edit UI's panel sub-tabs):
//       head   sections always shown above the tabs (the summary line and the action bar; the title is the bar's)
//       tabs   [{id, label, count?, dirty?, problem?, sections}]: count after the label ("Quests 13"), dirty an
//              amber dot (unsaved changes in it), problem a red dot (a check found something in it)
//       kind   'npc' | 'go': the tab last chosen for a kind is where the next panel of that kind opens (kept in
//              the browser); a panel keeps its own tab while it is redrawn
//       Only the tab's content scrolls (panel.scroller); a collapsed panel shows its title bar only.
//   panel.selectTab(id, { remember }), panel.tab (the shown tab's id, or null without tabs), panel.scroller (what scrolls)
//   open(id, {..., onTab})   onTab(id) after the user or selectTab changed the tab
//   The keymap's panel.next_tab and panel.prev_tab (Alt+. and Alt+,) switch the focused panel's tab.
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
const TAB_STORAGE = 'alphamapsedit.panelTab.';   // + kind: the tab last chosen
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
    keymap.on('panel.next_tab', () => this.stepTab(1));
    keymap.on('panel.prev_tab', () => this.stepTab(-1));
  }

  // The focused panel's next (or previous) tab, round; false (the key not taken) without one.
  stepTab(step) {
    const panel = this.panels.get(this.focused);
    if (panel === undefined || panel.tabs === null || panel.collapsed) return false;
    const ids = panel.tabs.map((tab) => tab.id);
    panel.selectTab(ids[(ids.indexOf(panel.tab) + step + ids.length) % ids.length]);
    return true;
  }

  lastTab(kind) {
    try { return window.localStorage.getItem(TAB_STORAGE + kind); } catch { return null; }
  }

  rememberTab(kind, id) {
    try { window.localStorage.setItem(TAB_STORAGE + kind, id); } catch { /* private mode: not kept */ }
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

  open(id, { title, onClose = null, onFocus = null, onHover = null, onTab = null }) {
    let panel = this.panels.get(id);
    if (panel === undefined) {
      this.makeRoom();
      panel = new Panel(this, id, { onClose, onFocus, onHover, onTab });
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
    this.element.dataset.panel = id;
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
    this.tabs = null;      // the tabs shown ([{id, ...}]), or null: plain sections
    this.tab = null;       // the shown tab's id
    this.kind = null;
    this.element.addEventListener('pointerdown', () => manager.focus(id, { scroll: false }));
    this.element.addEventListener('pointerenter', () => this.hover(true));
    this.element.addEventListener('pointerleave', () => this.hover(false));
  }

  show(content, options = {}) {
    if (!Array.isArray(content)) { this.showTabs(content, options); return; }
    this.plain();
    this.body.replaceChildren(...renderSections(content, options));
  }

  showMessage(text, kind = 'muted', sections = []) {
    this.plain();
    this.body.replaceChildren(renderMessage(text, kind), ...renderSections(sections));
  }

  plain() {
    this.tabs = null;
    this.pages = null;
    this.body.classList.remove('tabbed');
  }

  // The head, the tab strip and every tab's content (the others hidden: a switch redraws nothing).
  showTabs({ kind, head = [], tabs }, options) {
    const ids = tabs.map((tab) => tab.id);
    const remembered = this.manager.lastTab(kind);
    const tab = ids.includes(this.tab) ? this.tab : ids.includes(remembered) ? remembered : ids[0];
    Object.assign(this, { kind, tabs, tab });
    const top = document.createElement('div');
    top.className = 'panel-head';
    top.append(...renderSections(head, options));
    const strip = document.createElement('div');
    strip.className = 'panel-tabs';
    strip.setAttribute('role', 'tablist');
    this.buttons = new Map();
    this.pages = new Map();
    this.content = document.createElement('div');
    this.content.className = 'panel-tab-content';
    for (const entry of tabs) {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'panel-tab';
      control.dataset.tab = entry.id;
      control.setAttribute('role', 'tab');
      control.append(entry.label);
      const marks = [];
      if (entry.count !== undefined && entry.count !== null) {
        const count = document.createElement('span');
        count.className = 'panel-tab-count';
        count.textContent = String(entry.count);
        control.append(' ', count);
      }
      for (const [on, mark, why] of [[entry.dirty, 'dirty', 'unsaved changes'], [entry.problem, 'problem', 'problems']]) {
        if (!on) continue;
        const dot = document.createElement('span');
        dot.className = `panel-tab-dot ${mark}`;
        control.append(dot);
        marks.push(typeof on === 'string' ? on : why);
      }
      control.title = marks.length === 0 ? entry.label : `${entry.label}: ${marks.join('; ')}`;
      control.addEventListener('click', () => this.selectTab(entry.id));
      strip.append(control);
      this.buttons.set(entry.id, control);
      const page = document.createElement('div');
      page.className = 'panel-tab-page';
      page.dataset.tab = entry.id;
      page.setAttribute('role', 'tabpanel');
      page.append(...renderSections(entry.sections, { ...options, notice: false }));
      this.content.append(page);
      this.pages.set(entry.id, page);
    }
    this.body.classList.add('tabbed');
    this.body.replaceChildren(top, strip, this.content);
    this.markTab();
  }

  markTab() {
    for (const [id, control] of this.buttons) {
      control.classList.toggle('on', id === this.tab);
      control.setAttribute('aria-selected', String(id === this.tab));
    }
    for (const [id, page] of this.pages) page.hidden = id !== this.tab;
  }

  // remember: false when the page chose it (a selected path point opens its NPC on Path), not the user. Before
  // the tabs are drawn (the panel still loading) it is the tab they open on.
  selectTab(id, { remember = true } = {}) {
    if (id === this.tab) return;
    this.tab = id;
    if (this.tabs !== null && this.pages.has(id)) {
      this.markTab();
      this.content.scrollTop = 0;
    }
    if (remember && this.kind !== null) this.manager.rememberTab(this.kind, id);
    if (this.handlers.onTab !== null) this.handlers.onTab(id);
  }

  // What scrolls: the tab's content, or the whole body without tabs.
  get scroller() {
    return this.tabs === null ? this.body : this.content;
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
