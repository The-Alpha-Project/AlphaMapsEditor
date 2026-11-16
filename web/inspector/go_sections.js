// A game object panel's content (the GO inspector, step 4): sections as plain data for panels/panel_sections.js,
// from GET /api/gameobjects/<spawn id> (app/spawns/routes.py gameobject_detail_document). No elements here.
//
//   goTitle(source, id) -> string                  source: the detail's template or the tile's spawn
//   goSections(detail, { issues, onGo, edit }) -> sections
//       issues  [{kind, detail}] noted for it (issues/data_issues.js)
//       onGo    (button) => void: the Go button beside the .tel line
//       edit    null (read only) or the inspector's editor for this spawn (inspector/go_inspector.js editorFor):
//               value(column), pending(column), was(column), set({column: value}, label), searchEntry(text)
//               Editable (step 4.3): position, orientation (degrees here, radians stored), respawn times, state,
//               spawn flags, ignored, entry. Shown values are the draft's; pending ones are marked.
//   tileSections(spawn) -> sections                what the loaded tile says, when the server has no answer

export function goTitle(source, id) {
  const name = source !== undefined && source !== null && source.name ? source.name : 'Game object';
  return `${name} · ${id}`;
}

const STATES = [[0, 'Active (used, e.g. a door open)'], [1, 'Ready (e.g. a door closed)'], [2, 'Active, alternative']];
const SPAWN_FLAG_BITS = [[0x01, 'Active'], [0x02, 'Disabled (alpha-core does not spawn it)'],
  [0x04, 'Random respawn time'], [0x08, 'Dynamic respawn time'], [0x10, 'Force dynamic elite (creatures only)', true],
  [0x20, 'Evade out of home area (creatures only)', true], [0x40, 'Not visible (creatures only)', true]];
const POSITION = ['spawn_positionX', 'spawn_positionY', 'spawn_positionZ'];
const RESPAWN = ['spawn_spawntimemin', 'spawn_spawntimemax'];
const IGNORED_WARNING = 'alpha-core does not spawn ignored objects (content not in 0.5.3). Saved like any edit.';

