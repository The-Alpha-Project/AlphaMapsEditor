// The minimap's orientation layers (minimap/minimap_layers.js):
//   Camera view cone      live: the camera's horizontal field of view, render.view_distance long (on)
//   Teleport locations    alpha-core's worldports (GET /api/locations?map=), a ring, and its name on the full
//                         map (off at first; hover names it, a click goes there as .tel)
//   Area names            AreaTable's names where the terrain's chunks name them (GET /api/areas?map=): zones
//                         larger, subzones (towns, villages, places) smaller, never over each other (off)
//   Tile borders          the map tiles' edges and row_col, once a tile is large enough to read (off)

import { TILE_SIZE } from '../minimap_layers.js';

const LOCATION_COLOR = '#ffffff';
const CONE_COLOR = 'rgba(255, 210, 63, .22)';
const CONE_EDGE = 'rgba(255, 210, 63, .7)';
const ZONE_FONT = 'bold 14px system-ui, sans-serif';
const SUBZONE_FONT = '12px system-ui, sans-serif';
const GRID_MIN_PX = 12;      // tile edges drawn once a tile is this wide
const GRID_LABEL_PX = 70;    // and its row_col once it is this wide

export function registerPlaceLayers(layers) {
  layers.register({ id: 'orientation.cone', group: 'Orientation', label: 'Camera view cone', initial: true,
    live: true, draw: drawCone });
  layers.register({ id: 'orientation.locations', group: 'Orientation', label: 'Teleport locations', initial: false,
    swatch: LOCATION_COLOR, draw: drawLocations });
  layers.register({ id: 'orientation.areas', group: 'Orientation', label: 'Area names', initial: false,
    draw: drawAreas });
  layers.register({ id: 'orientation.tiles', group: 'Orientation', label: 'Tile borders and coordinates',
    initial: false, draw: drawTiles });
}

function drawCone(frame) {
  const camera = frame.world.camera;
  const three = camera.camera;
  const half = Math.atan(Math.tan((three.fov * Math.PI) / 360) * three.aspect);
  const length = Math.max(frame.world.settings.value('render.view_distance') * frame.pixelsPerYard, 30);
  const { x, y, facing } = frame.camera;
  const [sx, sy] = frame.toScreen(x, y);
  const north = -Math.PI / 2 + frame.view.rotation;   // screen angle of north
  const context = frame.context;
  const a = north - facing - half;
  const b = north - facing + half;
  context.beginPath();
  context.moveTo(sx, sy);
  context.arc(sx, sy, length, a, b);
  context.closePath();
  context.fillStyle = CONE_COLOR;
  context.fill();
  context.strokeStyle = CONE_EDGE;
  context.lineWidth = 1;
  context.stroke();
}

function drawLocations(frame) {
  const locations = frame.data('locations');
  if (locations === null) return;
  const context = frame.context;
  const search = frame.owner.search;
  const searching = search && search.active !== null;
  if (searching && !search.showOthers) return;   // the matches are the search layer's
  context.globalAlpha = searching ? 0.25 : 1;
  for (const place of locations) {
    if (!frame.inView(place.x, place.y)) continue;
    if (searching && search.matches('tel', place.entry)) continue;
    const [sx, sy] = frame.toScreen(place.x, place.y);
    context.beginPath();
    context.arc(sx, sy, 3.5, 0, Math.PI * 2);
    context.lineWidth = 1.5;
    context.strokeStyle = '#000';
    context.stroke();
    context.fillStyle = LOCATION_COLOR;
    context.fill();
    if (frame.full) frame.label(place.name, sx, sy, { priority: 2 });   // the small map: rings only, never crowded
    frame.hoverable(sx, sy, place, describeLocation);
  }
}

function describeLocation(place) {
  return { color: LOCATION_COLOR, name: place.name, detail: `Teleport location · entry ${place.entry}`,
    go: { x: place.x, y: place.y, z: place.z, facing: place.orientation, how: 'tel' } };
}

function drawAreas(frame) {
  const areas = frame.data('areas');
  if (areas === null) return;
  for (const area of areas) {
    if (!frame.inView(area.x, area.y)) continue;
    const [sx, sy] = frame.toScreen(area.x, area.y);
    frame.label(area.name, sx, sy, area.zone
      ? { font: ZONE_FONT, color: '#f6e7b4', priority: 4, align: 'center' }
      : { font: SUBZONE_FONT, color: '#efe6cf', priority: 3, align: 'center' });
  }
}

function drawTiles(frame) {
  const tile = TILE_SIZE * frame.pixelsPerYard;
  if (tile < GRID_MIN_PX) return;
  const context = frame.context;
  context.strokeStyle = 'rgba(255, 255, 255, .35)';
  context.lineWidth = 1;
  context.setLineDash([4, 4]);
  const x0 = (32 * TILE_SIZE);   // X_MAX: tile (row, col) spans x from X_MAX - (row + 1) T to X_MAX - row T
  for (const { row, col } of frame.tilesInView()) {
    const north = x0 - row * TILE_SIZE;
    const west = x0 - col * TILE_SIZE;
    const corners = [[north, west], [north, west - TILE_SIZE], [north - TILE_SIZE, west - TILE_SIZE],
      [north - TILE_SIZE, west]].map(([x, y]) => frame.toScreen(x, y));
    context.beginPath();
    context.moveTo(...corners[0]);
    for (const corner of corners.slice(1)) context.lineTo(...corner);
    context.closePath();
    context.stroke();
    if (tile >= GRID_LABEL_PX) {
      const [cx, cy] = frame.toScreen(north - TILE_SIZE * 0.06, west - TILE_SIZE * 0.06);
      frame.label(`${row}_${col}`, cx - 6, cy, { font: '11px ui-monospace, monospace', color: '#cfe3ff',
        priority: 0 });
    }
  }
  context.setLineDash([]);
}
