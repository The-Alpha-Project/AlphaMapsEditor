// A game object panel's content (the GO inspector, step 4): sections as plain data for panels/panel_sections.js,
// from GET /api/gameobjects/<spawn id> (app/spawns/routes.py gameobject_detail_document). No elements here.
//
//   goTitle(source, id) -> string                  source: the detail's template or the tile's spawn
//   goSections(detail, { issues, onGo, edit }) -> sections
//       issues  [{kind, detail}] noted for it (issues/data_issues.js)
//       onGo    (button) => void: the Go button beside the .tel line
//       edit    null (read only) or the inspector's editor (inspector/spawn_inspector.js editorFor):
//               field(owner, key, column) -> {value, pending, was}; set(owner, key, {column: value}, label);
//               turn(radians); search(kind, text); label(kind, id); searchEntry(text); entryName(entry)
//   tileSections(spawn) -> sections                what the loaded tile says, when the server has no answer
//
// Editable (step 4): every spawn column the panel shows but the spawn id and the map; the template's columns in
// a section of their own ("affects N spawns": saving them asks first, edits/edit_sync.js); the quests started and
// ended as lists. Read only, with a tooltip saying why: spawn id, map, the rotation alpha-core sends (computed),
// the teleport line, quest titles, data issues, pools (MyISAM tables). Shown values are the draft's; pending
// ones are marked. Data fields are labelled and edited by the meaning alpha-core gives them for the (draft) type:
// a reference is a lazy search showing name and id, a flag a checkbox, an auto-close time seconds, others numbers.

const SPAWN = 'gameobject';
const TEMPLATE = 'gameobject_template';
const QUESTS = 'gameobject_quests';
const STATES = [[0, 'Active (used, e.g. a door open)'], [1, 'Ready (e.g. a door closed)'], [2, 'Active, alternative']];
const SPAWN_FLAG_BITS = [[0x01, 'Active'], [0x02, 'Disabled (alpha-core does not spawn it)'],
  [0x04, 'Random respawn time'], [0x08, 'Dynamic respawn time'], [0x10, 'Force dynamic elite (creatures only)', true],
  [0x20, 'Evade out of home area (creatures only)', true], [0x40, 'Not visible (creatures only)', true]];
const TEMPLATE_FLAG_BITS = [[0x01, 'In use'], [0x02, 'Locked'], [0x04, 'Untargetable'],
  [0x08, 'Transport (not in 0.5.3)'], [0x10, 'No interact (not in 0.5.3)'], [0x20, 'No despawn (not in 0.5.3)'],
  [0x40, 'Triggered (not in 0.5.3)']];
const CHAIR_HEIGHTS = [[0, 'Low'], [1, 'Medium'], [2, 'High']];
const POSITION = ['spawn_positionX', 'spawn_positionY', 'spawn_positionZ'];
const ROTATION = ['spawn_rotation0', 'spawn_rotation1', 'spawn_rotation2', 'spawn_rotation3'];
const RESPAWN = ['spawn_spawntimemin', 'spawn_spawntimemax'];
const UINT32 = 4294967295;
const SECONDS_UNIT = 65536;
const IGNORED_WARNING = 'alpha-core does not spawn ignored objects (content not in 0.5.3). Saved like any edit.';
const TYPE_WARNING = 'Changing the type changes what data0-data9 mean: check them after.';
const REFERENCE_PLACEHOLDERS = { quest: 'Quest title or id', lock: 'Lock type, skill or key item', loot: 'An item it drops',
  spell: 'Spell name or id', spell_focus: 'Spell focus name', gameobject_trap: 'Trap name or entry',
  event: 'Event comment or id', page_text: 'Words of the page', faction: 'Faction name or id',
  display: 'Model path or id' };
const WHY = {
  spawnId: 'The row\'s key: never changed here',
  map: 'Moving to another map comes with the move tool later',
  sent: 'Computed: what alpha-core sends when the stored rotation\'s z and w are 0 (edit Orientation or Rotation)',
  teleport: 'Computed from the position and orientation',
  template: 'A template field: edit it in the Template section below',
  model: 'Follows the display (edit Display in the Template section)',
  pools: 'pool tables are MyISAM, not editable yet',
  issues: 'Found by this page, not stored in the database',
  questTitle: 'Titles belong to quest_template (a quest panel later)',
};

