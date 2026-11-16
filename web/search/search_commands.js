// The search in the one command box (step 4): a line without a leading dot is a search of the world's objects,
// as is ".find <query>"; ".find" alone clears the search; "?" shows the language. The answer is a summary per
// type with counts and the first rows of each, clickable (the camera goes there as the Go button does, switching
// maps when needed); the full list stays at the left (minimap/map_search.js) while the search is active, on the
// map and in the 3D view alike (search/search_state.js: one search, shared).
//
//   registerSearchCommands(commands, { search, ignored })   ignored() -> whether ignored spawns are searched

import { error, info } from '../commands/commands.js';

const LISTED = 5;   // rows per type in the command output
const GROUPS = [['npc', 'NPCs'], ['go', 'game objects'], ['tel', 'teleport locations']];
export const SYNTAX = [
  ['rabbit', 'one word: names that are it, else start with it, else contain it, else the closest'],
  ['npc: wolf', 'a type first: npc, go, quest, tel (or n, o, q, t)'],
  ['npc: 1234', 'a number is an id (template entry or spawn id; quest or location id)'],
  ['go: "Wanted Poster"', 'a quoted phrase'],
  ['npc: /^young/', 'a regex, case-insensitive (flags after the slash: i m s x)'],
  ['npc: wolf AND NOT young', 'AND, OR, NOT in capitals; NOT binds first, then AND, then OR'],
  ['npc: wolf OR npc: boar', 'terms side by side mean AND; parentheses group'],
  ['quest: hogger', 'a quest finds the NPCs and objects that start or end it'],
];

export function registerSearchCommands(commands, { search, ignored }) {
  const find = async (query) => {
    const text = query.trim();
    if (text === '') {
      search.clear();
      return [info('Search cleared.')];
    }
    if (text === '?') return syntax();
    const failed = await search.run(text, { ignored: ignored() });
    if (failed !== null) return problem(text, failed);
    return summary(search);
  };
  commands.register('find', {
    usage: '.find <query>',
    help: 'search NPCs, game objects, quests and teleport locations (also: any line without a dot; ? for syntax)',
    run: (_args, raw) => find(raw),
  });
  commands.setFallback((line) => find(line));
}

function syntax() {
  return [info('Search: type a query without a dot (or .find <query>):'),
    ...SYNTAX.map(([example, text]) => info(`  ${example.padEnd(26)} ${text}`))];
}

function problem(text, { error: message, position }) {
  if (position === null || position === undefined) return [error(`Search: ${message}`)];
  return [error(`Search: ${message} (at ${position + 1})`),
    { text: `${text}\n${' '.repeat(Math.min(position, text.length))}^`, kind: 'caret' }];
}

function summary(search) {
  const active = search.active;
  if (active.total === 0) return [info(`Nothing found for '${active.query}'.`)];
  const counts = GROUPS.filter(([type]) => active.counts[type]).map(([type, label]) => `${active.counts[type]} ${label}`);
  const lines = [info(`Found ${active.total} (${active.onMap.size} on this map): ${counts.join(', ')}. The list is at the left.`)];
  const here = search.world.map.id;
  for (const [type, label] of GROUPS) {
    const hits = active.hits.filter((hit) => hit.type === type);
    if (hits.length === 0) continue;
    lines.push(info(`${label[0].toUpperCase()}${label.slice(1)} (${active.counts[type]}):`));
    for (const hit of hits.slice(0, LISTED)) {
      const where = hit.map === here ? '' : ` · ${search.mapName(hit.map)}`;
      lines.push({ text: `  ${hit.name || '(no template)'} · ${hit.id}${where}`, kind: 'link', action: () => search.go(hit) });
    }
    if (active.counts[type] > LISTED) lines.push(info(`  … ${active.counts[type] - LISTED} more`));
  }
  return lines;
}
