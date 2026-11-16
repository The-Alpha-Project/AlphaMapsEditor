// A game object panel's content (the GO inspector, step 4): sections as plain data for panels/panel_sections.js,
// from GET /api/gameobjects/<spawn id> (app/spawns/routes.py gameobject_detail_document). No elements here.
//
//   goTitle(source, id) -> string                  source: the detail's template or the tile's spawn
//   goSections(detail, { issues, onGo }) -> sections
//       issues  [{kind, detail}] noted for it (issues/data_issues.js)
//       onGo    (button) => void: the Go button beside the .tel line
//   tileSections(spawn) -> sections                what the loaded tile says, when the server has no answer

export function goTitle(source, id) {
  const name = source !== undefined && source !== null && source.name ? source.name : 'Game object';
  return `${name} · ${id}`;
}

export function goSections(detail, { issues, onGo }) {
  const template = detail.template;
  const display = detail.display;
  const [x, y, z] = detail.position;
  const coordinates = `${fixed(x)} ${fixed(y)} ${fixed(z)}`;
  const teleport = `.tel coords ${detail.map} ${coordinates} ${fixed(detail.orientation)}`;
  const identity = {
    title: 'Identity',
    rows: [
      ['Name', template === null ? { text: 'no gameobject_template row', muted: true }
        : template.name || { text: '(empty)', muted: true }],
      ['Entry', String(detail.entry)],
      ['Spawn id', { text: String(detail.id), copy: String(detail.id), copyLabel: 'Copy the spawn id' }],
      ['Type', template === null ? '—' : `${template.type_name} (${template.type})`],
      ['Display id', template === null ? '—' : displayText(display)],
      ['Model', display === null || display.model === null ? '—'
        : { text: display.source || display.model, path: true, title: `cache: ${display.model}` }],
    ],
  };
  const sent = detail.rotation.sent;
  const stored = detail.rotation.stored;
  const fromOrientation = stored[2] === 0 && stored[3] === 0;
  const position = {
    title: 'Position',
    rows: [
      ['Map', String(detail.map)],
      ['x, y, z', { text: coordinates, copy: coordinates, copyLabel: 'Copy the coordinates' }],
      ['Orientation', `${fixed(detail.orientation, 4)} rad (${fixed((detail.orientation * 180) / Math.PI, 1)}°)`],
      ['Rotation', stored.map((value) => fixed(value, 4)).join(', ')],
      ...(fromOrientation ? [['Rotation sent', `${sent.map((value) => fixed(value, 4)).join(', ')} (z and w from the `
        + 'orientation, as alpha-core sends it)']] : []),
      ['Teleport', { text: teleport, copy: teleport, copyLabel: 'Copy a .tel command to this spot',
        actions: [{ label: 'Go', title: 'Move the camera to this object, looking at it', run: onGo }] }],
    ],
  };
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
  const span = low === high ? `${low} s` : `${low}–${high} s`;
  return low < 0 || high < 0 ? `${span} (negative: not spawned at start)` : span;
}

function flagsText(value, names) {
  return value === 0 ? '0' : `${value} (0x${value.toString(16)}): ${names.join(', ')}`;
}

export function fixed(value, digits = 3) {
  return Number(value).toFixed(digits).replace(/\.?0+$/, '') || '0';
}
