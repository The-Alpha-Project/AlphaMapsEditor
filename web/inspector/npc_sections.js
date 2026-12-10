// An NPC panel's content (the spawn inspector): sections as plain data for
// panels/panel_sections.js, from GET /api/creatures/<spawn id> (app/spawns/creatures/detail.py). Every column is
// shown by what it means (app/spawns/creatures/types.py: the field's label, widget, options, bits and reference
// kind), so this file names only the columns it puts in a place of their own. No elements here.
//
//   npcTitle(name, id) -> string             "Marshal Dughan · NPC 80334" (panels: the part after " · " grey)
//   npcSections(detail, { issues, edit, actions, zone, path }) -> sections
//       edit     the inspector's editor (or null: read only)
//       actions  the action bar's items (edits/context_actions.js, the context menu's own), or null
//       zone     "Goldshire, Elwynn Forest" or null;  path: the spawn's path as the draft has it, or null
//       ready    'respawn': Respawn time opens ready to type in (a new spawn)
//   npcTileSections(spawn) -> sections        what the loaded tile says, when the server has no answer
//
// The layout (the edit UI pass, docs/EDIT_UI_PROPOSAL.md 3.2), the same order as every panel: a summary line and
// the actions; Place (position in yards, facing in degrees and a compass word); Behaviour (respawn time as one
// value, movement as three choices, pose, what it keeps doing); Quests; Looks (model, what it holds, mount: each
// says whether it is this spawn's own or the NPC type's, and an edit here is this spawn's: creature_addon); then
// folded: More for this spawn; the equipment set (shared); the NPC type (shared: "affects N spawns", its common
// fields first, the rest under More); Problems only when there are any.
// Owners: 'creature' (spawn), 'creature_addon' (a spawn without a row shows alpha-core's defaults; the first edit
// makes the row), 'creature_equipment' (the set it carries), 'creature_template' and 'creature_quests' (the entry;
// saving them asks first, naming the spawns they affect). Read only, with a tooltip saying why: keys, formation
// (its own step), pools (MyISAM), problems.

import { fixed, live } from './go_sections.js';
import {
  formatDuration, formatFacing, formatMoney, formatRespawn, facingDegrees, parseFacing, parseMoney, parseRespawn,
} from '../panels/units.js';

const OWNERS = { spawn: 'creature', addon: 'creature_addon', equipment: 'creature_equipment', template: 'creature_template' };
const WHY = {
  formation: 'creature_groups: editing formations comes in its own step',
  path: 'Select a point of the path to edit it (paths show with O); N adds points after the selected one',
  pools: 'pool_creature and pool_creature_template are MyISAM: shown, not editable',
  issues: 'Found by this page, not stored in the database',
  questTitle: 'Titles belong to quest_template (a quest panel later)',
};
const WHY_KEY = 'The row\'s key: never changed here';
const MOVEMENT = [{ value: 0, label: 'Stands still' }, { value: 1, label: 'Wanders' }, { value: 2, label: 'Walks a path' }];
const WANDER_START = 5;   // yards: a spawn set to wander with radius 0 gets this (alpha-core: 0 does not move)

// Placed apart (Place, Behaviour, Looks); every other spawn and addon column goes under More.
const PLACED = new Set(['spawn_id', 'map', 'position_x', 'position_y', 'position_z', 'orientation', 'spawntimesecsmin',
  'spawntimesecsmax', 'movement_type', 'wander_distance', 'display_id', 'mount_display_id', 'equipment_id',
  'stand_state', 'emote_state']);
// The NPC type's common fields, shown first when it is unfolded.
const COMMON = ['name', 'subname', 'faction', 'npc_flags', 'scale'];

export function npcTitle(name, id) {
  return `${name || 'NPC'} · NPC ${id}`;
}

