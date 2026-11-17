// An NPC panel's content (the spawn inspector): sections as plain data for
// panels/panel_sections.js, from GET /api/creatures/<spawn id> (app/spawns/creatures/detail.py). Every column is
// shown by what it means (app/spawns/creatures/types.py: the field's widget, options, bits and reference kind),
// so this file names no column but the ones it groups. No elements here.
//
//   npcTitle(name, id) -> string
//   npcSections(detail, { issues, onGo, edit }) -> sections   edit: the inspector's editor (or null: read only)
//   npcTileSections(spawn) -> sections        what the loaded tile says, when the server has no answer
//
// Sections: identity, position (with Go and a .tel line), spawn, addon (creature_addon), equipment (the set it
// carries: the addon's, else the template's), template (apart: "affects N spawns"), quests started and ended,
// formation, waypoint path, pools (MyISAM), data issues.
// Editing (NPC step B): every value but the keys (spawn id, entry of the template, map), each by its field's widget
// (number, decimal, text, checkbox, dropdown, flags, a lazy search with names for a reference, spells as a list of
// ids), live as every panel (go_sections.js live). Owners: 'creature' (spawn), 'creature_addon' (a spawn without
// a row shows alpha-core's defaults; the first edit makes the row), 'creature_equipment' (the set it carries),
// 'creature_template' and 'creature_quests' (the entry; saving them asks first, naming the spawns they affect).
// Read only, with a tooltip saying why: keys, formation and path (their own steps), pools (MyISAM), data issues.

import { fixed, live } from './go_sections.js';

const OWNERS = { spawn: 'creature', addon: 'creature_addon', equipment: 'creature_equipment', template: 'creature_template' };
const WHY = {
  formation: 'creature_groups: editing formations comes in its own step',
  path: 'Waypoint paths: editing them comes in its own step',
  pools: 'pool_creature and pool_creature_template are MyISAM: shown, not editable',
  issues: 'Found by this page, not stored in the database',
  questTitle: 'Titles belong to quest_template (a quest panel later)',
};

const IDENTITY = new Set(['spawn_id', 'map', 'position_x', 'position_y', 'position_z', 'orientation']);
const WHY_KEY = 'The row\'s key: never changed here';

export function npcTitle(name, id) {
  return `${name || 'NPC'} · ${id}`;
}

