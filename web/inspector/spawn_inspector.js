// The spawn inspector (step 4): game objects and NPCs alike. Selecting a spawn (a left-click, edits/selection.js and
// edits/gestures.js) opens a panel for it (panels/panel_manager.js) with what alpha-core holds for it, and
// outlines it (inspector/selection_outline.js). What differs per kind is in KINDS: the detail's route
// (GET /api/gameobjects/<spawn id>, GET /api/creatures/<spawn id>), the title and sections (inspector/go_sections.js,
// inspector/npc_sections.js), and where it stands. Panels are keyed 'g<spawn id>' and 'c<spawn id>' (the two
// tables' ids overlap). Both are editable (below).
//
//   const inspector = new SpawnInspector({ view, panels, settings, changes, templates, entryCounts })
//       changes    the change set (edits/change_set.js): every edit made in a panel goes there, nothing else
//       templates  Map entry -> template hit, shared with edits/draft_view.js
//       entryCounts  Map 'owner|key' -> the spawns it affects (a template, quest list or equipment set), for the
//                    confirmation before such a change is saved (edits/edit_sync.js)
//   inspector.inspect(clientX, clientY)   opens (or focuses) the panel of the spawn there; nothing there: nothing
//   inspector.pickAt(clientX, clientY) -> {key, box} | null, inspector.openOrFocus(key, box)   (edits/selection.js:
//                                         a left-click selects)
//   inspector.onFocused(listener), inspector.nameOf(key), inspector.loaded(key) -> Promise<item | null>
//   inspector.placeOf(key) -> {x, y, z, orientation} | null   as the draft has it
//   inspector.turn(key, radians)          one undo step (a game object's stored rotation turns with it)
//   inspector.goTo(key)                   the camera a few yards from the spawn, looking at it, on its map (Focus,
//                                         camera/camera_focus.js, for a spawn on another map)
//   inspector.clear()                     every spawn panel closed
//   inspector.reload(ids, entries)        the open panels of these game object spawns, or entries, fetched again
//   inspector.selected                    the focused panel's spawn, {kind, id, key}, or null (also while a path
//                                         point is selected: its NPC's panel is focused, on the Path tab)
//   inspector.showTab(key, tab)           the spawn's panel opened or focused on a tab ('overview', 'quests', 'path',
//                                         'group'); inspector.onTab(listener(key, tab)); inspector.showKind(kind)
//   inspector.setPathTab(pathTab)         the NPC panels' Path tab (paths/path_tab.js)
//   inspector.applySettings()
//
// One panel per spawn: several can be open at once (the panel manager stacks them), and a right-click on a
// spawn whose panel is open focuses that panel. Each open panel has its spawn's outline, at full strength for
// the focused panel and the one under the pointer, dimmed for the others. Panels stay open across a map switch;
// an outline shows whenever its spawn is on the current map and shown (found again a few times a second).
// Editing requires play to be off: while playing, a right-click still opens the panel, read only (the change set's
// lock, edits/change_set.js; panels/panel_sections.js draws the line "Press P to stop playing and edit"); the play
// key stops play, everything goes back to the data, and the fields unlock. No NPC is paused on its own.
// Go: from the camera's side when the spawn is on this map and near, else in front of it by its orientation;
// on another map the map switches as .tel does; the page address follows.
// Adding, copying, deleting game objects (step 4.5a) and NPCs (edit UI step 3): a panel can show a spawn not
// saved yet (a negative key: its detail from GET /api/gameobject-templates/<entry>/new-spawn or
// /api/creature-templates/<entry>/new-spawn, the draft holds its columns); Duplicate (the action bar, the context
// menu or Ctrl+D on the selection) starts the placement with the spawn's draft columns; Delete (the same, or the
// Delete key) asks first, naming what refers to the spawn (GET /api/gameobjects/<id>/references,
// /api/creatures/<id>/references), and offers "Ignore instead" (alpha-core's soft delete); a reference that
// refuses the delete (a MyISAM table, an NPC's formation) leaves only that. An NPC's delete takes its addon row and
// its own path along (one undo step). After a save a new spawn's panel moves to its real id (rekey). The tools
// come with setTools.
// Editing (step 4.3): a panel's editable rows (inspector/go_sections.js) go through editorFor, which turns them
// into change set steps; the panel shows the draft's values. An orientation edit also turns the stored rotation
// (spawn_rotation0..3) by the same angle around the up axis when it is set; when its z and w are 0, alpha-core
// sends the rotation made from the orientation, so the orientation alone is changed.

import { writeAddress } from '../camera/address.js';
import { searchReferences, searchTemplates } from '../edits/edit_api.js';
import { dataIssues } from '../issues/data_issues.js';
import { keymap } from '../input/keymap.js';
import { escapeInside } from '../panels/panel_sections.js';
import { Box3, Vector3 } from 'three';
import { SpawnPicker } from './go_picker.js';
import { goSections, goTitle, tileSections } from './go_sections.js';
import { groupTab as groupSections } from './group_sections.js';
import { npcSections, npcTileSections, npcTitle } from './npc_sections.js';
import { SelectionOutline } from './selection_outline.js';