// One value as text, by its field's meaning; plain: without the stored numbers (the panel's main rows).
function show(field, value, labels, plain = false) {
  if (value === null || value === undefined) return '—';
  if (field.unit === 'copper') return formatMoney(value);
  const unit = field.unit && !['radians'].includes(field.unit) ? ` ${field.unit}` : '';
  switch (field.widget) {
    case 'select': {
      const found = field.options.find(([v]) => v === value);
      return found === undefined ? `Unknown (${value})` : found[1];
    }
    case 'flags': {
      if (value === 0) return 'nothing special';
      const names = field.bits.filter(([bit]) => value & bit).map(([, label]) => label);
      const known = field.bits.reduce((all, [bit]) => all | bit, 0);
      const rest = value & ~known;
      if (rest) names.push(`0x${rest.toString(16)} (unknown)`);
      return names.join(', ');
    }
    case 'reference': {
      if (value === 0) return plain ? field.zero || 'nothing' : field.zero || 'none';
      if (value < 0) return field.note || 'none';
      const label = (labels[field.reference] || {})[String(value)];
      return label === undefined ? String(value) : label;
    }
    case 'bool':
      return value ? 'yes' : 'no';
    case 'float':
      return `${fixed(value)}${unit}`;
    case 'spells': {
      const ids = String(value).split(/\s+/).filter(Boolean);
      if (ids.length === 0) return 'none';
      return ids.map((id) => `${id} ${(labels.spell || {})[id] ?? ''}`.trim()).join('\n');
    }
    case 'text':
      return value === '' ? '(empty)' : String(value);
    default:
      return `${value}${unit}`;
  }
}

// The stored number behind a shown name (grey after it, panels/panel_sections.js), or null when the text is the
// number itself.
function storedOf(field, value, labels) {
  if (value === null || value === undefined) return null;
  switch (field.widget) {
    case 'select':
      return field.options.some(([v]) => v === value) ? value : null;
    case 'flags':
      return value === 0 ? null : `0x${value.toString(16)}`;
    case 'reference':
      return value !== 0 && (value < 0 || (labels[field.reference] || {})[String(value)] !== undefined) ? value : null;
    default:
      return null;
  }
}

// The row of one field: the draft's value shown by its meaning, editable by its widget. label: instead of the
// field's own; plain: shown without the stored numbers.
function fieldRow(field, values, labels, editing, { label = field.label, plain = false } = {}) {
  const base = values === null ? null : values[field.column];
  if (editing === null || field.widget === 'key') {
    const cell = { text: show(field, base, labels, plain) };
    if (field.widget === 'key') cell.readOnly = field.note || WHY_KEY;
    else if (field.note) cell.title = field.note;
    stored(cell, storedOf(field, base, labels), plain);
    return [label, cell];
  }
  const { edit, owner, key } = editing;
  const mark = edit.field(owner, key, field.column, base);
  const value = mark.value;
  // names: the detail's, and those learned from searches (an id picked in the draft)
  const known = { ...labels };
  const learned = field.widget === 'reference' && value > 0 ? edit.label(field.reference, value) : undefined;
  if (learned !== undefined) known[field.reference] = { ...(labels[field.reference] || {}), [String(value)]: learned };
  // a search commits the chosen item, a checkbox true or false; the column takes the value (1 or 0)
  const set = (to) => edit.set(owner, key, { [field.column]: field.widget === 'reference' ? to.value
    : field.widget === 'bool' ? (to ? 1 : 0) : field.widget === 'spells' ? to.trim() : to }, field.label.toLowerCase());
  const cell = { text: show(field, value, known, plain), pending: mark.pending, was: mark.was,
    edit: live({ ...specOf(field, value, edit, plain), commit: (to) => set(to) }, [field.column], edit) };
  if (field.note) cell.title = field.note;
  stored(cell, storedOf(field, value, known), plain);
  return [label, cell];
}

// The stored number: grey after the value, or only on hover in the plain main rows.
function stored(cell, number, plain) {
  if (number === null) return;
  if (!plain) cell.id = number;
  else cell.title = `${cell.title ? `${cell.title}. ` : ''}Stored as ${number}`;
}

function rows(fields, values, labels, editing, keep = () => true) {
  return fields.filter(keep).map((field) => fieldRow(field, values, labels, editing));
}

