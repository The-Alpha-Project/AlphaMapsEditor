// The one owner of what the minimap draws over its tiles (step 4): the layers, the viewer's choices, the "Show"
// menu, the drawing, the hover and the clicks. The small minimap and the full-screen map share the choices; each
// draws only what lies inside its own visible area, so the small one, close around the camera, stays light.
//
//   const layers = new MinimapLayers({ world })      world: the WorldView (camera, map, teleports, movement store)
//   layers.register(layer)                           a layer, or a "Map behaviour" option (below)
//   layers.option(id) -> boolean | string            a choice as the viewer set it
//   layers.redraw()                                  after something a layer draws changed outside a version()
//   layers.hides = (point) -> boolean                a spawn point left out of every layer (a carried spawn,
//                                                    edits/carry.js); redraw() after it changed
//   layers.placed = (point) -> point                 a spawn point where the draft has it (a moved spawn)
//   layers.attach(view), layers.detach(view)         a MinimapView (one per map), by the view itself
//   layers.tick(view), layers.modeChanged(view)      every frame / small <-> full, by the view
//
// A layer: { id, group, label, initial, draw(frame), live?, version?(), menu? }
//   group     the menu heading: 'Spawns', 'Work', 'Movement', 'Reference', 'Orientation' or 'Map behaviour'
//   initial   on or off before the viewer chose; choices: { kind: 'choice', options: [[value, label]] }
//   under     the id of the layer this one refines: indented under it in the menu
//   menu      false: not in the menu, always drawn (the editing overlay, minimap/map_editing.js)
//   order     drawing order, lower first (default 0): a backdrop such as the building maps is negative
//   attach(view, layers)   called for each map's view (its data can be fetched there)
//   draw      draws into frame.context (see Frame); a layer only for its choice (an option for another layer, or
//             map behaviour) has no draw
//   live      drawn every frame on its own canvas (the camera, the selection); the others are drawn again only
//             when the view moves, a choice or their data changes, or version() returns something new
// New layers are one call to register; the menu, saving the choice and redrawing come with it.
//
// Choices are kept per browser (localStorage CHOICES_KEY), never in the database.
// Data the layers share is fetched once per map through the app's owners (frame.data): 'overview' (every spawn
// as a point: GET /api/spawns/<map>/overview), 'locations' (GET /api/locations?map=), 'areas' (GET /api/areas?map=).
// Clicks: on the small minimap a click right on a quest mark lists its quests, any other click goes to exactly
// the clicked spot (always). On the full-screen map a click on a quest mark lists the spawn's quests (minimap/quest_list.js); a right-click
// opens the context menu, whose first item teleports there (minimap/map_editing.js); with "Click moves the camera"
// a left click (not a drag) on an empty spot goes there. On a point under the pointer: a spawn as the Go button (a few yards from it,
// looking at it), a teleport location as .tel; elsewhere camera/ground_teleport.js (on the floor there).

import { DomEvent } from 'leaflet';
import { TILE_SIZE, tileOf } from '../renderer/coordinates.js';
import { MapMenu } from './map_menu.js';
import { QuestList } from './quest_list.js';
import { keymap } from '../input/keymap.js';

const CHOICES_KEY = 'alphamapsedit.minimap.layers';
const GROUPS = ['Spawns', 'Work', 'Movement', 'Reference', 'Orientation', 'Map behaviour'];
const HOVER_PX = 7;
const HOVER_LISTED = 6;
const CLICK_PX = 4;
const SMALL_MARK_PX = 4;   // on the small minimap a click this close to a quest mark lists its quests
const MARGIN_PX = 24;      // points this far outside the visible area are drawn too (their marks reach in)
const ARROW_COLOR = '#ffd23f';
const TURN_REDRAW = 0.035;   // radians (2 degrees): how far the small map turns before its layers are drawn again
const LABEL_CELL = 64;       // pixels: the grid the labels' overlap test uses

