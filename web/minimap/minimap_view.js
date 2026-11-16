// Owner of the minimap (docs/ARKITEKTUR.md, Minimap): a Leaflet map over the
// minimap pyramid (cache/minimap/v<n>/<map>/<z>/<col>_<row>.png) with an
// arrow for the camera's position and facing. Two modes:
//
//   small  a square in the top-right corner (minimap.size_px), centred on the
//          camera at minimap.zoom, following it; no dragging or zooming.
//   full   the whole page, opened at minimap.full_zoom centred on the
//          camera, then free to pan and zoom; the arrow keeps following.
//
// minimap.toggle_key (m) switches between small and full screen, Esc goes
// back; minimap.hide_key (M, i.e. Shift+m) hides and shows the small one. A right-click on the full-screen map
// teleports the camera to that point (onTeleport({x, y}), camera/ground_teleport.js) and goes back. The
// keys are compared case-sensitively, so m and M are different keys. Tiles are
// fetched and decoded by the loader workers and drawn on canvases; only tiles
// the minimap step wrote are requested.
//
// Coordinates (Leaflet CRS.Simple, zoom 0 = the whole map in one 256 px tile):
//   lng = column in zoom-0 pixels = (X_MAX - y) / yards per pixel / 2^native
//   lat = -(row in zoom-0 pixels)  = -(X_MAX - x) / yards per pixel / 2^native

import { CRS, DomUtil, GridLayer, Map as LeafletMap, Marker, divIcon } from 'leaflet';

const MAX_ZOOM = 10;

export class MinimapView {
  // container: the element; index: catalog.minimap; tiles: MapData.minimapTiles ([row, col], native zoom).
  // hidden: the small minimap starts hidden (minimap.hide_key), e.g. carried over from the previous map.
  // onTeleport({x, y}): a right-click on the full-screen map, in world coordinates.
  constructor(container, settings, loader, { baseUrl, index, mapKey, tiles, hidden = false, onTeleport = null }) {
    this.container = container;
    this.settings = settings;
    this.full = false;
    this.userHidden = hidden;
    this.scale = index.yards_per_pixel * 2 ** index.native_zoom;   // yards per zoom-0 pixel
    this.xMax = index.x_max;
    this.lastCentre = null;
    this.container.hidden = tiles.length === 0;
    this.map = new LeafletMap(container, {
      crs: CRS.Simple,
      zoomControl: false,
      attributionControl: false,
      minZoom: 0,
      maxZoom: MAX_ZOOM,
      zoomSnap: 1,
      fadeAnimation: false,
      zoomAnimation: false,
      keyboard: false,
    });
    new WorkerTileLayer({
      loader, url: `${baseUrl}/${mapKey}`, existing: existingTiles(tiles, index.native_zoom),
      tileSize: index.tile_pixels, minZoom: 0, maxZoom: MAX_ZOOM, maxNativeZoom: index.native_zoom,
    }).addTo(this.map);
    this.arrow = new Marker([0, 0], {
      icon: divIcon({ className: 'minimap-camera', html: '<div class="minimap-arrow"></div>', iconSize: [18, 18] }),
      interactive: false,
      keyboard: false,
    }).addTo(this.map);
    this.listenForKeys();
    // Leaflet keeps the browser's menu away while it has a contextmenu listener; the small minimap ignores it.
    this.map.on('contextmenu', (event) => {
      if (!this.full || onTeleport === null) return;
      onTeleport(this.toWorld(event.latlng));
      this.setFull(false);
    });
    this.applySettings();
    this.updateVisibility();
  }

  // A map switch: the Leaflet map and the key handler go; the container is reused by the next map's view.
  dispose() {
    window.removeEventListener('keydown', this.onKey);
    this.map.remove();
    DomUtil.removeClass(this.container, 'minimap-full');
    DomUtil.removeClass(this.container, 'minimap-small');
    this.container.style.visibility = '';
  }

  applySettings() {
    if (!this.full) {
      const size = `${this.settings.value('minimap.size_px')}px`;
      this.container.style.width = size;
      this.container.style.height = size;
    }
    this.map.invalidateSize(false);
    this.lastCentre = null;   // re-centre at the (maybe new) zoom
  }

