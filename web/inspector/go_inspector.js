// The game object inspector (step 4), read only: a right-click without a drag on a game object (camera/
// fly_camera.js onRightClick) selects it, outlines it (inspector/selection_outline.js) and shows what alpha-core
// holds for it in a panel docked on the right (panels/panel_manager.js), from GET /api/gameobjects/<spawn id>
// (app/spawns/routes.py). Nothing is written anywhere.
//
//   const inspector = new GoInspector({ view, panels, settings })
//   inspector.inspect(clientX, clientY)   a right-click: selects the game object there; a click on nothing
//                                         leaves the selection as it is
//   inspector.clear()                     no selection, panel closed (also Esc or the panel's close button, and
//                                         a map switch)
//   inspector.applySettings()
//
// What can be picked is the picker's rule (inspector/go_picker.js). The panel shows the spawn's identity, position,
// spawn fields, template summary with the type's data fields labelled as alpha-core reads them, the quests the
// object starts and ends, and the data issues this page has noted for it (issues/data_issues.js).

import { dataIssues } from '../issues/data_issues.js';
import { GoPicker } from './go_picker.js';
import { SelectionOutline } from './selection_outline.js';

const PANEL_ID = 'gameobject-inspector';

export class GoInspector {
  constructor({ view, panels, settings }) {
    Object.assign(this, { view, panels, settings });
    this.picker = new GoPicker();
    this.outline = new SelectionOutline(view.scene, settings);
    this.selected = null;   // {id, key, spawns}
    this.request = 0;       // the latest fetch, so an older answer never replaces a newer one
    view.onMapChange(() => this.clear());
  }

  applySettings() {
    this.outline.applySettings();
  }

  inspect(clientX, clientY) {
    const rect = this.view.canvas.getBoundingClientRect();
    const ndc = { x: ((clientX - rect.left) / rect.width) * 2 - 1, y: -((clientY - rect.top) / rect.height) * 2 + 1 };
    const found = this.picker.pick(this.view, ndc);
    if (found === null) return null;
    this.select(found);
    return found;
  }

  select(found) {
    const spawn = this.view.spawnStore.gameobjects.get(found.id);
    this.selected = { id: found.id, key: found.key };
    this.outline.show(found.box);
    const panel = this.panels.open(PANEL_ID, { title: titleOf(spawn, found.id), onClose: () => this.cleared() });
    panel.body.replaceChildren(note('Loading…'));
    const request = ++this.request;
    fetch(`/api/gameobjects/${found.id}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        return body;
      })
      .then((detail) => {
        if (request !== this.request) return;
        panel.setTitle(titleOf(detail.template, found.id));
        panel.body.replaceChildren(...this.sections(detail));
      })
      .catch((error) => {
        if (request !== this.request) return;
        panel.body.replaceChildren(note(`Could not read game object ${found.id}: ${error.message || error}`, 'error'),
          ...(spawn === undefined ? [] : [pageSection(spawn)]));
      });
  }

  clear() {
    this.panels.close(PANEL_ID);   // runs cleared() if it was open
    this.cleared();
  }

  cleared() {
    this.request += 1;
    this.selected = null;
    this.outline.hide();
  }

  // --- The panel's content ------------------------------------------------------------------

  sections(detail) {
    const template = detail.template;
    const display = detail.display;
    const [x, y, z] = detail.position;
    const coordinates = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
    const teleport = `.tel coords ${detail.map} ${coordinates} ${fixed(detail.orientation)}`;
    const identity = section('Identity', [
      ['Name', template === null ? missing('no gameobject_template row') : template.name || missing('(empty)')],
      ['Entry', String(detail.entry)],
      ['Spawn id', withCopy(String(detail.id), String(detail.id), 'Copy the spawn id')],
      ['Type', template === null ? '—' : `${template.type_name} (${template.type})`],
      ['Display id', template === null ? '—' : displayText(display)],
      ['Model', display === null ? '—' : modelText(display)],
    ]);
    const sent = detail.rotation.sent;
    const stored = detail.rotation.stored;
    const fromOrientation = stored[2] === 0 && stored[3] === 0;
    const position = section('Position', [
      ['Map', String(detail.map)],
      ['x, y, z', withCopy(coordinates, coordinates, 'Copy the coordinates')],
      ['Orientation', `${fixed(detail.orientation, 4)} rad (${fixed((detail.orientation * 180) / Math.PI, 1)}°)`],
      ['Rotation', stored.map((value) => fixed(value, 4)).join(', ')],
      ...(fromOrientation ? [['Rotation sent', `${sent.map((value) => fixed(value, 4)).join(', ')} (z and w from the `
        + 'orientation, as alpha-core sends it)']] : []),
      ['Teleport', withCopy(teleport, teleport, 'Copy a .tel command to this spot')],
    ]);
    const s = detail.spawn;
    const spawnRows = [
      ['Respawn', respawnText(s.respawn_min, s.respawn_max)],
      ['State', `${s.state_name} (${s.state})`],
      ['Anim progress', String(s.anim_progress)],
      ['Spawn flags', flagsText(s.flags, s.flag_names)],
      ['Visibility mod', s.visibility_mod === null ? '—' : String(s.visibility_mod)],
      ['Ignored', s.ignored ? 'yes (not in 0.5.3; drawn dimmed only with spawns.show_ignored)' : 'no'],
    ];
    for (const pool of s.pools) {
      spawnRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'entry'})`,
        `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance}${pool.flags
          ? `, flags ${pool.flags}` : ''})`]);
    }
    const parts = [identity, position, section('Spawn', spawnRows)];
    if (template !== null) parts.push(section('Template', this.templateRows(template)));
    parts.push(questSection(detail.quests), this.issueSection(detail));
    return parts;
  }

  templateRows(template) {
    const rows = [
      ['Size', String(template.size)],
      ['Flags', flagsText(template.flags, template.flag_names)],
      ['Faction', String(template.faction)],
    ];
    for (const field of template.data) {
      if (field.label !== null) rows.push([`${field.label} (data${field.index})`, String(field.value)]);
      else if (field.value !== 0) rows.push([`data${field.index}`, String(field.value)]);
    }
    if (template.min_gold !== 0 || template.max_gold !== 0) {
      rows.push(['Gold', `${template.min_gold}–${template.max_gold} copper`]);
    }
    if (template.script_name) rows.push(['Script', template.script_name]);
    return rows;
  }

  // What this page noted about the object: cases keyed by its spawn, and its model's load or animation problems.
  issueSection(detail) {
    const key = `g${detail.id}`;
    const model = detail.display !== null && detail.display.model !== null ? detail.display.model : null;
    const cases = dataIssues.list().filter((found) => found.key === key
      || (model !== null && String(found.key).includes(model)));
    const rows = cases.map((found) => [found.kind, found.detail === null ? '' : JSON.stringify(found.detail)]);
    return rows.length === 0 ? section('Data issues', [], 'None noted.') : section('Data issues', rows);
  }
}

