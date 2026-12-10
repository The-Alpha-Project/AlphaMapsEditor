// A game object panel's content (the GO inspector, step 4): sections as plain data for panels/panel_sections.js,
// from GET /api/gameobjects/<spawn id> (app/spawns/routes.py gameobject_detail_document). No elements here.
//
//   goTitle(source, id) -> string                  source: the detail's template or the tile's spawn
//   goSections(detail, { issues, edit, actions, zone }) -> sections
//       issues  [{kind, detail}] noted for it (issues/data_issues.js)
//       actions the action bar's items (edits/context_actions.js, the context menu's own), or null
//       zone    "Goldshire, Elwynn Forest" or null;  ready: 'respawn' opens Respawn time to type in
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

import {
  facingDegrees, formatFacing, formatMoney, formatMoneyRange, formatRespawn, parseFacing, parseMoneyRange, parseRespawn,
} from '../panels/units.js';

const SPAWN = 'gameobject';
const TEMPLATE = 'gameobject_template';
const QUESTS = 'gameobject_quests';
const STARTS = [[1, 'Closed (ready)', 'spawn_state 1: ready, e.g. a door closed'], [0, 'Open (in use)',
  'spawn_state 0: active, e.g. a door open'], [2, 'Open, alternative', 'spawn_state 2: active, alternative']];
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
  sent: 'Computed: what alpha-core sends when the stored rotation\'s z and w are 0 (edit Facing or Exact rotation)',
  teleport: 'Computed from the position and facing',
  template: 'A template field: edit it in the Template section below',
  model: 'Follows the model (edit Model in the type\'s More)',
  pools: 'pool tables are MyISAM, not editable yet',
  issues: 'Found by this page, not stored in the database',
  questTitle: 'Titles belong to quest_template (a quest panel later)',
};

export function goTitle(source, id) {
  const name = source !== undefined && source !== null && source.name ? source.name : 'Game object';
  return `${name} · game object ${id}`;
}

