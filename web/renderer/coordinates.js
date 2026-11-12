// World coordinates and tiles, the same numbers as libs/wdt/geometry.py.
//
// World axes: x north, y west, z up (alpha_world, the client). three.js
// axes: x east, y up, z south. The two are a rotation of each other,
// three = (-y, z, -x), so triangle winding is kept.

export const MAP_TILES = 64;
export const TILE_SIZE = 1600 / 3;                  // 533.33 yards
export const X_MAX = (MAP_TILES / 2) * TILE_SIZE;   // 17066.67, the world's north-west corner

export function worldToThree(x, y, z, target) {
  return target.set(-y, z, -x);
}

export function threeToWorld(vector) {
  return { x: -vector.z, y: -vector.x, z: vector.y };
}

export function tileKey(row, col) {
  return `${row}_${col}`;
}

export function tileOf(x, y) {
  return { row: Math.floor((X_MAX - x) / TILE_SIZE), col: Math.floor((X_MAX - y) / TILE_SIZE) };
}

// World (x, y) of the tile's south-east corner, where tile-local coordinates are (0, 0).
export function tileOrigin(row, col) {
  console.assert(row >= 0 && row < MAP_TILES && col >= 0 && col < MAP_TILES, row, col);
  return { x: X_MAX - (row + 1) * TILE_SIZE, y: X_MAX - (col + 1) * TILE_SIZE };
}

// Shortest 2D distance from (x, y) to the tile's square; 0 inside it.
export function distanceToTile(x, y, row, col) {
  const origin = tileOrigin(row, col);
  const dx = Math.max(origin.x - x, 0, x - (origin.x + TILE_SIZE));
  const dy = Math.max(origin.y - y, 0, y - (origin.y + TILE_SIZE));
  return Math.hypot(dx, dy);
}

// World (x, y) of the tile's centre.
export function tileCentre(row, col) {
  const origin = tileOrigin(row, col);
  return { x: origin.x + TILE_SIZE / 2, y: origin.y + TILE_SIZE / 2 };
}

// Every (row, col) whose square comes within radius of (x, y), clipped to the map.
export function tilesWithin(x, y, radius) {
  const first = tileOf(x + radius, y + radius);
  const last = tileOf(x - radius, y - radius);
  const tiles = [];
  for (let row = Math.max(first.row, 0); row <= Math.min(last.row, MAP_TILES - 1); row += 1) {
    for (let col = Math.max(first.col, 0); col <= Math.min(last.col, MAP_TILES - 1); col += 1) {
      if (distanceToTile(x, y, row, col) <= radius) tiles.push({ row, col });
    }
  }
  return tiles;
}