export function goTitle(source, id) {
  const name = source !== undefined && source !== null && source.name ? source.name : 'Game object';
  return `${name} · ${id}`;
}

export function goSections(detail, { issues, onGo, edit = null, onCopy = null, onDelete = null }) {
  const id = detail.id;
  const template = detail.template;
  const entry = detail.entry;
  // A field of `owner` at `key`: the draft's value, its marks, and the spec for an editable row (or read only).
  const field = (owner, key, column, base) => (edit === null ? { value: base, pending: false }
    : edit.field(owner, key, column, base));
  const row = (text, owner, key, columns, spec, extra = {}) => {
    if (edit === null) return Object.keys(extra).length > 0 ? { text, ...extra } : text;
    const marks = columns.map((column) => field(owner, key, column.name, column.base));
    return { text, ...extra, pending: marks.some((m) => m.pending), was: marks.map((m) => m.was).join(', '),
      edit: live(spec, columns.map((column) => column.name), edit) };
  };
  const spawnValue = (column, base) => field(SPAWN, id, column, base).value;
  const set = (owner, key, values, label) => edit.set(owner, key, values, label);
  const spawnEntry = spawnValue('spawn_entry', entry);

  // --- Identity -----------------------------------------------------------------------------
  const identity = { title: 'Identity', rows: [
    ['Name', template === null ? { text: 'no gameobject_template row', muted: true }
      : { text: template.name || '(empty)', readOnly: WHY.template }],
    ['Entry', row(spawnEntry === entry ? String(spawnEntry) : `${spawnEntry} ${edit.entryName(spawnEntry)}`, SPAWN, id,
      [{ name: 'spawn_entry', base: entry }], { kind: 'search', placeholder: 'Template name or entry',
        search: (text) => edit.searchEntry(text), commit: (item) => set(SPAWN, id, { spawn_entry: item.value }, 'entry') })],
    ['Spawn id', { text: String(id), copy: String(id), copyLabel: 'Copy the spawn id', readOnly: WHY.spawnId }],
    ['Type', template === null ? '—' : { text: `${template.type_name} (${template.type})`, readOnly: WHY.template }],
    ['Display id', template === null ? '—' : { text: displayText(detail.display), readOnly: WHY.template }],
    ['Model', detail.display === null || detail.display.model === null ? '—'
      : { text: detail.display.source || detail.display.model, path: true, readOnly: WHY.model }],
    ...(edit === null || (onCopy === null && onDelete === null) ? [] : [['Spawn', { text: detail.new ? 'not saved yet'
      : '', muted: true, actions: [
        ...(onCopy === null ? [] : [{ label: 'Copy', title: 'Place a copy of this spawn (Ctrl+D)', run: onCopy }]),
        ...(onDelete === null ? [] : [{ label: 'Delete…', title: 'Delete this spawn, or ignore it (Delete)', run: onDelete }]),
      ] }]]),
  ] };

  // --- Position -----------------------------------------------------------------------------
  const [x, y, z] = POSITION.map((column, i) => spawnValue(column, detail.position[i]));
  const orientation = spawnValue('spawn_orientation', detail.orientation);
  const stored = ROTATION.map((column, i) => spawnValue(column, detail.rotation.stored[i]));
  const fromOrientation = stored[2] === 0 && stored[3] === 0;
  const sent = fromOrientation ? [stored[0], stored[1], Math.sin(orientation / 2), Math.cos(orientation / 2)] : stored;
  const degrees = (orientation * 180) / Math.PI;
  const coordinates = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const teleport = `.tel coords ${detail.map} ${coordinates} ${fixed(orientation)}`;
  const position = { title: 'Position', rows: [
    ['Map', { text: String(detail.map), readOnly: WHY.map }],
    ['x, y, z', row(coordinates, SPAWN, id, POSITION.map((name, i) => ({ name, base: detail.position[i] })),
      { kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'], stepSize: edit === null ? undefined : edit.steps().yards,
        commit: (values) => set(SPAWN, id, Object.fromEntries(POSITION.map((c, i) => [c, values[i]])), 'move') },
      { copy: coordinates, copyLabel: 'Copy the coordinates' })],
    ['Orientation', row(`${fixed(orientation, 4)} rad (${fixed(degrees, 1)}°)`, SPAWN, id,
      [{ name: 'spawn_orientation', base: detail.orientation }], { kind: 'number', value: Number(degrees.toFixed(2)),
        step: 'any', min: -360, max: 720, unit: 'degrees', stepSize: edit === null ? undefined : edit.steps().degrees, commit: (value) => edit.turn((value * Math.PI) / 180) })],
    ['Rotation', row(stored.map((value) => fixed(value, 4)).join(', '), SPAWN, id,
      ROTATION.map((name, i) => ({ name, base: detail.rotation.stored[i] })), { kind: 'numbers', values: stored,
        labels: ['x', 'y', 'z', 'w'], min: -1, max: 1,
        commit: (values) => set(SPAWN, id, Object.fromEntries(ROTATION.map((c, i) => [c, values[i]])), 'rotation') })],
    ...(fromOrientation ? [['Rotation sent', { text: `${sent.map((value) => fixed(value, 4)).join(', ')} (z and w `
      + 'from the orientation, as alpha-core sends it)', readOnly: WHY.sent }]] : []),
    ['Teleport', { text: teleport, copy: teleport, copyLabel: 'Copy a .tel command to this spot', readOnly: WHY.teleport,
      actions: [{ label: 'Go', title: 'Move the camera to this object, looking at it', run: onGo }] }],
  ] };

  // --- Spawn --------------------------------------------------------------------------------
  const s = detail.spawn;
  const [low, high] = RESPAWN.map((column, i) => spawnValue(column, i === 0 ? s.respawn_min : s.respawn_max));
  const state = spawnValue('spawn_state', s.state);
  const flags = spawnValue('spawn_flags', s.flags);
  const ignored = Boolean(spawnValue('ignored', s.ignored ? 1 : 0));
  const animProgress = spawnValue('spawn_animprogress', s.anim_progress);
  const visibility = spawnValue('spawn_visibility_mod', s.visibility_mod);
  const spawnRows = [
    ['Respawn', row(respawnText(low, high), SPAWN, id, [{ name: RESPAWN[0], base: s.respawn_min },
      { name: RESPAWN[1], base: s.respawn_max }], { kind: 'numbers', values: [low, high],
      labels: ['minimum seconds', 'maximum seconds'], step: 1,
      commit: ([min, max]) => set(SPAWN, id, { spawn_spawntimemin: min, spawn_spawntimemax: max }, 'respawn') })],
    ['State', row(`${nameOf(STATES, state)} (${state})`, SPAWN, id, [{ name: 'spawn_state', base: s.state }],
      { kind: 'select', value: state, options: STATES.map(([v, label]) => ({ value: v, label: `${label} (${v})` })),
        commit: (v) => set(SPAWN, id, { spawn_state: v }, 'state') })],
    ['Anim progress', row(String(animProgress), SPAWN, id, [{ name: 'spawn_animprogress', base: s.anim_progress }],
      { kind: 'number', value: animProgress, step: 1, min: 0, max: 255,
        commit: (v) => set(SPAWN, id, { spawn_animprogress: v }, 'anim progress') })],
    ['Spawn flags', row(flagsText(flags, SPAWN_FLAG_BITS), SPAWN, id, [{ name: 'spawn_flags', base: s.flags }],
      { kind: 'flags', value: flags, bits: SPAWN_FLAG_BITS.map(([bit, label, disabled]) => ({ bit, label, disabled })),
        commit: (v) => set(SPAWN, id, { spawn_flags: v }, 'spawn flags') })],
    ['Visibility mod', row(visibility === null ? '—' : String(visibility), SPAWN, id,
      [{ name: 'spawn_visibility_mod', base: s.visibility_mod }], { kind: 'number', value: visibility ?? 0,
        step: 'any', min: 0, max: 10000, commit: (v) => set(SPAWN, id, { spawn_visibility_mod: v }, 'visibility') })],
    ['Ignored', row(ignored ? 'yes (not in 0.5.3; drawn dimmed only with spawns.show_ignored)' : 'no', SPAWN, id,
      [{ name: 'ignored', base: s.ignored ? 1 : 0 }], { kind: 'checkbox', value: ignored, label: 'Ignored',
        warning: IGNORED_WARNING, commit: (v) => set(SPAWN, id, { ignored: v ? 1 : 0 }, 'ignored') })],
  ];
  for (const pool of s.pools) {
    spawnRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'entry'})`, { readOnly: WHY.pools,
      text: `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance}${pool.flags
        ? `, flags ${pool.flags}` : ''})` }]);
  }

  const sections = [identity, position, { title: 'Spawn', rows: spawnRows }];
  if (template !== null) sections.push(templateSection(detail, { field, row, set, edit }));
  sections.push(questSection(detail, { field, row, set, edit }), {
    title: 'Data issues',
    rows: issues.map((found) => [found.kind, { text: found.detail === null ? '' : JSON.stringify(found.detail),
      readOnly: WHY.issues }]),
    empty: 'None noted.',
  });
  return sections;
}

// Live editing (panels/panel_sections.js): the row's own commit, run as a preview while the value is edited
// (edits/change_set.js preview), after the editor's delay for an expensive column (one that loads a model).
const EXPENSIVE = /entry|display|model|equip|mount/i;

export function live(spec, columns, edit) {
  return { ...spec, preview: (value) => edit.preview(() => spec.commit(value)), endPreview: () => edit.endPreview(),
    delay: columns.some((column) => EXPENSIVE.test(column)) ? edit.previewDelay() : 0 };
}

// The template, apart: every value here changes all spawns of the entry.
function templateSection(detail, { field, row, set, edit }) {
  const t = detail.template;
  const entry = t.entry;
  const value = (column, base) => field(TEMPLATE, entry, column, base).value;
  const label = (kind, id, known) => (edit === null ? known : edit.label(kind, id) ?? known);
  const tRow = (text, column, base, spec) => row(text, TEMPLATE, entry, [{ name: column, base }], spec);
  const name = value('name', t.name);
  const type = value('type', t.type);
  const display = value('displayId', t.display);
  const faction = value('faction', t.faction);
  const flags = value('flags', t.flags);
  const size = value('size', t.size);
  const minGold = value('mingold', t.min_gold);
  const maxGold = value('maxgold', t.max_gold);
  const script = value('script_name', t.script_name);
  const typeNames = detail.type_names;
  const reference = (kind, column, base, current, known, labelText) => tRow(
    current === 0 ? `0${labelText ? ` (${labelText})` : ''}` : `${current} ${label(kind, current, known) ?? ''}`.trim(),
    column, base, { kind: 'search', placeholder: REFERENCE_PLACEHOLDERS[kind],
      search: (text) => edit.search(kind, text), commit: (item) => set(TEMPLATE, entry, { [column]: item.value }, column) });
  const rows = [
    ['Name', tRow(name || '(empty)', 'name', t.name, { kind: 'text', value: name, maxLength: 100,
      commit: (v) => set(TEMPLATE, entry, { name: v }, 'name') })],
    ['Type', tRow(`${typeNames[String(type)] || 'Unknown'} (${type})`, 'type', t.type, { kind: 'select', value: type,
      warning: TYPE_WARNING, options: Object.entries(typeNames).map(([v, n]) => ({ value: Number(v), label: `${n} (${v})` })),
      commit: (v) => set(TEMPLATE, entry, { type: v }, 'type') })],
    ['Display', reference('display', 'displayId', t.display, display, display === t.display ? t.display_label : null,
      'none: the client draws nothing')],
    ['Faction', reference('faction', 'faction', t.faction, faction, faction === t.faction ? t.faction_label : null,
      'none')],
    ['Flags', tRow(flagsText(flags, TEMPLATE_FLAG_BITS), 'flags', t.flags, { kind: 'flags', value: flags,
      bits: TEMPLATE_FLAG_BITS.map(([bit, text]) => ({ bit, label: text })),
      commit: (v) => set(TEMPLATE, entry, { flags: v }, 'template flags') })],
    ['Size', tRow(String(size), 'size', t.size, { kind: 'number', value: size, step: 'any', min: 0.001, max: 100,
      stepSize: edit === null ? undefined : edit.steps().scale,
      commit: (v) => set(TEMPLATE, entry, { size: v }, 'size') })],
  ];
  // data0..9 by the meaning the (draft) type gives them
  const meanings = detail.type_fields[String(type)];
  const loaded = new Map(t.data.map((item) => [item.index, item]));
  for (const meaning of meanings) {
    const index = meaning.index;
    const base = loaded.get(index).value;
    const current = value(`data${index}`, base);
    const column = `data${index}`;
    const caption = meaning.label === null ? column : `${meaning.label} (${column})`;
    const known = current === base && meaning.widget === loaded.get(index).widget ? loaded.get(index).ref_label : null;
    rows.push([caption, dataRow(meaning, current, base, column, known, { tRow, reference, set, entry })]);
  }
  rows.push(
    ['Gold', row(`${minGold}–${maxGold} copper`, TEMPLATE, entry, [{ name: 'mingold', base: t.min_gold },
      { name: 'maxgold', base: t.max_gold }], { kind: 'numbers', values: [minGold, maxGold], step: 1, min: 0,
      max: 16777215, labels: ['minimum copper', 'maximum copper'],
      commit: ([min, max]) => set(TEMPLATE, entry, { mingold: min, maxgold: max }, 'gold') })],
    ['Script', tRow(script || '—', 'script_name', t.script_name, { kind: 'text', value: script, maxLength: 64,
      commit: (v) => set(TEMPLATE, entry, { script_name: v }, 'script') })],
  );
  const count = t.spawn_count;
  return { title: `Template ${entry} – affects ${count} spawn${count === 1 ? '' : 's'}`, tone: 'template',
    note: 'Changes here change every spawn of this entry; saving them asks first.', rows };
}

function dataRow(meaning, current, base, column, known, { tRow, reference, set, entry }) {
  const commit = (v) => set(TEMPLATE, entry, { [column]: v }, column);
  switch (meaning.widget) {
    case 'bool':
      return tRow(current ? `yes (${current})` : 'no (0)', column, base, { kind: 'checkbox', value: current !== 0,
        label: meaning.label, commit: (v) => commit(v ? 1 : 0) });
    case 'seconds65536':
      return tRow(`${fixed(current / SECONDS_UNIT, 2)} s (${current})`, column, base, { kind: 'number',
        value: Number((current / SECONDS_UNIT).toFixed(3)), step: 'any', min: 0, max: UINT32 / SECONDS_UNIT,
        unit: 'seconds', commit: (seconds) => commit(Math.round(seconds * SECONDS_UNIT)) });
    case 'chair_height':
      return tRow(`${nameOf(CHAIR_HEIGHTS, current)} (${current})`, column, base, { kind: 'select', value: current,
        options: CHAIR_HEIGHTS.map(([v, text]) => ({ value: v, label: `${text} (${v})` })), commit });
    case 'number':
      return tRow(String(current), column, base, { kind: 'number', value: current, step: 1, min: 0, max: UINT32,
        commit });
    default:   // a reference kind
      return reference(meaning.widget, column, base, current, known, 'none');
  }
}

// The quests the entry starts and ends: lists edited by searching quest_template; titles are quest_template's.
function questSection(detail, { field, row, edit }) {
  const entry = detail.entry;
  const list = (column, links) => {
    const base = links.map((link) => link.quest).sort((a, b) => a - b);
    const current = field(QUESTS, entry, column, base).value;
    const titles = new Map(links.map((link) => [link.quest, link.title === null ? '(not in quest_template)'
      : `${link.title}${link.ignored ? ' (ignored)' : ''}`]));
    const titleOf = (quest) => titles.get(quest) ?? (edit === null ? null : edit.label('quest', quest)) ?? '';
    const text = current.length === 0 ? 'none' : current.map((quest) => `${quest} ${titleOf(quest)}`.trim()).join('\n');
    return row(text, QUESTS, entry, [{ name: column, base }], { kind: 'list', placeholder: 'Quest title or id',
      items: current.map((quest) => ({ value: quest, label: `${quest} ${titleOf(quest)}`.trim() })),
      search: (q) => edit.search('quest', q),
      commit: (values) => edit.set(QUESTS, entry, { [column]: [...values].sort((a, b) => a - b) },
        column === 'starts' ? 'quests started' : 'quests ended') }, { title: WHY.questTitle });
  };
  return { title: 'Quests', note: detail.template === null ? null
    : 'Of the entry: every spawn of it starts and ends these.', rows: [['Starts', list('starts', detail.quests.starts)],
    ['Ends', list('ends', detail.quests.ends)]] };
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

function flagsText(value, bits) {
  if (value === 0) return '0';
  const names = bits.filter(([bit]) => value & bit).map(([, label]) => label);
  return `${value} (0x${value.toString(16)}): ${names.join(', ')}`;
}

function nameOf(pairs, value) {
  const found = pairs.find(([v]) => v === value);
  return found === undefined ? 'Unknown' : found[1];
}

export function fixed(value, digits = 3) {
  return Number(value).toFixed(digits).replace(/\.?0+$/, '') || '0';
}
