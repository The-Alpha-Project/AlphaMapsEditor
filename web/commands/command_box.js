// The command box in the lower left corner, on the 3D view and over the full-screen map alike: Enter opens it,
// Enter sends the line to the Commands owner (a line without a dot is a search: search/search_commands.js) (and closes the box, as a game chat does), Esc
// closes it. While open, the input has the focus, so every other key handler
// ignores the keys (they all skip events typed into an input). Up and down
// walk the history of sent lines. Output lines show above the box for
// ui.command_output_seconds, open or not; their text can be selected and copied (Ctrl+C), and none leaves while
// the pointer is over them or a selection is inside them. On every page load a short welcome
// says how to open the box and that .help lists the commands.
//
//   new CommandBox(document.body, commands, settings)

import { keymap } from '../input/keymap.js';

const HISTORY = 100;
const WELCOME = [
  'Welcome to AlphaMapsEdit.',
  'Press Enter to type a command; .help lists the commands (e.g. .tel goldshire).',
];

export class CommandBox {
  constructor(parent, commands, settings) {
    this.commands = commands;
    this.settings = settings;
    this.history = [];
    this.position = 0;   // index into history while walking it; history.length = the line being typed
    this.output = element('div', 'command-output');
    this.input = element('input', 'command-input');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', 'Command (Enter sends, Esc closes)');
    this.input.placeholder = '.help — or type to search (? for the syntax)';
    this.box = element('div', 'command-box');
    this.box.append(this.output, this.input);
    this.input.hidden = true;
    parent.append(this.box);
    keymap.on('command.open', (event) => this.onWindowKey(event));   // Enter (input/keymap.js)
    this.input.addEventListener('keydown', (event) => this.onInputKey(event));
    this.input.addEventListener('blur', () => this.close());
    this.show(WELCOME.map((text) => ({ text, kind: 'welcome' })));
  }

  get isOpen() {
    return !this.input.hidden;
  }

  // The keymap's command.open (not while typing: input/keymap.js) -> whether it opened the box.
  onWindowKey(event) {
    if (this.isOpen) return false;
    const tag = event.target && event.target.tagName;
    // A focused button takes Enter itself, except the map's and the search list's (they only show things).
    if (tag === 'BUTTON' && !event.target.closest('.minimap, .search-results, .minimap-quests')) return false;
    this.open();
    return true;
  }

  // Keys inside the box: Enter sends (the box's own: an input's Enter), the keymap's escape closes, its
  // command.history_back / _on walk the history.
  onInputKey(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      const line = this.input.value;
      this.close();
      if (line.trim() !== '') this.send(line);
    } else if (keymap.matches('escape', event)) {
      event.preventDefault();
      this.close();
    } else if (keymap.matches('command.history_back', event) || keymap.matches('command.history_on', event)) {
      event.preventDefault();
      this.walk(keymap.matches('command.history_back', event) ? -1 : 1);
    }
  }

  open() {
    this.input.hidden = false;
    this.input.value = '';
    this.position = this.history.length;
    this.input.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.input.hidden = true;
    this.input.blur();
  }

  walk(step) {
    this.position = Math.min(Math.max(this.position + step, 0), this.history.length);
    this.input.value = this.position < this.history.length ? this.history[this.position] : '';
    this.input.setSelectionRange(this.input.value.length, this.input.value.length);
  }

  async send(line) {
    if (this.history[this.history.length - 1] !== line) this.history.push(line);
    if (this.history.length > HISTORY) this.history.shift();
    this.show([{ text: line, kind: 'echo' }]);
    this.show(await this.commands.run(line));
  }

  show(lines) {
    const seconds = this.settings.value('ui.command_output_seconds');
    for (const line of lines) {
      const row = element(line.kind === 'caret' ? 'pre' : 'div', `command-line command-${line.kind}`);
      row.textContent = line.text;
      if (line.action) row.addEventListener('click', () => line.action());
      this.output.append(row);
      this.expire(row, seconds * 1000);
    }
    while (this.output.childElementCount > 40) this.output.firstElementChild.remove();
  }

  // A line leaves after `ms`, but not while it is being read or copied: then it is looked at again a second later.
  expire(row, ms) {
    setTimeout(() => {
      const selection = window.getSelection();
      const selecting = selection !== null && !selection.isCollapsed && this.output.contains(selection.anchorNode);
      if (this.output.matches(':hover') || selecting) this.expire(row, 1000);
      else row.remove();
    }, ms);
  }
}

function element(tag, className) {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}