const OUTLINE_CHECK_MS = 300;   // how often the open outlines are placed again (found, moved by an edit)
const GO_MIN_YARDS = 4;         // the Go distance: the object's size x GO_SIZE_FACTOR, within these
const GO_MAX_YARDS = 150;
const GO_SIZE_FACTOR = 2.2;
const GO_NEAR_YARDS = 300;      // within this the camera keeps its side of the object
const GO_LIFT = 0.35;           // the camera this much of the distance above the object's centre
const OWNER = 'gameobject';
const COPIED = ['spawn_entry', 'spawn_orientation', 'spawn_rotation0', 'spawn_rotation1', 'spawn_rotation2',
  'spawn_rotation3', 'spawn_spawntimemin', 'spawn_spawntimemax', 'spawn_animprogress', 'spawn_state', 'spawn_flags',
  'spawn_visibility_mod', 'ignored'];
const TURN = 2 * Math.PI;
const BAR = new Set(['Focus', 'Duplicate', 'Pick up', 'Delete…']);   // the context menu's items in the action bar
const ZONE_STEP = 33;   // yards (about a terrain chunk): the zone is asked again after a move this far

// What differs per kind of spawn. tile(view, id): the loaded tile's spawn; place(item, inspector): where it
// stands now ({x, y, z, orientation}, the draft's for an edited game object).
const KINDS = {
  g: {
    name: 'game object',
    tile: (view, id) => view.spawnStore.gameobjects.get(id),
    title: (source, id) => goTitle(source, id),
    detailTitle: (detail, id) => goTitle(detail.template, id),
    detailUrl: (item, inspector) => inspector.goDetailUrl(item.id),
    tileSections: (spawn) => tileSections(spawn),
    issues: (detail) => issuesOf(`g${detail.id}`, detail.display !== null ? detail.display.model : null),
    place: (item, inspector) => {
      const [x, y, z] = ['X', 'Y', 'Z'].map((axis, i) => inspector.draftValue(item, `spawn_position${axis}`,
        item.detail.position[i]));
      return { x, y, z, orientation: inspector.draftValue(item, 'spawn_orientation', item.detail.orientation) };
    },
  },
  c: {
    name: 'NPC',
    tile: (view, id) => view.spawnStore.creatures.get(id),
    title: (source, id) => npcTitle(source === undefined ? null : source.name, id),
    detailTitle: (detail, id) => npcTitle(detail.values.template === null ? null : detail.values.template.name, id),
    detailUrl: (item, inspector) => inspector.npcDetailUrl(item.id),
    tileSections: (spawn) => npcTileSections(spawn),
    issues: (detail) => issuesOf(`c${detail.id}`, detail.display.model),
    place: (item, inspector) => {
      const [x, y, z] = ['x', 'y', 'z'].map((axis, i) => inspector.draftValue(item, `position_${axis}`,
        item.detail.position[i]));
      return { x, y, z, orientation: inspector.draftValue(item, 'orientation', item.detail.orientation) };
    },
  },
};

export class SpawnInspector {
  constructor({ view, panels, settings, changes = null, templates = new Map(), entryCounts = new Map() }) {
    Object.assign(this, { view, panels, settings, changes, templates, entryCounts });
    this.labels = new Map();   // 'kind|id' -> name, from the reference searches
    this.placement = null;
    this.dialogs = null;
    this.paths = null;
    this.actionsFor = null;
    this.quests = null;   // the quest documents (quests/quest_store.js), from setTools
    this.reference = null;   // the Wowhead reference (wowhead/wowhead_reference.js), from setReference
    this.ready = null;         // {key, field}: the field the spawn's panel opens with, ready to type (prepare)
    // Ctrl+D and Delete on the focused panel's game object: the keymap's bindings (input/keymap.js)
    keymap.on('spawn.copy', () => this.onKey('copy'));
    keymap.on('spawn.delete', () => this.onKey('delete'));
    this.locked = null;        // the change set's lock last shown (playing)
    if (changes !== null) {
      changes.onChange(() => {
        if (changes.locked !== this.locked) this.lockChanged();
        this.showAll();
      });
    }
    this.picker = new SpawnPicker();
    this.focusListeners = [];
    this.tabListeners = [];
    this.pathTab = null;       // the Path tab's builder (paths/path_tab.js), from setPathTab
    this.open = new Map();     // 'g<id>' | 'c<id>' -> {kind, id, key, map, detail, outline, hovered}
    view.onMapChange(() => { for (const item of this.open.values()) item.outline.hide(); });
    setInterval(() => this.findOutlines(), OUTLINE_CHECK_MS);
  }

  get selected() {
    if (this.pathTab !== null && this.pathTab.editor.selected !== null) return null;   // a path point is
    const key = this.panels.focused === null ? null : keyOf(this.panels.focused);
    const item = key === null ? undefined : this.open.get(key);
    return item === undefined ? null : { kind: item.kind, id: item.id, key };
  }

  applySettings() {
    for (const item of this.open.values()) item.outline.applySettings();
  }

  // A click: opens (or focuses) the panel of the spawn there; nothing there changes nothing.
  inspect(clientX, clientY) {
    const found = this.pickAt(clientX, clientY);
    if (found !== null) this.openOrFocus(found.key, found.box);
    return found;
  }

  // The spawn under a point of the 3D view ({key, box}), or null; nothing opens.
  pickAt(clientX, clientY) {
    const rect = this.view.canvas.getBoundingClientRect();
    const ndc = { x: ((clientX - rect.left) / rect.width) * 2 - 1, y: -((clientY - rect.top) / rect.height) * 2 + 1 };
    return this.picker.pick(this.view, ndc);
  }