export class MinimapLayers {
  constructor({ world }) {
    this.world = world;
    this.layers = [];
    this.choices = loadChoices();
    this.view = null;
    this.fetched = new Map();      // 'name|map' -> {state, value}
    this.versions = new Map();     // layer id -> last version drawn
    this.hover = null;             // the last draws' hover lists (HoverList): the static canvas's and the live one's
    this.liveHover = null;
    this.pointer = null;           // {x, y} in the container, or null
    this.staticDirty = true;
    this.frame = 0;
    this.drawnRotation = null;
    this.failedLayers = new Set();
    this.layerMs = new Map();      // layer id -> ms of its last draw (the bench reads it)
    this.hides = () => false;
    this.placed = (point) => point;
    this.mapMenu = new MapMenu(this);
    this.questList = new QuestList(this);
    this.registerBehaviour();
  }

  registerBehaviour() {
    this.register({ id: 'behaviour.rotate', group: 'Map behaviour', label: 'Small map',
      initial: 'north', kind: 'choice', options: [['north', 'North up'], ['camera', 'Turn with the camera']] });
    this.register({ id: 'behaviour.click', group: 'Map behaviour',
      label: 'Click moves the camera there (full-screen map; the small map always does)', initial: true });
    this.register({ id: 'behaviour.coordinates', group: 'Map behaviour', label: 'Coordinates under the pointer',
      initial: true });
  }

  register(layer) {
    this.layers.push({ kind: 'toggle', live: false, order: 0, ...layer });
    this.layers.sort((a, b) => a.order - b.order);   // stable: registration order within an order
    if (this.view !== null && layer.attach) layer.attach(this.view, this);
    if (this.menu) this.buildMenu();
    this.redraw();
  }

  option(id) {
    const layer = this.layers.find((one) => one.id === id);
    if (layer === undefined) return undefined;
    return Object.hasOwn(this.choices, id) ? this.choices[id] : layer.initial;
  }

  setOption(id, value) {
    this.choices[id] = value;
    saveChoices(this.choices);
    if (id === 'behaviour.rotate' && this.view !== null) this.view.layoutInner();
    if (this.menu) this.buildMenu();   // the boxes follow a choice made anywhere
    this.redraw();
  }

  redraw() {
    this.staticDirty = true;
  }

  // --- A map's view ----------------------------------------------------------------------

  attach(view) {
    this.view = view;
    const container = view.container;
    this.staticCanvas = canvas('minimap-layer');
    this.liveCanvas = canvas('minimap-layer minimap-layer-live');
    this.coordinates = document.createElement('div');
    this.coordinates.className = 'minimap-coordinates';
    this.coordinates.hidden = true;
    this.bar = this.buildBar();
    container.append(this.staticCanvas, this.liveCanvas, this.coordinates, this.bar);
    if (this.tooltip === undefined) {
      this.tooltip = document.createElement('div');
      this.tooltip.className = 'minimap-tooltip';
      this.tooltip.hidden = true;
      document.body.append(this.tooltip);
    }
    this.onViewMove = () => this.redraw();
    view.map.on('move zoom resize viewreset', this.onViewMove);
    this.listeners = [
      ['pointermove', (event) => this.onPointerMove(event)],
      ['pointerleave', () => { this.pointer = null; this.showHover(); this.coordinates.hidden = true; }],
      ['pointerdown', (event) => { this.pressed = { x: event.clientX, y: event.clientY, button: event.button }; }],
      ['pointerup', (event) => this.onPointerUp(event)],
      ['contextmenu', (event) => this.onContextMenu(event)],
    ];
    for (const [type, listener] of this.listeners) container.addEventListener(type, listener);
    for (const layer of this.layers) if (layer.attach) layer.attach(view, this);
    this.redraw();
  }

  detach(view) {
    if (this.view !== view) return;
    this.questList.close();
    view.map.off('move zoom resize viewreset', this.onViewMove);
    for (const [type, listener] of this.listeners) view.container.removeEventListener(type, listener);
    for (const element of [this.staticCanvas, this.liveCanvas, this.coordinates, this.bar]) element.remove();
    document.removeEventListener('pointerdown', this.onOutside, true);
    window.removeEventListener('keydown', this.onEscape, true);
    this.view = null;
    this.menu = null;
    this.pointer = null;
    this.hover = null;
    this.liveHover = null;
    this.showHover();
  }

