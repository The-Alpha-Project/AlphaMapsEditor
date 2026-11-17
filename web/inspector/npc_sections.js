// An NPC panel's content (the spawn inspector, NPC step A, read only): sections as plain data for
// panels/panel_sections.js, from GET /api/creatures/<spawn id> (app/spawns/creatures/detail.py). Every column is
// shown by what it means (app/spawns/creatures/types.py: the field's widget, options, bits and reference kind),
// so this file names no column but the ones it groups. No elements here.
//
//   npcTitle(name, id) -> string
//   npcSections(detail, { issues, onGo }) -> sections
//   npcTileSections(spawn) -> sections        what the loaded tile says, when the server has no answer
//
// Sections: identity, position (with Go and a .tel line), spawn, addon (creature_addon), equipment (the set it
// carries: the addon's, else the template's), template (apart: "affects N spawns"), quests started and ended,
// formation, waypoint path, pools (MyISAM), data issues. Editing comes in NPC step B.

import { fixed } from './go_sections.js';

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

function rows(fields, values, labels, skip = new Set()) {
  return fields.filter((field) => !skip.has(field.column)).map((field) => {
    const text = show(field, values[field.column], labels);
    const cell = { text };
    if (field.widget === 'key') cell.readOnly = field.note || WHY_KEY;
    if (field.note) cell.title = field.note;
    return [field.label, cell];
  });
}

export function npcSections(detail, { issues, onGo }) {
  const { fields, values, labels } = detail;
  const spawn = values.spawn;
  const template = values.template;
  const [x, y, z] = detail.position;
  const coordinates = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const teleport = `.tel coords ${detail.map} ${coordinates} ${fixed(detail.orientation)}`;
  const degrees = (detail.orientation * 180) / Math.PI;
  const displayLabel = (labels.creature_display || {})[String(detail.display.id)];

  const identity = { title: 'Identity', rows: [
    ['Name', template === null ? { text: 'no creature_template row', muted: true }
      : { text: template.name || '(empty)' }],
    ...(template !== null && template.subname ? [['Subname', `<${template.subname}>`]] : []),
    ['Entry', String(detail.entry)],
    ['Spawn id', { text: String(detail.id), copy: String(detail.id), copyLabel: 'Copy the spawn id',
      readOnly: WHY_KEY }],
    ['Display', detail.display.id === 0 ? '—' : `${detail.display.id}${displayLabel ? ` ${displayLabel}` : ''}`
      + (values.addon !== null && values.addon.display_id ? ' (the addon\'s)' : '')],
    ['Model', detail.display.model === null ? '—' : { text: detail.display.model, path: true }],
  ] };

  const position = { title: 'Position', rows: [
    ['Map', { text: String(detail.map), readOnly: 'Moving to another map comes with the move tool' }],
    ['x, y, z', { text: coordinates, copy: coordinates, copyLabel: 'Copy the coordinates' }],
    ['Orientation', `${fixed(detail.orientation, 4)} rad (${fixed(degrees, 1)}°)`],
    ['Teleport', { text: teleport, copy: teleport, copyLabel: 'Copy a .tel command to this spot',
      actions: [{ label: 'Go', title: 'Move the camera to this NPC, looking at it', run: onGo }] }],
  ] };

  const spawnRows = rows(fields.spawn, spawn, labels, IDENTITY);
  for (const pool of detail.pools) {
    spawnRows.push([`Pool (by ${pool.kind === 'spawn' ? 'spawn id' : 'entry'})`, {
      text: `${pool.pool}${pool.description ? ` – ${pool.description}` : ''} (chance ${pool.chance})`,
      readOnly: 'pool_creature and pool_creature_template are MyISAM: shown, not editable' }]);
  }

  const addon = values.addon === null
    ? { title: 'Addon', rows: [], empty: 'No creature_addon row: the template\'s display, mount and equipment, standing.' }
    : { title: 'Addon', note: 'creature_addon, this spawn only.', rows: rows(fields.addon, values.addon, labels) };

  const equipment = values.equipment === null
    ? { title: 'Equipment', rows: [], empty: 'No equipment set.' }
    : { title: `Equipment ${detail.equipment_entry} (the ${detail.equipment_source}'s set)`,
      note: detail.equipment_source === 'template' ? 'creature_equip_template: shared by every NPC naming this set.'
        : 'creature_equip_template, named by this spawn\'s addon.',
      rows: rows(fields.equipment, values.equipment, labels) };

  const sections = [identity, position, { title: 'Spawn', rows: spawnRows }, addon, equipment];
  if (template !== null) {
    const count = detail.spawn_count;
    sections.push({ title: `Template ${detail.entry} – affects ${count} spawn${count === 1 ? '' : 's'}`,
      tone: 'template', note: 'creature_template: changes here change every spawn of this entry.',
      rows: rows(fields.template, template, labels, new Set(['entry'])) });
  }
  sections.push(questSection(detail), formationSection(detail), pathSection(detail), {
    title: 'Data issues',
    rows: issues.map((found) => [found.kind, { text: found.detail === null ? '' : JSON.stringify(found.detail),
      readOnly: 'Found by this page, not stored in the database' }]),
    empty: 'None noted.',
  });
  return sections;
}

function questSection(detail) {
  const list = (links) => (links.length === 0 ? 'none' : links.map((link) => `${link.quest} ${link.title === null
    ? '(not in quest_template)' : link.title}${link.ignored ? ' (ignored)' : ''}`).join('\n'));
  return { title: 'Quests', note: 'Of the entry: every spawn of it starts and ends these.',
    rows: [['Starts', list(detail.quests.starts)], ['Ends', list(detail.quests.ends)]] };
}

function formationSection(detail) {
  const group = detail.movement.group;
  if (group === null) return { title: 'Formation', rows: [], empty: 'In no creature group.' };
  const leads = group.leader === detail.id;
  const members = group.members.map((m) => `${m.spawn} at ${fixed(m.distance, 1)} yd, ${fixed(m.angle, 2)}`
    + `${m.spawn === detail.id ? ' (this one)' : ''}`).join('\n');
  return { title: 'Formation', note: 'creature_groups (read only for now).', rows: [
    ['Leader', leads ? `${group.leader} (this one)` : String(group.leader)],
    ['Members', members || 'none'],
    ['Moves together', group.moving ? 'yes (flag 0x1: the members follow the leader\'s path)'
      : 'no (a group without formation movement)'],
  ] };
}

function pathSection(detail) {
  const path = detail.movement.path;
  const type = detail.values.spawn.movement_type;
  if (path === null) return { title: 'Waypoint path', rows: [], empty: type === 2 ? 'Movement type 2 but no path found.'
    : 'No path.' };
  const sources = { guid: 'creature_movement (this spawn)', entry: 'creature_movement_template (its entry)',
    special: 'creature_movement_special (its entry)' };
  return { title: 'Waypoint path', note: 'Read only; editing paths comes in its own step.', rows: [
    ['Source', sources[path.source]],
    ['Points', String(path.points)],
    ['Waits', `${fixed(path.waits_ms / 1000, 1)} s in all`],
    ['Walked', type === 2 ? 'yes (movement type 2)' : 'only by scripts (movement type is not 2)'],
  ] };
}

export function npcTileSections(spawn) {
  const [x, y, z] = spawn.position;
  return [{ title: 'From the loaded tile', rows: [
    ['Name', spawn.name || '—'], ['Entry', String(spawn.entry)], ['Spawn id', String(spawn.id)],
    ['x, y, z', `${fixed(x)} ${fixed(y)} ${fixed(z)}`],
  ] }];
}