export function goSections(detail, { issues, onGo, edit = null }) {
  const template = detail.template;
  const display = detail.display;
  const value = (column, base) => (edit === null ? base : edit.value(column));
  const [x, y, z] = POSITION.map((column, i) => value(column, detail.position[i]));
  const orientation = value('spawn_orientation', detail.orientation);
  const coordinates = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const teleport = `.tel coords ${detail.map} ${coordinates} ${fixed(orientation)}`;
  const editable = (text, columns, spec, extra = {}) => (edit === null ? (extra.copy ? { text, ...extra } : text) : {
    text, ...extra, pending: columns.some((column) => edit.pending(column)),
    was: columns.map((column) => edit.was(column)).join(', '), edit: spec,
  });
  const entry = value('spawn_entry', detail.entry);
  const identity = {
    title: 'Identity',
    rows: [
      ['Name', template === null ? { text: 'no gameobject_template row', muted: true }
        : template.name || { text: '(empty)', muted: true }],
      ['Entry', editable(entry === detail.entry ? String(entry) : `${entry} ${edit.entryName(entry)}`,
        ['spawn_entry'], { kind: 'search', placeholder: 'Template name or entry',
          search: (text) => edit.searchEntry(text), commit: (item) => edit.set({ spawn_entry: item.value }, 'entry') })],
      ['Spawn id', { text: String(detail.id), copy: String(detail.id), copyLabel: 'Copy the spawn id' }],
      ['Type', template === null ? '—' : `${template.type_name} (${template.type})`],
      ['Display id', template === null ? '—' : displayText(display)],
      ['Model', display === null || display.model === null ? '—'
        : { text: display.source || display.model, path: true, title: `cache: ${display.model}` }],
    ],
  };
  const stored = [0, 1, 2, 3].map((i) => value(`spawn_rotation${i}`, detail.rotation.stored[i]));
  const fromOrientation = stored[2] === 0 && stored[3] === 0;
  const sent = fromOrientation ? [stored[0], stored[1], Math.sin(orientation / 2), Math.cos(orientation / 2)] : stored;
  const degrees = (orientation * 180) / Math.PI;
  const position = {
    title: 'Position',
    rows: [
      ['Map', String(detail.map)],
      ['x, y, z', editable(coordinates, POSITION, { kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'],
        commit: (values) => edit.set(Object.fromEntries(POSITION.map((column, i) => [column, values[i]])), 'move') },
      { copy: coordinates, copyLabel: 'Copy the coordinates' })],
      ['Orientation', editable(`${fixed(orientation, 4)} rad (${fixed(degrees, 1)}°)`,
        ['spawn_orientation'], { kind: 'number', value: Number(degrees.toFixed(2)), step: 'any', min: -360, max: 720,
          unit: 'degrees', commit: (value) => edit.turn((value * Math.PI) / 180) })],
      ['Rotation', stored.map((value) => fixed(value, 4)).join(', ')],
      ...(fromOrientation ? [['Rotation sent', `${sent.map((value) => fixed(value, 4)).join(', ')} (z and w from the `
        + 'orientation, as alpha-core sends it)']] : []),
      ['Teleport', { text: teleport, copy: teleport, copyLabel: 'Copy a .tel command to this spot',
        actions: [{ label: 'Go', title: 'Move the camera to this object, looking at it', run: onGo }] }],
    ],
  };
  const s = detail.spawn;
  const [low, high] = RESPAWN.map((column, i) => value(column, i === 0 ? s.respawn_min : s.respawn_max));
  const state = value('spawn_state', s.state);
  const flags = value('spawn_flags', s.flags);
  const ignored = Boolean(value('ignored', s.ignored ? 1 : 0));
  const flagNames = SPAWN_FLAG_BITS.filter(([bit]) => flags & bit).map(([, label]) => label);
  const spawnRows = [
    ['Respawn', editable(respawnText(low, high), RESPAWN, { kind: 'numbers', values: [low, high],
      labels: ['minimum seconds', 'maximum seconds'], step: 1,
      commit: ([min, max]) => edit.set({ spawn_spawntimemin: min, spawn_spawntimemax: max }, 'respawn') })],
    ['State', editable(`${(STATES.find(([v]) => v === state) || [0, 'Unknown'])[1]} (${state})`, ['spawn_state'], {
      kind: 'select', value: state, options: STATES.map(([v, label]) => ({ value: v, label: `${label} (${v})` })),
      commit: (v) => edit.set({ spawn_state: v }, 'state') })],
    ['Anim progress', String(s.anim_progress)],
    ['Spawn flags', editable(flagsText(flags, flagNames), ['spawn_flags'], { kind: 'flags', value: flags,
      bits: SPAWN_FLAG_BITS.map(([bit, label, disabled]) => ({ bit, label, disabled })),
      commit: (v) => edit.set({ spawn_flags: v }, 'spawn flags') })],
    ['Visibility mod', s.visibility_mod === null ? '—' : String(s.visibility_mod)],
    ['Ignored', editable(ignored ? 'yes (not in 0.5.3; drawn dimmed only with spawns.show_ignored)' : 'no',
      ['ignored'], { kind: 'checkbox', value: ignored, label: 'Ignored', warning: IGNORED_WARNING,
        commit: (v) => edit.set({ ignored: v ? 1 : 0 }, 'ignored') })],
  ];
  for (const pool of s.pools) {
    spawnRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'entry'})`,
      `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance}${pool.flags
        ? `, flags ${pool.flags}` : ''})`]);
  }
  const sections = [identity, position, { title: 'Spawn', rows: spawnRows }];
  if (template !== null) sections.push({ title: 'Template', rows: templateRows(template) });
  sections.push(questSection(detail.quests), {
    title: 'Data issues',
    rows: issues.map((found) => [found.kind, found.detail === null ? '' : JSON.stringify(found.detail)]),
    empty: 'None noted.',
  });
  return sections;
}

export function tileSections(spawn) {
  const [x, y, z] = spawn.position;
  return [{
    title: 'From the loaded tile',
    rows: [
      ['Name', spawn.name || '—'],
      ['Entry', String(spawn.entry)],
      ['Spawn id', String(spawn.id)],
      ['Type', String(spawn.type)],
      ['Display id', spawn.display === null ? '—' : String(spawn.display)],
      ['x, y, z', `${fixed(x)} ${fixed(y)} ${fixed(z)}`],
    ],
  }];
}

function templateRows(template) {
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

function questSection(quests) {
  const list = (links) => (links.length === 0 ? 'none' : links.map((link) => `${link.quest} ${link.title === null
    ? '(not in quest_template)' : link.title}${link.ignored ? ' (ignored)' : ''}`).join('\n'));
  return { title: 'Quests', rows: [['Starts', list(quests.starts)], ['Ends', list(quests.ends)]] };
}

function displayText(display) {
  if (display.invisible) return '0 (none: the client draws nothing)';
  const kind = display.wmo ? ' (WMO)' : display.effect_only ? ' (effects only)' : '';
  return `${display.id}${kind}${display.model === null ? ' – not in 0.5.3' : ''}`;
}

function respawnText(low, high) {
  if (low > high) return `${low}–${high} s (minimum above maximum)`;
  const span = low === high ? `${low} s` : `${low}–${high} s`;
  return low < 0 || high < 0 ? `${span} (negative: not spawned at start)` : span;
}

function flagsText(value, names) {
  return value === 0 ? '0' : `${value} (0x${value.toString(16)}): ${names.join(', ')}`;
}

export function fixed(value, digits = 3) {
  return Number(value).toFixed(digits).replace(/\.?0+$/, '') || '0';
}