  modeChanged(view) {
    this.questList.close();
    if (!view.full) this.closeMenu();
    this.pointer = null;
    this.showHover();
    this.redraw();
  }

  // Every frame from the view: the live canvas always, the other one when something changed.
  // A layer's error is logged once and never stops the 3D view's frame (this runs inside it).
  tick(view) {
    if (view !== this.view || view.container.style.visibility === 'hidden' || !view.map._loaded) return;
    try {
      this.tickLayers(view);
    } catch (error) {
      if (!this.failed) console.error('minimap layers', error);
      this.failed = true;
    }
  }

  tickLayers(view) {
    for (const layer of this.layers) {
      if (layer.version === undefined || layer.live || !this.shows(layer)) continue;
      const version = layer.version(this.context());
      if (version !== this.versions.get(layer.id)) { this.versions.set(layer.id, version); this.staticDirty = true; }
    }
    // Turning with the camera: the drawn layers are turned by CSS, and drawn again once per TURN_REDRAW.
    const turn = view.rotating && this.drawnRotation !== null ? view.rotation - this.drawnRotation : 0;
    if (Math.abs(turn) > TURN_REDRAW) this.staticDirty = true;
    const started = performance.now();
    if (this.staticDirty) {
      this.staticDirty = false;
      this.hover = this.draw(this.staticCanvas, false);
      this.drawnRotation = view.rotation;
      this.staticCanvas.style.transform = '';
      this.staticMs = performance.now() - started;
      if (this.pointer !== null) this.showHover();
    } else if (turn !== 0) {
      this.staticCanvas.style.transform = `rotate(${turn}rad)`;
    }
    const live = performance.now();
    this.liveHover = this.draw(this.liveCanvas, true);
    this.liveMs = performance.now() - live;
  }

  shows(layer) {
    return layer.draw !== undefined && (layer.menu === false || this.option(layer.id) === true);
  }

  // --- Drawing -----------------------------------------------------------------------------

  context() {
    return { world: this.world, map: this.world.map, option: (id) => this.option(id), data: (name) => this.data(name) };
  }

  draw(target, live) {
    const view = this.view;
    const width = view.container.clientWidth;
    const height = view.container.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    if (target.width !== Math.round(width * ratio) || target.height !== Math.round(height * ratio)) {
      target.width = Math.round(width * ratio);
      target.height = Math.round(height * ratio);
    }
    const context = target.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const frame = new Frame(this, view, context, width, height);
    for (const layer of this.layers) {
      if (Boolean(layer.live) !== live || !this.shows(layer)) continue;
      const started = performance.now();
      context.save();
      try {
        layer.draw(frame);
      } catch (error) {
        if (!this.failedLayers.has(layer.id)) console.error(`minimap layer ${layer.id}`, error);
        this.failedLayers.add(layer.id);
      }
      context.restore();
      this.layerMs.set(layer.id, performance.now() - started);
    }
    if (live) drawCamera(frame);
    frame.drawLabels();
    return frame.hover;
  }

  // --- Shared data ---------------------------------------------------------------------------

  // A fetched value kept for a map, e.g. the map menu's overview of the map it goes to.
  keep(name, mapId, value) {
    this.fetched.set(`${name}|${mapId}`, { state: 'loaded', value });
  }

  data(name) {
    const mapId = this.world.map.id;
    const key = `${name}|${mapId}`;
    let entry = this.fetched.get(key);
    if (entry === undefined) {
      entry = { state: 'loading', value: null };
      this.fetched.set(key, entry);
      SOURCES[name](mapId).then((value) => {
        entry.state = 'loaded';
        entry.value = value;
        this.redraw();
      }, (error) => {
        console.error(`minimap ${name}`, error);
        this.fetched.delete(key);
      });
    }
    return entry.value;
  }

  // --- Pointer ------------------------------------------------------------------------------------