// One value as text, by its field's meaning.
function show(field, value, labels) {
  if (value === null || value === undefined) return '—';
  const unit = field.unit && !['radians'].includes(field.unit) ? ` ${field.unit}` : '';
  switch (field.widget) {
    case 'select': {
      const found = field.options.find(([v]) => v === value);
      return `${found === undefined ? 'Unknown' : found[1]} (${value})`;
    }
    case 'flags': {
      if (value === 0) return '0';
      const names = field.bits.filter(([bit]) => value & bit).map(([, label]) => label);
      const known = field.bits.reduce((all, [bit]) => all | bit, 0);
      const rest = value & ~known;
      if (rest) names.push(`0x${rest.toString(16)} (unknown)`);
      return `${value} (0x${value.toString(16)}): ${names.join(', ')}`;
    }
    case 'reference': {
      if (value === 0) return `0 (${field.zero})`;
      if (value < 0) return `${value} (${field.note || 'none'})`;
      const label = (labels[field.reference] || {})[String(value)];
      return label === undefined ? String(value) : `${value} ${label}`;
    }
    case 'bool':
      return value ? 'yes (1)' : 'no (0)';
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

// The rows of one table's fields: the draft's value shown by its meaning, editable by its widget.
function rows(fields, values, labels, skip = new Set(), editing = null) {
  return fields.filter((field) => !skip.has(field.column)).map((field) => {
    const base = values[field.column];
    if (editing === null || field.widget === 'key') {
      const cell = { text: show(field, base, labels) };
      if (field.widget === 'key') cell.readOnly = field.note || WHY_KEY;
      else if (field.note) cell.title = field.note;
      return [field.label, cell];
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
    const cell = { text: show(field, value, known), pending: mark.pending, was: mark.was,
      edit: live({ ...specOf(field, value, edit), commit: (to) => set(to) }, [field.column], edit) };
    if (field.note) cell.title = field.note;
    return [field.label, cell];
  });
}

// The shared editor's spec for a field's widget (panels/panel_sections.js).
function specOf(field, value, edit) {
  const steps = edit.steps();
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
      return { kind: 'select', value, options: field.options.map(([v, label]) => ({ value: v, label: `${label} (${v})` })) };
    case 'flags':
      return { kind: 'flags', value, bits: field.bits.map(([bit, label]) => ({ bit, label })) };
    default:   // a reference: a lazy search with names; 0 (and -1 where allowed) typed as a number
      return { kind: 'search', placeholder: PLACEHOLDERS[field.reference] || 'Name or id',
        search: async (text) => {
          const hits = await edit.search(field.reference, text);
          const number = Number(text.trim());
          if (text.trim() !== '' && Number.isInteger(number) && number <= 0 && number >= (field.min ?? 0)) {
            hits.unshift({ value: number, label: `${number} (${number === 0 ? field.zero : field.note || 'none'})` });
          }
          return hits;
        } };
  }
}

const PLACEHOLDERS = { creature: 'Template name or entry', creature_display: 'Model name or display id',
  faction: 'Faction name or id', spell: 'Spell name or id', item: 'Item name or id', equipment: 'An item in the set',
  emote: 'Emote name or id', creature_spells: 'Spell list name or id', creature_loot: 'An item it drops',
  pickpocketing_loot: 'An item it drops', skinning_loot: 'An item it drops' };

export function npcSections(detail, { issues, onGo, edit = null }) {
  const { fields, values, labels } = detail;
  const spawn = values.spawn;
  const template = values.template;
  const id = detail.id;
  const editing = (table, key) => (edit === null || key === null || key === undefined ? null
    : { edit, owner: OWNERS[table], key });
  const draft = (column, base) => (edit === null ? base : edit.field('creature', id, column, base).value);
  const [x, y, z] = ['x', 'y', 'z'].map((axis, i) => draft(`position_${axis}`, detail.position[i]));
  const orientation = draft('orientation', detail.orientation);
  const coordinates = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const teleport = `.tel coords ${detail.map} ${coordinates} ${fixed(orientation)}`;
  const degrees = (orientation * 180) / Math.PI;
  const displayLabel = (labels.creature_display || {})[String(detail.display.id)];

  const identity = { title: 'Identity', rows: [
    ['Name', template === null ? { text: 'no creature_template row', muted: true }
      : { text: template.name || '(empty)', readOnly: 'A template field: edit it in the Template section below' }],
    ...(template !== null && template.subname ? [['Subname', `<${template.subname}>`]] : []),
    ['Entry', { text: String(detail.entry), readOnly: 'Edit Entry 1-4 in the Spawn section' }],
    ['Spawn id', { text: String(id), copy: String(id), copyLabel: 'Copy the spawn id', readOnly: WHY_KEY }],
    ['Display', { text: detail.display.id === 0 ? '—' : `${detail.display.id}${displayLabel ? ` ${displayLabel}` : ''}`
      + (values.addon !== null && values.addon.display_id ? ' (the addon\'s)' : ''),
    readOnly: 'Shown: the addon\'s display, else the template\'s first (edit them there)' }],
    ['Model', detail.display.model === null ? '—' : { text: detail.display.model, path: true,
      readOnly: 'Follows the display' }],
  ] };

  const positionRow = edit === null ? coordinates : {
    text: coordinates, copy: coordinates, copyLabel: 'Copy the coordinates',
    pending: ['x', 'y', 'z'].some((axis) => edit.field('creature', id, `position_${axis}`, 0).pending),
    edit: live({ kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'], stepSize: edit.steps().yards,
      commit: (next) => edit.set('creature', id, { position_x: next[0], position_y: next[1], position_z: next[2] },
        'move') }, ['position_x', 'position_y', 'position_z'], edit) };
  const orientationRow = edit === null ? `${fixed(orientation, 4)} rad (${fixed(degrees, 1)}°)` : {
    text: `${fixed(orientation, 4)} rad (${fixed(degrees, 1)}°)`,
    pending: edit.field('creature', id, 'orientation', 0).pending,
    edit: live({ kind: 'number', value: Number(degrees.toFixed(2)), step: 'any', min: -360, max: 720,
      unit: 'degrees', stepSize: edit.steps().degrees,
      commit: (value) => edit.set('creature', id, { orientation: ((((value * Math.PI) / 180) % (2 * Math.PI))
        + 2 * Math.PI) % (2 * Math.PI) }, 'turn') }, ['orientation'], edit) };
  const position = { title: 'Position', rows: [
    ['Map', { text: String(detail.map), readOnly: 'Moving to another map comes with the move tool' }],
    ['x, y, z', positionRow],
    ['Orientation', orientationRow],
    ['Teleport', { text: teleport, copy: teleport, copyLabel: 'Copy a .tel command to this spot',
      readOnly: 'Computed from the position and orientation',
      actions: [{ label: 'Go', title: 'Move the camera to this NPC, looking at it', run: onGo }] }],
  ] };

  const spawnRows = rows(fields.spawn, spawn, labels, IDENTITY, editing('spawn', id));
  for (const pool of detail.pools) {
    spawnRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'entry'})`, {
      text: `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance})`,
      readOnly: WHY.pools }]);
  }

  // A spawn without an addon row shows alpha-core's defaults (editable: the first edit makes the row); a server
  // that sends no defaults (an older one) leaves the section read only.
  const addonValues = values.addon === null ? detail.addon_defaults : values.addon;
  const addon = values.addon === null && (edit === null || !addonValues)
    ? { title: 'Addon', rows: [], empty: 'No creature_addon row: the template\'s display, mount and equipment, standing.' }
    : { title: 'Addon', note: values.addon === null
      ? 'No creature_addon row: alpha-core\'s defaults (the template\'s display, mount and equipment). The first edit makes the row.'
      : 'creature_addon, this spawn only.', rows: rows(fields.addon, addonValues, labels, new Set(), editing('addon', id)) };

  const equipment = values.equipment === null
    ? { title: 'Equipment', rows: [], empty: 'No equipment set (set one in the Addon or Template section).' }
    : { title: `Equipment ${detail.equipment_entry} (the ${detail.equipment_source}'s set) – carried by `
        + `${detail.equipment_users} spawn${detail.equipment_users === 1 ? '' : 's'}`, tone: 'template',
      note: 'creature_equip_template: shared by every NPC naming this set; saving it asks first.',
      rows: rows(fields.equipment, values.equipment, labels, new Set(), editing('equipment', detail.equipment_entry)) };

  const sections = [identity, position, { title: 'Spawn', rows: spawnRows }, addon, equipment];
  if (template !== null) {
    const count = detail.spawn_count;
    sections.push({ title: `Template ${detail.entry} – affects ${count} spawn${count === 1 ? '' : 's'}`,
      tone: 'template', note: 'creature_template: changes here change every spawn of this entry; saving them asks first.',
      rows: rows(fields.template, template, labels, new Set(['entry']), editing('template', detail.entry)) });
  }
  sections.push(questSection(detail, edit), formationSection(detail), pathSection(detail), {
    title: 'Data issues',
    rows: issues.map((found) => [found.kind, { text: found.detail === null ? '' : JSON.stringify(found.detail),
      readOnly: WHY.issues }]),
    empty: 'None noted.',
  });
  return sections;
}

