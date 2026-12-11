// The page's modal dialogs (step 4.5a: the delete confirmation), one at a time, in the panels' look: a title, a
// message, an optional list, and buttons. Esc and a click outside answer 'cancel'.
//
//   const dialogs = new Dialogs(panels)                         panels: the PanelManager (its Esc comes first)
//   const answer = await dialogs.ask({ title, message, items?, buttons: [{label, value, kind?}] })
//       kind 'danger' or 'primary' marks a button; the first button not 'cancel' has the keyboard (Enter)
//   const { value, text } = await dialogs.ask({ ..., field: { placeholder, rows } })   with a text box (a paste):
//       it has the keyboard; the answer carries its text

export class Dialogs {
  constructor(panels) {
    this.open = null;   // {root, done}
    panels.onEscape(() => {
      if (this.open === null) return false;
      this.open.done('cancel');
      return true;
    });
  }

  ask({ title, message, items = [], buttons, field = null }) {
    if (this.open !== null) this.open.done('cancel');
    return new Promise((resolve) => {
      const root = document.createElement('div');
      root.className = 'dialog-backdrop';
      const box = document.createElement('section');
      box.className = 'dialog';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      const heading = document.createElement('h2');
      heading.textContent = title;
      const text = document.createElement('p');
      text.textContent = message;
      box.append(heading, text);
      if (items.length > 0) {
        const list = document.createElement('ul');
        for (const item of items) {
          const row = document.createElement('li');
          row.textContent = item;
          list.append(row);
        }
        box.append(list);
      }
      let fieldBox = null;
      if (field !== null) {
        fieldBox = document.createElement('textarea');
        fieldBox.className = 'wowhead-paste dialog-field';
        fieldBox.rows = field.rows ?? 8;
        fieldBox.placeholder = field.placeholder ?? '';
        fieldBox.spellcheck = false;
        box.append(fieldBox);
      }
      const bar = document.createElement('div');
      bar.className = 'dialog-buttons';
      const done = (value) => {
        if (this.open === null || this.open.root !== root) return;
        this.open = null;
        root.remove();
        resolve(fieldBox === null ? value : { value, text: fieldBox.value });
      };
      for (const { label, value, kind } of buttons) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.dataset.value = value;
        if (kind) button.classList.add(`dialog-${kind}`);
        button.addEventListener('click', () => done(value));
        bar.append(button);
      }
      box.append(bar);
      root.append(box);
      root.addEventListener('pointerdown', (event) => { if (event.target === root) done('cancel'); });
      // Enter answers with the focused button (the default one first) itself: not left to the browser's activation
      // (headless Waterfox, whose page never has the window's focus, gave none) nor to the page's keys behind it.
      root.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || event.target.tagName !== 'BUTTON') return;
        event.preventDefault();
        event.stopPropagation();
        done(event.target.dataset.value);
      });
      document.body.append(root);
      this.open = { root, done };
      const first = [...bar.querySelectorAll('button')].find((b) => b.dataset.value !== 'cancel');
      if (fieldBox !== null) fieldBox.focus();
      else if (first) first.focus();
    });
  }
}