  local(event) {
    const rect = this.view.container.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  // The map's own buttons and menus, whose clicks are not the map's.
  ownControl(target) {
    return this.bar.contains(target);
  }

  onPointerMove(event) {
    if (this.ownControl(event.target)) return;
    this.pointer = this.local(event);
    this.pointerClient = { x: event.clientX, y: event.clientY };
    this.showHover();
    const shown = this.option('behaviour.coordinates') === true;
    this.coordinates.hidden = !shown;
    if (shown) {
      const world = new Frame(this, this.view, null, this.view.container.clientWidth,
        this.view.container.clientHeight).toWorld(this.pointer.x, this.pointer.y);
      const { row, col } = tileOf(world.x, world.y);
      this.coordinates.textContent = `x ${world.x.toFixed(1)}   y ${world.y.toFixed(1)}   tile ${row}_${col}`;
    }
  }

  // A pointer event's place on the map in world axes ({x, y}), and the hover points under it (near()).
  worldAt(event) {
    const at = this.local(event);
    return new Frame(this, this.view, null, this.view.container.clientWidth, this.view.container.clientHeight)
      .toWorld(at.x, at.y);
  }

  hitsAt(event) {
    this.pointer = this.local(event);
    return this.near();
  }

  // The points under the pointer, nearest first: [{distance, item: {color, name, detail, go}}]; a point hoverable
  // in two places (a spawn's dot and its quest mark) once.
  near() {
    if (this.pointer === null) return [];
    const found = [];
    for (const list of [this.liveHover, this.hover]) {
      if (list !== null) list.near(this.pointer.x, this.pointer.y, HOVER_PX, found);
    }
    found.sort((a, b) => a.distance - b.distance);
    const seen = new Set();
    return found.filter((one) => !seen.has(one.value) && seen.add(one.value));
  }

  showHover() {
    const near = this.near();
    if (this.view) this.view.container.classList.toggle('minimap-pointing', near.length > 0);
    if (near.length === 0 || this.pointer === null) {
      if (this.tooltip) this.tooltip.hidden = true;
      return;
    }
    const rows = near.slice(0, HOVER_LISTED).map(({ item }) => {
      const row = document.createElement('div');
      const swatch = document.createElement('span');
      swatch.className = 'minimap-swatch';
      swatch.style.background = item.color;
      const name = document.createElement('strong');
      name.textContent = item.name;
      const detail = document.createElement('span');
      detail.className = 'minimap-tooltip-detail';
      detail.textContent = ` ${item.detail}`;
      row.append(swatch, name, detail);
      return row;
    });
    if (near.length > HOVER_LISTED) rows.push(note(`and ${near.length - HOVER_LISTED} more here`));
    const clicks = this.view.full ? 'Right-click' : null;
    const left = this.option('behaviour.click') === true ? 'Click' : null;
    const how = [left, clicks].filter(Boolean).join(' or ');
    if (!this.view.full) {
      rows.push(note(near[0].item.quests && near[0].distance <= SMALL_MARK_PX ? 'Click: its quests'
        : 'Click: go to this spot'));
    } else if (near[0].item.quests) {
      rows.push(note(`Click: its quests${clicks ? ' · Right-click: go there' : ''}`));
    } else if (how && near[0].item.go) {
      rows.push(note(`${how}: go to the first`));
    }
    this.tooltip.replaceChildren(...rows);
    this.tooltip.hidden = false;
    const x = this.pointerClient.x + 14;
    const y = this.pointerClient.y + 14;
    const right = window.innerWidth - this.tooltip.offsetWidth - 8;
    const bottom = window.innerHeight - this.tooltip.offsetHeight - 8;
    this.tooltip.style.left = `${Math.max(8, Math.min(x, right))}px`;
    this.tooltip.style.top = `${y > bottom ? this.pointerClient.y - 14 - this.tooltip.offsetHeight : y}px`;
  }

  onPointerUp(event) {
    const pressed = this.pressed;
    this.pressed = null;
    if (pressed === null || pressed === undefined || pressed.button !== event.button) return;
    // the small minimap: any left click; the full-screen map: map.go (input/keymap.js)
    if (this.view.full ? !keymap.mouse('map.go', event, 'click') : event.button !== 0) return;
    if (this.ownControl(event.target)) return;
    if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_PX) return;   // a drag
    this.pointer = this.local(event);
    // The small minimap: a click right on a quest mark (SMALL_MARK_PX) lists its quests, any other click goes to
    // exactly that spot, always (no drag to tell apart there). The full-screen map: a quest mark lists its quests;
    // with "Click moves the camera there" a click goes there, to a dot as the Go button does.
    if (!this.view.full) {
      const mark = this.near().find((one) => one.item.quests && one.distance <= SMALL_MARK_PX);
      if (mark !== undefined) this.questList.show(mark.item, event.clientX, event.clientY);
      else this.go(this.local(event), null, { exact: true });
      return;
    }
    const first = this.near()[0];
    if (first !== undefined && first.item.quests) {   // a quest mark: its quests, not a teleport
      this.questList.show(first.item, event.clientX, event.clientY);
      return;
    }
    if (this.option('behaviour.click') !== true) return;
    this.go(this.local(event));
  }

