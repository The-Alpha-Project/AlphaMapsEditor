// NPC waypoint paths as the draft has them (step 4, path nodes): the one way the 3D path view (O), the minimap's
// movement layers and the walkers see paths. The paths come from the movement documents (movement/
// movement_store.js, app/spawns/creatures/movement.py); edits come from the change set (edits/change_set.js).
//
//   const paths = new PathDraft({ changes, view })
//   paths.paths(document) -> [path]   a movement document's paths as edited: the same shape as the document's
//                                     ({spawn, position, source, script_only, ignored, points, orientation,
//                                     always_run, entry}) plus {owner, key} (who edits it, null for a special
//                                     path), with the paths the draft starts for spawns of this tile
//   paths.pathOf(spawnId) -> path | null   one NPC's path as edited (loaded tiles, or started in the draft)
//   paths.nodes(owner, key) -> [node] | null   a path's nodes in the draft (or held after a save), else null
//   paths.allNodes(owner, key) -> [node]   the whole list, carried nodes too: the draft's, else the loaded one
//   paths.loadedNodes(owner, key) -> [node]   as the movement documents have it ([] for a path not stored)
//   newPoint(nodes) -> a point id for a node added on the page (negative, not in nodes)
//   sharedUsers(owner, key, entryCounts) -> Promise<number | null>   for an entry's shared path: how many spawns
//                                     walk it (GET /api/creature-paths/template/<entry>), kept in entryCounts
//                                     ('creature_movement_template|<entry>') for the save's confirmation
//   paths.version                     grows whenever a shown path changes (views rebuild on it)
//   paths.hold(rows), paths.release(owner, key)   after a save: the saved nodes stay shown until the movement
//                                     tiles are fetched again (edits/edit_sync.js)
//
// A path is edited as one field, 'points', the whole node list in walking order ([point, x, y, z, orientation,
// waittime, wander_distance, script_id], app/spawns/creatures/paths.py), by its owner: a spawn's own path
// ('guid') by 'creature_movement' keyed by the spawn id, an entry's shared one ('entry') by
// 'creature_movement_template' keyed by the entry. A special path is read only. A spawn's own path in the draft
// replaces its entry's (alpha-core looks for the spawn's own first). A carried node (the page-only field
// '~carried:<point>' on the path's owner and key, edits/carry.js) stays in the list (it is saved where it was,
// as a carried NPC stays in the database) but is not shown, walked or counted: its neighbours are joined.

import { tileOf } from '../renderer/coordinates.js';

export const PATH_OWNERS = { guid: 'creature_movement', entry: 'creature_movement_template' };
export const POINTS = 'points';
export const CARRIED_NODE = '~carried:';
const OWNER_SOURCE = { creature_movement: 'guid', creature_movement_template: 'entry' };
const WAYPOINTS = 2;

export class PathDraft {
  constructor({ changes, view }) {
    Object.assign(this, { changes, view });
    this.version = 0;
    this.signature = '';
    this.held = new Map();          // 'owner|key' -> saved nodes, until the tiles come again
    this.indexed = { store: null, version: -1, bySpawn: new Map() };   // spawn id -> base path
    changes.onChange(() => this.changed());
  }

  changed() {
    const parts = [];
    for (const field of this.changes.shown()) {
      if (OWNER_SOURCE[field.owner] === undefined && !(field.owner === 'creature'
        && (field.field === 'movement_type' || field.field.startsWith('position_') || field.field === '~carried'))) continue;
      parts.push(`${field.owner}|${field.key}|${field.field}|${JSON.stringify(field.value)}`);
    }
    const signature = parts.sort().join('\n');
    if (signature !== this.signature) {
      this.signature = signature;
      this.version += 1;
    }
  }

  hold(rows) {
    for (const owner of Object.keys(OWNER_SOURCE)) {
      for (const [key, columns] of Object.entries(rows[owner] || {})) {
        if (columns[POINTS] !== undefined) this.held.set(`${owner}|${Number(key)}`, columns[POINTS]);
      }
    }
    this.version += 1;
  }

  release(owner, key) {
    if (this.held.delete(`${owner}|${key}`)) this.version += 1;
  }

  // The loaded documents' paths by spawn, rebuilt when the store has new tiles.
  index() {
    const store = this.view.movementStore;
    if (this.indexed.store === store && this.indexed.version === store.version) return this.indexed.bySpawn;
    const bySpawn = new Map();
    for (const tile of store.tiles.values()) {
      if (tile.state !== 'loaded') continue;
      for (const path of tile.document.paths) bySpawn.set(path.spawn, path);
    }
    this.indexed = { store, version: store.version, bySpawn };
    return bySpawn;
  }

  nodes(owner, key) {
    const found = this.changes.valueOf(owner, key, POINTS);
    if (found !== undefined) return found.value;
    return this.held.get(`${owner}|${key}`) ?? null;
  }

