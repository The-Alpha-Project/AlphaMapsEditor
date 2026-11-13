// Owner of the doodads around the camera: trees, fences and rocks placed on
// the terrain (MDDF, from the PlacementStore, kept once by unique_id) and the
// doodads inside placed WMOs (set 0 and the placement's set, added by the
// WmoStreamer). It turns them into instances; its ModelStreamer loads each
// model once and draws it as one InstancedMesh per part. Settings (all live):
//
//   lod.doodad_preload_radius   models are loaded for instances inside it
//   lod.doodad_render_radius    instances are drawn inside it (and never beyond the fog)
//   spawns.load_doodads         terrain doodads on/off
//   spawns.load_wmo_doodads     doodads inside WMOs on/off
//   streaming.concurrency_doodads  simultaneous model fetches
//
// Light, as the client's static entities (mdx/mdx_material.js;
// MapLoad.cpp: CreateMapObjDefGroupDoodads): terrain doodads and WMO doodads
// of exterior groups the sun; WMO doodads of interior groups their MODD colour.

import { Matrix4, Quaternion, Vector3 } from 'three';
import { ModelStreamer } from './model_streamer.js';

const LIGHT_OUTSIDE = [1, 1, 1, 0];

export class DoodadStreamer {
  constructor({ scene, loader, catalog, settings, shared, wmoLight, memory, residency, textures, placements,
    particles, firstDraws }) {
    Object.assign(this, { catalog, settings, placements });
    this.models = new ModelStreamer({ scene, loader, settings, shared, wmoLight, memory, residency, textures,
      particles, firstDraws, config: {
        name: 'doodads',
        category: 'doodads',
        radii: () => ({ preload: settings.value('lod.doodad_preload_radius'),
          render: settings.value('lod.doodad_render_radius') }),
        concurrency: () => settings.value('streaming.concurrency_doodads'),
        shows: (kind) => settings.value(kind === 'terrain' ? 'spawns.load_doodads' : 'spawns.load_wmo_doodads') === true,
      } });
    this.variants = new Map();   // model path -> variant
    this.seenVersion = -1;
  }

  applySettings() {
    this.models.invalidate();
  }

  update(eye, fogFar) {
    if (this.placements.version !== this.seenVersion) this.addTerrainDoodads();
    this.models.update(eye, fogFar);
  }

  // A doodad shows its model as it is: no display sets its textures or geosets.
  variant(path) {
    let variant = this.variants.get(path);
    if (variant === undefined) {
      variant = { key: path, url: `${this.catalog.base('models')}/${path}`, textures: null, geosets: null };
      this.variants.set(path, variant);
    }
    return variant;
  }

  addTerrainDoodads() {
    this.seenVersion = this.placements.version;
    for (const [id, placement] of this.placements.doodads) {
      const key = `t${id}`;
      if (this.models.instances.has(key)) continue;
      const matrix = new Matrix4().compose(new Vector3().fromArray(placement.translation),
        new Quaternion().fromArray(placement.rotation), new Vector3().setScalar(placement.scale));
      // Linked to the WMO group it stands in, as the client links terrain doodads (World.cpp: CMap::LinkEntity).
      this.models.addInstance(key, this.variant(placement.model), 'terrain', matrix, placement.scale, LIGHT_OUTSIDE,
        'link');
    }
  }

  // doodads: WmoModel.doodads(set); world: the placed WMO's matrixWorld.
  addWmoDoodads(wmoId, world, doodads) {
    for (const doodad of doodads) {
      const matrix = new Matrix4().multiplyMatrices(world, doodad.matrix);
      const scale = new Vector3().setFromMatrixScale(matrix).x;
      const light = doodad.interior ? [doodad.color[0] / 255, doodad.color[1] / 255, doodad.color[2] / 255, 1]
        : [...LIGHT_OUTSIDE];
      // cull: the building and the groups that hold the doodad: its MODR groups, as the client, and (an editor
      // rule, see wmo/wmo_portals.js) every group whose box holds its position.
      this.models.addInstance(`w${wmoId}:${doodad.index}`, this.variant(doodad.model), 'wmo', matrix, scale, light,
        { wmo: wmoId, groups: [...new Set([...doodad.groups, ...doodad.inside])] });
    }
  }

  // Portal culling (wmo/wmo_portals.js): terrain doodads are linked to the group they stand in, then every
  // drawn doodad with a group is shown only while isShown(cull, position, radius).
  cull(locate, isShown, version) {
    this.models.link(locate, version);
    this.models.cull(isShown);
  }

  removeWmoDoodads(wmoId) {
    this.models.removeInstances(`w${wmoId}:`);
  }

  dispose() {
    this.models.dispose();
  }

  stats() {
    return this.models.stats();
  }
}
