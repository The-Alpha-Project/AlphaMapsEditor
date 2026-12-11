// Owner of the minimap (docs/ARKITEKTUR.md, Minimap): a Leaflet map over the
// minimap pyramid (cache/minimap/v<n>/<map>/<z>/<col>_<row>.png); what is drawn over it (the camera, spawns,
// names, paths ...) and the clicks on it belong to the layer owner (minimap/minimap_layers.js). Two modes:
//
//   small  a square in the top-right corner (minimap.size_px), centred on the
//          camera, following it; no dragging. The wheel over it (keys.minimap_zoom) zooms in and out about the
//          camera, one level a notch, within minimap.zoom_min..minimap.zoom_max; the level is kept per browser
//          (localStorage ZOOM_KEY), minimap.zoom until the wheel is first used. North up, or turned with the camera
//          (the layers' "Map behaviour" choice): then the Leaflet map, a square as large as the corner's
//          diagonal, is turned so the camera looks up.
//   full   the whole page, opened at minimap.full_zoom centred on the
//          camera, then free to pan and zoom; always north up. Also on a map without minimap images (most
//          instances), which has no small minimap: the layers on a dark ground.
//
// minimap.toggle_key (m) switches between small and full screen, Esc goes
// back; minimap.hide_key (M, i.e. Shift+m) hides and shows the small one. The
// keys are compared case-sensitively, so m and M are different keys. Tiles are
// fetched and decoded by the loader workers and drawn on canvases; only tiles
// the minimap step wrote are requested.
//
// Coordinates (Leaflet CRS.Simple, zoom 0 = the whole map in one 256 px tile):
//   lng = column in zoom-0 pixels = (X_MAX - y) / yards per pixel / 2^native
//   lat = -(row in zoom-0 pixels)  = -(X_MAX - x) / yards per pixel / 2^native

import { CRS, DomUtil, GridLayer, Map as LeafletMap } from 'leaflet';
import { keymap } from '../input/keymap.js';

const MAX_ZOOM = 10;
const ZOOM_KEY = 'alphamapsedit.minimapZoom';   // the small map's zoom level, per browser
const INSTANCE_ZOOM = 8;   // the full-screen map of a map that is not a continent opens this close (instances are small)