  // The spawn's panel focused when it is open (its outline shown), else opened.
  openOrFocus(key, box = null) {
    const item = this.open.get(key);
    if (item === undefined) return this.openPanel(key, box);
    this.panels.focus(panelId(key));
    if (!item.outline.shown && box !== null) item.outline.show(box);
    return this.panels.get(panelId(key));
  }

  // listener(key) whenever a spawn's panel gains focus (edits/selection.js: a node's selection then ends).
  onFocused(listener) {
    this.focusListeners.push(listener);
  }

  // The spawn's name as its panel says it ("Marshal Dughan"), or its kind and id.
  nameOf(key) {
    const item = this.open.get(key);
    const kind = KINDS[key[0]];
    if (item === undefined || item.detail === null) return `${kind.name} ${key.slice(1)}`;
    const name = key[0] === 'c' ? item.detail.values.template?.name : item.detail.template?.name;
    return name || `${kind.name} ${key.slice(1)}`;
  }

  // Resolves once the spawn's panel has its detail (at once when it has), with the item; null when it closed.
  loaded(key) {
    return new Promise((resolve) => {
      const check = () => {
        const item = this.open.get(key);
        if (item === undefined) { resolve(null); return; }
        if (item.detail !== null) { resolve(item); return; }
        setTimeout(check, 50);
      };
      check();
    });
  }

  // Where the spawn stands as the draft has it ({x, y, z, orientation}), or null before its detail is loaded.
  placeOf(key) {
    const item = this.open.get(key);
    return item === undefined || item.detail === null ? null : KINDS[item.kind].place(item, this);
  }

  // The spawn turned to `radians` (one undo step; inside changes.preview only a preview): a game object's stored
  // rotation turns with it (goEditor.turn), an NPC's orientation is set. False before its detail is loaded.
  turn(key, radians) {
    const item = this.open.get(key);
    if (item === undefined || item.detail === null) return false;
    const next = ((radians % TURN) + TURN) % TURN;
    const edit = this.editorFor(item);
    if (item.kind === 'g') edit.turn(next);
    else edit.set('creature', item.id, { orientation: Number(next.toFixed(4)) }, 'turn');
    return true;
  }

  // key: 'g<spawn id>' or 'c<spawn id>' (a bare number: a game object, as the edit and placement code name them).
  openPanel(key, box = null) {
    if (typeof key === 'number') key = `g${key}`;
    const kind = key[0];
    const id = Number(key.slice(1));
    const spawn = KINDS[kind].tile(this.view, id);
    const outline = new SelectionOutline(this.view.scene, this.settings);
    const item = { kind, id, key, map: this.view.map.id, detail: null, outline, hovered: false };
    this.open.set(key, item);
    if (box !== null) outline.show(box);
    const panel = this.panels.open(panelId(key), {
      title: KINDS[kind].title(spawn, id),
      onClose: () => this.closed(key),
      onFocus: (focused) => {
        this.emphasise();
        if (focused) for (const listener of this.focusListeners) listener(key);
      },
      onHover: (hovered) => { item.hovered = hovered; this.emphasise(); },
      onTab: (tab) => { for (const listener of this.tabListeners) listener(key, tab); },
    });
    this.emphasise();
    panel.showMessage('Loading…');
    this.load(item, panel, spawn);
    return panel;
  }

  // paths: the path draft (paths/path_draft.js), for an NPC's path as edited; actionsFor(target) -> the context
  // menu's items for a spawn (edits/context_actions.js), the panel's action bar.
  setTools({ placement, dialogs, paths = null, actionsFor = null, quests = null }) {
    Object.assign(this, { placement, dialogs, paths, actionsFor, quests });
    if (quests !== null) quests.onChange(() => this.showAll());
  }

  // The NPC panel's Wowhead reference (wowhead/wowhead_reference.js), set once it exists.
  setReference(reference) {
    this.reference = reference;
    reference.onChange(() => this.showAll());
    this.showAll();
  }

  // A new game object spawn (negative id) has no row yet: its template's detail, the draft holds its columns.
  goDetailUrl(id) {
    if (id >= 0) return `/api/gameobjects/${id}`;
    const entry = this.draftValue({ id, kind: 'g' }, 'spawn_entry', 0);
    const map = this.draftValue({ id, kind: 'g' }, 'spawn_map', this.view.map.id);
    return `/api/gameobject-templates/${entry}/new-spawn?map=${map}&id=${id}`;
  }

  // A new NPC spawn (negative id) likewise: its NPC type's detail, the draft holds its columns.
  npcDetailUrl(id) {
    if (id >= 0) return `/api/creatures/${id}`;
    const entry = this.draftValue({ id, kind: 'c' }, 'spawn_entry1', 0);
    const map = this.draftValue({ id, kind: 'c' }, 'map', this.view.map.id);
    return `/api/creature-templates/${entry}/new-spawn?map=${map}&id=${id}`;
  }