  loadedNodes(owner, key) {
    const source = OWNER_SOURCE[owner];
    for (const path of this.index().values()) {
      if (path.source === source && (source === 'guid' ? path.spawn : path.entry) === key) return path.points;
    }
    return [];
  }

  allNodes(owner, key) {
    return this.nodes(owner, key) ?? this.loadedNodes(owner, key);
  }

  // The point ids of a path's carried nodes.
  carried(owner, key) {
    const found = new Set();
    for (const field of this.changes.shown()) {
      if (field.owner === owner && field.key === key && field.field.startsWith(CARRIED_NODE) && Array.isArray(field.value)) {
        found.add(Number(field.field.slice(CARRIED_NODE.length)));
      }
    }
    return found;
  }

  // A path as edited: its own draft (a spawn's own path in the draft wins over its entry's), carried nodes left
  // out, the spawn where the draft has it.
  effective(path) {
    let source = path.source;
    let owner = PATH_OWNERS[source] ?? null;
    let key = source === 'guid' ? path.spawn : path.entry;
    if (source !== 'guid' && this.nodes(PATH_OWNERS.guid, path.spawn) !== null) {
      source = 'guid';
      owner = PATH_OWNERS.guid;
      key = path.spawn;
    }
    const all = owner === null ? path.points : (this.nodes(owner, key) ?? path.points);
    const carried = owner === null ? new Set() : this.carried(owner, key);
    const points = carried.size === 0 ? all : all.filter((node) => !carried.has(node[0]));
    return { ...path, ...this.spawnNow(path.spawn, path), source, owner, key, points };
  }

  // The spawn's place and whether it walks, as the NPC draft has them (edits/npc_draft.js).
  spawnNow(spawnId, path = null) {
    const stored = this.view.spawnStore.creatures.get(spawnId);
    const shown = stored === undefined ? null : this.view.spawns.creatureDraft(spawnId, stored);
    const type = this.changes.valueOf('creature', spawnId, 'movement_type');
    const out = {};
    if (shown !== null && shown !== undefined) out.position = [...shown.position];
    if (type !== undefined && path !== null && path.source === 'guid') out.script_only = type.value !== WAYPOINTS;
    return out;
  }

  paths(document) {
    const found = [];
    for (const path of document.paths) {
      const shown = this.effective(path);
      if (shown.points.length > 0) found.push(shown);
    }
    for (const path of this.started()) {
      const [x, y] = path.position;
      const { row, col } = tileOf(x, y);
      if (row === document.row && col === document.col && path.points.length > 0) found.push(path);
    }
    return found;
  }

  pathOf(spawnId) {
    const base = this.index().get(spawnId);
    if (base !== undefined) return this.effective(base);
    return this.started().find((path) => path.spawn === spawnId) ?? null;
  }

  // Paths the draft starts: a spawn's own path for a spawn the loaded documents have none for.
  started() {
    const bySpawn = this.index();
    const found = [];
    const seen = new Set();
    const consider = (spawnId) => {
      if (seen.has(spawnId) || bySpawn.has(spawnId)) return;
      seen.add(spawnId);
      const stored = this.view.spawnStore.creatures.get(spawnId);
      if (stored === undefined) return;
      const nodes = this.nodes(PATH_OWNERS.guid, spawnId);
      if (nodes === null) return;
      const type = this.changes.valueOf('creature', spawnId, 'movement_type');
      const walks = (type === undefined ? stored.movement_type : type.value) === WAYPOINTS;
      const carried = this.carried(PATH_OWNERS.guid, spawnId);
      found.push({ spawn: spawnId, position: [...stored.position], source: 'guid', script_only: !walks,
        ignored: Boolean(stored.ignored), orientation: stored.orientation, always_run: false, entry: stored.entry,
        owner: PATH_OWNERS.guid, key: spawnId, ...this.spawnNow(spawnId),
        points: carried.size === 0 ? nodes : nodes.filter((node) => !carried.has(node[0])) });
    };
    for (const field of this.changes.shown()) {
      if (field.owner === PATH_OWNERS.guid && field.field === POINTS) consider(field.key);
    }
    for (const owner of [PATH_OWNERS.guid]) {
      for (const id of this.held.keys()) if (id.startsWith(`${owner}|`)) consider(Number(id.split('|')[1]));
    }
    return found;
  }
}

export function newPoint(nodes) {
  const taken = new Set(nodes.map((node) => node[0]));
  let point = -1;
  for (const node of nodes) if (node[0] <= point) point = node[0] - 1;
  while (taken.has(point)) point -= 1;
  return point;
}

export async function sharedUsers(owner, key, entryCounts) {
  if (owner !== PATH_OWNERS.entry) return null;
  const id = `${owner}|${key}`;
  if (entryCounts.has(id)) return entryCounts.get(id);
  const response = await fetch(`/api/creature-paths/template/${key}`);
  if (!response.ok) return null;
  const { users } = await response.json();
  entryCounts.set(id, users);
  return users;
}
