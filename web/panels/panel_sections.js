// How a panel's content is drawn (panels/panel_manager.js panel.show): a panel type supplies plain data, and only
// this file makes elements from it, so every panel looks the same.
//
//   renderSections(sections, { locked, notice }) -> [HTMLElement]
//     locked    null, or why nothing can be edited now (the change set's lock, edits/change_set.js: while playing,
//               "Press P to stop playing and edit"): a line above the sections says it (not with notice false: a
//               panel's tabs, the line is in its head), and every editable value shows as read only (its draft
//               value and unsaved mark kept), the reason in its tooltip
//     sections  [{title, rows: [[label, value]], empty?, note?, tone?, aside?, summary?, actions?, fold?, more?}]
//               title: the heading (null: none); empty: the text shown when there are no rows; note: a line under
//               the title; tone: 'template' sets the section apart (a frame of its own); aside: grey words at the
//               heading's right (a zone, "6 started · 7 ended"); summary: a line of what it is; actions: a bar of
//               buttons [{label, key?, title?, run, disabled?, danger?}] (key: the binding shown in the button)
//               fold: {id, hint?} the whole section folds ("▸ title — hint"), closed until opened; its state is
//               kept per id while the page lives, so redrawing a panel keeps it
//               more: {id, label, rows} a fold inside the section, after its rows
//               current: the section is what is selected (a path point's in its NPC's Path tab): set apart
//     value     a string, or {text, muted?, path?, title?, copy?, copyLabel?, actions?: [{label, title, run}]}
//               muted: grey; path: a file path in a fixed-width font; title: its tooltip; copy: the text a Copy
//               button puts on the clipboard; actions: small buttons after it (run(button) on a click)
//               pick: run() a click on the value selects what it names (a point in a path's list, a member of a
//               group); current: its row is the selected one (marked)
//               edit: the value can be edited in place (a click on it opens its editor; Enter or OK commits,
//               Esc or Cancel closes it): {kind, commit(value), ...} with kind
//                 'number'   {value, step?, min?, max?, unit?}
//                 'numbers'  {values, labels, step?}                          several numbers at once (x, y, z)
//                 'text'     {value, maxLength?, parse?(text) -> {value} | {error}, placeholder?}   parse: a typed
//                            value in human units (panels/units.js), its error a plain sentence under the field
//                 'select'   {value, options: [{value, label}], warning?}
//                 'list'     {items: [{value, label}], search(text), placeholder?}   commit(the values): remove with
//                            the x beside an item, add by searching
//                 'flags'    {value, bits: [{bit, label, disabled?}]}         a bitmask as checkboxes
//                 'checkbox' {value, label, warning?}
//                 'search'   {search(text) -> Promise<[{value, label}]>, placeholder?}   commit(the chosen item)
//               Live editing (one way for every panel): with preview(value) and endPreview() in the spec, every
//               valid value shows at once while editing (each input event; dropdowns, flags and checkboxes on
//               change; a search's highlighted result while browsing with the arrow keys or the mouse), after
//               `delay` ms of quiet for an expensive one (entry, display, model, equipment, mount); partial or
//               invalid input is not shown and marks the field until it parses. The edit ends, and is committed
//               as one undo step, on Enter, OK, leaving the field or picking a result; Esc (or Cancel) drops the
//               preview. Number fields step with the mouse wheel and the Up/Down keys by `stepSize` (else 1 for
//               whole numbers, 0.1 otherwise), x10 with Shift, /10 with Ctrl.
//               choice: {options: [{value, label}], value, commit(value)} the options as buttons side by side,
//               the current one pressed; a click commits at once (no editor to open)
//               toggle: {checked, label, change(checked)} a checkbox that acts at once (a view choice, not an edit:
//               never locked while playing)
//               pending: shown as an unsaved draft value; was: the saved value, in its tooltip
//               readOnly: a tooltip saying why it cannot be edited here (shown with a dotted mark: not a link)
//   Every panel's text can be selected and copied (Ctrl+C): a drag over an editable value selects its text
//   instead of opening its editor (a click that leaves text selected does not open it).
//   renderMessage(text, kind) -> HTMLElement               kind 'muted' (default) or 'error'
//   escapeInside(root) -> boolean   Esc, one layer at a time: an open result list closes first, then the edit in
//                                   progress is cancelled; false when nothing in root is active (the panel may close)
//   An open dropdown (<select>) closes on Esc by itself, before the page sees the key.

