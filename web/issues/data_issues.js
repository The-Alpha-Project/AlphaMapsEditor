// The one log of data problems the renderer meets on this page (collected now for the data issues report in
// step 4: a list, later a view). Kept in memory only, each case once, so noting is cheap.
//
//   import { dataIssues } from '../issues/data_issues.js'
//   dataIssues.note(kind, key, detail)    kind: a fixed name below; key: what it is about; detail: plain data
//   dataIssues.list()                     [{kind, key, detail, at}] (also window.alphaMapsIssues())
//   dataIssues.size, dataIssues.values()  how many, and the cases without a copy (the minimap, every draw)
//   dataIssues.loadFound(loader, catalog) once per page: adds the cases the extractor found in the game files
//   dataIssues.ready                      resolves once they are in (or could not be read)
//   dataIssues.withoutLight(model, group) whether a WMO group has no light (wmo_group_without_light; the WMOs'
//                                         render.light_unlit_wmo_groups, wmo/wmo_model.js, which waits for ready)
//
// Kinds noted so far:
//   route_without_floor   a walker's route point with no floor from 1.5 yards above to 6 below it
//                         (movement/npc_walkers.js; key 'c<spawn id>', first spot only)
//   model_failed          a model that did not load (streaming/model_streamer.js; key its url)
//   emote_not_played      an NPC's emote state the 0.5.3 client does not play (streaming/spawn_streamer.js
//                         unitState; key 'c<spawn id>'; detail {emote_state, problem: not_in_emotes,
//                         never_as_state or no_animation})
//   animation_missing     a stand or emote state's animation the model lacks: the NPC stands (mdx/mdx_model.js
//                         stateRow; key '<model>|<animation>')
//   mount_not_shown       an NPC whose mount display 0.5.3 lacks (or has no model): alpha-core does not mount
//                         it, and it stands on its own (streaming/spawn_streamer.js mountOf; key 'c<spawn id>';
//                         detail {mount})
//   gameobject_without_template  a game object spawn whose entry gameobject_template lacks: a marker
//                         (streaming/spawn_streamer.js addGameObject; key 'g<spawn id>'; detail {entry})
//   gameobject_display_missing   a game object whose display 0.5.3 lacks (or has no model): a marker
//                         (streaming/spawn_streamer.js addGameObject; key 'g<spawn id>'; detail {display})
//   path_problem          the path check (paths/path_checks.js) of the NPC being edited: a point far from every
//                         floor or under water, a leg too steep or through a wall (key 'c<spawn>|<point>|<kind>';
//                         detail {spawn, index, text, ...})
// Kinds the extractor finds (extractor/steps/issues.py, cache/issues/v<n>/issues.json):
//   wmo_never_placed      a WMO the client ships that no map places (key its GLB path; detail {source, groups})
//   terrain_hole_without_building
//                         a chunk with hole blocks no placed WMO covers (key 'map:row_col:x,y' of the tile and
//                         chunk; detail {blocks, of, at [x, y, z]})
//   wmo_group_without_light
//                         an interior WMO group with every light map black and every vertex colour 0: the client
//                         draws it black (key '<GLB path>|<group>'; detail {source, name, placed})

const LIMIT = 5000;   // cases kept; more are counted only

class DataIssues {
  constructor() {
    this.cases = new Map();   // 'kind|key' -> case
    this.dropped = 0;
    this.unlit = new Set();   // '<GLB path>|<group>' of the WMO groups without light
    this.ready = Promise.resolve();
  }

  withoutLight(model, group) {
    return this.unlit.has(`${model}|${group}`);
  }

  note(kind, key, detail = null) {
    const id = `${kind}|${key}`;
    if (this.cases.has(id)) return;
    if (this.cases.size >= LIMIT) { this.dropped += 1; return; }
    this.cases.set(id, { kind, key, detail, at: new Date().toISOString() });
  }

  list() {
    return [...this.cases.values()];
  }

  get size() {
    return this.cases.size;
  }

  values() {
    return this.cases.values();
  }

  loadFound(loader, catalog) {
    this.ready = this.readFound(loader, catalog);
    return this.ready;
  }

  async readFound(loader, catalog) {
    if (catalog.manifest.steps.issues === undefined) return;   // a cache from before the issues step
    const found = await loader.request('json', { url: `${catalog.base('issues')}/issues.json` });
    for (const { model, source, groups } of found.wmo_never_placed) this.note('wmo_never_placed', model, { source, groups });
    for (const { map, tile, chunk, blocks, of, at } of found.terrain_hole_without_building) {
      this.note('terrain_hole_without_building', `${map}:${tile.join('_')}:${chunk.join(',')}`, { blocks, of, at });
    }
    for (const { model, source, group, name, placed } of found.wmo_group_without_light || []) {
      this.unlit.add(`${model}|${group}`);
      this.note('wmo_group_without_light', `${model}|${group}`, { source, name, placed });
    }
  }
}

export const dataIssues = new DataIssues();
if (typeof window !== 'undefined') window.alphaMapsIssues = () => dataIssues.list();
