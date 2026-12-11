// The page's toolbar (step 4): a compact row of buttons in the top-left bar, in its style. Other parts add their
// buttons and small status texts; the toolbar only draws them and keeps them enabled or not.
//
//   const toolbar = new Toolbar(container)
//   toolbar.addButton({ id, label, title, run, enabled, pressed })   enabled() -> boolean, asked on every refresh();
//                                                           pressed() -> boolean: a mode button, lit while on
//   toolbar.addStatus({ id, text })                         text() -> string, asked on every refresh()
//   toolbar.addLink({ id, label, title })                   a link, hidden until setLink gives it an address
//   toolbar.setLink(id, { href, label, title } | null)
//   toolbar.addSeparator()
//   toolbar.refresh()                                       after anything the buttons depend on changed
//   toolbar.button(id) -> HTMLButtonElement

export class Toolbar {
  constructor(container) {
    this.container = container;
    container.classList.add('toolbar');
    container.setAttribute('role', 'toolbar');
    this.buttons = new Map();   // id -> {element, enabled}
    this.statuses = [];         // [{element, text}]
  }

  addButton({ id, label, title, run, enabled = () => true, pressed = null }) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.title = title;
    element.setAttribute('aria-label', title);
    element.addEventListener('click', () => { if (enabled()) run(); });
    this.container.append(element);
    this.buttons.set(id, { element, enabled, pressed });
    this.refresh();
    return element;
  }

  addStatus({ id, text }) {
    const element = document.createElement('span');
    element.className = 'toolbar-status';
    element.dataset.id = id;
    element.setAttribute('aria-live', 'polite');
    this.container.append(element);
    this.statuses.push({ element, text });
    this.refresh();
    return element;
  }

  addLink({ id, label, title }) {
    const element = document.createElement('a');
    element.className = 'toolbar-link';
    element.textContent = label;
    element.title = title;
    element.hidden = true;
    element.setAttribute('download', '');
    this.container.append(element);
    (this.links || (this.links = new Map())).set(id, element);
    return element;
  }

  setLink(id, link) {
    const element = this.links.get(id);
    element.hidden = link === null;
    if (link === null) return;
    element.href = link.href;
    if (link.label) element.textContent = link.label;
    if (link.title) element.title = link.title;
  }

  addSeparator() {
    const element = document.createElement('span');
    element.className = 'toolbar-separator';
    element.setAttribute('aria-hidden', 'true');
    this.container.append(element);
  }

  button(id) {
    const found = this.buttons.get(id);
    return found === undefined ? null : found.element;
  }

  refresh() {
    for (const { element, enabled, pressed } of this.buttons.values()) {
      element.disabled = !enabled();
      if (pressed === null) continue;
      const on = pressed() === true;
      if (element.classList.contains('on') !== on) {
        element.classList.toggle('on', on);
        element.setAttribute('aria-pressed', String(on));
      }
    }
    for (const { element, text } of this.statuses) element.textContent = text();
  }
}