import { keymap } from '../input/keymap.js';

export function renderSections(sections, { locked = null, notice = true } = {}) {
  const rendered = sections.map((section) => renderSection(section, locked));
  if (locked === null || !notice) return rendered;
  const line = renderMessage(locked);
  line.className = 'panel-locked';
  return [line, ...rendered];
}

export function renderMessage(text, kind = 'muted') {
  const element = document.createElement('p');
  element.className = kind === 'error' ? 'inspector-error' : 'muted';
  element.textContent = text;
  return element;
}

const folds = new Map();   // fold id -> open, while the page lives

function renderSection(section, locked = null) {
  const { title = null, rows = [], empty = null, note = null, tone = null, aside = null, summary = null,
    actions = null, fold = null, more = null, current = false } = section;
  const element = document.createElement('section');
  element.className = `inspector-section${tone ? ` section-${tone}` : ''}${current ? ' section-current' : ''}`;
  let body = element;
  if (fold !== null) {
    const details = foldElement(fold.id, title, fold.hint);
    element.classList.add('section-folded');
    element.append(details);
    body = details;
  } else if (title !== null) {
    const heading = document.createElement('h3');
    heading.textContent = title;
    if (aside !== null) heading.append(asideElement(aside));
    element.append(heading);
  }
  if (summary !== null) {
    const line = renderMessage(summary);
    line.className = 'inspector-summary';
    body.append(line);
  }
  if (actions !== null) body.append(actionBar(actions, locked));
  if (note !== null) body.append(renderMessage(note));
  if (rows.length === 0) {
    if (empty !== null) body.append(renderMessage(empty));
  } else {
    body.append(rowList(rows, locked));
  }
  if (more !== null && more.rows.length > 0) {
    const details = foldElement(more.id, more.label, more.hint);
    details.classList.add('inspector-more');
    details.append(rowList(more.rows, locked));
    body.append(details);
  }
  return element;
}

function rowList(rows, locked) {
  const list = document.createElement('dl');
  for (const [label, value] of rows) {
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    description.append(renderValue(value, locked));
    if (value !== null && typeof value === 'object' && value.current) {
      term.classList.add('row-current');
      description.classList.add('row-current');
    }
    list.append(term, description);
  }
  return list;
}

function asideElement(text) {
  const element = document.createElement('span');
  element.className = 'inspector-aside';
  element.textContent = text;
  return element;
}

// A fold: closed until opened; its state kept per id (a redraw keeps it).
function foldElement(id, label, hint = null) {
  const details = document.createElement('details');
  details.className = 'inspector-fold';
  details.open = folds.get(id) === true;
  const head = document.createElement('summary');
  head.textContent = label;
  if (hint) {
    const more = document.createElement('span');
    more.className = 'muted';
    more.textContent = ` — ${hint}`;
    head.append(more);
  }
  details.append(head);
  details.addEventListener('toggle', () => folds.set(id, details.open));
  return details;
}

// The panel's action bar: the same actions as the context menu (edits/context_actions.js), each with its key.
function actionBar(actions, locked) {
  const bar = document.createElement('div');
  bar.className = 'inspector-actions';
  for (const action of actions) {
    if (action === 'separator') continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action.label;
    if (action.key) {
      const key = document.createElement('span');
      key.className = 'toolbar-key';
      key.textContent = action.key;
      button.append(key);
    }
    if (action.danger) button.classList.add('danger');
    const off = action.disabled || (locked !== null && action.edits);
    button.disabled = Boolean(off);
    button.title = action.title || (off && locked !== null ? locked : action.label);
    button.addEventListener('click', () => action.run(button));
    bar.append(button);
  }
  return bar;
}