  // The browser's menu never shows over the map; the full-screen map's own context menu (with "Teleport here") is
  // minimap/map_editing.js's.
  onContextMenu(event) {
    if (this.ownControl(event.target)) return;
    event.preventDefault();
  }

  // To the point under the pointer when there is one, else onto the floor at the pointer; the full map closes.
  // item: a hover item to go to (the quest list's "Go there"); else what lies under `at`.
  // exact: onto the floor at `at`, whatever lies under it.
  go(at, item = null, { exact = false } = {}) {
    let near;
    if (item !== null) {
      near = { item };
    } else if (exact) {
      near = undefined;
    } else {
      this.pointer = at;
      near = this.near().find((one) => one.item.go);
    }
    const view = this.view;
    const world = this.world;
    let going;
    if (near !== undefined) {
      const target = near.item.go;
      going = target.how === 'tel' ? world.groundTeleport.tel(target) : world.groundTeleport.goNear(target);
    } else {
      const frame = new Frame(this, view, null, view.container.clientWidth, view.container.clientHeight);
      going = world.groundTeleport.go(frame.toWorld(at.x, at.y));
    }
    going.catch((error) => console.error('minimap teleport', error));
    if (view.full) view.setFull(false);
  }

  // --- The "Show" menu (full screen only) -----------------------------------------------------------

