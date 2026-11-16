// How a panel's content is drawn (panels/panel_manager.js panel.show): a panel type supplies plain data, and only
// this file makes elements from it, so every panel looks the same.
//
//   renderSections(sections) -> [HTMLElement]
//     sections  [{title, rows: [[label, value]], empty?}]   empty: the text shown when there are no rows
//     value     a string, or {text, muted?, path?, title?, copy?, copyLabel?, actions?: [{label, title, run}]}
//               muted: grey; path: a file path in a fixed-width font; title: its tooltip; copy: the text a Copy
//               button puts on the clipboard; actions: small buttons after it (run(button) on a click)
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