// Options as buttons side by side; a click commits at once.
function choiceElement(value, locked) {
  const group = document.createElement('span');
  group.className = `inspector-choice${value.pending ? ' pending' : ''}`;
  group.setAttribute('role', 'radiogroup');
  for (const option of value.choice.options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = option.label;
    const on = option.value === value.choice.value;
    button.classList.toggle('on', on);
    button.setAttribute('aria-checked', String(on));
    button.setAttribute('role', 'radio');
    if (option.title) button.title = option.title;
    if (locked !== null) {
      button.disabled = true;
      button.title = locked;
    } else {
      button.addEventListener('click', () => { if (!on) value.choice.commit(option.value); });
    }
    group.append(button);
  }
  if (value.pending && value.was !== undefined) group.title = `Unsaved (saved: ${value.was})`;
  return group;
}

// A checkbox with its label; a click acts at once.
function toggleElement(value) {
  const label = document.createElement('label');
  label.className = 'inspector-toggle';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = value.toggle.checked;
  box.addEventListener('change', () => value.toggle.change(box.checked));
  label.append(box, document.createTextNode(` ${value.toggle.label}`));
  if (value.title) label.title = value.title;
  return label;
}

function renderValue(value, locked = null) {
  if (typeof value === 'string') return document.createTextNode(value);
  if (value.choice !== undefined) return choiceElement(value, locked);
  if (value.toggle !== undefined) return toggleElement(value);
  if (locked !== null && value.edit !== undefined) {   // editable, but not now
    const { edit: _, ...shown } = value;
    const element = renderValue({ ...shown, readOnly: locked });
    const text = element.matches('.read-only') ? element : element.querySelector('.read-only');
    if (value.pending && text !== null) {
      text.classList.add('pending');
      text.title = `${locked}. Unsaved${value.was === undefined ? '' : ` (saved: ${value.was})`}.`;
    }
    return element;
  }
  const text = document.createElement('span');
  text.textContent = value.text;
  if (value.muted) text.className = 'muted';
  if (value.path) text.className = 'inspector-path';
  if (value.title) text.title = value.title;
  if (value.edit !== undefined) makeEditable(text, value);
  else if (value.pick !== undefined) {
    text.classList.add('inspector-pick');
    text.setAttribute('role', 'button');
    text.tabIndex = 0;
    text.addEventListener('click', () => value.pick());
    text.addEventListener('keydown', (event) => { if (event.key === 'Enter') value.pick(); });
  } else if (value.readOnly) {
    text.classList.add('read-only');
    text.title = value.readOnly;
  }
  const buttons = [];
  if (value.id !== undefined && value.id !== null) buttons.push(idMark(value.id));
  if (value.copy !== undefined) buttons.push(copyButton(value.copy, value.copyLabel || 'Copy'));
  for (const action of value.actions || []) buttons.push(actionButton(action));
  if (buttons.length === 0) return text;
  const element = document.createElement('span');
  element.className = 'inspector-copy';
  element.append(text, ...buttons);
  return element;
}

// The stored number behind a named value, grey after it: never needed to choose, there to compare with the database.
function idMark(id) {
  const mark = document.createElement('span');
  mark.className = 'value-id';
  mark.textContent = String(id);
  mark.title = `Stored as ${id}`;
  return mark;
}

function actionButton({ label, title, run }) {
  const button = smallButton(label, title);
  button.addEventListener('click', () => run(button));
  return button;
}

function copyButton(copied, label) {
  const button = smallButton('Copy', label);
  button.addEventListener('click', () => {
    copyText(copied).then(() => { button.textContent = 'Copied'; }, () => { button.textContent = 'Failed'; });
    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
  });
  return button;
}

function smallButton(text, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.title = label;
  button.setAttribute('aria-label', label);
  return button;
}

// The clipboard API needs a secure page (https or localhost); over a plain LAN address the old way still works.
export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  return done ? Promise.resolve() : Promise.reject(new Error('copy refused'));
}

// --- Editing in place ------------------------------------------------------------------------------

const SEARCH_DELAY_MS = 200;

