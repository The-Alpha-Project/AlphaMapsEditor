// The minimap's side of the search (step 4): the results listed at the left (on the map and in the 3D view
// alike), the layers that draw the matches, and Esc. Queries are typed in the one command box (a line without
// a dot, or .find: search/search_commands.js); Enter opens it on the full-screen map too. The search itself is the page's one SearchState (search/search_state.js).
//
//   new MapSearch({ layers, search, box })   box: the CommandBox
//
// While a search is active the map shows only its matches ("Show others dimmed" brings the others back, faded);
// the list: per type with counts, current map first (others name their map), at most the server's limit per
// type ("n more"); hovering a row rings that spot, a click goes there as the Go button does (switching maps
// when needed). With the command box closed, Esc on the full-screen map clears the search (the next Esc leaves
// the map); so does the list's ×.

import { colouring, describe } from './layers/spawn_layers.js';
import { keymap } from '../input/keymap.js';

const GROUPS = [['npc', 'NPCs'], ['go', 'Game objects'], ['tel', 'Teleport locations']];
const MATCH_RING = '#ffffff';

export class MapSearch {
  constructor({ layers, search, box }) {
    Object.assign(this, { layers, search, box });
    layers.search = search;
    this.buildResults();
    search.onChange((_, what) => {
      if (what !== 'hover') this.renderResults();
      layers.redraw();
    });
    search.onGo(() => {
      const view = layers.view;
      if (view !== null && view.full) view.setFull(false);
    });
    window.addEventListener('keydown', (event) => this.onWindowKey(event), { capture: true });
    registerSearchLayers(layers, search);
  }

  get world() {
    return this.layers.world;
  }

  onWindowKey(event) {
    if (!keymap.matches('escape', event)) return;
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const view = this.layers.view;
    if (view !== null && view.full && this.search.active !== null) {
      event.preventDefault();
      event.stopImmediatePropagation();   // first Esc clears the search, the next leaves the map
      this.search.clear();
    }
  }

  // --- the results ----------------------------------------------------------------------------

  buildResults() {
    this.results = element('section', 'search-results');
    this.results.setAttribute('aria-label', 'Search results');
    this.results.hidden = true;
    document.body.append(this.results);
  }

  renderResults() {
    const active = this.search.active;
    this.results.hidden = active === null;
    if (active === null) return;
    const header = element('header', '');
    const title = element('strong', '');
    title.textContent = `${active.total} found`;
    const query = element('code', 'search-results-query');
    query.textContent = active.query;
    const close = element('button', '');
    close.type = 'button';
    close.textContent = '×';
    close.title = 'Clear the search (Esc)';
    close.setAttribute('aria-label', 'Clear the search');
    close.addEventListener('click', () => this.search.clear());
    header.append(title, query, close);
    const toggle = element('label', 'search-results-others');
    const box = element('input', '');
    box.type = 'checkbox';
    box.checked = this.search.showOthers;
    box.addEventListener('change', () => this.search.setShowOthers(box.checked));
    toggle.append(box, document.createTextNode('Show others dimmed'));
    const parts = [header, toggle];
    const here = this.world.map.id;
    for (const [type, label] of GROUPS) {
      const count = active.counts[type] || 0;
      if (count === 0) continue;
      const heading = element('div', 'minimap-menu-heading');
      heading.textContent = `${label} (${count})`;
      parts.push(heading);
      const hits = active.hits.filter((hit) => hit.type === type);
      for (const hit of hits) {
        const row = element('button', 'search-results-row');
        row.type = 'button';
        const name = element('span', '');
        name.textContent = hit.name || '(no template)';
        if (hit.subname) name.textContent += ` <${hit.subname}>`;
        const ids = element('span', 'search-results-ids');
        ids.textContent = type === 'tel' ? `${hit.id}` : `${hit.id}${hit.ignored ? ' · ignored' : ''}`;
        const map = element('span', 'search-results-map');
        map.textContent = hit.map === here ? '' : this.search.mapName(hit.map);
        row.append(name, ids, map);
        row.addEventListener('pointerenter', () => this.search.setHovered(hit));
        row.addEventListener('pointerleave', () => this.search.setHovered(null));
        row.addEventListener('click', () => this.search.go(hit));
        parts.push(row);
      }
      if (count > hits.length) {
        const more = element('div', 'search-results-more');
        more.textContent = `${count - hits.length} more`;
        parts.push(more);
      }
    }
    this.results.replaceChildren(...parts);
  }
}

// The matches on the map (over every other spawn dot) and a ring at the hovered list row.
function registerSearchLayers(layers, search) {
  layers.register({ id: 'search.matches', group: null, label: 'Search', initial: true, order: 50,
    version: () => search.version, draw: (frame) => drawMatches(frame, search) });
  layers.register({ id: 'search.hovered', group: null, label: 'Search row', initial: true, live: true,
    draw: (frame) => drawHovered(frame, search) });
}

function drawMatches(frame, search) {
  if (search.active === null) return;
  const overview = frame.data('overview');
  const locations = frame.data('locations');
  const context = frame.context;
  const radius = frame.small ? 3 : 4;
  const colours = { creatures: colouring(frame, 'creatures'), gameobjects: colouring(frame, 'gameobjects') };
  for (const key of search.active.onMap) {
    const [type, idText] = key.split(':');
    const id = Number(idText);
    let point = null;
    let item = null;
    if (type === 'tel') {
      const place = locations === null ? undefined : locations.find((one) => one.entry === id);
      if (place === undefined) continue;
      point = place;
      item = { color: '#ffffff', name: place.name, detail: `Teleport location · entry ${place.entry}`,
        go: { x: place.x, y: place.y, z: place.z, facing: place.orientation, how: 'tel' } };
    } else {
      point = overview === null ? undefined : overview.byId[type === 'npc' ? 'creature' : 'gameobject'].get(id);
      if (point === undefined) continue;
      item = describe(point, colours[type === 'npc' ? 'creatures' : 'gameobjects'](point));
    }
    if (!frame.inView(point.x, point.y)) continue;
    const [sx, sy] = frame.toScreen(point.x, point.y);
    context.beginPath();
    context.arc(sx, sy, radius, 0, Math.PI * 2);
    context.fillStyle = item.color;
    context.fill();
    context.lineWidth = 2;
    context.strokeStyle = 'rgba(0, 0, 0, .85)';
    context.stroke();
    context.beginPath();
    context.arc(sx, sy, radius + 2.5, 0, Math.PI * 2);
    context.lineWidth = 1.5;
    context.strokeStyle = MATCH_RING;
    context.stroke();
    const value = item;
    frame.hoverable(sx, sy, point, () => value);
  }
}

function drawHovered(frame, search) {
  const hit = search.hovered;
  if (hit === null || !frame.world.map.ids.includes(hit.map) || !frame.inView(hit.x, hit.y)) return;
  const [sx, sy] = frame.toScreen(hit.x, hit.y);
  const context = frame.context;
  for (const [radius, width, colour] of [[14, 5, 'rgba(0, 0, 0, .6)'], [14, 2.5, '#ffd23f']]) {
    context.beginPath();
    context.arc(sx, sy, radius, 0, Math.PI * 2);
    context.lineWidth = width;
    context.strokeStyle = colour;
    context.stroke();
  }
}

function element(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}
