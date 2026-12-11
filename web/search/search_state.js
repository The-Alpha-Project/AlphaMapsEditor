// The one active search of the page (step 4), shared by the minimap's search and the 3D view's .find: starting
// a search in either replaces it in both; clearing it clears it everywhere. The query goes to the app's one
// search owner (GET /api/search, app/search/owner.py); nothing is written.
//
//   const search = new SearchState({ world })
//   await search.run(query, { ignored }) -> {error, position} | null    error: the query's problem and where
//   search.clear()
//   search.active                     null, or {query, total, counts, hits, onMap: Set('npc:12'), ignored}
//   search.matches(type, id) -> bool  on the current map
//   search.showOthers                 the map's "show others dimmed" toggle
//   search.hovered                    the list row under the pointer ({type, id, map, x, y}), for a highlight
//   search.go(hit)                    the camera to a hit as the Go button does (another map: switches)
//   search.mapName(id)                a map's name from the cache's catalog
//   search.version                    grows on every change; search.onChange(listener(search, what))
//                                     what: 'results' (a search ran or was cleared, the toggle) or 'hover'
// The current map's matches are asked for again after a map switch.

export class SearchState {
  constructor({ world }) {
    this.world = world;
    this.active = null;
    this.showOthers = false;
    this.hovered = null;
    this.version = 0;
    this.listeners = [];
    this.request = 0;
    world.onMapChange(() => { if (this.active !== null) this.run(this.active.query, { ignored: this.active.ignored }); });
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  changed(what = 'results') {
    this.version += 1;
    for (const listener of this.listeners) listener(this, what);
  }

  async run(query, { ignored = false } = {}) {
    const request = ++this.request;
    const params = new URLSearchParams({ q: query, map: String(this.world.map.id), ignored: ignored ? '1' : '0' });
    const response = await fetch(`/api/search?${params}`);
    const body = await response.json().catch(() => ({ error: `HTTP ${response.status}`, position: null }));
    if (request !== this.request) return null;   // a newer search replaced this one
    if (!response.ok) return { error: body.error || `HTTP ${response.status}`, position: body.position };
    this.active = { query, ignored, total: body.total, counts: body.counts, hits: body.hits,
      onMap: new Set(body.on_map.map(([type, id]) => `${type}:${id}`)) };
    this.hovered = null;
    this.changed();
    return null;
  }

  clear() {
    this.request += 1;
    if (this.active === null) return;
    this.active = null;
    this.hovered = null;
    this.changed();
  }

  go(hit) {
    const ground = this.world.groundTeleport;
    const target = { map: hit.map, x: hit.x, y: hit.y, z: hit.z };
    for (const listener of this.goListeners || []) listener(hit);
    return (hit.type === 'tel' ? ground.tel(target) : ground.goNear(target))
      .catch((error) => console.error('search go', error));
  }

  // listener(hit) before going to a hit (the full-screen map closes).
  onGo(listener) {
    (this.goListeners || (this.goListeners = [])).push(listener);
  }

  mapName(id) {
    const entry = this.world.catalog.terrainMaps.find((one) => one.ids.includes(id));
    return entry === undefined ? `map ${id}` : entry.name;
  }

  matches(type, id) {
    return this.active !== null && this.active.onMap.has(`${type}:${id}`);
  }

  setShowOthers(show) {
    this.showOthers = show;
    this.changed();
  }

  setHovered(hit) {
    this.hovered = hit;
    this.changed('hover');   // the list stays as it is (rebuilding it would swallow a click on its row)
  }
}