export function escapeInside(root) {
  const form = root.querySelector('.inline-editor');
  if (form === null || form.escape === undefined) return false;
  form.escape();
  return true;
}

function makeEditable(text, value) {
  text.classList.add('editable');
  if (value.pending) {
    text.classList.add('pending');
    text.title = `Unsaved${value.was === undefined ? '' : ` (saved: ${value.was})`}. Click to edit.`;
  } else if (!text.title) {
    text.title = 'Click to edit';
  }
  text.tabIndex = 0;
  const open = (ready = false) => openEditor(text, value.edit, ready);
  text.addEventListener('click', () => {
    const selection = window.getSelection();
    if (selection !== null && selection.toString() !== '') return;   // the text was selected (to copy it)
    open();
  });
  text.addEventListener('keydown', (event) => { if (event.key === 'Enter') open(); });
  if (value.edit.autoOpen === true) requestAnimationFrame(() => { if (text.isConnected) open(true); });   // ready to type
}

// ready: opened by itself (a new object's first field) rather than by a click; it holds the keys only
// until the person turns to the world (see holdUntilTheWorld).
function openEditor(text, edit, ready = false) {
  const form = document.createElement('span');
  form.className = ready ? 'inline-editor ready' : 'inline-editor';
  const live = livePreview(edit);
  let done = false;
  let letGo = () => {};
  const finish = (item) => {
    if (done) return;
    done = true;
    letGo();
    live.stop();
    form.replaceWith(text);
    if (edit.endPreview) edit.endPreview();
    if (item !== undefined) edit.commit(item);
  };
  const read = buildEditor(form, edit, (item) => finish(item), live);
  const ok = editorButton('OK', 'Keep this value in the draft (Enter)');
  const cancel = editorButton('Cancel', 'Close without a change (Esc)');
  if (edit.kind !== 'search') form.append(ok);   // a search commits by picking a result
  form.append(cancel);
  const commit = () => {
    const result = read();
    if (result.error) { markInvalid(form, result.error); return false; }
    finish(result.value);
    return true;
  };
  ok.addEventListener('click', () => commit());
  cancel.addEventListener('click', () => finish(undefined));
  // One layer per Esc: the result list of a search (and its preview), then the edit.
  form.escape = () => {
    const select = form.querySelector('select');
    if (select !== null && select.dataset.open === 'true') {   // the dropdown's own Esc closed it: only that
      select.dataset.open = 'false';
      return;
    }
    const results = form.querySelector('.inline-results');
    if (results !== null && results.childElementCount > 0) {
      results.replaceChildren();
      live.revert();
      const input = form.querySelector('input[type="search"]');
      if (input !== null) input.focus();
      return;
    }
    finish(undefined);
  };
  form.addEventListener('keydown', (event) => {
    if (keymap.matches('escape', event)) { event.preventDefault(); event.stopPropagation(); form.escape(); }
    if (event.key === 'Enter' && edit.kind !== 'search' && !(edit.kind === 'list'
      && event.target.type === 'search')) { event.preventDefault(); commit(); }
  });
  // Leaving the field ends the edit: a valid value is kept, else (and for a search not picked) nothing changes.
  form.addEventListener('focusout', (event) => {
    if (done || (event.relatedTarget !== null && form.contains(event.relatedTarget))) return;
    setTimeout(() => {
      if (done || form.contains(document.activeElement)) return;
      if (edit.kind === 'search' || !commit()) finish(undefined);
    }, 0);
  });
  text.replaceWith(form);
  const first = form.querySelector('input, select');
  if (first !== null) { first.focus(); if (first.select) first.select(); }
  if (ready && first !== null) {
    letGo = holdUntilTheWorld(form, first, edit.kind === 'search' ? () => finish(undefined)
      : () => { if (!commit()) finish(undefined); }, finish, edit.kind !== 'search');
  }
}