// The shared editor's spec for a field's widget (panels/panel_sections.js).
function specOf(field, value, edit, plain = false) {
  const steps = edit.steps();
  if (field.unit === 'copper') {
    return { kind: 'text', value: formatMoney(value ?? 0), placeholder: '1g 5s 20c', parse: (text) => {
      const found = parseMoney(text);
      if (found.error) return found;
      return found.value > (field.max ?? Infinity) ? { error: `At most ${formatMoney(field.max)}.` } : found;
    } };
  }
  switch (field.widget) {
    case 'number':
      return { kind: 'number', value, step: 1, min: field.min ?? 0, max: field.max ?? 4294967295,
        unit: field.unit || undefined };
    case 'float':
      return { kind: 'number', value, step: 'any', min: field.min ?? undefined, max: field.max ?? undefined,
        unit: field.unit || undefined, stepSize: field.column === 'scale' ? steps.scale
          : field.unit === 'yards' ? steps.yards : undefined };
    case 'text':
      return { kind: 'text', value: value ?? '', maxLength: field.max_length || 255 };
    case 'spells':
      return { kind: 'text', value: value ?? '', maxLength: 255 };
    case 'bool':
      return { kind: 'checkbox', value: Boolean(value), label: field.label };
    case 'select':
      return { kind: 'select', value, options: field.options.map(([v, label]) => ({ value: v, label })) };
    case 'flags':
      return { kind: 'flags', value, bits: field.bits.map(([bit, label]) => ({ bit, label })) };
    default:   // a reference: a lazy search with names; 0 (and -1 where allowed) typed as a number
      return { kind: 'search', placeholder: PLACEHOLDERS[field.reference] || 'Name or id',
        search: async (text) => {
          const hits = await edit.search(field.reference, text);
          const number = Number(text.trim());
          if (text.trim() !== '' && Number.isInteger(number) && number <= 0 && number >= (field.min ?? 0)) {
            hits.unshift({ value: number, label: `${number} (${number === 0 ? field.zero || 'none' : field.note || 'none'})` });
          }
          return hits;
        } };
  }
}

const PLACEHOLDERS = { creature: 'NPC name or entry', creature_display: 'Model name or display id',
  faction: 'Faction name or id', spell: 'Spell name or id', item: 'Item name or id', equipment: 'An item in the set',
  emote: 'Emote name or id', creature_spells: 'Spell list name or id', creature_loot: 'An item it drops',
  pickpocketing_loot: 'An item it drops', skinning_loot: 'An item it drops' };

