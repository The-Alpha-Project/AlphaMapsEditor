// Entry point of the client. Read top-down: build the parts, wire events,
// then start the 3D view once the settings are known.
//
// The page address can override the camera start (all optional):
//   /#map=0&x=-9464.1&y=72.72&z=76.47&facing=0&pitch=-0.2

import { readStart } from './camera/address.js';
import { CommandBox } from './commands/command_box.js';
import { Commands } from './commands/commands.js';
import { registerTeleportCommands } from './commands/teleport_commands.js';
import { registerTimeCommands } from './commands/time_commands.js';
import { ChangeSet } from './edits/change_set.js';
import { ConflictPanel } from './edits/conflict_panel.js';
import { DraftStorage } from './edits/draft_storage.js';
import { DraftView } from './edits/draft_view.js';
import { patchUrl } from './edits/edit_api.js';
import { showSaved, wireEditControls } from './edits/edit_controls.js';
import { EditSync } from './edits/edit_sync.js';
import { AddPanel } from './edits/add_panel.js';
import { Carry, registerCarryCommands } from './edits/carry.js';
import { PathDraft } from './paths/path_draft.js';
import { PathEditor } from './paths/path_editor.js';
import { floorNear, registerMapEditing } from './minimap/map_editing.js';
import { MOVED } from './edits/placement.js';
import { Placement } from './edits/placement.js';
import { Dialogs } from './panels/dialog.js';
import { EventStream } from './events/event_stream.js';
import { SpawnInspector } from './inspector/spawn_inspector.js';
import { PanelManager } from './panels/panel_manager.js';
import { WorldView } from './renderer/world_view.js';
import { LiveSettings } from './settings/live_settings.js';
import { SettingsTable } from './settings/settings_table.js';
import { StatusPanel } from './status/status_panel.js';
import { Toolbar } from './toolbar/toolbar.js';
import { registerBuildingMaps } from './minimap/layers/building_maps.js';
import { MapSearch } from './minimap/map_search.js';
import { SearchState } from './search/search_state.js';
import { registerSearchCommands } from './search/search_commands.js';
import { SearchIn3D } from './search/search_3d.js';
import { registerTopDownPrototype } from './minimap/layers/topdown_prototype.js';
import { registerMovementLayers } from './minimap/layers/movement_layers.js';
import { registerPlaceLayers } from './minimap/layers/place_layers.js';
import { registerSpawnLayers } from './minimap/layers/spawn_layers.js';
import { registerWorkLayers } from './minimap/layers/work_layers.js';

// Messages for the command box's output, once it exists (the edit controls report there); the edit sync, once the
// view exists (Save waits for it).
const output = { box: null };
const editing = { sync: null, version: null };   // version: the newest batch id heard before the sync existed

function main() {
  const events = new EventStream('/api/events');
  const settings = new LiveSettings('/api/settings');
  const status = new StatusPanel('/api/status', {
    cards: document.querySelector('#status-cards'),
    mode: document.querySelector('#status-mode'),
    checked: document.querySelector('#status-checked'),
  });
  new SettingsTable(settings, {
    groups: document.querySelector('#settings-groups'),
    version: document.querySelector('#settings-version'),
    message: document.querySelector('#settings-message'),
  });

  // Edits: the one change set (draft, undo, redo) and its toolbar buttons; every panel's edits go through it.
  // The draft comes back from this browser's storage (checked against the database once the view runs).
  const storage = new DraftStorage();
  const changes = new ChangeSet({ storage });
  changes.restore(storage.load());
  window.alphaMapsChanges = changes;
  const toolbar = new Toolbar(document.querySelector('#toolbar'));
  wireEditControls(changes, toolbar, {
    report: (text, kind = 'info') => { if (output.box !== null) output.box.show([{ text, kind }]); },
    save: () => (editing.sync === null ? Promise.reject(new Error('the 3D view has not started')) : editing.sync.save()),
  });
  events.on('edits', (version) => {
    if (editing.sync !== null) editing.sync.onEditsVersion(version);
    else editing.version = version;   // the baseline sent on connect, before the view started
  });

  wirePanel();
  wireEvents(events, settings, status);
  events.connect();
  startWorld(settings, { changes, toolbar });
}