  // Every frame: world position (x north, y west) and facing (0 = north, counter-clockwise).
  follow(world, facing) {
    if (this.container.hidden) return;
    const position = this.toLatLng(world.x, world.y);
    this.arrow.setLatLng(position);
    const arrow = this.arrow.getElement();
    if (arrow) arrow.firstChild.style.transform = `rotate(${-facing}rad)`;
    if (this.full) return;
    const zoom = this.settings.value('minimap.zoom');
    const moved = this.lastCentre === null
      || Math.hypot(world.x - this.lastCentre.x, world.y - this.lastCentre.y) * 2 ** zoom >= this.scale * 0.5;
    if (!moved && this.map.getZoom() === zoom) return;
    this.map.setView(position, zoom, { animate: false });
    this.lastCentre = { x: world.x, y: world.y };
  }

  toLatLng(x, y) {
    return [-(this.xMax - x) / this.scale, (this.xMax - y) / this.scale];
  }

  toWorld({ lat, lng }) {
    return { x: this.xMax + lat * this.scale, y: this.xMax - lng * this.scale };
  }

  // The small minimap hidden by the user (minimap.hide_key); the full-screen map still opens.
  setHidden(hidden) {
    this.userHidden = hidden;
    this.updateVisibility();
  }

  updateVisibility() {
    this.container.style.visibility = this.userHidden && !this.full ? 'hidden' : '';
  }

  setFull(full) {
    if (full === this.full || this.container.hidden) return;
    this.full = full;
    DomUtil.addClass(this.container, full ? 'minimap-full' : 'minimap-small');
    DomUtil.removeClass(this.container, full ? 'minimap-small' : 'minimap-full');
    if (full) {
      this.container.style.width = '';
      this.container.style.height = '';
    }
    for (const handler of [this.map.dragging, this.map.scrollWheelZoom, this.map.doubleClickZoom,
      this.map.touchZoom, this.map.boxZoom]) {
      if (full) handler.enable();
      else handler.disable();
    }
    this.applySettings();
    if (full) this.map.setView(this.arrow.getLatLng(), this.settings.value('minimap.full_zoom'), { animate: false });
    this.updateVisibility();
  }

  listenForKeys() {
    this.onKey = (event) => {
      const tag = event.target && event.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === String(this.settings.value('minimap.toggle_key'))) this.setFull(!this.full);
      else if (event.key === String(this.settings.value('minimap.hide_key'))) this.setHidden(!this.userHidden);
      else if (event.key === 'Escape') this.setFull(false);
    };
    window.addEventListener('keydown', this.onKey);
    for (const handler of [this.map.dragging, this.map.scrollWheelZoom, this.map.doubleClickZoom,
      this.map.touchZoom, this.map.boxZoom]) {
      handler.disable();
    }
    DomUtil.addClass(this.container, 'minimap-small');
  }
}

// "<z>/<col>_<row>" for every pyramid tile that exists: the native tiles and their parents.
function existingTiles(tiles, nativeZoom) {
  const existing = new Set();
  for (const [row, col] of tiles) {
    for (let zoom = nativeZoom; zoom >= 0; zoom -= 1) {
      const shift = nativeZoom - zoom;
      existing.add(`${zoom}/${col >> shift}_${row >> shift}`);
    }
  }
  return existing;
}

// Leaflet tiles drawn from ImageBitmaps the loader workers fetched and decoded.
const WorkerTileLayer = GridLayer.extend({
  createTile(coords, done) {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;
    const key = `${coords.z}/${coords.x}_${coords.y}`;
    if (!this.options.existing.has(key)) {
      setTimeout(() => done(null, tile), 0);
      return tile;
    }
    this.options.loader.request('image', { url: `${this.options.url}/${key}.png` }).then(
      (bitmap) => {
        tile.getContext('2d').drawImage(bitmap, 0, 0, size.x, size.y);
        bitmap.close();
        done(null, tile);
      },
      (error) => done(error, tile),
    );
    return tile;
  },
});
