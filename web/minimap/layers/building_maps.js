// The client's own building maps on the minimap (minimap/minimap_layers.js), for the maps that are not the two
// continents: every placed WMO that has client minimap images (cache/wmo_minimaps/v<n>/index.json, one image per
// WMO group in WMO-local coordinates, 2 px per yard) is drawn where it stands, under every other layer and over
// the map's own minimap tiles (an interior over the outdoor map: the Deadmines, Shadowfang, Razorfen Kraul).
// Instances whose building has such images: Razorfen Downs, Razorfen Kraul, the Deadmines and Shadowfang
// interiors (docs/ARKITEKTUR.md, Future steps, for the others). Cities on the continents never had a minimap of
// their own in the game, so the continents get none.
//
// Floor rule: while the camera is inside a building of the map (the portal view's viewer: the interior group
// the camera is in), only the groups whose height range holds the camera's height (FLOOR_MARGIN yards either
// way), and the camera's own groups, are drawn, so an upper floor does not cover the one the camera is on;
// outside every building all groups are drawn, lower ones first.
//
//   registerBuildingMaps(layers)

import { Matrix4, Quaternion, Vector3 } from 'three';

const FLOOR_MARGIN = 1;          // yards above and below a group's height range that still count as on it
const CONTINENTS = [0, 1];
const PIXELS_PER_YARD = 2;

export function registerBuildingMaps(layers) {
  const maps = new BuildingMaps();
  layers.register({ id: 'orientation.buildings', group: 'Orientation', label: 'Building maps (instances)',
    initial: true, order: -10, attach: (view, owner) => maps.attach(view, owner),
    version: (context) => maps.version(context.world), draw: (frame) => maps.draw(frame) });
  return maps;
}

class BuildingMaps {
  constructor() {
    this.index = null;          // Promise of the index
    this.sections = [];         // this map's: {uniqueId, matrix, inverse, group, min, max, url, width, height}
    this.mapId = null;
    this.images = new Map();    // url -> {image, loaded}
    this.shown = null;          // Set of sections drawn under the floor rule, or null: all
    this.signature = '';
  }

  attach(view, owner) {
    const world = owner.world;
    const map = world.map;
    this.owner = owner;
    this.sections = [];
    this.shown = null;
    this.mapId = map.id;
    if (map.ids.some((id) => CONTINENTS.includes(id))) return;
    const loader = world.loader;
    const catalog = world.catalog;
    if (this.index === null) {
      this.index = loader.request('json', { url: `${catalog.base('wmo_minimaps')}/index.json` })
        .then((body) => body.wmos).catch(() => ({}));
    }
    const base = `${catalog.base('placements')}/${map.key}`;
    const files = [...map.placementTiles].map((key) => `${base}/${key}.json`);
    if (map.placementGlobal) files.push(`${base}/global.json`);
    const mapId = map.id;
    Promise.all([this.index, ...files.map((url) => loader.request('json', { url }).catch(() => null))])
      .then(([index, ...documents]) => {
        if (this.mapId !== mapId) return;   // the map changed meanwhile
        const seen = new Set();
        const sections = [];
        for (const document of documents) {
          for (const placement of (document && document.wmos) || []) {
            const entry = index[placement.model];
            if (!placement.exists || entry === undefined || seen.has(placement.unique_id)) continue;
            seen.add(placement.unique_id);
            const matrix = new Matrix4().compose(new Vector3().fromArray(placement.translation),
              new Quaternion().fromArray(placement.rotation), new Vector3().setScalar(placement.scale));
            const inverse = matrix.clone().invert();
            for (const [group, section] of Object.entries(entry.groups)) {
              sections.push({ uniqueId: placement.unique_id, matrix, inverse, group: Number(group),
                min: section.bounds_min, max: section.bounds_max, width: section.width, height: section.height,
                url: `${catalog.base('wmo_minimaps')}/${section.image}` });
            }
          }
        }
        sections.sort((a, b) => a.min[2] - b.min[2]);   // lower floors first, upper ones over them
        this.sections = sections;
        if (sections.length > 0) view.setHasImages(true);
        owner.redraw();
      });
  }

