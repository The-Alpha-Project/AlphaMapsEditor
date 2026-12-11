// The full-screen map's "Map" dropdown (minimap/minimap_layers.js): every map and instance the cache has, the
// continents first. Choosing one moves the camera there and keeps the full-screen map open on it; a map without
// minimap images (most instances) shows its layers (spawns, paths, the grid) on a dark ground.
//
//   const menu = new MapMenu(layers)
//   menu.build(element)      the list, drawn when the dropdown opens
//   menu.go(entry) -> Promise   to a terrain maps.json entry {key, name, ids, tiles, global_wmo}
//
// Where on the map: where the camera last was on it in this page (going back to a map), else the teleport location
// nearest the middle of the map's spawns (as .tel); without locations
// the spawn nearest that middle (as the Go button); without spawns the middle of its terrain tiles, onto the
// floor there. The map's spawns and locations come through the owners' routes, as the layers' do, and are kept
// for the layers.

import { indexOverview } from './minimap_layers.js';
import { tileOrigin, TILE_SIZE } from '../renderer/coordinates.js';
import { writeAddress } from '../camera/address.js';

const CONTINENTS = [0, 1];

export class MapMenu {
  constructor(layers) {
    this.layers = layers;
    this.going = null;   // the map being loaded, for the menu's note
    this.left = new Map();   // map id -> {x, y, z, facing, pitch}: where the camera was when it left that map
  }

  maps() {
    const catalog = this.layers.world.catalog;
    return catalog.terrainMaps.filter((entry) => entry.tiles > 0 || entry.global_wmo);
  }

  build(element) {
    const world = this.layers.world;
    const maps = this.maps();
    const sections = [
      ['Continents', maps.filter((entry) => entry.ids.some((id) => CONTINENTS.includes(id)))],
      ['Instances and other maps', maps.filter((entry) => !entry.ids.some((id) => CONTINENTS.includes(id)))
        .sort((a, b) => a.name.localeCompare(b.name))],
    ];
    const parts = [];
    for (const [title, entries] of sections) {
      const heading = document.createElement('div');
      heading.className = 'minimap-menu-heading';
      heading.textContent = title;
      parts.push(heading);
      for (const entry of entries) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'minimap-menu-map';
        const current = entry.ids.includes(world.map.id);
        row.classList.toggle('current', current);
        row.setAttribute('aria-current', String(current));
        const name = document.createElement('span');
        name.textContent = entry.name;
        const id = document.createElement('span');
        id.className = 'minimap-menu-id';
        const image = world.catalog.minimap.maps.some((one) => one.key === entry.key);
        id.textContent = image ? entry.ids.join(', ') : `${entry.ids.join(', ')} · no map image`;
        row.append(name, id);
        row.disabled = this.going !== null;
        row.addEventListener('click', () => this.go(entry));
        parts.push(row);
      }
    }
    if (this.going !== null) {
      const note = document.createElement('div');
      note.className = 'minimap-menu-note';
      note.textContent = `Loading ${this.going}…`;
      parts.unshift(note);
    }
    element.replaceChildren(...parts);
  }

  async go(entry) {
    const layers = this.layers;
    const world = layers.world;
    layers.closeMenu();
    if (entry.ids.includes(world.map.id)) return;
    const mapId = entry.ids[0];
    const camera = world.camera;
    this.left.set(world.map.id, { ...camera.world, facing: camera.facing, pitch: camera.pitch });
    this.going = entry.name;
    try {
      const back = entry.ids.map((id) => this.left.get(id)).find((one) => one !== undefined);
      if (back !== undefined) {
        await world.teleport({ map: mapId, x: back.x, y: back.y, z: back.z, facing: back.facing });
        camera.pitch = back.pitch;
        camera.place();
        writeAddress(mapId, camera);
        world.minimap.setFull(true);
        return;
      }
      const [overviewBody, places, map] = await Promise.all([
        getJson(`/api/spawns/${mapId}/overview`),
        getJson(`/api/locations?map=${mapId}`).then((body) => body.locations),
        world.catalog.map(mapId),
      ]);
      const overview = indexOverview(overviewBody);
      layers.keep('overview', mapId, overview);
      layers.keep('locations', mapId, places);
      const spawns = [...overview.byId.creature.values(), ...overview.byId.gameobject.values()];
      const tiles = map === null ? [] : [...map.fineTiles.values()];
      const middle = centreOf(spawns.length > 0 ? spawns : tiles.map(({ row, col }) => {
        const { x, y } = tileOrigin(row, col);
        return { x: x + TILE_SIZE / 2, y: y + TILE_SIZE / 2 };
      }));
      const nearest = (list) => list.reduce((best, one) => (best === null
        || Math.hypot(one.x - middle.x, one.y - middle.y) < Math.hypot(best.x - middle.x, best.y - middle.y)
        ? one : best), null);
      const ground = world.groundTeleport;
      if (places.length > 0) {
        const place = nearest(places);
        await ground.tel({ map: mapId, x: place.x, y: place.y, z: place.z, facing: place.orientation });
      } else if (spawns.length > 0) {
        const spawn = nearest(spawns);
        await ground.goNear({ map: mapId, x: spawn.x, y: spawn.y, z: spawn.z });
      } else if (middle !== null) {
        await ground.go({ map: mapId, x: middle.x, y: middle.y });
      } else {
        return;
      }
      writeAddress(mapId, world.camera);
      world.minimap.setFull(true);
      if (!world.minimap.continent) world.minimap.fitPoints(spawns);   // the instance, not a speck
    } catch (error) {
      console.error(`map ${entry.name}`, error);
    } finally {
      this.going = null;
    }
  }
}

function centreOf(points) {
  if (points.length === 0) return null;
  let x = 0;
  let y = 0;
  for (const point of points) { x += point.x; y += point.y; }
  return { x: x / points.length, y: y / points.length };
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}