// What the page's tile data says, when the server has no answer.
function pageSection(spawn) {
  const [x, y, z] = spawn.position;
  return section('From the loaded tile', [
    ['Name', spawn.name || '—'],
    ['Entry', String(spawn.entry)],
    ['Spawn id', String(spawn.id)],
    ['Type', String(spawn.type)],
    ['Display id', spawn.display === null ? '—' : String(spawn.display)],
    ['x, y, z', `${fixed(x)} ${fixed(y)} ${fixed(z)}`],
  ]);
}

function questSection(quests) {
  const list = (links) => (links.length === 0 ? 'none' : links.map((link) => `${link.quest} ${link.title === null
    ? '(not in quest_template)' : link.title}${link.ignored ? ' (ignored)' : ''}`).join('\n'));
  return section('Quests', [['Starts', list(quests.starts)], ['Ends', list(quests.ends)]]);
}

function titleOf(source, id) {
  const name = source !== undefined && source !== null && source.name ? source.name : 'Game object';
  return `${name} · ${id}`;
}

function displayText(display) {
  if (display.invisible) return '0 (none: the client draws nothing)';
  const kind = display.wmo ? ' (WMO)' : display.effect_only ? ' (effects only)' : '';
  return `${display.id}${kind}${display.model === null ? ' – not in 0.5.3' : ''}`;
}

function modelText(display) {
  if (display.model === null) return '—';
  const element = document.createElement('span');
  element.className = 'inspector-path';
  element.textContent = display.source || display.model;
  element.title = `cache: ${display.model}`;
  return element;
}

function respawnText(low, high) {
  const span = low === high ? `${low} s` : `${low}–${high} s`;
  return low < 0 || high < 0 ? `${span} (negative: not spawned at start)` : span;
}

function flagsText(value, names) {
  return value === 0 ? '0' : `${value} (0x${value.toString(16)}): ${names.join(', ')}`;
}

function fixed(value, digits = 3) {
  return Number(value).toFixed(digits).replace(/\.?0+$/, '') || '0';
}

function section(title, rows, empty = null) {
  const element = document.createElement('section');
  element.className = 'inspector-section';
  const heading = document.createElement('h3');
  heading.textContent = title;
  element.append(heading);
  if (rows.length === 0 && empty !== null) element.append(note(empty));
  const list = document.createElement('dl');
  for (const [label, value] of rows) {
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    if (typeof value === 'string') description.textContent = value;
    else description.append(value);
    list.append(term, description);
  }
  if (rows.length > 0) element.append(list);
  return element;
}

function missing(text) {
  const element = document.createElement('span');
  element.className = 'muted';
  element.textContent = text;
  return element;
}

function note(text, kind = 'muted') {
  const element = document.createElement('p');
  element.className = kind === 'error' ? 'inspector-error' : 'muted';
  element.textContent = text;
  return element;
}

function withCopy(text, copied, label) {
  const element = document.createElement('span');
  element.className = 'inspector-copy';
  const value = document.createElement('span');
  value.textContent = text;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Copy';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => {
    copy(copied).then(() => { button.textContent = 'Copied'; }, () => { button.textContent = 'Failed'; });
    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
  });
  element.append(value, button);
  return element;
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