// The 3D view needs the settings; until the settings database answers, the status panel says why.
async function startWorld(settings, { changes, toolbar }) {
  const message = document.querySelector('#view-message');
  await settingsLoaded(settings);
  try {
    const view = await WorldView.create(
      {
        canvas: document.querySelector('#view'),
        stats: document.querySelector('#stats'),
        minimap: document.querySelector('#minimap'),
      },
      settings,
      readStart(),
    );
    // Panels dock on the right below the minimap (panels/panel_manager.js); the first is the GO inspector.
    const panels = new PanelManager(settings, { dock: document.querySelector('#panel-dock'),
      minimap: document.querySelector('#minimap') });
    const templates = new Map();   // template hits from the entry search, shared by the panels and the draft view
    const entryCounts = new Map();   // entry -> spawn count, for the confirmation before a template change is saved
    const inspector = new SpawnInspector({ view, panels, settings, changes, templates, entryCounts });
    const draft = new DraftView({ changes, view, templates });
    new ConflictPanel({ changes, panels });
    // Adding, copying and deleting game objects (step 4.5a).
    const placement = new Placement({ view, changes, templates, panels, draft });
    inspector.setTools({ placement, dialogs: new Dialogs(panels) });
    const adder = new AddPanel({ panels, placement, view });
    toolbar.addButton({ id: 'add', label: 'Add', title: 'Add a game object: search its template, then place it',
      run: () => adder.open(), enabled: () => changes.locked === null });
    window.alphaMapsPlacement = placement;
    // NPC waypoint paths as the draft has them (paths/path_draft.js): the path view, the minimap and the walkers.
    const pathDraft = new PathDraft({ changes, view });
    view.pathsOf = (document) => pathDraft.paths(document);
    view.pathsVersion = () => pathDraft.version;
    window.alphaMapsPaths = pathDraft;
    // Carrying spawns and path nodes (.pickup, .place, Ctrl+clicks): a stack in the draft, counted in the toolbar
    // (edits/carry.js).
    const carry = new Carry({ changes, view, inspector, placement, panels, paths: pathDraft, entryCounts });
    window.alphaMapsCarry = carry;
    const carried = toolbar.addStatus({ id: 'carried', text: () => (carry.count === 0 ? '' : `Carrying ${carry.count}`) });
    const showCarried = () => {
      const stack = carry.stack();
      carried.hidden = stack.length === 0;
      carried.title = stack.length === 0 ? '' : `Carried, .place puts down the top one first:\n${
        stack.map((item) => item.name).reverse().join('\n')}`;
      toolbar.refresh();
      view.minimapLayers.redraw();
    };
    carry.onChange(showCarried);
    showCarried();
    view.minimapLayers.hides = (point) => carry.isCarried(point.kind === 'creature' ? 'c' : 'g', point.id);
    editing.sync = new EditSync({ changes, view, draft, inspector, seen: editing.version, entryCounts,
      onSaved: (saved) => showSaved(toolbar, saved, patchUrl) });
    window.alphaMapsEditSync = editing.sync;
    editing.sync.paths = pathDraft;
    editing.sync.carry = carry;
    // Path nodes: select (click, path view on), N draws new ones (paths/path_editor.js); answered in the command output.
    const pathEditor = new PathEditor({ changes, view, paths: pathDraft, placement, inspector, panels, entryCounts,
      report: (lines) => { if (output.box !== null && lines.length > 0) output.box.show(lines); } });
    window.alphaMapsPathEditor = pathEditor;
    // The same edits on the full-screen map (minimap/map_editing.js); spawn dots where the draft has them.
    registerMapEditing(view.minimapLayers, { view, changes, carry, editor: pathEditor,
      report: (lines) => { if (output.box !== null && lines.length > 0) output.box.show(lines); } });
    view.minimapLayers.placed = (point) => {
      const { owner, columns } = MOVED[point.kind === 'creature' ? 'c' : 'g'];
      const moved = columns.map((column) => changes.valueOf(owner, point.id, column));
      if (moved.every((value) => value === undefined)) return point;
      const [x, y, z] = moved.map((value, i) => (value === undefined ? [point.x, point.y, point.z][i] : value.value));
      return { ...point, x, y, z };
    };
    changes.onChange(() => view.minimapLayers.redraw());
    window.alphaMapsFloorNear = (x, y, z) => floorNear(view, x, y, z);
    // NPC equipment sets in the draft show on the NPCs whose panels carry them (edits/npc_draft.js)
    draft.creatures.equipmentUsers = (entry) => [...inspector.open.values()]
      .filter((item) => item.kind === 'c' && item.detail !== null && item.detail.equipment_entry === entry)
      .map((item) => item.id);
    draft.apply();
    // Editing requires play to be off (edits/change_set.js lock): what plays is the draft (movement/npc_walkers.js
    // draftOf), and stopping play puts everything back to it (renderer/world_view.js resetMotion).
    view.spawnEditsOf = (id) => draft.creatures.spawnEdits(id);
    view.onPlayChange((playing) => {
      if (!playing) { changes.unlock(); return; }
      placement.stop();
      changes.lock(`Press ${String(settings.value('render.play_key')).toUpperCase()} to stop playing and edit`);
    });
    editing.sync.checkRestored().catch(() => {});
    settings.onChange(() => {
      view.applySettings();
      panels.applySettings();
      inspector.applySettings();
    });
    window.alphaMapsView = view;
    window.alphaMapsInspector = inspector;
    // The minimap's layers (minimap/minimap_layers.js): each kind registers itself, in menu order.
    registerBuildingMaps(view.minimapLayers);
    window.alphaMapsTopDown = registerTopDownPrototype(view.minimapLayers);   // prototype, off by default
    // The one active search, shared by the map and the 3D view (search/search_state.js); typed in the command box.
    const search = new SearchState({ world: view });
    window.alphaMapsSearch = search;
    registerSpawnLayers(view.minimapLayers);
    registerWorkLayers(view.minimapLayers, { inspector, changes, settings });
    registerMovementLayers(view.minimapLayers);
    registerPlaceLayers(view.minimapLayers);
    const commands = new Commands();
    registerTeleportCommands(commands, { view, settings });
    registerTimeCommands(commands, { view, settings });
    commands.addHelp(() => keyHelp(settings));
    registerCarryCommands(commands, carry);
    // A right-click inspects; Ctrl+left-click picks the spawn under the pointer up, Ctrl+right-click puts the top
    // of the carried stack down there (edits/carry.js), answered in the command output.
    const report = (lines) => { if (output.box !== null) output.box.show(lines); };
    view.camera.onRightClick = (event) => {
      if (event.ctrlKey) report(carry.placeAt(event.clientX, event.clientY));
      else inspector.inspect(event.clientX, event.clientY);
    };
    onCtrlClick(view.canvas, settings, (event) => report(carry.pickUpAt(event.clientX, event.clientY)));
    registerSearchCommands(commands, { search, ignored: () => view.minimapLayers.option('spawns.ignored') === true });
    output.box = new CommandBox(document.body, commands, settings);
    new MapSearch({ layers: view.minimapLayers, search, box: output.box });
    window.alphaMapsSearch3d = new SearchIn3D({ view, search, settings, layers: view.minimapLayers });
  } catch (error) {
    message.textContent = `The 3D view could not start: ${error.message || error}`;
    message.hidden = false;
    openPanel(true);
    throw error;
  }
}

