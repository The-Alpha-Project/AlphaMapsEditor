// The minimap's movement layers (minimap/minimap_layers.js), from the same data as the 3D path view (O): the
// map's MovementStore (GET /api/movement/<map>/<row>_<col>, app/spawns/creatures/movement.py), asked for the
// tiles of the visible area only while that area is small enough (MAX_RADIUS: about 9 x 9 tiles), in each NPC's
// own colour, as in 3D:
//   Waypoint paths          the route through its points (round and round: closed), script-only ones dashed
//   Wander radii            the circle an NPC wanders in
//   Formation links         a line from each member to its leader
// Ignored NPCs follow "Ignored spawns, dimmed". All off at first.

const MAX_RADIUS = 2400;     // yards from the visible area's centre to its corner
const GOLDEN = 0.61803398875;   // paths/path_view.js colorOf
const DIMMED = 0.4;

export function registerMovementLayers(layers) {
  const version = (context) => context.world.movementStore.version;
  layers.register({ id: 'movement.paths', group: 'Movement', label: 'Waypoint paths', initial: false, version,
    draw: (frame) => draw(frame, drawPaths) });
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
    if (tile !== undefined && tile.state === 'loaded') found.push(tile.document);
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

function drawPaths(frame, document, ignored, context) {
  for (const path of document.paths) {
    if (path.ignored && !ignored) continue;
    const screen = path.points.map(([, x, y]) => frame.toScreen(x, y));
    if (screen.length === 0) continue;
    context.globalAlpha = path.ignored ? DIMMED : 1;
    context.strokeStyle = colorOf(path.spawn);
    context.setLineDash(path.script_only ? [3, 3] : []);
    context.beginPath();
    context.moveTo(...screen[0]);
    for (const point of screen.slice(1)) context.lineTo(...point);
    if (!path.script_only && screen.length > 2) context.closePath();
    context.stroke();
    context.fillStyle = context.strokeStyle;
    for (const [sx, sy] of screen) context.fillRect(sx - 1.5, sy - 1.5, 3, 3);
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
