// The minimap's spawn layers (minimap/minimap_layers.js): every NPC and game object spawn of the map as a dot,
// from the overview the spawn owners give (GET /api/spawns/<map>/overview), with their options:
//   NPCs, game objects             the dots (off at first)
//   Hostile, neutral, friendly     which NPCs are shown, by alpha-core's check against every playable race
//                                  (app/factions/owner.py); NPCs without a reaction (no template or faction
//                                  template) count as neutral. Also for the quest marks. All on.
//   Colour NPCs by reaction        hostile / neutral / friendly; off: one colour
//   Colour game objects by group   chests (herbs and ore too), doors, quest objects, other (types.py map_group)
//   Quest givers and enders        ! at a spawn that starts a quest, ? at one that ends one (both: !?): NPCs and
//                                  game objects, on their own, whether their dots are shown or not; a click
//                                  on a mark lists the quests the spawn starts and ends
//   Ignored spawns, dimmed         spawns alpha-core ignores, at 40 %; off: not drawn
// Hover: name, kind, entry and spawn id; a click goes to the spawn as the Go button does.

import { pointsInView } from '../minimap_layers.js';

export const NPC_COLOR = '#ffb35c';
export const GO_COLOR = '#6fd3ff';
const REACTIONS = [['hostile', '#ff5a4f'], ['neutral', '#ffd84a'], ['friendly', '#62d96b']];
const NO_REACTION = '#b0b0b0';
const GROUPS = [['Chest', '#d9a441'], ['Door', '#b48cff'], ['Quest object', '#ff7ad9'], ['Object', GO_COLOR]];
const QUEST_COLOR = '#ffd200';
const DIMMED = 0.4;
const OTHERS = 0.25;   // the non-matches while a search is active and "show others dimmed" is on

export function registerSpawnLayers(layers) {
  layers.register({ id: 'spawns.gameobjects', group: 'Spawns', label: 'Game objects', initial: false,
    swatch: GO_COLOR, draw: (frame) => drawDots(frame, 'gameobjects') });
  layers.register({ id: 'spawns.creatures', group: 'Spawns', label: 'NPCs', initial: false, swatch: NPC_COLOR,
    draw: (frame) => drawDots(frame, 'creatures') });
  for (const [index, [name, color]] of REACTIONS.entries()) {
    layers.register({ id: `spawns.${name}`, group: 'Spawns', label: `${capital(name)} NPCs`, initial: true,
      swatch: color, under: 'spawns.creatures', reaction: index });
  }
  layers.register({ id: 'spawns.reaction', group: 'Spawns', label: 'Colour NPCs by reaction', initial: true,
    under: 'spawns.creatures' });
  layers.register({ id: 'spawns.groups', group: 'Spawns', label: 'Colour game objects by group', initial: true,
    under: 'spawns.gameobjects' });
  layers.register({ id: 'spawns.quests', group: 'Spawns', label: 'Quest givers (!) and enders (?)', initial: true,
    draw: drawQuestMarks });
  layers.register({ id: 'spawns.ignored', group: 'Spawns', label: 'Ignored spawns, dimmed', initial: false });
}

export function describe(point, color) {
  const parts = [];
  if (point.kind === 'creature') {
    if (point.subname) parts.push(`<${point.subname}>`);
    const reaction = REACTIONS[point.code];
    parts.push(reaction ? `NPC, ${reaction[0]}` : 'NPC');
  } else {
    parts.push(GROUPS[point.code] ? GROUPS[point.code][0] : 'Game object');
  }
  parts.push(point.entry === 0 ? 'no template' : `entry ${point.entry}`, `spawn ${point.id}`);
  if (point.quests & 1) parts.push('starts quests');
  if (point.quests & 2) parts.push('ends quests');
  if (point.ignored) parts.push('ignored');
  return { color, name: point.name || '(no template)', detail: parts.join(' · '),
    go: { x: point.x, y: point.y, z: point.z, how: 'near' } };
}