  load(item, panel, spawn) {
    const id = item.id;
    const key = item.key;
    const kind = KINDS[item.kind];
    return fetch(kind.detailUrl(item, this))
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        return body;
      })
      .then((detail) => {
        if (this.open.get(key) !== item) return;   // closed meanwhile
        item.detail = detail;
        item.map = detail.map;
        panel.setTitle(kind.detailTitle(detail, id));
        this.show(item);
      })
      .catch((error) => {
        if (this.open.get(key) !== item) return;
        panel.showMessage(`Could not read ${kind.name} ${id}: ${error.message || error}`, 'error',
          spawn === undefined ? [] : kind.tileSections(spawn));
      });
  }

  show(item) {
    const panel = this.panels.get(panelId(item.key));
    if (panel === undefined || item.detail === null) return;
    if (panel.body.querySelector('.inline-editor') !== null) return;   // not under an editor in use
    const scroll = panel.scroller.scrollTop;
    const tab = panel.tab;
    const issues = KINDS[item.kind].issues(item.detail);
    const locked = this.changes === null ? null : this.changes.locked;
    const edit = this.changes === null ? null : this.editorFor(item);
    // the action bar: the context menu's own items (edits/context_actions.js), the main ones
    const menu = this.actionsFor === null ? null : this.actionsFor({ kind: item.kind, id: item.id, key: item.key })
      .filter((action) => action !== 'separator');
    const actions = menu === null ? null : menu.filter((action) => BAR.has(action.label));
    // the Path row's own: Remove path (the context menu's item, one way in)
    const pathActions = menu === null ? [] : menu.filter((action) => action.label === 'Remove path');
    const zone = this.zoneOf(item);
    // a field ready to type in, once (a new spawn's respawn time: prepare); kept until its editor has opened (a
    // redraw before the next frame would drop it)
    const ready = this.ready !== null && this.ready.key === item.key && locked === null ? this.ready.field : null;
    if (ready !== null) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (this.ready !== null && this.ready.key === item.key && panel.body.querySelector('.inline-editor') !== null) {
          this.ready = null;
        }
      }));
    }
    if (ready !== null) panel.selectTab('overview', { remember: false });   // the field is there
    // the tabs' amber dots: the rows the draft changes
    const changed = new Set((this.changes === null ? [] : this.changes.pending())
      .map((field) => `${field.owner}|${field.key}`));
    const pending = (owner, key) => changed.has(`${owner}|${key}`);
    if (item.kind === 'c') {
      const extra = this.reference ? this.reference.sections(item) : [];
      const movement = this.draftValue(item, 'movement_type', item.detail.values.spawn.movement_type);
      const pathTab = this.pathTab === null ? null : this.pathTab.tab(item.id, { stored: item.detail.movement.path,
        movement, pathActions, extra });
      const groupTab = groupSections(item.detail, { pick: (spawn) => this.showTab(`c${spawn}`, 'group') });
      panel.show(npcSections(item.detail, { issues, edit, actions, zone, ready, quests: this.questTools(item),
        pathTab, groupTab, pending }), { locked });
    } else {
      panel.show(goSections(item.detail, { issues, edit, actions, zone, ready, quests: this.questTools(item),
        pending }), { locked });
    }
    if (panel.tab === tab) panel.scroller.scrollTop = scroll;
  }

  // The open panels of one kind ('c' or 'g') drawn again (the Path tab follows the path draft and its selection).
  showKind(kind) {
    for (const item of this.open.values()) if (item.kind === kind) this.show(item);
  }

  // The spawn's panel opened (or focused) on a tab: 'path' for a selected path point, 'group' from a group's list.
  // Choosing a tab so does not count as the user's choice of tab for the next panel.
  showTab(key, tab) {
    const panel = this.openOrFocus(key);
    if (panel !== undefined && panel !== null) panel.selectTab(tab, { remember: false });
    return panel;
  }

  // listener(key, tab) after a spawn's panel changed its tab (edits/selection.js: a path point's selection ends when
  // its NPC's panel leaves the Path tab).
  onTab(listener) {
    this.tabListeners.push(listener);
  }

  // The Path tab's builder (paths/path_tab.js) and whether a path point is selected (inspector.selected is then
  // null: Delete, Ctrl+D and the other keys on the selection are the point's).
  setPathTab(pathTab) {
    this.pathTab = pathTab;
    this.showKind('c');
  }

  // The quest cards' tools for a panel (quests/quest_sections.js): the quest documents, the quests unfolded in it
  // (kept while it is open), and the dialog that asks Starts here / Ends here / Both.
  questTools(item) {
    if (this.quests === null) return null;
    if (item.openQuests === undefined) item.openQuests = new Set();
    return { store: this.quests, open: item.openQuests, ask: (question) => this.dialogs.ask(question),
      toggle: (quest) => {
        if (item.openQuests.has(quest)) item.openQuests.delete(quest); else item.openQuests.add(quest);
        this.show(item);
      } };
  }

  // The spawn's panel opens with `field` ready to type in, the next time it is drawn ('respawn': a new spawn's
  // respawn time, edits/placement.js onPlaced).
  prepare(key, field) {
    this.ready = { key, field };
    const item = this.open.get(key);
    if (item !== undefined && item.detail !== null) this.show(item);
  }

  // "Goldshire, Elwynn Forest" where the spawn stands (GET /api/areas/at), asked again when it moved a chunk's
  // width; null until known.
  zoneOf(item) {
    const { x, y } = KINDS[item.kind].place(item, this);
    const at = `${item.map}|${Math.round(x / ZONE_STEP)}|${Math.round(y / ZONE_STEP)}`;
    if (item.zoneAt !== at) {
      item.zoneAt = at;
      fetch(`/api/areas/at?map=${item.map}&x=${x}&y=${y}`).then((response) => response.json()).then((found) => {
        if (item.zoneAt !== at) return;
        item.zone = [found.area, found.zone].filter(Boolean).join(', ') || null;
        this.show(item);
      }).catch(() => {});
    }
    return item.zone ?? null;
  }

  // Locked (playing) or unlocked: an edit in progress is cancelled (it could not be committed), and every panel
  // drawn again, read only or editable (panels/panel_sections.js locked).
  lockChanged() {
    this.locked = this.changes.locked;
    for (const key of this.open.keys()) {
      const panel = this.panels.get(panelId(key));
      for (let i = 0; panel !== undefined && i < 3 && escapeInside(panel.body); i += 1);
    }
  }

  showAll() {
    for (const item of this.open.values()) this.show(item);
  }

  // The open NPC panels of these keys, of these entries, or carrying these equipment sets, fetched again.
  reloadKeys(keys, entries = [], equipment = []) {
    for (const item of this.open.values()) {
      if (item.kind !== 'c') continue;
      const hit = keys.includes(item.key) || (item.detail !== null && (entries.includes(item.detail.entry)
        || equipment.includes(item.detail.equipment_entry)));
      const panel = this.panels.get(panelId(item.key));
      if (hit && panel !== undefined) this.load(item, panel, KINDS.c.tile(this.view, item.id));
    }
  }

  // The open panels of these game object spawns, or of spawns of these entries, fetched again (after a save).
  reload(ids, entries = []) {
    const wanted = new Set(ids.map((id) => `g${id}`));
    for (const item of this.open.values()) {
      if (item.kind === 'g' && item.detail !== null && entries.includes(item.detail.entry)) wanted.add(item.key);
    }
    for (const key of wanted) {
      const item = this.open.get(key);
      const panel = this.panels.get(panelId(key));
      if (item !== undefined && panel !== undefined) this.load(item, panel, KINDS[item.kind].tile(this.view, item.id));
    }
  }

  // The panel's way into the change set: values are the draft's, else the loaded detail's (loaded(owner, key,
  // column)). The same for both kinds; a game object's adds turn() and the entry search.
  editorBase(name, ownLoaded) {
    // a quest's own settings come from the quest documents (quests/quest_store.js), whichever panel edits them
    const loaded = (owner, key, column) => (owner === 'quest_template' && this.quests !== null
      ? this.quests.valueOf(key, column) : ownLoaded(owner, key, column));
    const current = (owner, key, column, fallback) => {
      const found = this.changes.valueOf(owner, key, column);
      return found === undefined ? fallback : found.value;
    };
    const set = (owner, key, values, label) => {
      this.changes.edit(Object.entries(values).map(([column, to]) => ({
        owner, key, field: column, from: current(owner, key, column, loaded(owner, key, column)), to })),
      `${label} of ${name(owner, key)}`);
    };
    return {
      field: (owner, key, column, fallback) => ({
        value: current(owner, key, column, fallback),
        pending: this.changes.isPending(owner, key, column),
        was: Array.isArray(fallback) ? fallback.join(' ') : String(fallback),
      }),
      set,
      current,
      search: async (kind, text) => (await searchReferences(kind, text)).map((hit) => {
        this.labels.set(`${kind}|${hit.id}`, hit.label);
        return { value: hit.id, label: hit.label, id: hit.id };
      }),
      label: (kind, refId) => this.labels.get(`${kind}|${refId}`),
      // Live editing (panels/panel_sections.js): the commit run as a preview of the draft
      preview: (run) => this.changes.preview(run),
      endPreview: () => this.changes.endPreview(),
      previewDelay: () => this.settings.value('edit.preview_delay_ms'),
      steps: () => ({ yards: this.settings.value('edit.step_yards'), degrees: this.settings.value('edit.step_degrees'),
        scale: this.settings.value('edit.step_scale') }),
    };
  }

  editorFor(item) {
    return item.kind === 'c' ? this.npcEditor(item) : this.goEditor(item);
  }

  // NPCs (NPC step B): owners 'creature' and 'creature_addon' (the spawn id), 'creature_template' and
  // 'creature_quests' (the entry), 'creature_equipment' (the set's entry); the counts a save confirms with.
  npcEditor(item) {
    const detail = item.detail;
    const tables = { creature: 'spawn', creature_addon: 'addon', creature_template: 'template',
      creature_equipment: 'equipment' };
    if (detail.values.template !== null) {
      this.entryCounts.set(`creature_template|${detail.entry}`, detail.spawn_count);
      this.entryCounts.set(`creature_quests|${detail.entry}`, detail.spawn_count);
    }
    if (detail.equipment_entry) this.entryCounts.set(`creature_equipment|${detail.equipment_entry}`, detail.equipment_users);
    const loaded = (owner, key, column) => {
      if (owner === 'creature_quests') return detail.quests[column].map((link) => link.quest).sort((a, b) => a - b);
      const values = detail.values[tables[owner]];
      if (owner === 'creature_addon' && values === null) return detail.addon_defaults[column];
      return values === null ? null : values[column];
    };
    const title = detail.values.template === null ? 'NPC' : detail.values.template.name;
    const name = (owner, key) => (owner === 'creature' || owner === 'creature_addon' ? `${title} ${item.id}`
      : owner === 'creature_equipment' ? `equipment set ${key}` : `template ${key}`);
    return this.editorBase(name, loaded);
  }

  // Game objects: owners the spawn ('gameobject', key the spawn id), its template ('gameobject_template', key the
  // entry) and the entry's quest lists ('gameobject_quests'). The entry's spawn count is kept for the template
  // confirmation (entryCounts).
  goEditor(item) {
    const id = item.id;
    const detail = item.detail;
    const base = baseColumns(detail);
    if (detail.template !== null) {
      this.entryCounts.set(`gameobject_template|${detail.entry}`, detail.template.spawn_count);
      this.entryCounts.set(`gameobject_quests|${detail.entry}`, detail.template.spawn_count);
    }
    const name = detail.template === null ? 'game object' : detail.template.name;
    const loaded = (owner, key, column) => (owner === OWNER ? base[column] : this.loadedOf(owner, key, column, detail));
    const editor = this.editorBase((owner, key) => (owner === OWNER ? `${name} ${id}` : `template ${key}`), loaded);
    const spawnValue = (column) => editor.current(OWNER, id, column, base[column]);
    const set = editor.set;
    return {
      ...editor,
      turn: (radians) => {
        const next = ((radians % TURN) + TURN) % TURN;
        const stored = [0, 1, 2, 3].map((i) => spawnValue(`spawn_rotation${i}`));
        if (stored[2] === 0 && stored[3] === 0) { set(OWNER, id, { spawn_orientation: next }, 'turn'); return; }
        const [x, y, z, w] = turnAroundUp(stored, next - spawnValue('spawn_orientation'));
        set(OWNER, id, { spawn_orientation: next, spawn_rotation0: x, spawn_rotation1: y, spawn_rotation2: z,
          spawn_rotation3: w }, 'turn');
      },
      searchEntry: async (text) => (await searchTemplates(text)).map((hit) => {
        this.templates.set(hit.entry, hit);
        return { value: hit.entry, label: `${hit.name} · ${hit.type_name}`, id: hit.entry };
      }),
      entryName: (entry) => (this.templates.has(entry) ? this.templates.get(entry).name : ''),
    };
  }

  // The loaded value of a template or quest column, from the detail of a panel showing that entry.
  loadedOf(owner, key, column, detail) {
    const t = detail.template;
    if (owner === 'gameobject_quests') {
      return detail.quests[column].map((link) => link.quest).sort((a, b) => a - b);
    }
    const columns = { name: t.name, type: t.type, displayId: t.display, faction: t.faction, flags: t.flags,
      size: t.size, mingold: t.min_gold, maxgold: t.max_gold, script_name: t.script_name };
    for (const item of t.data) columns[`data${item.index}`] = item.value;
    return columns[column];
  }

  clear() {
    for (const key of [...this.open.keys()]) this.panels.close(panelId(key));
  }

  // After a save: a new spawn's panel under its real id (kind 'g' or 'c').
  rekey(temp, real, kind = 'g') {
    if (!this.open.has(`${kind}${temp}`)) return;
    const focused = this.selected !== null && this.selected.key === `${kind}${temp}`;
    this.panels.close(panelId(`${kind}${temp}`));
    this.openPanel(`${kind}${real}`);
    if (focused) this.panels.focus(panelId(`${kind}${real}`));
  }

  // 'copy' or 'delete' on the focused panel's spawn -> whether it was taken (the key consumed: Ctrl+D is then not
  // the browser's bookmark).
  onKey(what) {
    if (this.changes === null || this.changes.locked !== null) return false;
    if (document.querySelector('.dialog-backdrop') !== null) return false;
    const selected = this.selected;
    if (selected === null) return false;
    if (what === 'copy') this.copySpawn(selected.id, selected.kind);
    else this.deleteSpawn(selected.id, selected.kind);
    return true;
  }

  // Copy: the placement with this spawn's columns as the draft has them (but its map and place).
  async copySpawn(id, kind = 'g') {
    if (kind === 'c') { await this.copyNpc(id); return; }
    const item = this.open.get(`g${id}`);
    if (item === undefined || item.detail === null || this.placement === null) return;
    const edit = this.editorFor(item);
    const value = (column) => edit.field(OWNER, id, column, baseColumns(item.detail)[column]).value;
    const entry = value('spawn_entry');
    let hit = this.templates.get(entry);
    if (hit === undefined) hit = (await searchTemplates(String(entry))).find((found) => found.entry === entry);
    if (hit === undefined) return;
    const columns = {};
    for (const column of COPIED) columns[column] = value(column);
    this.placement.start({ hit, columns, name: `copy of ${hit.name}` });
  }

  // An NPC's copy: its spawn columns as the draft has them (its NPC types, respawn, movement...) and its own looks
  // (its addon's values that differ from alpha-core's defaults: pose, model, mount, ...), written under the copy's
  // temporary key; not its own path (the hint says so).
  async copyNpc(id) {
    const item = this.open.get(`c${id}`);
    if (item === undefined || item.detail === null || this.placement === null) return;
    const spawn = item.detail.values.spawn;
    const columns = {};
    for (const column of Object.keys(spawn)) {
      if (['spawn_id', 'map', 'position_x', 'position_y', 'position_z'].includes(column)) continue;
      columns[column] = this.draftValue(item, column, spawn[column]);
    }
    const entry = columns.spawn_entry1 || columns.spawn_entry2 || columns.spawn_entry3 || columns.spawn_entry4;
    if (!entry) return;
    columns.spawn_entry1 = entry;
    const defaults = item.detail.addon_defaults || {};
    const base = item.detail.values.addon ?? defaults;
    const looks = {};
    for (const column of Object.keys(defaults)) {
      const found = this.changes === null ? undefined : this.changes.valueOf('creature_addon', id, column);
      const value = found === undefined ? base[column] : found.value;
      if (value !== defaults[column]) looks[column] = [defaults[column], value];
    }
    const hit = await npcHit(entry, columns, Object.fromEntries(Object.entries(looks).map(([c, [, to]]) => [c, to])));
    if (hit === null) return;
    const ownPath = (this.paths !== null && this.paths.pathOf(id)?.owner === 'creature_movement')
      || item.detail.movement?.path?.source === 'guid';
    this.placement.start({ kind: 'c', hit, columns, name: `copy of ${this.nameOf(item.key)}`,
      rows: Object.keys(looks).length === 0 ? [] : [{ owner: 'creature_addon', columns: looks }],
      note: ownPath ? 'its own path is not copied' : '' });
  }

  // Delete: asked first; a reference that refuses it (a MyISAM table, an NPC's formation) leaves "Ignore instead".
  async deleteSpawn(id, kind = 'g') {
    const key = `${kind}${id}`;
    const item = this.open.get(key);
    if (item === undefined || item.detail === null || this.dialogs === null) return;
    const npc = kind === 'c';
    const name = this.nameOf(key);
    const owner = npc ? 'creature' : OWNER;
    const route = npc ? `/api/creatures/${id}/references` : `/api/gameobjects/${id}/references`;
    const references = id < 0 ? [] : await (await fetch(route)).json();
    const blocking = references.filter((ref) => ref.blocks);
    const items = references.map((ref) => `${ref.table} (${ref.engine}) ${ref.row}: ${ref.why}`);
    const ignore = { label: 'Ignore instead', value: 'ignore', kind: 'primary' };
    const cancel = { label: 'Cancel', value: 'cancel' };
    const formation = blocking.some((ref) => ref.table === 'creature_groups');
    const answer = await this.dialogs.ask(blocking.length > 0 ? {
      title: `${name} ${id} cannot be deleted`,
      message: (formation ? 'It walks in a formation (creature_groups), which this editor does not change yet. '
        : 'A MyISAM table refers to it; those tables cannot take part in the save\'s transaction, and the reference '
        + 'would point at nothing. ') + 'Ignore it instead (alpha-core\'s soft delete: the server does not spawn it).',
      items, buttons: [ignore, cancel],
    } : {
      title: `Delete ${name} ${id}?`,
      message: (id < 0 ? 'It is not saved yet: it leaves the draft.' : 'It is removed from the world database when you '
        + 'save; Undo brings it back before that.') + (references.length > 0 ? '\nThese keep referring to its id:' : ''),
      items, buttons: [{ label: 'Delete', value: 'delete', kind: 'danger' }, ...(id < 0 ? [] : [ignore]), cancel],
    });
    if (answer === 'delete') {
      if (npc) await this.loadOwnPath(item);
      this.changes.edit([{ owner, key: id, field: '__exists', from: true, to: false }, ...(npc ? this.npcRows(item) : [])],
        `delete ${name} ${id}`);
      this.panels.close(panelId(key));
    } else if (answer === 'ignore') {
      this.editorFor(item).set(owner, id, { ignored: 1 }, 'ignore');
    }
  }

  // An NPC with a path of its own: the movement tile with it fetched first when it is not loaded (movement tiles
  // come only while the path view is on or playing), so its delete can take the path along. Waits up to 5 s.
  async loadOwnPath(item) {
    if (item.id < 0 || this.paths === null || item.detail.movement.path?.source !== 'guid') return;
    if (this.paths.pathOf(item.id) !== null) return;
    const [x, y] = item.detail.position;
    this.view.movementStore.request({ x, y }, 1);
    for (let waited = 0; waited < 5000 && this.paths.pathOf(item.id) === null; waited += 100) {
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  }

  // What a stored NPC's delete takes along: its addon row, and its own path (as an empty list).
  npcRows(item) {
    if (item.id < 0) return [];
    const rows = [];
    if (item.detail.values.addon !== null) {
      rows.push({ owner: 'creature_addon', key: item.id, field: '__exists', from: true, to: false });
    }
    const path = this.paths === null ? null : this.paths.pathOf(item.id);
    if (path !== null && path.owner === 'creature_movement' && path.key === item.id) {
      const nodes = this.paths.allNodes('creature_movement', item.id);
      if (nodes.length > 0) rows.push({ owner: 'creature_movement', key: item.id, field: 'points', from: nodes, to: [] });
    }
    return rows;
  }

  closed(key) {
    const item = this.open.get(key);
    if (item === undefined) return;
    this.open.delete(key);
    item.outline.dispose();
    this.emphasise();
  }

  // Full strength for the focused panel's spawn and the hovered one, dimmed for the others.
  emphasise() {
    const focused = this.panels.focused === null ? null : keyOf(this.panels.focused);
    for (const item of this.open.values()) item.outline.setStrong(item.key === focused || item.hovered);
  }

  // Every open outline placed again where its object is shown now (also after an edit moved it).
  findOutlines() {
    for (const item of this.open.values()) {
      if (!this.view.map.ids.includes(item.map)) continue;
      const box = this.picker.boxOf(this.view, item.key);
      if (box !== null) item.outline.show(box);
    }
  }

  // --- Go ----------------------------------------------------------------------------------

  async goTo(key) {
    const item = this.open.get(typeof key === 'number' ? `g${key}` : key);
    if (item === undefined || item.detail === null) return;
    const detail = item.detail;
    const here = this.view.map.ids.includes(detail.map);
    const { centre, size } = this.targetOf(item, here);
    const distance = Math.min(Math.max(size * GO_SIZE_FACTOR, GO_MIN_YARDS), GO_MAX_YARDS);
    const camera = this.view.camera;
    let dx = camera.world.x - centre.x;
    let dy = camera.world.y - centre.y;
    const flat = Math.hypot(dx, dy);
    if (!here || flat < 0.01 || Math.hypot(flat, camera.world.z - centre.z) > GO_NEAR_YARDS) {
      const { orientation } = KINDS[item.kind].place(item, this);
      dx = Math.cos(orientation);   // in front of it: facing 0 is north (+x), pi/2 west (+y)
      dy = Math.sin(orientation);
    }
    const length = Math.hypot(dx, dy);
    const place = { x: centre.x + (dx / length) * distance, y: centre.y + (dy / length) * distance,
      z: centre.z + distance * GO_LIFT };
    const facing = Math.atan2(centre.y - place.y, centre.x - place.x);
    await this.view.teleport({ map: detail.map, ...place, facing });
    camera.pitch = Math.atan2(centre.z - place.z, distance);
    camera.place();
    writeAddress(detail.map, camera);
  }

  // A spawn's place and orientation as the draft has it ({x, y, z, orientation}; F = focus, camera/camera_focus.js).
  kindPlace(item) {
    return KINDS[item.kind].place(item, this);
  }

  // A spawn column as the draft has it (the spawn's own owner: 'gameobject' or 'creature'), else `base`.
  draftValue(item, column, base) {
    const owner = item.kind === 'g' ? OWNER : 'creature';
    const found = this.changes === null ? undefined : this.changes.valueOf(owner, item.id, column);
    return found === undefined ? base : found.value;
  }

  // The object's centre (world axes) and size in yards: from its shown box when it is on this map, else its spawn
  // point lifted a little.
  targetOf(item, here) {
    const box = here ? this.picker.boxOf(this.view, item.key) : null;
    if (box === null) {
      const { x, y, z } = KINDS[item.kind].place(item, this);
      return { centre: { x, y, z: z + 1 }, size: 1.5 };
    }
    const world = new Box3(box.min, box.max).applyMatrix4(box.matrix);
    const middle = world.getCenter(new Vector3());
    const extent = world.getSize(new Vector3());
    // three.js (x, y, z) is world (-y, z, -x)
    return { centre: { x: -middle.z, y: -middle.x, z: middle.y }, size: Math.max(extent.x, extent.y, extent.z) };
  }
}