  // Two dropdowns in the toolbar's style: "Map" (which map or instance, maps/map_menu.js) and "Show" (the layers).
  // One open at a time; a press outside or Esc closes it (Esc then does not leave the full-screen map).
  buildBar() {
    const bar = document.createElement('div');
    bar.className = 'minimap-bar';
    this.dropdowns = [];
    const dropdown = (label, title, build) => {
      const holder = document.createElement('div');
      holder.className = 'minimap-dropdown';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = title;
      button.setAttribute('aria-haspopup', 'true');
      button.setAttribute('aria-expanded', 'false');
      const menu = document.createElement('div');
      menu.className = 'minimap-menu';
      menu.hidden = true;
      const entry = { button, menu, build };
      // Blurred after the click: a focused button would keep Enter from opening the command box (the search).
      button.addEventListener('click', () => { this.setMenuOpen(entry, menu.hidden); button.blur(); });
      holder.append(button, menu);
      bar.append(holder);
      this.dropdowns.push(entry);
      return entry;
    };
    dropdown('Map ▾', 'Which map or instance', (menu) => this.mapMenu.build(menu));
    this.showDropdown = dropdown('Show ▾', 'What the map shows', () => this.buildMenu());
    this.menu = this.showDropdown.menu;
    this.onOutside = (event) => { if (this.menu && !bar.contains(event.target)) this.closeMenu(); };
    document.addEventListener('pointerdown', this.onOutside, true);
    this.onEscape = (event) => {
      if (keymap.matches('escape', event) && this.dropdowns.some((one) => !one.menu.hidden)) {
        this.closeMenu();
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', this.onEscape, true);
    DomEvent.disableClickPropagation(bar);
    DomEvent.disableScrollPropagation(bar);
    this.buildMenu();
    return bar;
  }

  setMenuOpen(entry, open) {
    for (const other of this.dropdowns) {
      const opening = other === entry && open;
      if (opening) other.build(other.menu);
      other.menu.hidden = !opening;
      other.button.setAttribute('aria-expanded', String(opening));
    }
  }

  closeMenu() {
    if (this.dropdowns) this.setMenuOpen(null, false);
  }

  buildMenu() {
    const parts = [];
    for (const group of GROUPS) {
      // In registration order, each refining option ("under") right after the layer it refines.
      const all = this.layers.filter((layer) => layer.group === group && layer.menu !== false);
      const members = [];
      for (const layer of all.filter((one) => !one.under || !all.some((other) => other.id === one.under))) {
        members.push(layer, ...all.filter((one) => one.under === layer.id));
      }
      if (members.length === 0) continue;
      const heading = document.createElement('div');
      heading.className = 'minimap-menu-heading';
      heading.textContent = group;
      parts.push(heading);
      for (const layer of members) {
        if (layer.kind === 'choice') {
          const row = document.createElement('div');
          row.className = 'minimap-menu-choice';
          row.append(document.createTextNode(layer.label));
          for (const [value, label] of layer.options) {
            const choice = document.createElement('label');
            const radio = document.createElement('input');
            radio.type = 'radio';
            radio.name = layer.id;
            radio.checked = this.option(layer.id) === value;
            radio.addEventListener('change', () => this.setOption(layer.id, value));
            choice.append(radio, document.createTextNode(label));
            row.append(choice);
          }
          parts.push(row);
          continue;
        }
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = this.option(layer.id) === true;
        box.addEventListener('change', () => this.setOption(layer.id, box.checked));
        if (layer.under) label.classList.add('minimap-menu-under');
        label.append(box);
        if (layer.swatch) {
          const swatch = document.createElement('span');
          swatch.className = 'minimap-swatch';
          swatch.style.background = layer.swatch;
          label.append(swatch);
        }
        label.append(document.createTextNode(layer.label));
        parts.push(label);
      }
    }
    this.menu.replaceChildren(...parts);
  }
}

// What a layer draws with: the canvas, the transform from world to the container's pixels (turned on the small
// map when it turns with the camera), the visible world area, shared data, the hover list and labels.
//   frame.context, frame.width, frame.height, frame.small, frame.full, frame.camera {x, y, facing}
//   frame.toScreen(x, y) -> [sx, sy]     frame.toWorld(sx, sy) -> {x, y}
//   frame.bounds {xMin, xMax, yMin, yMax}   frame.inView(x, y)   frame.pixelsPerYard
//   frame.tilesInView() -> [{row, col}]
//   frame.data(name), frame.option(id), frame.world
//   frame.hoverable(sx, sy, value, describe)   describe(value) -> {color, name, detail, go?: {x, y, z,
//                                        how: 'near' | 'tel', facing?}}, asked only when the pointer is there
//   frame.label(text, sx, sy, {font, color, priority})   drawn after every layer, where it overlaps no other
class Frame {
  constructor(owner, view, context, width, height) {
    Object.assign(this, { owner, view, context, width, height });
    this.world = owner.world;
    this.small = !view.full;
    this.full = view.full;
    this.camera = view.camera;
    this.hover = new HoverList();
    this.labels = [];
    this.options = new Map();
    const map = view.map;
    const a = map.latLngToContainerPoint([0, 0]);
    const b = map.latLngToContainerPoint([-1, 1]);
    const per = 1 / view.scale;
    // Inner (Leaflet) pixel from world: ix = ax + (xMax - y) * kx, iy = ay + (xMax - x) * ky.
    this.ax = a.x;
    this.ay = a.y;
    this.kx = (b.x - a.x) * per;
    this.ky = (b.y - a.y) * per;
    this.xMax = view.xMax;
    this.pixelsPerYard = Math.abs(this.kx);
    const size = map.getSize();
    this.half = { x: size.x / 2, y: size.y / 2 };
    this.cos = Math.cos(view.rotation);
    this.sin = Math.sin(view.rotation);
    const corners = [[-MARGIN_PX, -MARGIN_PX], [width + MARGIN_PX, -MARGIN_PX], [-MARGIN_PX, height + MARGIN_PX],
      [width + MARGIN_PX, height + MARGIN_PX]].map(([x, y]) => this.toWorld(x, y));
    this.bounds = {
      xMin: Math.min(...corners.map((c) => c.x)), xMax: Math.max(...corners.map((c) => c.x)),
      yMin: Math.min(...corners.map((c) => c.y)), yMax: Math.max(...corners.map((c) => c.y)),
    };
  }

  toScreen(x, y) {
    const dx = this.ax + (this.xMax - y) * this.kx - this.half.x;
    const dy = this.ay + (this.xMax - x) * this.ky - this.half.y;
    return [this.width / 2 + dx * this.cos - dy * this.sin, this.height / 2 + dx * this.sin + dy * this.cos];
  }

  toWorld(sx, sy) {
    const ox = sx - this.width / 2;
    const oy = sy - this.height / 2;
    const dx = ox * this.cos + oy * this.sin;
    const dy = -ox * this.sin + oy * this.cos;
    const ix = dx + this.half.x;
    const iy = dy + this.half.y;
    return { x: this.xMax - (iy - this.ay) / this.ky, y: this.xMax - (ix - this.ax) / this.kx };
  }

  inView(x, y) {
    const b = this.bounds;
    return x >= b.xMin && x <= b.xMax && y >= b.yMin && y <= b.yMax;
  }

  tilesInView() {
    const b = this.bounds;
    const first = tileOf(b.xMax, b.yMax);
    const last = tileOf(b.xMin, b.yMin);
    const tiles = [];
    for (let row = Math.max(0, first.row); row <= Math.min(63, last.row); row += 1) {
      for (let col = Math.max(0, first.col); col <= Math.min(63, last.col); col += 1) tiles.push({ row, col });
    }
    return tiles;
  }

  data(name) {
    return this.owner.data(name);
  }

  option(id) {
    if (!this.options.has(id)) this.options.set(id, this.owner.option(id));
    return this.options.get(id);
  }

  // describe(value) -> {color, name, detail, go}: asked only for what the pointer is over.
  hoverable(sx, sy, value, describe) {
    this.hover.add(sx, sy, value, describe);
  }

  label(text, sx, sy, { font = '12px system-ui, sans-serif', color = '#fff', priority = 0, align = 'left' } = {}) {
    this.labels.push({ text, sx, sy, font, color, priority, align, order: this.labels.length });
  }

  drawLabels() {
    const context = this.context;
    const taken = new Map();   // grid cell -> boxes overlapping it
    this.labels.sort((a, b) => b.priority - a.priority || a.order - b.order);
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    for (const label of this.labels) {
      context.font = label.font;
      const width = context.measureText(label.text).width;
      const height = parseFloat(label.font) || 12;
      const left = label.align === 'center' ? label.sx - width / 2 : label.sx + 6;
      const box = { l: left - 2, r: left + width + 2, t: label.sy - height / 2 - 1, b: label.sy + height / 2 + 1 };
      if (box.r < 0 || box.l > this.width || box.b < 0 || box.t > this.height) continue;
      const cells = [];
      for (let cx = Math.floor(box.l / LABEL_CELL); cx <= Math.floor(box.r / LABEL_CELL); cx += 1) {
        for (let cy = Math.floor(box.t / LABEL_CELL); cy <= Math.floor(box.b / LABEL_CELL); cy += 1) {
          cells.push(cx * 4096 + cy);
        }
      }
      const overlaps = cells.some((cell) => (taken.get(cell) || []).some((o) => box.l < o.r && box.r > o.l
        && box.t < o.b && box.b > o.t));
      if (overlaps) continue;
      for (const cell of cells) {
        if (!taken.has(cell)) taken.set(cell, []);
        taken.get(cell).push(box);
      }
      context.lineWidth = 3;
      context.strokeStyle = 'rgba(0, 0, 0, .85)';
      context.strokeText(label.text, left, label.sy);
      context.fillStyle = label.color;
      context.fillText(label.text, left, label.sy);
    }
  }
}

// The points a draw made hoverable, in flat arrays (tens of thousands on the full map).
class HoverList {
  constructor() {
    this.xs = [];
    this.ys = [];
    this.values = [];
    this.describers = [];
  }

  add(sx, sy, value, describe) {
    this.xs.push(sx);
    this.ys.push(sy);
    this.values.push(value);
    this.describers.push(describe);
  }

  near(x, y, radius, found) {
    for (let i = 0; i < this.xs.length; i += 1) {
      const dx = this.xs[i] - x;
      const dy = this.ys[i] - y;
      if (dx > radius || dx < -radius || dy > radius || dy < -radius) continue;
      const distance = Math.hypot(dx, dy);
      if (distance <= radius) found.push({ distance, value: this.values[i], item: this.describers[i](this.values[i]) });
    }
  }
}

// The camera's arrow, always on top (it was a Leaflet marker before the layers).
function drawCamera(frame) {
  const { x, y, facing } = frame.camera;
  const [sx, sy] = frame.toScreen(x, y);
  // Screen angle of north is -rotation; the facing turns counter-clockwise from it.
  const angle = -facing + frame.view.rotation;
  const context = frame.context;
  context.save();
  context.translate(sx, sy);
  context.rotate(angle);
  context.beginPath();
  context.moveTo(0, -9);
  context.lineTo(7.5, 9);
  context.lineTo(0, 4.3);
  context.lineTo(-7.5, 9);
  context.closePath();
  context.fillStyle = ARROW_COLOR;
  context.shadowColor = '#000';
  context.shadowBlur = 2;
  context.fill();
  context.restore();
}

const SOURCES = {
  overview: (mapId) => getJson(`/api/spawns/${mapId}/overview`).then(indexOverview),
  locations: (mapId) => getJson(`/api/locations?map=${mapId}`).then((body) => body.locations),
  areas: (mapId) => getJson(`/api/areas?map=${mapId}`).then((body) => body.areas),
};

// The overview's rows as points, bucketed by map tile (so a view walks only its own tiles), and by id.
export function indexOverview(body) {
  const index = { creatures: new Map(), gameobjects: new Map(), byId: { creature: new Map(), gameobject: new Map() } };
  const add = (kind, rows, names) => {
    for (const [id, entry, x, y, z, ignored, quests, code] of rows) {
      const [name, subname] = names[entry] || ['', ''];
      const point = { kind, id, entry, x, y, z, ignored: ignored === 1, quests, code, name, subname };
      const { row, col } = tileOf(x, y);
      const key = row * 64 + col;
      const buckets = index[kind === 'creature' ? 'creatures' : 'gameobjects'];
      let bucket = buckets.get(key);
      if (bucket === undefined) buckets.set(key, (bucket = []));
      bucket.push(point);
      index.byId[kind].set(id, point);
    }
  };
  add('creature', body.creatures, body.creature_names);
  add('gameobject', body.gameobjects, body.gameobject_names);
  return index;
}

export function pointsInView(frame, buckets) {
  const found = [];
  for (const { row, col } of frame.tilesInView()) {
    const bucket = buckets.get(row * 64 + col);
    if (bucket === undefined) continue;
    for (const stored of bucket) {
      const point = frame.owner.placed(stored);
      if (frame.inView(point.x, point.y) && !frame.owner.hides(point)) found.push(point);
    }
  }
  return found;
}

export { TILE_SIZE };

function canvas(className) {
  const element = document.createElement('canvas');
  element.className = className;
  return element;
}

function note(text) {
  const element = document.createElement('div');
  element.className = 'minimap-tooltip-detail';
  element.textContent = text;
  return element;
}

function loadChoices() {
  try {
    const text = window.localStorage.getItem(CHOICES_KEY);
    const parsed = text === null ? {} : JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveChoices(choices) {
  try {
    window.localStorage.setItem(CHOICES_KEY, JSON.stringify(choices));
  } catch {
    // private window or blocked storage: the choice holds for this page only
  }
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}