// A field that opened by itself lets go as soon as the person turns to the world: a press outside the panels,
// dialogs and menus (a click or drag in 3D or on the map, a right-drag look) ends the edit as leaving the field
// does, and a
// flying key pressed before anything was typed closes it without a change, so flying starts at once (the
// keymap already counts the key as held) - not in a search, where every letter is a name's. Returns the
// function that removes the listeners.
function holdUntilTheWorld(form, input, leave, finish, flying) {
  const start = input.value;
  const touched = () => input.value !== start;
  const press = (event) => {
    // the world only: a press in a panel, dialog or menu moves the focus as any press does (focusout above)
    if (!(event.target instanceof Element) || event.target.closest('.dock-panel, .dialog-backdrop, .context-menu')) return;
    if (touched()) leave(); else finish(undefined);
  };
  const key = (event) => {
    if (!flying || touched() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length !== 1 || !keymap.heldCodes().has(event.code)) return;   // Shift alone is no flying
    event.preventDefault();   // not typed into the field
    finish(undefined);
  };
  window.addEventListener('pointerdown', press, true);
  input.addEventListener('keydown', key);
  return () => {
    window.removeEventListener('pointerdown', press, true);
    input.removeEventListener('keydown', key);
  };
}

// The live preview of one edit: show(value) now, or after the spec's delay of quiet for an expensive field;
// revert() drops it (the value before the edit shows again); stop() cancels a waiting one.
function livePreview(edit) {
  let timer = null;
  const start = JSON.stringify(edit.kind === 'numbers' ? edit.values : edit.value);
  const now = (value) => {
    if (!edit.preview) return;
    if (JSON.stringify(value) === start) { if (edit.endPreview) edit.endPreview(); return; }
    edit.preview(value);
  };
  return {
    show(value) {
      clearTimeout(timer);
      if ((edit.delay || 0) > 0) timer = setTimeout(() => now(value), edit.delay);
      else now(value);
    },
    revert() {
      clearTimeout(timer);
      if (edit.endPreview) edit.endPreview();
    },
    stop() {
      clearTimeout(timer);
    },
  };
}

function markInvalid(form, error) {
  form.dataset.error = error;
  form.title = error;
  form.classList.add('invalid');
}

function markValid(form) {
  delete form.dataset.error;
  form.title = '';
  form.classList.remove('invalid');
}

