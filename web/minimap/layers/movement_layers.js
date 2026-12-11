// The minimap's movement layers (minimap/minimap_layers.js), from the same data as the 3D path view (O): the
// map's MovementStore (GET /api/movement/<map>/<row>_<col>, app/spawns/creatures/movement.py), asked for the
// tiles of the visible area only while that area is small enough (MAX_RADIUS: about 9 x 9 tiles), in each NPC's
// own colour, as in 3D:
//   Waypoint paths          the route through its points (round and round: closed), script-only ones dashed
//     Nodes                 each point as a node; hover names the node (its number and wait) and its NPC, a click
//                           goes there (on)
//     Node numbers          each node numbered as in 3D ("5", "5 · 3s" with its wait, "5 / 15" for a spot passed
//                           twice) once the map is close enough to read them (off: hover tells)
//     NPC names             a dashed link from the NPC's spawn point to its nearest node, and its name there
//   Wander radii            the circle an NPC wanders in
//   Formation links         a line from each member to its leader
// Ignored NPCs follow "Ignored spawns, dimmed". All off at first.

const MAX_RADIUS = 2400;     // yards from the visible area's centre to its corner
const GOLDEN = 0.61803398875;   // paths/path_view.js colorOf
const DIMMED = 0.4;
const NUMBERS_PX_PER_YARD = 0.8;   // node numbers once the map is this close (the small map at its usual zoom too)
const NUMBER_FONT = '11px system-ui, sans-serif';

export function registerMovementLayers(layers) {
  const version = (context) => `${context.world.movementStore.version}|${context.world.pathsVersion()}`;
  layers.register({ id: 'movement.paths', group: 'Movement', label: 'Waypoint paths', initial: false, version,
    draw: (frame) => draw(frame, drawPaths) });
  layers.register({ id: 'movement.nodes', group: 'Movement', label: 'Nodes', initial: true,
    under: 'movement.paths' });
  layers.register({ id: 'movement.numbers', group: 'Movement', label: 'Node numbers', initial: false,
    under: 'movement.paths' });
  layers.register({ id: 'movement.owners', group: 'Movement', label: 'NPC names', initial: true,
    under: 'movement.paths' });
  layers.register({ id: 'movement.wander', group: 'Movement', label: 'Wander radii', initial: false, version,
    draw: (frame) => draw(frame, drawWander) });
  layers.register({ id: 'movement.formations', group: 'Movement', label: 'Formation links', initial: false,
    version, draw: (frame) => draw(frame, drawFormations) });
}

function colorOf(id) {
  return `hsl(${Math.round(((id * GOLDEN) % 1) * 360)}, 80%, 58%)`;
}

// The loaded movement documents of the visible tiles; the missing ones are asked for.
function documents(frame) {
  const b = frame.bounds;
  const centre = { x: (b.xMin + b.xMax) / 2, y: (b.yMin + b.yMax) / 2 };
  const radius = Math.hypot(b.xMax - b.xMin, b.yMax - b.yMin) / 2;
  if (radius > MAX_RADIUS) return null;
  const store = frame.world.movementStore;
  store.request(centre, radius);
  const found = [];
  for (const { row, col } of frame.tilesInView()) {
    const tile = store.tiles.get(`${row}_${col}`);
    // the paths as the draft has them (paths/path_draft.js, through the WorldView)
    if (tile !== undefined && tile.state === 'loaded') {
      found.push({ ...tile.document, paths: frame.world.pathsOf(tile.document) });
    }
  }
  return found;
}

function draw(frame, each) {
  const found = documents(frame);
  if (found === null) return;
  const ignored = frame.option('spawns.ignored') === true;
  const context = frame.context;
  context.lineWidth = frame.small ? 1.25 : 1.5;
  for (const document of found) each(frame, document, ignored, context);
  context.globalAlpha = 1;
  context.setLineDash([]);
}