export function npcSections(detail, { issues, edit = null, actions = null, zone = null, path = null, ready = null }) {
  const { fields, values, labels } = detail;
  const template = values.template;
  const id = detail.id;
  const byColumn = (list) => new Map(list.map((field) => [field.column, field]));
  const spawnFields = byColumn(fields.spawn);
  const addonFields = byColumn(fields.addon);
  const templateFields = byColumn(fields.template);
  const editing = (table, key) => (edit === null || key === null || key === undefined ? null
    : { edit, owner: OWNERS[table], key });
  const spawnEditing = editing('spawn', id);
  // A spawn without an addon row shows alpha-core's defaults (editable: the first edit makes the row); a server
  // that sends no defaults (an older one) leaves the addon's rows read only.
  const addonValues = values.addon === null ? detail.addon_defaults ?? null : values.addon;
  const addonEditing = addonValues === null ? null : editing('addon', id);
  const draft = (owner, column, base) => (edit === null ? base : edit.field(owner, owner === 'creature' ? id
    : owner === 'creature_template' ? detail.entry : id, column, base).value);
  const spawnValue = (column) => draft('creature', column, values.spawn[column]);
  const addonValue = (column) => (addonValues === null ? null : draft('creature_addon', column, addonValues[column]));
  const templateValue = (column) => (template === null ? null : draft('creature_template', column, template[column]));

  // --- summary and actions ------------------------------------------------------------------------------
  const head = { title: null, summary: summaryOf(detail, templateValue, templateFields, labels, edit),
    actions };

  // --- Place --------------------------------------------------------------------------------------------
  const [x, y, z] = ['x', 'y', 'z'].map((axis, i) => draft('creature', `position_${axis}`, detail.position[i]));
  const orientation = draft('creature', 'orientation', detail.orientation);
  const shown = `${fixed(x, 1)} · ${fixed(y, 1)} · ${fixed(z, 1)} yd`;
  const exact = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const positionRow = edit === null ? shown : {
    text: shown, title: `x ${fixed(x)}, y ${fixed(y)}, z ${fixed(z)}`,
    pending: ['x', 'y', 'z'].some((axis) => edit.field('creature', id, `position_${axis}`, 0).pending),
    edit: live({ kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'], stepSize: edit.steps().yards,
      commit: (next) => edit.set('creature', id, { position_x: next[0], position_y: next[1], position_z: next[2] },
        'move') }, ['position_x', 'position_y', 'position_z'], edit) };
  const facingRow = edit === null ? formatFacing(orientation) : {
    text: formatFacing(orientation), title: 'Degrees anticlockwise from north (0 north, 90 west, 270 east), or a '
      + 'direction such as east. R turns it to face the pointer; "," and "." turn it 15 degrees.',
    pending: edit.field('creature', id, 'orientation', 0).pending,
    edit: live({ kind: 'text', value: String(Math.round(facingDegrees(orientation)) % 360), placeholder: 'east or 263',
      parse: parseFacing, commit: (radians) => edit.set('creature', id, { orientation: Number(radians.toFixed(4)) }, 'turn') },
    ['orientation'], edit) };
  const place = { title: 'Place', aside: zone, rows: [['Position', positionRow], ['Facing', facingRow]] };

  // --- Behaviour ----------------------------------------------------------------------------------------
  const low = spawnValue('spawntimesecsmin');
  const high = spawnValue('spawntimesecsmax');
  const respawnRow = edit === null ? formatRespawn(low, high) : {
    text: formatRespawn(low, high), title: 'One time ("5 min"), or the shortest and longest ("5-6 min")',
    pending: ['spawntimesecsmin', 'spawntimesecsmax'].some((c) => edit.field('creature', id, c, 0).pending),
    edit: live({ kind: 'text', value: formatRespawn(low, high), placeholder: '5 min, or 5-6 min', parse: parseRespawn,
      autoOpen: ready === 'respawn',
      commit: ([min, max]) => edit.set('creature', id, { spawntimesecsmin: min, spawntimesecsmax: max }, 'respawn time') },
    ['spawntimesecsmin', 'spawntimesecsmax'], edit) };
  const movement = spawnValue('movement_type');
  const wander = spawnValue('wander_distance');
  const movementRow = edit === null ? (MOVEMENT.find((m) => m.value === movement) || { label: `${movement}` }).label : {
    pending: ['movement_type', 'wander_distance'].some((c) => edit.field('creature', id, c, 0).pending),
    choice: { options: MOVEMENT, value: movement, commit: (to) => edit.set('creature', id, to === 1 && !(wander > 0)
      ? { movement_type: 1, wander_distance: WANDER_START } : { movement_type: to }, 'movement') } };
  const behaviour = [['Respawn time', respawnRow], ['Movement', movementRow]];
  if (movement === 1) behaviour.push(fieldRow(spawnFields.get('wander_distance'), values.spawn, labels, spawnEditing));
  const stored = detail.movement.path;   // the loaded summary, when the paths of its tiles are not loaded
  if (movement === 2 || path !== null || stored !== null) {
    behaviour.push(['Path', { text: path !== null ? pathText(path, movement) : storedPathText(stored, movement),
      readOnly: WHY.path }]);
  }
  const group = detail.movement.group;
  if (group !== null) behaviour.push(['Formation', { text: formationText(group, id), readOnly: WHY.formation }]);
  if (addonValues !== null) {
    behaviour.push(fieldRow(addonFields.get('stand_state'), addonValues, labels, addonEditing, { plain: true }));
    behaviour.push(fieldRow({ ...addonFields.get('emote_state'), zero: 'nothing' }, addonValues, labels, addonEditing,
      { plain: true }));
  }

  // --- Quests -------------------------------------------------------------------------------------------
  const quests = questSection(detail, edit);

  // --- Looks --------------------------------------------------------------------------------------------
  const looks = { title: 'Looks', rows: looksRows(detail, { addonValue, addonFields, addonValues, addonEditing,
    templateValue, labels, edit }) };

  // --- folded: more for this spawn, the equipment set, the NPC type -------------------------------------
  const moreRows = [
    ...rows(fields.spawn, values.spawn, labels, spawnEditing, (field) => !PLACED.has(field.column)),
    ...(addonValues === null ? [] : rows(fields.addon, addonValues, labels, addonEditing,
      (field) => !PLACED.has(field.column))),
    ['Map', { text: String(detail.map), readOnly: 'Moving to another map comes with the move tool' }],
    ['Spawn id', { text: String(id), copy: String(id), copyLabel: 'Copy the spawn id', readOnly: WHY_KEY }],
    ['Teleport', { text: `.tel coords ${detail.map} ${exact} ${fixed(orientation)}`,
      copy: `.tel coords ${detail.map} ${exact} ${fixed(orientation)}`, copyLabel: 'Copy a .tel command to this spot',
      readOnly: 'Computed from the position and facing' }],
    ['Model file', detail.display.model === null ? '—' : { text: detail.display.model, path: true,
      readOnly: 'Follows the model' }],
  ];
  for (const pool of detail.pools) {
    moreRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'NPC type'})`, {
      text: `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance})`,
      readOnly: WHY.pools }]);
  }
  const more = { title: 'More for this spawn', fold: { id: 'npc-more',
    hint: `other types it may spawn as, health, mana, visibility, turned off, spawn flags (${moreRows.length})` },
  rows: moreRows, note: values.addon === null && addonValues !== null
    ? 'No creature_addon row yet: alpha-core\'s defaults. The first edit of a "this spawn only" value makes it.' : null };

  const sections = [head, place, { title: 'Behaviour', rows: behaviour }, quests, looks, more];
  if (values.equipment !== null) {
    const users = detail.equipment_users;
    sections.push({ title: `Equipment set ${detail.equipment_entry}`, tone: 'template',
      fold: { id: 'npc-equipment', hint: `carried by ${users} spawn${users === 1 ? '' : 's'}: a change affects them all` },
      note: `The ${detail.equipment_source === 'addon' ? 'set this spawn picks' : 'NPC type\'s set'}; saving a change asks first.`,
      rows: rows(fields.equipment, values.equipment, labels, editing('equipment', detail.equipment_entry)) });
  }
  if (template !== null) {
    const count = detail.spawn_count;
    const typeEditing = editing('template', detail.entry);
    const common = COMMON.map((column) => templateFields.get(column)).filter(Boolean);
    sections.push({ title: `NPC type: ${templateValue('name') || 'NPC'} (entry ${detail.entry})`, tone: 'template',
      fold: { id: 'npc-type', hint: `changes affect every spawn of it: ${count} spawn${count === 1 ? '' : 's'}` },
      note: 'Saving a change here asks first.',
      rows: [
        ...common.slice(0, 2).map((field) => fieldRow(field, template, labels, typeEditing)),
        levelRow(template, templateValue, edit, detail.entry),
        ...common.slice(2).map((field) => fieldRow(field, template, labels, typeEditing)),
      ],
      more: { id: 'npc-type-more', label: 'More', hint: 'models, combat, resistances, spells, loot, flags',
        rows: rows(fields.template, template, labels, typeEditing,
          (field) => field.column !== 'entry' && !COMMON.includes(field.column)
            && field.column !== 'level_min' && field.column !== 'level_max') } });
  }
  if (issues.length > 0) {
    sections.push({ title: 'Problems', rows: issues.map((found) => [found.kind, {
      text: found.detail === null ? '' : JSON.stringify(found.detail), readOnly: WHY.issues }]) });
  }
  return sections;
}

// "Level 25 · Stormwind · Quest giver, Vendor": what it is, in a line.
function summaryOf(detail, templateValue, templateFields, labels, edit) {
  if (detail.values.template === null) return `No NPC type (creature_template ${detail.entry} is missing)`;
  const [low, high] = [templateValue('level_min'), templateValue('level_max')];
  const parts = [low === high ? `Level ${low}` : `Level ${low}–${high}`];
  const faction = templateValue('faction');
  const factionName = (labels.faction || {})[String(faction)] ?? (edit === null ? undefined : edit.label('faction', faction));
  if (factionName) parts.push(factionName);
  const flags = templateValue('npc_flags');
  const field = templateFields.get('npc_flags');
  if (flags && field) parts.push(field.bits.filter(([bit]) => flags & bit).map(([, label]) => label).join(', '));
  if (detail.new) parts.push('not saved yet');
  return parts.join(' · ');
}

// Level as one value or a range, typed "25" or "24-26".
function levelRow(template, templateValue, edit, entry) {
  const [low, high] = [templateValue('level_min'), templateValue('level_max')];
  const text = low === high ? String(low) : `${low}–${high}`;
  if (edit === null) return ['Level', text];
  const parse = (typed) => {
    const found = String(typed).trim().match(/^(\d+)\s*(?:(?:-|–|to)\s*(\d+))?$/);
    if (found === null) return { error: 'Type a level, or the lowest and highest ("24-26").' };
    const [a, b] = [Number(found[1]), Number(found[2] ?? found[1])];
    if (a < 1 || b > 255) return { error: 'Levels go from 1 to 255.' };
    if (a > b) return { error: `The lowest level (${a}) is above the highest (${b}). Swap them.` };
    return { value: [a, b] };
  };
  return ['Level', { text,
    pending: ['level_min', 'level_max'].some((c) => edit.field('creature_template', entry, c, 0).pending),
    edit: live({ kind: 'text', value: text, placeholder: '25, or 24-26', parse,
      commit: ([a, b]) => edit.set('creature_template', entry, { level_min: a, level_max: b }, 'level') },
    ['level_min', 'level_max'], edit) }];
}

// Model, Holds, Mount: the one shown, whose it is (this spawn's addon or the NPC type), edited as this spawn's.
function looksRows(detail, { addonValue, addonFields, addonValues, addonEditing, templateValue, labels, edit }) {
  const name = (kind, value) => (labels[kind] || {})[String(value)] ?? (edit === null ? undefined : edit.label(kind, value));
  const whose = (own) => (own ? 'this spawn only' : 'from the NPC type');
  const cell = (column, text, own, id = null) => {
    const shownId = id ? { id } : {};
    if (addonEditing === null) return { text: `${text} (${whose(own)})`, readOnly: 'No creature_addon row', ...shownId };
    const [, value] = fieldRow(addonFields.get(column), addonValues, labels, addonEditing);
    const { id: _, ...rest } = value;
    return { ...rest, ...shownId, text: `${text} (${whose(own)})`, title: `${addonFields.get(column).note || ''} Editing it `
      + 'here changes this spawn only.'.trim() };
  };
  const display = addonValue('display_id');
  const ownModel = display !== null && display > 0;
  const modelId = ownModel ? display : detail.display.id;
  const model = modelId ? name('creature_display', modelId) ?? 'model' : 'none';
  const equipment = detail.values.equipment;
  const items = equipment === null ? [] : ['equipentry1', 'equipentry2', 'equipentry3']
    .map((column) => equipment[column]).filter((item) => item > 0).map((item) => name('item', item) ?? `item ${item}`);
  const mount = addonValue('mount_display_id');
  const typeMount = templateValue('mount_display_id');
  const shownMount = mount === null || mount < 0 ? typeMount : mount;
  return [
    ['Model', cell('display_id', model, ownModel, modelId)],
    ['Holds', cell('equipment_id', items.length === 0 ? 'nothing' : items.join(', '), detail.equipment_source === 'addon')],
    ['Mount', cell('mount_display_id', shownMount ? name('creature_display', shownMount) ?? 'a model' : 'none',
      mount !== null && mount >= 0 && addonValues !== null && detail.values.addon !== null, shownMount)],
  ];
}

// "4 points · stops 6 s in all · its own path": the path as the draft has it.
function pathText(path, movement) {
  if (path === null) return movement === 2 ? 'No path yet: press N (or "Give it a path…" in its menu) to draw one.'
    : 'Has a path, walked only by scripts (Movement is not "Walks a path").';
  const points = path.points.length;
  const waits = path.points.reduce((sum, node) => sum + (node[5] || 0), 0) / 1000;
  let length = 0;
  for (let i = 0; i < points; i += 1) {
    const [a, b] = [path.points[i], path.points[(i + 1) % points]];
    length += Math.hypot(b[1] - a[1], b[2] - a[2], b[3] - a[3]);
  }
  const whose = path.owner === 'creature_movement_template' || path.source === 'entry' ? 'shared by its NPC type'
    : path.owner === null ? 'a special path (read only)' : 'its own';
  return `${points} point${points === 1 ? '' : 's'} · ${fixed(length, 0)} yd round · `
    + `${waits > 0 ? `stops ${formatDuration(waits)} in all` : 'no stops'} · ${whose}`
    + `${movement === 2 ? '' : ' · walked only by scripts'}`;
}

function storedPathText(stored, movement) {
  if (stored === null) return pathText(null, movement);
  const whose = { guid: 'its own', entry: 'shared by its NPC type', special: 'a special path (read only)' }[stored.source];
  const waits = stored.waits_ms / 1000;
  return `${stored.points} point${stored.points === 1 ? '' : 's'} · ${waits > 0 ? `stops ${formatDuration(waits)} in all`
    : 'no stops'} · ${whose}${movement === 2 ? '' : ' · walked only by scripts'}`;
}

function formationText(group, id) {
  if (group.leader === id) return `Leads ${group.members.length - 1} other${group.members.length === 2 ? '' : 's'}`
    + `${group.moving ? ', who follow its path' : ''}`;
  return `Follows NPC ${group.leader}${group.moving ? ' on its path' : ''}`;
}

// The quests the NPC type starts and ends: lists edited by searching quest_template (cards come with step 5).
function questSection(detail, edit) {
  const entry = detail.entry;
  const list = (column, links) => {
    const base = links.map((link) => link.quest).sort((a, b) => a - b);
    const titles = new Map(links.map((link) => [link.quest, link.title === null ? '(not in quest_template)'
      : `${link.title}${link.ignored ? ' (turned off)' : ''}`]));
    if (edit === null || detail.values.template === null) {
      return [base.length, base.length === 0 ? 'none' : base.map((quest) => `${titles.get(quest)} (${quest})`).join('\n')];
    }
    const mark = edit.field('creature_quests', entry, column, base);
    const titleOf = (quest) => titles.get(quest) ?? edit.label('quest', quest) ?? '';
    const current = mark.value;
    const label = (quest) => `${titleOf(quest)} (${quest})`.trim();
    return [current.length, { text: current.length === 0 ? 'none' : current.map(label).join('\n'),
      pending: mark.pending, was: mark.was, title: WHY.questTitle,
      edit: live({ kind: 'list', placeholder: 'Quest title or id',
        items: current.map((quest) => ({ value: quest, label: label(quest) })),
        search: (text) => edit.search('quest', text),
        commit: (next) => edit.set('creature_quests', entry, { [column]: [...next].sort((a, b) => a - b) },
          column === 'starts' ? 'quests started' : 'quests ended') }, [column], edit) }];
  };
  const [started, starts] = list('starts', detail.quests.starts);
  const [ended, ends] = list('ends', detail.quests.ends);
  return { title: 'Quests', aside: `${started} started · ${ended} ended`,
    note: 'Of the NPC type: every spawn of it starts and ends these; saving them asks first.',
    rows: [['Starts', starts], ['Ends', ends]] };
}

export function npcTileSections(spawn) {
  const [x, y, z] = spawn.position;
  return [{ title: 'From the loaded tile', rows: [
    ['Name', spawn.name || '—'], ['NPC type', String(spawn.entry)], ['Spawn id', String(spawn.id)],
    ['Position', `${fixed(x, 1)} · ${fixed(y, 1)} · ${fixed(z, 1)} yd`],
  ] }];
}