// What an NPC is placed with (edits/placement.js): {entry, creature, displays}, its look for these spawn columns as
// a tile document would have it (POST /api/creatures/<negative id>/look), or null.
export async function npcHit(entry, columns = {}, addon = {}) {
  const spawn = Object.fromEntries(Object.entries(columns).filter(([, value]) => typeof value === 'number'));
  const response = await fetch('/api/creatures/-1/look', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spawn: { ...spawn, spawn_entry1: entry }, addon }) });
  if (!response.ok) return null;
  const document = await response.json();
  return { entry, creature: document.creature, displays: document.creature_displays };
}

// The loaded values of the editable columns, as the database stores them (app/spawns/gameobjects/owner.py).
function baseColumns(detail) {
  const [x, y, z] = detail.position;
  const [r0, r1, r2, r3] = detail.rotation.stored;
  return {
    spawn_positionX: x, spawn_positionY: y, spawn_positionZ: z, spawn_orientation: detail.orientation,
    spawn_rotation0: r0, spawn_rotation1: r1, spawn_rotation2: r2, spawn_rotation3: r3,
    spawn_spawntimemin: detail.spawn.respawn_min, spawn_spawntimemax: detail.spawn.respawn_max,
    spawn_state: detail.spawn.state, spawn_flags: detail.spawn.flags, ignored: detail.spawn.ignored ? 1 : 0,
    spawn_entry: detail.entry, spawn_animprogress: detail.spawn.anim_progress,
    spawn_visibility_mod: detail.spawn.visibility_mod,
  };
}

// The quaternion (x, y, z, w; world axes) turned by `angle` around the world's up axis: q_up(angle) * q.
function turnAroundUp([x, y, z, w], angle) {
  const s = Math.sin(angle / 2);
  const c = Math.cos(angle / 2);
  return [c * x - s * y, c * y + s * x, c * z + s * w, c * w - s * z].map((v) => Number(v.toFixed(6)));
}

function panelId(key) {
  return `spawn:${key}`;
}

function keyOf(panel) {
  return panel.startsWith('spawn:') ? panel.slice(6) : null;
}

// What this page noted about the spawn: cases keyed by it, and its model's load or animation problems.
function issuesOf(key, model) {
  return dataIssues.list().filter((found) => found.key === key || (model && String(found.key).includes(model)));
}