function formatWait(ms) {
  const seconds = ms / 1000;
  return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}m` : `${Math.round(seconds * 10) / 10}s`;
}

// The NPC a path belongs to, from the map's overview (null until it arrives).
function npcOf(frame, spawn) {
  const overview = frame.data('overview');
  return overview === null ? null : overview.byId.creature.get(spawn) || null;
}

function npcText(npc, spawn) {
  if (npc === null) return { name: `NPC spawn ${spawn}`, ids: `spawn ${spawn}` };
  return { name: npc.name || '(no template)', ids: `entry ${npc.entry}, spawn ${spawn}` };
}

function drawPaths(frame, document, ignored, context) {
  const nodes = frame.option('movement.nodes') === true;
  const owners = frame.option('movement.owners') === true;
  const numbers = nodes && frame.option('movement.numbers') === true && frame.pixelsPerYard >= NUMBERS_PX_PER_YARD;
  const radius = frame.small ? 2.5 : 3.5;
  for (const path of document.paths) {
    if (path.ignored && !ignored) continue;
    const screen = path.points.map(([, x, y]) => frame.toScreen(x, y));
    if (screen.length === 0) continue;
    const color = colorOf(path.spawn);
    const npc = npcOf(frame, path.spawn);
    const who = npcText(npc, path.spawn);
    context.globalAlpha = path.ignored ? DIMMED : 1;
    context.strokeStyle = color;
    context.lineWidth = frame.small ? 1.25 : 1.5;
    context.setLineDash(path.script_only ? [3, 3] : []);
    context.beginPath();
    context.moveTo(...screen[0]);
    for (const point of screen.slice(1)) context.lineTo(...point);
    if (!path.script_only && screen.length > 2) context.closePath();
    context.stroke();
    context.setLineDash([]);
    // The NPC: a dashed link from its spawn point to the nearest node, its name at the spawn point.
    const [px, py] = path.position;
    const [ox, oy] = frame.toScreen(px, py);
    if (owners) {
      let nearest = 0;
      path.points.forEach(([, x, y], index) => {
        const [, bx, by] = path.points[nearest];
        if (Math.hypot(x - px, y - py) < Math.hypot(bx - px, by - py)) nearest = index;
      });
      context.setLineDash([2, 3]);
      context.beginPath();
      context.moveTo(ox, oy);
      context.lineTo(...screen[nearest]);
      context.stroke();
      context.setLineDash([]);
      context.beginPath();
      context.arc(ox, oy, radius + 1, 0, Math.PI * 2);
      context.lineWidth = 2;
      context.stroke();
      frame.label(who.name, ox, oy, { color: '#f2f2f2', priority: 2 });   // readable on any tile; the ring has the colour
      frame.hoverable(ox, oy, path, () => ({ color, name: who.name,
        detail: `NPC with a waypoint path of ${path.points.length} nodes · ${who.ids}`
          + (path.script_only ? ' · script only' : '') + (path.ignored ? ' · ignored' : ''),
        go: { x: px, y: py, z: path.position[2], how: 'near' } }));
    }
    if (!nodes) {
      context.fillStyle = color;
      for (const [sx, sy] of screen) context.fillRect(sx - 1.5, sy - 1.5, 3, 3);
      continue;
    }
    // Nodes: one per spot; a spot passed twice (out and back) is numbered "5 / 15", as in 3D.
    const spots = new Map();
    path.points.forEach(([point, x, y, z, , wait], index) => {
      const number = index + 1;   // its place in the order (a node added on the page has no stored number yet)
      const key = `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(z * 2)}`;
      if (!spots.has(key)) {
        spots.set(key, { parts: [], numbers: [], waits: [], at: screen[index], world: { x, y, z },
          // the first node here, for editing on the full-screen map (minimap/map_editing.js)
          edit: { spawn: path.spawn, owner: path.owner ?? null, key: path.key ?? null, point, index, world: [x, y, z],
            path } });
      }
      const spot = spots.get(key);
      spot.parts.push(wait > 0 ? `${number} · ${formatWait(wait)}` : `${number}`);
      spot.numbers.push(number);
      if (wait > 0) spot.waits.push(formatWait(wait));
    });
    context.lineWidth = 1.5;
    context.strokeStyle = 'rgba(0, 0, 0, .8)';
    context.fillStyle = color;
    for (const spot of spots.values()) {
      const [sx, sy] = spot.at;
      context.beginPath();
      context.arc(sx, sy, radius, 0, Math.PI * 2);
      context.stroke();
      context.fill();
      const text = spot.parts.join(' / ');
      if (numbers) frame.label(text, sx + 1, sy, { font: NUMBER_FONT, color: '#f2f2f2', priority: 1 });
      frame.hoverable(sx, sy, spot, () => ({ color, name: who.name,
        detail: `Node ${spot.numbers.join(' / ')} of ${path.points.length}`
          + (spot.waits.length > 0 ? ` · waits ${spot.waits.join(' / ')}` : '') + ` · ${who.ids}`
          + (path.script_only ? ' · script only' : ''),
        go: { ...spot.world, how: 'near' } }));
    }
  }
}

function drawWander(frame, document, ignored, context) {
  for (const wanderer of document.wanderers) {
    if (wanderer.ignored && !ignored) continue;
    const [x, y] = wanderer.position;
    const [sx, sy] = frame.toScreen(x, y);
    context.globalAlpha = wanderer.ignored ? DIMMED : 1;
    context.strokeStyle = colorOf(wanderer.spawn);
    context.beginPath();
    context.arc(sx, sy, Math.max(wanderer.radius * frame.pixelsPerYard, 2), 0, Math.PI * 2);
    context.stroke();
  }
}

function drawFormations(frame, document, ignored, context) {
  for (const link of document.formations) {
    const from = frame.toScreen(link.member_position[0], link.member_position[1]);
    const to = frame.toScreen(link.leader_position[0], link.leader_position[1]);
    context.strokeStyle = colorOf(link.member);
    context.beginPath();
    context.moveTo(...from);
    context.lineTo(...to);
    context.stroke();
    context.fillStyle = context.strokeStyle;
    context.beginPath();
    context.arc(...to, 2.5, 0, Math.PI * 2);
    context.fill();
  }
}

// The selected NPC (its panel focused, or a point of its path selected: the 3D path view's `only`) on both maps,
// whatever the layers above and O say: its whole path set apart (a dark halo and a white edge under its colour),
// every point numbered with its stop, and its formation (a line from each member to the leader, the members as
// rings). A member walks its leader's path: that path is shown. Not in the layer menu (always drawn), order 40:
// above every layer but the search's.
//   world.paths.only            the selected NPC's spawn id, or null (paths/path_view.js setOnly)
//   world.pathOfSpawn(id)       its path as the draft has it (paths/path_draft.js pathOf), or null
export function registerSelectedLayer(layers) {
  const version = (context) => `${context.world.movementStore.version}|${context.world.pathsVersion()}|`
    + `${context.world.paths?.only ?? ''}`;
  layers.register({ id: 'movement.selected', group: 'Movement', label: 'The selected NPC\'s path and group',
    menu: false, order: 40, version, draw: drawSelected });
}

// The group the spawn is in, from the loaded movement tiles: {leader, links} or null.
function groupOf(frame, spawn) {
  const tiles = [...frame.world.movementStore.tiles.values()].filter((tile) => tile.state === 'loaded');
  let leader = null;
  for (const tile of tiles) {
    for (const link of tile.document.formations) {
      if (link.member === spawn || link.leader === spawn) { leader = link.leader; break; }
    }
    if (leader !== null) break;
  }
  if (leader === null) return null;
  const links = [];
  const seen = new Set();
  for (const tile of tiles) {
    for (const link of tile.document.formations) {
      if (link.leader !== leader || seen.has(link.member)) continue;
      seen.add(link.member);
      links.push(link);
    }
  }
  return { leader, links };
}

function drawSelected(frame) {
  const world = frame.world;
  const spawn = world.paths?.only ?? null;
  if (spawn === null || typeof world.pathOfSpawn !== 'function') return;
  const context = frame.context;
  const group = groupOf(frame, spawn);
  const walker = group === null ? spawn : group.leader;
  const color = colorOf(walker);
  const radius = frame.small ? 3 : 4.5;
  if (group !== null) {
    context.lineWidth = frame.small ? 1.5 : 2;
    for (const link of group.links) {
      const from = frame.toScreen(link.member_position[0], link.member_position[1]);
      const to = frame.toScreen(link.leader_position[0], link.leader_position[1]);
      context.strokeStyle = 'rgba(0, 0, 0, .7)';
      context.lineWidth = frame.small ? 3 : 4;
      context.beginPath();
      context.moveTo(...from);
      context.lineTo(...to);
      context.stroke();
      context.strokeStyle = color;
      context.lineWidth = frame.small ? 1.5 : 2;
      context.stroke();
      context.beginPath();
      context.arc(...from, radius, 0, Math.PI * 2);
      context.strokeStyle = link.member === spawn ? '#ffffff' : color;
      context.lineWidth = 2;
      context.stroke();
    }
    const first = group.links[0];
    if (first !== undefined) {
      const at = frame.toScreen(first.leader_position[0], first.leader_position[1]);
      context.beginPath();
      context.arc(...at, radius + 2, 0, Math.PI * 2);
      context.strokeStyle = walker === spawn ? '#ffffff' : color;
      context.lineWidth = 2.5;
      context.stroke();
    }
  }
  const path = world.pathOfSpawn(walker);
  if (path === null || path.points.length === 0) return;
  const screen = path.points.map(([, x, y]) => frame.toScreen(x, y));
  const closed = !path.script_only && screen.length > 2;
  const trace = () => {
    context.beginPath();
    context.moveTo(...screen[0]);
    for (const point of screen.slice(1)) context.lineTo(...point);
    if (closed) context.closePath();
  };
  context.setLineDash([]);
  context.lineJoin = 'round';
  trace();
  context.strokeStyle = 'rgba(0, 0, 0, .75)';
  context.lineWidth = frame.small ? 5 : 7;
  context.stroke();
  context.strokeStyle = '#ffffff';
  context.lineWidth = frame.small ? 3 : 4.5;
  context.stroke();
  context.setLineDash(path.script_only ? [4, 3] : []);
  context.strokeStyle = color;
  context.lineWidth = frame.small ? 1.75 : 2.5;
  context.stroke();
  context.setLineDash([]);
  const who = npcText(npcOf(frame, walker), walker);
  path.points.forEach(([point, x, y, z, , wait], index) => {
    const [sx, sy] = screen[index];
    context.beginPath();
    context.arc(sx, sy, radius, 0, Math.PI * 2);
    context.fillStyle = color;
    context.fill();
    context.strokeStyle = '#ffffff';
    context.lineWidth = 1.5;
    context.stroke();
    const text = wait > 0 ? `${index + 1} · ${formatWait(wait)}` : `${index + 1}`;
    frame.label(text, sx + radius, sy, { font: NUMBER_FONT, color: '#ffffff', priority: 3 });
    const spot = { world: { x, y, z }, edit: { spawn: walker, owner: path.owner ?? null, key: path.key ?? null, point,
      index, world: [x, y, z], path } };
    frame.hoverable(sx, sy, spot, () => ({ color, name: who.name,
      detail: `Node ${index + 1} of ${path.points.length}${wait > 0 ? ` · waits ${formatWait(wait)}` : ''} · ${who.ids}`
        + (walker === spawn ? '' : ' · its leader\'s path, which the group walks'),
      go: { x, y, z, how: 'near' } }));
  });
}