// Fills the form with the kind's inputs; answers read() -> {value} or {error}. Every change previews (live).
function buildEditor(form, edit, pick, live) {
  const onInput = (element, read, event = 'input') => element.addEventListener(event, () => {
    const result = read();
    // invalid: marked, and no preview (the value before the edit shows, not the last one that parsed)
    if (result.error) { markInvalid(form, result.error); live.revert(); return; }
    markValid(form);
    live.show(result.value);
  });
  if (edit.kind === 'number') {
    const input = numberInput(edit.value, edit);
    form.append(input);
    if (edit.unit) form.append(unit(edit.unit));
    const read = () => readNumber(input, edit);
    onInput(input, read);
    return read;
  }
  if (edit.kind === 'numbers') {
    const inputs = edit.values.map((value, index) => {
      const input = numberInput(value, edit);
      input.setAttribute('aria-label', edit.labels[index]);
      input.title = edit.labels[index];
      form.append(input);
      return input;
    });
    const read = () => {
      const values = [];
      for (const input of inputs) {
        const one = readNumber(input, edit);
        if (one.error) return one;
        values.push(one.value);
      }
      return { value: values };
    };
    for (const input of inputs) onInput(input, read);
    return read;
  }
  if (edit.kind === 'text') {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'inline-text';
    input.value = edit.value;
    if (edit.maxLength) input.maxLength = edit.maxLength;
    if (edit.placeholder) input.placeholder = edit.placeholder;
    form.append(input);
    if (edit.parse === undefined) {
      const read = () => ({ value: input.value });
      onInput(input, read);
      return read;
    }
    // a value in human units: its error, a plain sentence, under the field while it does not parse
    const problem = document.createElement('span');
    problem.className = 'inline-warning';
    form.append(problem);
    const read = () => {
      const result = edit.parse(input.value);
      problem.textContent = result.error ?? '';
      return result;
    };
    onInput(input, read);
    return read;
  }
  if (edit.kind === 'list') {
    let values = edit.items.map((item) => item.value);
    const labels = new Map(edit.items.map((item) => [item.value, item.label]));
    const list = document.createElement('span');
    list.className = 'inline-list';
    const draw = () => list.replaceChildren(...(values.length === 0 ? [unit('none')] : values.map((value) => {
      const row = document.createElement('span');
      row.className = 'inline-list-item';
      const remove = editorButton('×', `Remove ${labels.get(value) || value}`);
      remove.addEventListener('click', () => { values = values.filter((other) => other !== value); draw(); });
      row.append(`${labels.get(value) || value} `, remove);
      return row;
    })));
    draw();
    form.append(list);
    searchInto(form, edit, (item) => {
      if (!values.includes(item.value)) values = [...values, item.value];
      labels.set(item.value, item.label);
      draw();
    });
    return () => ({ value: values });
  }
  if (edit.kind === 'select') {
    const select = document.createElement('select');
    // Whether its dropdown is open (an Esc then closes only the dropdown): opened by a press or Space/Alt+Down,
    // closed by a choice, Enter or leaving it. Firefox hands that Esc to the page as well.
    select.dataset.open = 'false';
    const shut = () => { select.dataset.open = 'false'; };
    select.addEventListener('pointerdown', () => { select.dataset.open = select.dataset.open === 'true' ? 'false' : 'true'; });
    select.addEventListener('keydown', (event) => {
      if (event.key === ' ' || (event.altKey && event.key === 'ArrowDown')) select.dataset.open = 'true';
      else if (event.key === 'Enter') shut();
    });
    select.addEventListener('change', shut);
    select.addEventListener('blur', shut);
    // a stored value outside the known set stays choosable as it is
    const options = edit.options.some((option) => option.value === edit.value) ? edit.options
      : [{ value: edit.value, label: `Unknown (${edit.value})` }, ...edit.options];
    for (const option of options) {
      const element = document.createElement('option');
      element.value = String(option.value);
      element.textContent = option.label;
      element.title = option.title || `Stored as ${option.value}`;
      element.selected = option.value === edit.value;
      select.append(element);
    }
    form.append(select);
    if (edit.warning) {
      const warning = document.createElement('span');
      warning.className = 'inline-warning';
      warning.textContent = edit.warning;
      form.append(warning);
    }
    const read = () => ({ value: options[select.selectedIndex].value });
    onInput(select, read, 'change');
    return read;
  }
  if (edit.kind === 'flags') {
    const boxes = edit.bits.map(({ bit, label, disabled }) => {
      const row = document.createElement('label');
      row.className = 'inline-flag';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = (edit.value & bit) !== 0;
      box.disabled = disabled === true && !box.checked;
      row.append(box, ` ${label}`);
      form.append(row);
      return { bit, box };
    });
    const read = () => ({ value: boxes.reduce((sum, { bit, box }) => (box.checked ? sum | bit : sum), 0) });
    for (const { box } of boxes) onInput(box, read, 'change');
    return read;
  }
  if (edit.kind === 'checkbox') {
    const row = document.createElement('label');
    row.className = 'inline-flag';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = edit.value;
    row.append(box, ` ${edit.label}`);
    form.append(row);
    if (edit.warning) {
      const warning = document.createElement('span');
      warning.className = 'inline-warning';
      warning.textContent = edit.warning;
      form.append(warning);
    }
    const read = () => ({ value: box.checked });
    onInput(box, read, 'change');
    return read;
  }
  if (edit.kind === 'search') {
    searchInto(form, edit, pick, live);
    return () => ({ error: 'pick one of the results' });
  }
  throw new Error(`no editor for ${edit.kind}`);
}