// The layout (the edit UI pass, docs/EDIT_UI_PROPOSAL.md 3.2), the same order as an NPC's: a summary line and the
// actions; Place; Behaviour (respawn time as one value, how it starts); Quests; then folded: More for this spawn,
// the game object type (shared: "affects N spawns", its type's own fields first, the rest under More); Problems
// only when there are any.
export function goSections(detail, { issues, edit = null, actions = null, zone = null, ready = null }) {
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
  const typeName = template === null ? null : (detail.type_names[String(field(TEMPLATE, entry, 'type', template.type).value)]
    ?? template.type_name);

  // --- summary and actions ------------------------------------------------------------------------------
  const count = template === null ? 0 : template.spawn_count;
  const head = { title: null, actions, summary: template === null ? `No game object type (gameobject_template ${entry} `
    + 'is missing)' : `${typeName} · ${detail.new ? 'not saved yet' : count <= 1 ? 'the only spawn of its type' : `one of ${count} spawns of its type`}` };

  // --- Place --------------------------------------------------------------------------------------------
  const [x, y, z] = POSITION.map((column, i) => spawnValue(column, detail.position[i]));
  const orientation = spawnValue('spawn_orientation', detail.orientation);
  const stored = ROTATION.map((column, i) => spawnValue(column, detail.rotation.stored[i]));
  const fromOrientation = stored[2] === 0 && stored[3] === 0;
  const sent = fromOrientation ? [stored[0], stored[1], Math.sin(orientation / 2), Math.cos(orientation / 2)] : stored;
  const exact = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const teleport = `.tel coords ${detail.map} ${exact} ${fixed(orientation)}`;
  const place = { title: 'Place', aside: zone, rows: [
    ['Position', row(`${fixed(x, 1)} · ${fixed(y, 1)} · ${fixed(z, 1)} yd`, SPAWN, id,
      POSITION.map((name, i) => ({ name, base: detail.position[i] })),
      { kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'], stepSize: edit === null ? undefined : edit.steps().yards,
        commit: (values) => set(SPAWN, id, Object.fromEntries(POSITION.map((c, i) => [c, values[i]])), 'move') },
      { title: `x ${fixed(x)}, y ${fixed(y)}, z ${fixed(z)}` })],
    ['Facing', row(formatFacing(orientation), SPAWN, id, [{ name: 'spawn_orientation', base: detail.orientation }],
      { kind: 'text', value: String(Math.round(facingDegrees(orientation)) % 360), placeholder: 'east or 263',
        parse: parseFacing, commit: (radians) => edit.turn(radians) },
      { title: 'Degrees anticlockwise from north (0 north, 90 west, 270 east), or a direction such as east. R turns it '
        + 'to face the pointer; "," and "." turn it 15 degrees.' })],
  ] };

  // --- Behaviour ----------------------------------------------------------------------------------------
  const s = detail.spawn;
  const [low, high] = RESPAWN.map((column, i) => spawnValue(column, i === 0 ? s.respawn_min : s.respawn_max));
  const state = spawnValue('spawn_state', s.state);
  const states = STARTS.filter(([value]) => value !== 2 || state === 2);
  const behaviour = { title: 'Behaviour', rows: [
    ['Respawn time', row(formatRespawn(low, high), SPAWN, id, [{ name: RESPAWN[0], base: s.respawn_min },
      { name: RESPAWN[1], base: s.respawn_max }], { kind: 'text', value: formatRespawn(low, high),
      placeholder: '5 min, or 5-6 min', parse: parseRespawn, autoOpen: ready === 'respawn',
      commit: ([min, max]) => set(SPAWN, id, { spawn_spawntimemin: min, spawn_spawntimemax: max }, 'respawn time') },
    { title: 'One time ("5 min"), or the shortest and longest ("5-6 min")' })],
    ['Starts', edit === null ? nameOf(STARTS, state) : { pending: field(SPAWN, id, 'spawn_state', s.state).pending,
      choice: { options: states.map(([value, label, title]) => ({ value, label, title })), value: state,
        commit: (v) => set(SPAWN, id, { spawn_state: v }, 'how it starts') } }],
  ] };

  // --- More for this spawn ------------------------------------------------------------------------------
  const flags = spawnValue('spawn_flags', s.flags);
  const ignored = Boolean(spawnValue('ignored', s.ignored ? 1 : 0));
  const animProgress = spawnValue('spawn_animprogress', s.anim_progress);
  const visibility = spawnValue('spawn_visibility_mod', s.visibility_mod);
  const moreRows = [
    ['Game object type', row(spawnEntry === entry ? `${template === null ? '' : `${template.name} `}(entry ${spawnEntry})`
      : `${edit.entryName(spawnEntry)} (entry ${spawnEntry})`, SPAWN, id,
    [{ name: 'spawn_entry', base: entry }], { kind: 'search', placeholder: 'Type name or entry',
      search: (text) => edit.searchEntry(text), commit: (item) => set(SPAWN, id, { spawn_entry: item.value }, 'type') },
    { title: 'Which game object this spawn is' })],
    ['Turned off', row(ignored ? 'yes: alpha-core skips it (drawn dimmed only with spawns.show_ignored)' : 'no', SPAWN, id,
      [{ name: 'ignored', base: s.ignored ? 1 : 0 }], { kind: 'checkbox', value: ignored, label: 'Turned off (ignored)',
        warning: IGNORED_WARNING, commit: (v) => set(SPAWN, id, { ignored: v ? 1 : 0 }, 'turned off') })],
    ['Spawn flags', row(flagsText(flags, SPAWN_FLAG_BITS), SPAWN, id, [{ name: 'spawn_flags', base: s.flags }],
      { kind: 'flags', value: flags, bits: SPAWN_FLAG_BITS.map(([bit, label, disabled]) => ({ bit, label, disabled })),
        commit: (v) => set(SPAWN, id, { spawn_flags: v }, 'spawn flags') }, flags ? { id: `0x${flags.toString(16)}` } : {})],
    ['Animation progress', row(String(animProgress), SPAWN, id, [{ name: 'spawn_animprogress', base: s.anim_progress }],
      { kind: 'number', value: animProgress, step: 1, min: 0, max: 255,
        commit: (v) => set(SPAWN, id, { spawn_animprogress: v }, 'animation progress') })],
    ['Visibility modifier', row(visibility === null ? '—' : String(visibility), SPAWN, id,
      [{ name: 'spawn_visibility_mod', base: s.visibility_mod }], { kind: 'number', value: visibility ?? 0,
        step: 'any', min: 0, max: 10000, commit: (v) => set(SPAWN, id, { spawn_visibility_mod: v }, 'visibility') })],
    ['Exact rotation', row(stored.map((value) => fixed(value, 4)).join(', '), SPAWN, id,
      ROTATION.map((name, i) => ({ name, base: detail.rotation.stored[i] })), { kind: 'numbers', values: stored,
        labels: ['x', 'y', 'z', 'w'], min: -1, max: 1,
        commit: (values) => set(SPAWN, id, Object.fromEntries(ROTATION.map((c, i) => [c, values[i]])), 'rotation') },
      { title: 'The stored quaternion (spawn_rotation0-3); 0, 0, 0, 0: from the facing' })],
    ...(fromOrientation ? [['Rotation sent', { text: `${sent.map((value) => fixed(value, 4)).join(', ')} (z and w `
      + 'from the facing, as alpha-core sends it)', readOnly: WHY.sent }]] : []),
    ['Map', { text: String(detail.map), readOnly: WHY.map }],
    ['Spawn id', { text: String(id), copy: String(id), copyLabel: 'Copy the spawn id', readOnly: WHY.spawnId }],
    ['Teleport', { text: teleport, copy: teleport, copyLabel: 'Copy a .tel command to this spot', readOnly: WHY.teleport }],
    ['Model file', detail.display === null || detail.display.model === null ? '—'
      : { text: detail.display.source || detail.display.model, path: true, readOnly: WHY.model }],
  ];
  for (const pool of s.pools) {
    moreRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'type'})`, { readOnly: WHY.pools,
      text: `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance}${pool.flags
        ? `, flags ${pool.flags}` : ''})` }]);
  }
  const more = { title: 'More for this spawn', rows: moreRows,
    fold: { id: 'go-more', hint: `its type, turned off, spawn flags, exact rotation, the .tel line (${moreRows.length})` } };

  const sections = [head, place, behaviour, questSection(detail, { field, row, set, edit }), more];
  if (template !== null) sections.push(templateSection(detail, { field, row, set, edit }));
  if (issues.length > 0) {
    sections.push({ title: 'Problems', rows: issues.map((found) => [found.kind, {
      text: found.detail === null ? '' : JSON.stringify(found.detail), readOnly: WHY.issues }]) });
  }
  return sections;
}

// Live editing (panels/panel_sections.js): the row's own commit, run as a preview while the value is edited
// (edits/change_set.js preview), after the editor's delay for an expensive column (one that loads a model).
const EXPENSIVE = /entry|display|model|equip|mount/i;

export function live(spec, columns, edit) {
  return { ...spec, preview: (value) => edit.preview(() => spec.commit(value)), endPreview: () => edit.endPreview(),
    delay: columns.some((column) => EXPENSIVE.test(column)) ? edit.previewDelay() : 0 };
}

// The game object type, apart and folded: every value here changes all spawns of the entry. Its name and its
// type's own fields (data0-9 by their meaning: loot and lock for a chest) first; the rest under More.
function templateSection(detail, { field, row, set, edit }) {
  const t = detail.template;
  const entry = t.entry;
  const value = (column, base) => field(TEMPLATE, entry, column, base).value;
  const label = (kind, id, known) => (edit === null ? known : edit.label(kind, id) ?? known);
  const tRow = (text, column, base, spec, extra = {}) => row(text, TEMPLATE, entry, [{ name: column, base }], spec, extra);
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
  const reference = (kind, column, base, current, known, labelText) => {
    const name = current === 0 ? null : label(kind, current, known) ?? null;
    return tRow(current === 0 ? (labelText || 'none') : name ?? String(current), column, base, { kind: 'search',
      placeholder: REFERENCE_PLACEHOLDERS[kind], search: (text) => edit.search(kind, text),
      commit: (item) => set(TEMPLATE, entry, { [column]: item.value }, column) },
    { title: column, ...(name === null ? {} : { id: current }) });
  };
  const rows = [
    ['Name', tRow(name || '(empty)', 'name', t.name, { kind: 'text', value: name, maxLength: 100,
      commit: (v) => set(TEMPLATE, entry, { name: v }, 'name') })],
  ];
  // data0..9 by the meaning the (draft) type gives them
  const meanings = detail.type_fields[String(type)];
  const loaded = new Map(t.data.map((item) => [item.index, item]));
  for (const meaning of meanings) {
    const index = meaning.index;
    const base = loaded.get(index).value;
    const current = value(`data${index}`, base);
    const column = `data${index}`;
    const caption = meaning.label === null ? column : meaning.label;
    const known = current === base && meaning.widget === loaded.get(index).widget ? loaded.get(index).ref_label : null;
    rows.push([caption, dataRow(meaning, current, base, column, known, { tRow, reference, set, entry })]);
  }
  const moreRows = [
    ['Kind', tRow(typeNames[String(type)] || `Unknown (${type})`, 'type', t.type, { kind: 'select', value: type,
      warning: TYPE_WARNING, options: Object.entries(typeNames).map(([v, n]) => ({ value: Number(v), label: n })),
      commit: (v) => set(TEMPLATE, entry, { type: v }, 'kind') }, { id: type })],
    ['Model', reference('display', 'displayId', t.display, display, display === t.display ? t.display_label : null,
      'none: the client draws nothing')],
    ['Faction', reference('faction', 'faction', t.faction, faction, faction === t.faction ? t.faction_label : null,
      'none')],
    ['Flags', tRow(flagsText(flags, TEMPLATE_FLAG_BITS), 'flags', t.flags, { kind: 'flags', value: flags,
      bits: TEMPLATE_FLAG_BITS.map(([bit, text]) => ({ bit, label: text })),
      commit: (v) => set(TEMPLATE, entry, { flags: v }, 'type flags') }, flags ? { id: `0x${flags.toString(16)}` } : {})],
    ['Size', tRow(String(size), 'size', t.size, { kind: 'number', value: size, step: 'any', min: 0.001, max: 100,
      stepSize: edit === null ? undefined : edit.steps().scale,
      commit: (v) => set(TEMPLATE, entry, { size: v }, 'size') })],
    ['Money inside', row(formatMoneyRange(minGold, maxGold), TEMPLATE, entry, [{ name: 'mingold', base: t.min_gold },
      { name: 'maxgold', base: t.max_gold }], { kind: 'text', value: formatMoneyRange(minGold, maxGold),
      placeholder: '1s, or 1s - 2s 50c', parse: (text) => {
        const found = parseMoneyRange(text);
        return !found.error && found.value[1] > 16777215 ? { error: `At most ${formatMoney(16777215)}.` } : found;
      }, commit: ([min, max]) => set(TEMPLATE, entry, { mingold: min, maxgold: max }, 'money') },
    { title: 'mingold and maxgold: the least and most a chest gives' })],
    ['Script', tRow(script || '—', 'script_name', t.script_name, { kind: 'text', value: script, maxLength: 64,
      commit: (v) => set(TEMPLATE, entry, { script_name: v }, 'script') })],
  ];
  const count = t.spawn_count;
  return { title: `Game object type: ${name || 'game object'} (entry ${entry})`, tone: 'template',
    fold: { id: 'go-type', hint: `changes affect every spawn of it: ${count} spawn${count === 1 ? '' : 's'}` },
    note: 'Saving a change here asks first.', rows,
    more: { id: 'go-type-more', label: 'More', hint: 'kind, model, faction, flags, size, money, script', rows: moreRows } };
}

function dataRow(meaning, current, base, column, known, { tRow, reference, set, entry }) {
  const commit = (v) => set(TEMPLATE, entry, { [column]: v }, column);
  switch (meaning.widget) {
    case 'bool':
      return tRow(current ? 'yes' : 'no', column, base, { kind: 'checkbox', value: current !== 0,
        label: meaning.label, commit: (v) => commit(v ? 1 : 0) }, current > 1 ? { id: current } : {});
    case 'seconds65536':
      return tRow(`${fixed(current / SECONDS_UNIT, 2)} s`, column, base, { kind: 'number',
        value: Number((current / SECONDS_UNIT).toFixed(3)), step: 'any', min: 0, max: UINT32 / SECONDS_UNIT,
        unit: 'seconds', commit: (seconds) => commit(Math.round(seconds * SECONDS_UNIT)) },
      { title: `Stored as ${current} (65536 per second)` });
    case 'chair_height':
      return tRow(nameOf(CHAIR_HEIGHTS, current), column, base, { kind: 'select', value: current,
        options: CHAIR_HEIGHTS.map(([v, text]) => ({ value: v, label: text })), commit }, { id: current });
    case 'number':
      return tRow(String(current), column, base, { kind: 'number', value: current, step: 1, min: 0, max: UINT32,
        commit });
    default:   // a reference kind
      return reference(meaning.widget, column, base, current, known, 'none');
  }
}

// The quests the type starts and ends: lists edited by searching quest_template (cards come with step 5).
function questSection(detail, { field, row, edit }) {
  const entry = detail.entry;
  const list = (column, links) => {
    const base = links.map((link) => link.quest).sort((a, b) => a - b);
    const current = field(QUESTS, entry, column, base).value;
    const titles = new Map(links.map((link) => [link.quest, link.title === null ? '(not in quest_template)'
      : `${link.title}${link.ignored ? ' (turned off)' : ''}`]));
    const titleOf = (quest) => titles.get(quest) ?? (edit === null ? null : edit.label('quest', quest)) ?? '';
    const label = (quest) => `${titleOf(quest)} (${quest})`.trim();
    const text = current.length === 0 ? 'none' : current.map(label).join('\n');
    return [current.length, row(text, QUESTS, entry, [{ name: column, base }], { kind: 'list',
      placeholder: 'Quest title or id', items: current.map((quest) => ({ value: quest, label: label(quest) })),
      search: (q) => edit.search('quest', q),
      commit: (values) => edit.set(QUESTS, entry, { [column]: [...values].sort((a, b) => a - b) },
        column === 'starts' ? 'quests started' : 'quests ended') }, { title: WHY.questTitle })];
  };
  const [started, starts] = list('starts', detail.quests.starts);
  const [ended, ends] = list('ends', detail.quests.ends);
  return { title: 'Quests', aside: `${started} started · ${ended} ended`, note: detail.template === null ? null
    : 'Of the type: every spawn of it starts and ends these.', rows: [['Starts', starts], ['Ends', ends]] };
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

function flagsText(value, bits) {
  if (value === 0) return 'nothing special';
  const names = bits.filter(([bit]) => value & bit).map(([, label]) => label);
  const known = bits.reduce((all, [bit]) => all | bit, 0);
  if (value & ~known) names.push(`0x${(value & ~known).toString(16)} (unknown)`);
  return names.join(', ');
}

function nameOf(pairs, value) {
  const found = pairs.find(([v]) => v === value);
  return found === undefined ? 'Unknown' : found[1];
}

export function fixed(value, digits = 3) {
  return Number(value).toFixed(digits).replace(/\.?0+$/, '') || '0';
}
