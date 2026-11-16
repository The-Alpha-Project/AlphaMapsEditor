// How a panel's content is drawn (panels/panel_manager.js panel.show): a panel type supplies plain data, and only
// this file makes elements from it, so every panel looks the same.
//
//   renderSections(sections) -> [HTMLElement]
//     sections  [{title, rows: [[label, value]], empty?}]   empty: the text shown when there are no rows
//     value     a string, or {text, muted?, path?, title?, copy?, copyLabel?, actions?: [{label, title, run}]}
//               muted: grey; path: a file path in a fixed-width font; title: its tooltip; copy: the text a Copy
//               button puts on the clipboard; actions: small buttons after it (run(button) on a click)
//               edit: the value can be edited in place (a click on it opens its editor; Enter or OK commits,
//               Esc or Cancel closes it): {kind, commit(value), ...} with kind
//                 'number'   {value, step?, min?, max?, unit?}
//                 'numbers'  {values, labels, step?}                          several numbers at once (x, y, z)
//                 'select'   {value, options: [{value, label}]}
//                 'flags'    {value, bits: [{bit, label, disabled?}]}         a bitmask as checkboxes
//                 'checkbox' {value, label, warning?}
//                 'search'   {search(text) -> Promise<[{value, label}]>, placeholder?}   commit(the chosen item)
//               pending: shown as an unsaved draft value; was: the saved value, in its tooltip
//   renderMessage(text, kind) -> HTMLElement               kind 'muted' (default) or 'error'

export function renderSections(sections) {
  return sections.map(renderSection);
}

export function renderMessage(text, kind = 'muted') {
  const element = document.createElement('p');
  element.className = kind === 'error' ? 'inspector-error' : 'muted';
  element.textContent = text;
  return element;
}

function renderSection({ title, rows, empty = null }) {
  const element = document.createElement('section');
  element.className = 'inspector-section';
  const heading = document.createElement('h3');
  heading.textContent = title;
  element.append(heading);
  if (rows.length === 0) {
    if (empty !== null) element.append(renderMessage(empty));
    return element;
  }
  const list = document.createElement('dl');
  for (const [label, value] of rows) {
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    description.append(renderValue(value));
    list.append(term, description);
  }
  element.append(list);
  return element;
}

function renderValue(value) {
  if (typeof value === 'string') return document.createTextNode(value);
  const text = document.createElement('span');
  text.textContent = value.text;
  if (value.muted) text.className = 'muted';
  if (value.path) text.className = 'inspector-path';
  if (value.title) text.title = value.title;
  if (value.edit !== undefined) makeEditable(text, value);
  const buttons = [];
  if (value.copy !== undefined) buttons.push(copyButton(value.copy, value.copyLabel || 'Copy'));
  for (const action of value.actions || []) buttons.push(actionButton(action));
  if (buttons.length === 0) return text;
  const element = document.createElement('span');
  element.className = 'inspector-copy';
  element.append(text, ...buttons);
  return element;
}

function actionButton({ label, title, run }) {
  const button = smallButton(label, title);
  button.addEventListener('click', () => run(button));
  return button;
}

function copyButton(copied, label) {
  const button = smallButton('Copy', label);
  button.addEventListener('click', () => {
    copy(copied).then(() => { button.textContent = 'Copied'; }, () => { button.textContent = 'Failed'; });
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
function copy(text) {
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

function makeEditable(text, value) {
  text.classList.add('editable');
  if (value.pending) {
    text.classList.add('pending');
    text.title = `Unsaved${value.was === undefined ? '' : ` (saved: ${value.was})`}. Click to edit.`;
  } else if (!text.title) {
    text.title = 'Click to edit';
  }
  text.tabIndex = 0;
  const open = () => openEditor(text, value.edit);
  text.addEventListener('click', open);
  text.addEventListener('keydown', (event) => { if (event.key === 'Enter') open(); });
}

function openEditor(text, edit) {
  const form = document.createElement('span');
  form.className = 'inline-editor';
  const read = buildEditor(form, edit, (item) => finish(item));
  const ok = editorButton('OK', 'Keep this value in the draft (Enter)');
  const cancel = editorButton('Cancel', 'Close without a change (Esc)');
  if (edit.kind !== 'search') form.append(ok);
  form.append(cancel);
  const finish = (item) => {
    form.replaceWith(text);
    if (item !== undefined) edit.commit(item);
  };
  ok.addEventListener('click', () => {
    const result = read();
    if (result.error) { form.dataset.error = result.error; form.title = result.error; return; }
    finish(result.value);
  });
  cancel.addEventListener('click', () => finish(undefined));
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); finish(undefined); }
    if (event.key === 'Enter' && edit.kind !== 'search') { event.preventDefault(); ok.click(); }
  });
  text.replaceWith(form);
  const first = form.querySelector('input, select');
  if (first !== null) { first.focus(); if (first.select) first.select(); }
}

// Fills the form with the kind's inputs; answers read() -> {value} or {error}.
function buildEditor(form, edit, pick) {
  if (edit.kind === 'number') {
    const input = numberInput(edit.value, edit);
    form.append(input);
    if (edit.unit) form.append(unit(edit.unit));
    return () => readNumber(input, edit);
  }
  if (edit.kind === 'numbers') {
    const inputs = edit.values.map((value, index) => {
      const input = numberInput(value, edit);
      input.setAttribute('aria-label', edit.labels[index]);
      input.title = edit.labels[index];
      form.append(input);
      return input;
    });
    return () => {
      const values = [];
      for (const input of inputs) {
        const read = readNumber(input, edit);
        if (read.error) return read;
        values.push(read.value);
      }
      return { value: values };
    };
  }
  if (edit.kind === 'select') {
    const select = document.createElement('select');
    for (const option of edit.options) {
      const element = document.createElement('option');
      element.value = String(option.value);
      element.textContent = option.label;
      element.selected = option.value === edit.value;
      select.append(element);
    }
    form.append(select);
    return () => ({ value: edit.options[select.selectedIndex].value });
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
    return () => ({ value: boxes.reduce((sum, { bit, box }) => (box.checked ? sum | bit : sum), 0) });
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
    return () => ({ value: box.checked });
  }
  if (edit.kind === 'search') {
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = edit.placeholder || 'Name or number';
    const list = document.createElement('span');
    list.className = 'inline-results';
    form.append(input, list);
    let timer = null;
    let asked = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const question = ++asked;
        const text = input.value.trim();
        if (text === '') { list.replaceChildren(); return; }
        edit.search(text).then((items) => {
          if (question !== asked) return;
          list.replaceChildren(...(items.length === 0 ? [unit('nothing found')] : items.map((item) => {
            const button = editorButton(item.label, item.label);
            button.className = 'inline-result';
            button.addEventListener('click', () => pick(item));
            return button;
          })));
        }, (error) => { list.replaceChildren(unit(String(error.message || error))); });
      }, SEARCH_DELAY_MS);
    });
    return () => ({ error: 'pick one of the results' });
  }
  throw new Error(`no editor for ${edit.kind}`);
}

function numberInput(value, edit) {
  const input = document.createElement('input');
  input.type = 'number';
  input.value = String(value);
  input.step = String(edit.step ?? 'any');
  if (edit.min !== undefined) input.min = String(edit.min);
  if (edit.max !== undefined) input.max = String(edit.max);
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