// point -> its colour, under the options of this draw.
export function colouring(frame, kind) {
  if (kind === 'creatures') {
    if (frame.option('spawns.reaction') !== true) return () => NPC_COLOR;
    return (point) => (point.code >= 0 ? REACTIONS[point.code][1] : NO_REACTION);
  }
  if (frame.option('spawns.groups') !== true) return () => GO_COLOR;
  return (point) => (GROUPS[point.code] || GROUPS[3])[1];
}

function capital(text) {
  return text[0].toUpperCase() + text.slice(1);
}

// The visible points of a kind that the options let through (ignored ones, NPCs by reaction).
export function visiblePoints(frame, kind) {
  const overview = frame.data('overview');
  if (overview === null) return [];
  const ignored = frame.option('spawns.ignored') === true;
  const reactions = REACTIONS.map(([name]) => frame.option(`spawns.${name}`) === true);
  return pointsInView(frame, overview[kind]).filter((point) => (ignored || !point.ignored)
    && (kind !== 'creatures' || reactions[point.code >= 0 ? point.code : 1]));
}

function drawDots(frame, kind) {
  // While a search is active its matches are drawn by the search layer (minimap/map_search.js); the others only
  // when "show others dimmed" is on.
  const search = frame.owner.search;
  const searching = search && search.active !== null;
  if (searching && !search.showOthers) return;
  const type = kind === 'creatures' ? 'npc' : 'go';
  const points = searching ? visiblePoints(frame, kind).filter((point) => !search.matches(type, point.id))
    : visiblePoints(frame, kind);
  const size = Math.min(Math.max(2.5 + frame.pixelsPerYard * 1.2, frame.small ? 3.5 : 3), 7);
  const colorOf = colouring(frame, kind);
  const hover = (point) => describe(point, colorOf(point));
  const paths = [new Map(), new Map()];   // [shown, dimmed]: colour -> Path2D
  for (const point of points) {
    const [sx, sy] = frame.toScreen(point.x, point.y);
    const color = colorOf(point);
    const byColor = paths[point.ignored ? 1 : 0];
    let path = byColor.get(color);
    if (path === undefined) byColor.set(color, (path = new Path2D()));
    path.rect(sx - size / 2, sy - size / 2, size, size);
    frame.hoverable(sx, sy, point, hover);
  }
  const context = frame.context;
  context.lineWidth = 1;   // a dark rim, so a dot reads on any tile
  context.strokeStyle = 'rgba(0, 0, 0, .7)';
  for (const [index, byColor] of paths.entries()) {
    context.globalAlpha = (index === 1 ? DIMMED : 1) * (searching ? OTHERS : 1);
    for (const [color, path] of byColor) {
      context.stroke(path);
      context.fillStyle = color;
      context.fill(path);
    }
  }
  context.globalAlpha = 1;
}

// On their own: the mark stands on the spawn (over its dot when the dots are shown) and names it on hover.
function drawQuestMarks(frame) {
  const context = frame.context;
  context.font = `bold ${frame.small ? 12 : 14}px system-ui, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineWidth = 3;
  context.strokeStyle = 'rgba(0, 0, 0, .9)';
  context.fillStyle = QUEST_COLOR;
  for (const [kind, layer] of [['creatures', 'spawns.creatures'], ['gameobjects', 'spawns.gameobjects']]) {
    const colorOf = colouring(frame, kind);
    const dots = frame.option(layer) === true;
    // The mark: a click on it lists the spawn's quests (minimap_layers.js showQuests).
    const hover = (point) => ({ ...describe(point, colorOf(point)), quests: point });
    const search = frame.owner.search;
    const type = kind === 'creatures' ? 'npc' : 'go';
    for (const point of visiblePoints(frame, kind)) {
      if (search && search.active !== null && !search.matches(type, point.id)) continue;   // searching: matches only
      if (point.quests === 0) continue;
      const mark = (point.quests & 1 ? '!' : '') + (point.quests & 2 ? '?' : '');
      const [sx, sy] = frame.toScreen(point.x, point.y);
      const y = dots ? sy - 9 : sy;
      context.globalAlpha = point.ignored ? DIMMED : 1;
      context.strokeText(mark, sx, y);
      context.fillText(mark, sx, y);
      frame.hoverable(sx, y, point, hover);   // the mark itself (over the dot when the dots are shown)
    }
  }
  context.globalAlpha = 1;
}