// The quests the entry starts and ends: lists edited by searching quest_template, as for game objects.
function questSection(detail, edit) {
  const entry = detail.entry;
  const list = (column, links) => {
    const base = links.map((link) => link.quest).sort((a, b) => a - b);
    const titles = new Map(links.map((link) => [link.quest, link.title === null ? '(not in quest_template)'
      : `${link.title}${link.ignored ? ' (ignored)' : ''}`]));
    if (edit === null || detail.values.template === null) {
      return base.length === 0 ? 'none' : base.map((quest) => `${quest} ${titles.get(quest)}`).join('\n');
    }
    const mark = edit.field('creature_quests', entry, column, base);
    const titleOf = (quest) => titles.get(quest) ?? edit.label('quest', quest) ?? '';
    const current = mark.value;
    return { text: current.length === 0 ? 'none' : current.map((quest) => `${quest} ${titleOf(quest)}`.trim()).join('\n'),
      pending: mark.pending, was: mark.was, title: WHY.questTitle,
      edit: live({ kind: 'list', placeholder: 'Quest title or id',
        items: current.map((quest) => ({ value: quest, label: `${quest} ${titleOf(quest)}`.trim() })),
        search: (text) => edit.search('quest', text),
        commit: (next) => edit.set('creature_quests', entry, { [column]: [...next].sort((a, b) => a - b) },
          column === 'starts' ? 'quests started' : 'quests ended') }, [column], edit) };
  };
  return { title: 'Quests', note: 'Of the entry: every spawn of it starts and ends these; saving them asks first.',
    rows: [['Starts', list('starts', detail.quests.starts)], ['Ends', list('ends', detail.quests.ends)]] };
}