// A search box and its result list in the form; pick(item) for the one clicked or chosen with Enter (the
// highlighted one, else the first). With live
// (a single value's search), the highlighted result previews: Up/Down or the mouse move the highlight.
function searchInto(form, edit, pick, live = null) {
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = edit.placeholder || 'Name or number';
  const list = document.createElement('span');
  list.className = 'inline-results';
  form.append(input, list);
  let timer = null;
  let asked = 0;
  let items = [];
  let highlighted = -1;
  const highlight = (index) => {
    highlighted = index;
    [...list.querySelectorAll('.inline-result')].forEach((button, i) => button.classList.toggle('highlighted', i === index));
    if (live !== null && index >= 0) live.show(items[index]);
  };
  const choose = (item) => { list.replaceChildren(); items = []; input.value = ''; pick(item); };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const question = ++asked;
      const text = input.value.trim();
      if (text === '') { list.replaceChildren(); items = []; return; }
      edit.search(text).then((found) => {
        if (question !== asked) return;
        items = found;
        highlighted = -1;
        list.replaceChildren(...(found.length === 0 ? [unit('nothing found')] : found.map((item, index) => {
          const button = editorButton(item.label, item.id === undefined ? item.label : `${item.label} (${item.id})`);
          button.className = 'inline-result';
          if (item.id !== undefined) button.append(idMark(item.id));
          button.addEventListener('pointerenter', () => highlight(index));
          button.addEventListener('click', () => choose(item));
          return button;
        })));
      }, (error) => { list.replaceChildren(unit(String(error.message || error))); });
    }, SEARCH_DELAY_MS);
  });
  input.addEventListener('keydown', (event) => {
    if (items.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlight((highlighted + step + items.length) % items.length);
    } else if (event.key === 'Enter') {   // the highlighted result, else the first
      event.preventDefault();
      event.stopPropagation();
      choose(items[highlighted >= 0 ? highlighted : 0]);
    }
  });
}

// A number input that also steps by the wheel and Up/Down (stepSize; x10 with Shift, /10 with Ctrl), each step an
// input event (so it previews).
function numberInput(value, edit) {
  const input = document.createElement('input');
  input.type = 'number';
  input.value = String(value);
  input.step = String(edit.step ?? 'any');
  if (edit.min !== undefined) input.min = String(edit.min);
  if (edit.max !== undefined) input.max = String(edit.max);
  const step = (direction, event) => {
    const whole = edit.step === 1;
    let size = edit.stepSize ?? (whole ? 1 : 0.1);
    if (keymap.modifier('field.coarse', event)) size *= 10;   // Shift (input/keymap.js)
    if (keymap.modifier('field.fine', event)) size /= 10;     // Ctrl
    if (whole) size = Math.max(1, Math.round(size));
    const current = Number(input.value);
    let next = (Number.isFinite(current) && input.value.trim() !== '' ? current : Number(value)) + direction * size;
    if (edit.min !== undefined) next = Math.max(edit.min, next);
    if (edit.max !== undefined) next = Math.min(edit.max, next);
    input.value = String(Number(next.toFixed(6)));   // only floating-point noise away: the value keeps its digits
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input.addEventListener('keydown', (event) => {
    const up = keymap.keyIs('field.step_up', event);
    if (!up && !keymap.keyIs('field.step_down', event)) return;
    event.preventDefault();   // not the browser's own step
    step(up ? 1 : -1, event);
  });
  input.addEventListener('wheel', (event) => {
    if (document.activeElement !== input) return;   // the page scrolls unless the field is being edited
    event.preventDefault();
    step(event.deltaY < 0 ? 1 : -1, event);
  }, { passive: false });
  return input;
}

function readNumber(input, edit) {
  const value = Number(input.value);
  if (input.value.trim() === '' || !Number.isFinite(value)) return { error: 'a number' };
  if (edit.min !== undefined && value < edit.min) return { error: `at least ${edit.min}` };
  if (edit.max !== undefined && value > edit.max) return { error: `at most ${edit.max}` };
  if (edit.step === 1 && !Number.isInteger(value)) return { error: 'a whole number' };
  return { value };
}

function unit(text) {
  const element = document.createElement('span');
  element.className = 'muted';
  element.textContent = text;
  return element;
}

function editorButton(text, label) {
  const button = smallButton(text, label);
  button.classList.add('inline-button');
  return button;
}
