// The one owner of the page's floating panels (step 4: the game object inspector; later panels too). Panels dock
// in one column on the right side of the screen, below the minimap: the minimap keeps its corner, and the column
// starts under it (or at the top when the minimap is hidden by the user). The column's width is ui.panel_width_px
// (live). Each panel has a title bar with a collapse button (only the title bar stays) and a close button.
// Detaching a panel into a window of its own is for later; its place is here.
//
//   const panels = new PanelManager(settings, { dock, minimap })   dock: an empty element; minimap: its element
//   const panel = panels.open(id, { title, onClose })   the panel with this id, made or brought back
//   panel.body                     the element to fill
//   panel.setTitle(text), panel.setCollapsed(collapsed), panel.close()
//   panels.close(id)
//   panels.applySettings()         when the settings change
//
// Esc closes the panel opened last (onClose runs), unless the full-screen minimap is open (its Esc closes it) or a
// form field has the keyboard.

const GAP_PX = 8;

export class PanelManager {
  constructor(settings, { dock, minimap }) {
    Object.assign(this, { settings, dock, minimap });
    this.panels = new Map();   // id -> Panel, in the order opened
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

  open(id, { title, onClose = null }) {
    let panel = this.panels.get(id);
    if (panel === undefined) {
      panel = new Panel(this, id, onClose);
      this.panels.set(id, panel);
      this.dock.append(panel.element);
    } else {
      this.panels.delete(id);   // to the end: Esc closes it first
      this.panels.set(id, panel);
    }
    panel.setTitle(title);
    return panel;
  }

  close(id) {
    const panel = this.panels.get(id);
    if (panel === undefined) return;
    this.panels.delete(id);
    panel.element.remove();
    if (panel.onClose !== null) panel.onClose();
  }

  onKey(event) {
    if (event.key !== 'Escape' || this.panels.size === 0) return;
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (this.minimap.classList.contains('minimap-full')) return;
    this.close([...this.panels.keys()].at(-1));
  }
}

class Panel {
  constructor(manager, id, onClose) {
    Object.assign(this, { manager, id, onClose });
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
  }

  setTitle(text) {
    this.titleElement.textContent = text;
    this.titleElement.title = text;
  }

  setCollapsed(collapsed) {
    this.collapsed = collapsed;
    this.body.hidden = collapsed;
    this.element.classList.toggle('collapsed', collapsed);
    this.collapseButton.textContent = collapsed ? '▸' : '▾';
    this.collapseButton.title = collapsed ? 'Expand' : 'Collapse';
    this.collapseButton.setAttribute('aria-label', this.collapseButton.title);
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