  // Which groups the floor rule draws now; its signature redraws the map when it changes.
  version(world) {
    const viewer = world.portalView.viewer;
    const inside = viewer !== null && viewer.instance
      && this.sections.some((one) => one.uniqueId === viewer.instance.placement.unique_id);
    if (!inside) {
      this.shown = null;
      this.signature = `all|${this.sections.length}|${this.loaded()}`;
      return this.signature;
    }
    const own = new Set(viewer.groups || [viewer.group]);
    const uid = viewer.instance.placement.unique_id;
    const camera = new Vector3().copy(world.camera.camera.position);
    const local = new Vector3();
    const heights = new Map();   // uniqueId -> the camera's WMO-local height (glTF y is the game's z)
    const shown = new Set();
    for (const section of this.sections) {
      if (!heights.has(section.uniqueId)) {
        heights.set(section.uniqueId, local.copy(camera).applyMatrix4(section.inverse).y);
      }
      const z = heights.get(section.uniqueId);
      if ((section.uniqueId === uid && own.has(section.group))
        || (z >= section.min[2] - FLOOR_MARGIN && z <= section.max[2] + FLOOR_MARGIN)) shown.add(section);
    }
    this.shown = shown;
    const drawn = [...shown].map((one) => `${one.uniqueId}:${one.group}`).join(',');
    this.signature = `${uid}|${[...own].join(',')}|${drawn}|${this.loaded()}`;
    return this.signature;
  }

  loaded() {
    let count = 0;
    for (const entry of this.images.values()) if (entry.loaded) count += 1;
    return count;
  }

  image(url) {
    let entry = this.images.get(url);
    if (entry === undefined) {
      const image = new Image();
      entry = { image, loaded: false };
      image.onload = () => { entry.loaded = true; this.owner.redraw(); };
      image.src = url;
      this.images.set(url, entry);
    }
    return entry.loaded ? entry.image : null;
  }

  draw(frame) {
    if (frame.world.map.id !== this.mapId) return;
    const context = frame.context;
    const point = new Vector3();
    // WMO-local game axes (x, y, z) -> the placement's glTF axes (-y, z, -x) -> scene -> world (x = -Z, y = -X).
    const toScreen = (section, x, y, z) => {
      point.set(-y, z, -x).applyMatrix4(section.matrix);
      return frame.toScreen(-point.z, -point.x);
    };
    context.imageSmoothingEnabled = true;
    for (const section of this.sections) {
      if (this.shown !== null && !this.shown.has(section)) continue;
      const [minX, minY] = section.min;
      const z = (section.min[2] + section.max[2]) / 2;
      const spanY = section.height / PIXELS_PER_YARD;   // yards the image covers
      const spanX = section.width / PIXELS_PER_YARD;
      // Pixel (column, row) is WMO-local x = min x + column / 2, y = min y + (height - row) / 2.
      const [ox, oy] = toScreen(section, minX, minY + spanY, z);
      const [rx, ry] = toScreen(section, minX + spanX, minY + spanY, z);
      const [dx, dy] = toScreen(section, minX, minY, z);
      const corners = [[ox, oy], [rx, ry], [dx, dy]];
      if (corners.every(([sx]) => sx < -400) || corners.every(([sx]) => sx > frame.width + 400)
        || corners.every(([, sy]) => sy < -400) || corners.every(([, sy]) => sy > frame.height + 400)) continue;
      const image = this.image(section.url);
      if (image === null) continue;
      context.save();
      context.transform((rx - ox) / section.width, (ry - oy) / section.width, (dx - ox) / section.height,
        (dy - oy) / section.height, ox, oy);
      context.drawImage(image, 0, 0);
      context.restore();
    }
  }
}