function formationSection(detail) {
  const group = detail.movement.group;
  if (group === null) return { title: 'Formation', rows: [], empty: 'In no creature group.' };
  const leads = group.leader === detail.id;
  const members = group.members.map((m) => `${m.spawn} at ${fixed(m.distance, 1)} yd, ${fixed(m.angle, 2)}`
    + `${m.spawn === detail.id ? ' (this one)' : ''}`).join('\n');
  return { title: 'Formation', note: 'creature_groups (read only for now).', rows: [
    ['Leader', { text: leads ? `${group.leader} (this one)` : String(group.leader), readOnly: WHY.formation }],
    ['Members', { text: members || 'none', readOnly: WHY.formation }],
    ['Moves together', { text: group.moving ? 'yes (flag 0x1: the members follow the leader\'s path)'
      : 'no (a group without formation movement)', readOnly: WHY.formation }],
  ] };
}

function pathSection(detail) {
  const path = detail.movement.path;
  const type = detail.values.spawn.movement_type;
  if (path === null) return { title: 'Waypoint path', rows: [], empty: type === 2 ? 'Movement type 2 but no path found.'
    : 'No path.' };
  const sources = { guid: 'creature_movement (this spawn)', entry: 'creature_movement_template (its entry)',
    special: 'creature_movement_special (its entry)' };
  const ro = (text) => ({ text, readOnly: WHY.path });
  return { title: 'Waypoint path', note: 'Read only; editing paths comes in its own step.', rows: [
    ['Source', ro(sources[path.source])],
    ['Points', ro(String(path.points))],
    ['Waits', ro(`${fixed(path.waits_ms / 1000, 1)} s in all`)],
    ['Walked', ro(type === 2 ? 'yes (movement type 2)' : 'only by scripts (movement type is not 2)')],
  ] };
}

export function npcTileSections(spawn) {
  const [x, y, z] = spawn.position;
  return [{ title: 'From the loaded tile', rows: [
    ['Name', spawn.name || '—'], ['Entry', String(spawn.entry)], ['Spawn id', String(spawn.id)],
    ['x, y, z', `${fixed(x)} ${fixed(y)} ${fixed(z)}`],
  ] }];
}