export class MinimapView {
  // container: the element; index: catalog.minimap; tiles: MapData.minimapTiles ([row, col], native zoom).
  // hidden: the small minimap starts hidden (minimap.hide_key), e.g. carried over from the previous map.
  // layers: the layer owner (minimap/minimap_layers.js), attached to this view until dispose.
  // continent: Azeroth or Kalimdor (else an instance or a test map: the full-screen map opens closer).
  constructor(container, settings, loader, { baseUrl, index, mapKey, tiles, hidden = false, layers = null,
    continent = true }) {
    this.continent = continent;
    this.container = container;
    this.settings = settings;
    this.full = false;
    this.userHidden = hidden;
    this.scale = index.yards_per_pixel * 2 ** index.native_zoom;   // yards per zoom-0 pixel
    this.xMax = index.x_max;
    this.lastCentre = null;
    this.camera = { x: 0, y: 0, facing: 0 };
    this.rotation = 0;     // radians the Leaflet map is turned (clockwise on screen); 0 = north up
    this.rotating = false;
    // A map without minimap images (most instances): no small minimap, but the full-screen map opens, its layers
    // (spawns, paths, the grid) on a dark ground.
    this.hasImages = tiles.length > 0;
    this.container.hidden = !this.hasImages;
    this.inner = document.createElement('div');
    this.inner.className = 'minimap-map';
    container.append(this.inner);
    this.map = new LeafletMap(this.inner, {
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
    this.listenForKeys();
    this.container.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.layers = layers;
    this.applySettings();
    this.updateVisibility();
    if (layers !== null) layers.attach(this);
  }

  // A map switch: the Leaflet map, its element and the key handler go; the container is reused by the next map's view.
  dispose() {
    if (this.layers !== null) this.layers.detach(this);
    for (const off of this.offKeys) off();
    this.map.remove();
    this.inner.remove();
    DomUtil.removeClass(this.container, 'minimap-full');
    DomUtil.removeClass(this.container, 'minimap-small');
    this.container.style.visibility = '';
  }

  // The small map's zoom: the browser's own level (the wheel), else minimap.zoom; within the settings' limits.
  zoom() {
    let stored = null;
    try { stored = window.localStorage.getItem(ZOOM_KEY); } catch { /* private mode */ }
    const wanted = stored === null || Number.isNaN(Number(stored)) ? this.settings.value('minimap.zoom') : Number(stored);
    return this.clampZoom(wanted);
  }

  clampZoom(zoom) {
    const low = Number(this.settings.value('minimap.zoom_min') ?? 0);
    const high = Number(this.settings.value('minimap.zoom_max') ?? MAX_ZOOM);
    return Math.min(Math.max(Math.round(zoom), Math.max(0, low)), Math.min(MAX_ZOOM, high));
  }

  // The wheel over the small map: one level a notch, about the camera (it stays centred), kept per browser.
  onWheel(event) {
    if (this.full || !keymap.mouse('minimap.zoom', event, 'wheel')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.deltaY === 0) return;
    const next = this.clampZoom(this.zoom() + (event.deltaY < 0 ? 1 : -1));
    try { window.localStorage.setItem(ZOOM_KEY, String(next)); } catch { /* private mode: this page only */ }
    this.lastCentre = null;
    this.follow({ x: this.camera.x, y: this.camera.y }, this.camera.facing);
  }

  applySettings() {
    if (!this.full) {
      const size = `${this.settings.value('minimap.size_px')}px`;
      this.container.style.width = size;
      this.container.style.height = size;
    }
    this.layoutInner();
    this.lastCentre = null;   // re-centre at the (maybe new) zoom
  }

  // North up, or (small only) turned with the camera: the Leaflet element then covers the corner's diagonal.
  layoutInner() {
    const rotating = !this.full && this.layers !== null && this.layers.option('behaviour.rotate') === 'camera';
    const style = this.inner.style;
    if (rotating) {
      const side = this.settings.value('minimap.size_px');
      const size = Math.ceil(side * Math.SQRT2) + 2;
      Object.assign(style, { width: `${size}px`, height: `${size}px`, left: `${(side - size) / 2}px`,
        top: `${(side - size) / 2}px` });
    } else {
      Object.assign(style, { width: '', height: '', left: '', top: '', transform: '' });
      this.rotation = 0;
    }
    this.rotating = rotating;
    this.map.invalidateSize(false);
  }

  // Every frame: world position (x north, y west) and facing (0 = north, counter-clockwise).
  follow(world, facing) {
    this.camera = { x: world.x, y: world.y, facing };   // also while hidden: the full-screen map opens on it
    if (this.container.hidden) return;
    const position = this.toLatLng(world.x, world.y);
    if (this.rotating && Math.abs(this.rotation - facing) > 1e-4) {
      this.rotation = facing;
      this.inner.style.transform = `rotate(${facing}rad)`;
    }
    if (!this.full) {
      const zoom = this.zoom();
      const moved = this.lastCentre === null
        || Math.hypot(world.x - this.lastCentre.x, world.y - this.lastCentre.y) * 2 ** zoom >= this.scale * 0.5;
      if (moved || this.map.getZoom() !== zoom) {
        this.map.setView(position, zoom, { animate: false });
        this.lastCentre = { x: world.x, y: world.y };
      }
    }
    if (this.layers !== null) this.layers.tick(this);   // after the view is set: the layers project through it
  }

  toLatLng(x, y) {
    return [-(this.xMax - x) / this.scale, (this.xMax - y) / this.scale];
  }

  // A layer found images for a map without minimap tiles (the client's building maps of an instance): the
  // small minimap is shown there too.
  setHasImages(has) {
    if (has === this.hasImages) return;
    this.hasImages = has;
    this.container.hidden = !has && !this.full;
    this.applySettings();
  }

  // The full-screen map around these world points (a map without images, around its spawns).
  fitPoints(points) {
    if (points.length === 0) return;
    this.map.fitBounds(points.map(({ x, y }) => this.toLatLng(x, y)), { padding: [80, 80], maxZoom: MAX_ZOOM,
      animate: false });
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
    if (full === this.full) return;
    this.full = full;
    this.container.hidden = !this.hasImages && !full;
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
    if (full) {
      const zoom = this.settings.value('minimap.full_zoom');
      this.map.setView(this.toLatLng(this.camera.x, this.camera.y),
        this.continent ? zoom : Math.max(zoom, INSTANCE_ZOOM), { animate: false });
    }
    this.updateVisibility();
    if (this.layers !== null) this.layers.modeChanged(this);
  }

  // minimap.toggle_key, minimap.hide_key and Esc (the full map's layer of it), through the keymap
  // (input/keymap.js); taken away again in dispose().
  listenForKeys() {
    this.offKeys = [
      keymap.on('view.map', () => { this.setFull(!this.full); return true; }),
      keymap.on('view.minimap', () => { this.setHidden(!this.userHidden); return true; }),
      keymap.on('escape', () => {
        if (!this.full) return false;
        this.setFull(false);
        return true;
      }),
    ];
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