// A Ctrl+left-click on the canvas that moved no more than inspector.click_tolerance_px (as a right-click).
function onCtrlClick(canvas, settings, run) {
  let press = null;
  canvas.addEventListener('pointerdown', (event) => {
    press = event.button === 0 && event.ctrlKey ? { x: event.clientX, y: event.clientY } : null;
  });
  canvas.addEventListener('pointerup', (event) => {
    if (event.button !== 0 || press === null) return;
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    press = null;
    if (event.ctrlKey && moved <= settings.value('inspector.click_tolerance_px')) run(event);
  });
}

function settingsLoaded(settings) {
  return new Promise((resolve) => {
    const check = () => {
      if (settings.all().length > 0) resolve();
    };
    settings.onChange(check);
    settings.reload().then(check, showError(document.querySelector('#settings-message')));
  });
}

// The keys, for .help: letters that are settings are read now, so the list follows them.
function keyHelp(settings) {
  const key = (name) => String(settings.value(name));
  const upper = (name) => key(name).toUpperCase();
  return [
    'Keys:',
    '  WASD - move (hold the right mouse button to look)',
    '  Right-click (no drag) - inspect a game object (one panel each); Esc - close the focused panel',
    '  Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) / Ctrl+S - undo / redo / save',
    '  Ctrl+left-click - pick up the spawn or path node under the pointer; Ctrl+right-click - put the last one picked up down there',
    '  With the paths on (O): click a node to select it; N - a new node after it (click drops, Shift+click goes on, Esc cancels);',
    '    N with an NPC panel focused and no node selected - add to its path, or start one (movement type waypoints)',
    `  ${upper('camera.up_key')} / ${upper('camera.down_key')} - up / down`,
    `  ${key('minimap.toggle_key')} / ${key('minimap.hide_key')} - full-screen map (right-click there: teleport) / hide minimap`,
    '  Enter, then a line without a dot - search the world (? shows the syntax; .find too)',
    `  ${upper('render.stats_toggle_key')} - stats box`,
    `  ${upper('render.play_key')} - play / stop all motion (${key('render.play_mode')} mode)`,
    `  ${upper('render.paths_key')} - show / hide NPC paths, wander circles and formations`,
    '  Enter - command box',
  ];
}

function wirePanel() {
  document.querySelector('#panel-toggle').addEventListener('click', () => {
    openPanel(document.querySelector('#panel').hidden);
  });
}

function openPanel(open) {
  document.querySelector('#panel').hidden = !open;
  document.querySelector('#panel-toggle').setAttribute('aria-expanded', String(open));
}

function wireEvents(events, settings, status) {
  const message = document.querySelector('#settings-message');
  events.on('status', (version) => status.reload(version).catch(showError(message)));
  // The status changes when the settings database becomes ready, so reload
  // settings then too; reload() ignores versions it already has.
  events.on('status', () => settings.reload().catch(showError(message)));
  events.on('settings', (version) => settings.reload(version).catch(showError(message)));

  const pill = document.querySelector('#connection');
  events.onConnectionChange((connected) => {
    pill.textContent = connected ? 'live' : 'reconnecting…';
    pill.className = `pill ${connected ? 'pill-ok' : 'pill-waiting'}`;
  });
}

function showError(element) {
  return (error) => { element.textContent = String(error.message || error); };
}

main();
