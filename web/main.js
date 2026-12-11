// Entry point of the client. Read top-down: build the parts, wire events,
// then start the 3D view once the settings are known.
//
// The page address can override the camera start (all optional):
//   /#map=0&x=-9464.1&y=72.72&z=76.47&facing=0&pitch=-0.2

import { readStart } from './camera/address.js';
import { keymap } from './input/keymap.js';
import { CameraFocus } from './camera/camera_focus.js';
import { TopView } from './camera/top_view.js';
import { CameraZoom } from './camera/camera_zoom.js';
import { GroundTeleport } from './camera/ground_teleport.js';
import { Selection } from './edits/selection.js';
import { Gestures } from './edits/gestures.js';
import { Turning } from './edits/turning.js';
import { ContextActions } from './edits/context_actions.js';
import { ContextMenu } from './panels/context_menu.js';
import { CheatSheet } from './input/cheat_sheet.js';
import { CommandBox } from './commands/command_box.js';
import { Commands, error } from './commands/commands.js';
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
import { PathTab } from './paths/path_tab.js';
import { PathChecks } from './paths/path_checks.js';
import { PathFollow } from './paths/path_follow.js';
import { WanderHandle } from './paths/wander_handle.js';
import { WowheadReference } from './wowhead/wowhead_reference.js';
import { PointScripts } from './paths/point_scripts.js';
import { QuestStore } from './quests/quest_store.js';

const QUEST_OWNERS = ['quest_template', 'creature_quests', 'gameobject_quests'];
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
import { registerMovementLayers, registerSelectedLayer } from './minimap/layers/movement_layers.js';
import { registerPlaceLayers } from './minimap/layers/place_layers.js';
import { registerSpawnLayers } from './minimap/layers/spawn_layers.js';
import { registerWorkLayers } from './minimap/layers/work_layers.js';
import { fillBookmarkletSection } from './wowhead/bookmarklet.js';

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
  fillBookmarkletSection(document.querySelector('#wowhead-bookmarklet'));
  new SettingsTable(settings, {
    groups: document.querySelector('#settings-groups'),
    version: document.querySelector('#settings-version'),
    message: document.querySelector('#settings-message'),
    search: document.querySelector('#settings-search'),
    searchMessage: document.querySelector('#settings-search-message'),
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
    // Adding, copying and deleting game objects (step 4.5a) and NPCs (edit UI step 3).
    const placement = new Placement({ view, changes, templates, panels, draft });
    const dialogs = new Dialogs(panels);
    inspector.setTools({ placement, dialogs });
    const adder = new AddPanel({ panels, placement, view });
    toolbar.addButton({ id: 'add', label: 'Add', title: 'Add an NPC or a game object: search its type, then place it',
      run: () => adder.open(), enabled: () => changes.locked === null });
    window.alphaMapsPlacement = placement;
    // NPC waypoint paths as the draft has them (paths/path_draft.js): the path view, the minimap and the walkers.
    const pathDraft = new PathDraft({ changes, view });
    // Quests as the panels' quest cards show them (quests/quest_store.js)
    const questStore = new QuestStore();
    window.alphaMapsQuests = questStore;
    view.pathsOf = (document) => pathDraft.paths(document);
    // What path points do besides stopping: the emote they play (paths/point_scripts.js), for the labels beside
    // the points, its NPC's Path tab and the walkers' preview while playing.
    const pointScripts = new PointScripts({ storeOf: () => view.movementStore });
    window.alphaMapsPointScripts = pointScripts;
    view.pathsVersion = () => `${pathDraft.version}|${pointScripts.version}`;
    view.pointLabel = (script) => {
      const emote = pointScripts.emoteOf(script);
      return emote ? pointScripts.name(emote) : script && typeof script !== 'object' ? `script ${script}` : null;
    };
    view.pointEmote = (script) => {
      const emote = pointScripts.emoteOf(script);
      const animation = emote ? pointScripts.animation(emote) : null;
      return animation === null ? null : { animation, pause: pointScripts.pauseSeconds };
    };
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
      onSaved: (saved) => {
        showSaved(toolbar, saved, patchUrl);
        // alpha-core reads quests and their starters and enders at start (app/quests/owner.py)
        if (QUEST_OWNERS.some((owner) => saved.rows[owner] !== undefined) && output.box !== null) {
          output.box.show([{ kind: 'info', text: 'Saved. Quest changes show after alpha-core restarts.' }]);
        }
      } });
    editing.sync.quests = questStore;
    window.alphaMapsEditSync = editing.sync;
    editing.sync.paths = pathDraft;
    editing.sync.carry = carry;
    // Path nodes: select (click, path view on), N draws new ones (paths/path_editor.js); answered in the command output.
    const pathEditor = new PathEditor({ changes, view, paths: pathDraft, placement, inspector, panels, entryCounts,
      report: (lines) => { if (output.box !== null && lines.length > 0) output.box.show(lines); } });
    window.alphaMapsPathEditor = pathEditor;
    pathEditor.floorNear = (x, y, z) => floorNear(view, x, y, z);
    // the path check of the NPC being edited (paths/path_checks.js): on its path, in the NPC's Path tab, as data issues
    const pathChecks = new PathChecks({ view, paths: pathDraft });
    window.alphaMapsPathChecks = pathChecks;
    // an NPC moved: its own path along with it, or offered (paths/path_follow.js, edit.npc_moves_path)
    window.alphaMapsPathFollow = new PathFollow({ changes, paths: pathDraft, settings, inspector,
      report: (lines) => { if (output.box !== null && lines.length > 0) output.box.show(lines); } });
    // an NPC panel's Path tab: its path, its points and the selected point (paths/path_tab.js)
    const pathTab = new PathTab({ editor: pathEditor, paths: pathDraft, scripts: pointScripts, inspector,
      changes, checks: pathChecks });
    inspector.setPathTab(pathTab);
    // F: the camera in front of the selection, looking at it (camera/camera_focus.js)
    window.alphaMapsFocus = new CameraFocus({ view, inspector, paths: pathEditor,
      report: (lines) => { if (output.box !== null && lines.length > 0) output.box.show(lines); } });
    // The wheel in 3D: towards the pointer, or the selection after F (camera/camera_zoom.js)
    new CameraZoom({ view, settings, focus: window.alphaMapsFocus, placement });
    // T: the top view with its height cut (camera/top_view.js)
    window.alphaMapsTopView = new TopView({ view, settings, focus: window.alphaMapsFocus,
      report: (lines) => { if (output.box !== null && lines.length > 0) output.box.show(lines); } });
    // The same edits on the full-screen map (minimap/map_editing.js, registered with the gestures below); spawn
    // dots where the draft has them.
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
      const only = view.playClock.only;
      changes.lock(`${only === null ? '' : `Playing only ${inspector.nameOf(only) || only}. `}Press `
        + `${String(settings.value('render.play_key')).toUpperCase()} to stop playing and edit`);
    });
    // Shift+P (keys.play_one): only the selected NPC plays (its walk, stops and emotes), nothing else moves
    keymap.on('view.play_one', () => {
      if (view.playClock.playing) { view.playClock.playOnly(null); return true; }
      const focused = inspector.selected;
      const spawn = window.alphaMapsPathEditor?.selected?.spawn
        ?? (focused !== null && focused.kind === 'c' ? focused.id : null);
      if (spawn === null) {
        if (output.box !== null) output.box.show([error('Select an NPC first (click it): Shift+P plays only it.')]);
        return true;
      }
      view.playClock.playOnly(`c${spawn}`);
      return true;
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
    registerCarryCommands(commands, carry);
    // Clicks on the 3D view, handed to their actions by the keymap's mouse bindings (input/keymap.js): the stack's
    // pick up and put down (edits/carry.js, answered in the command output) and inspect. Placing and path nodes take
    // their own clicks through the same keymap (edits/placement.js, paths/path_editor.js).
    const report = (lines) => { if (output.box !== null) output.box.show(lines); };
    // One selection and the same gestures for NPCs, game objects and path nodes (edit UI step 1): a left-click
    // selects, a drag moves the selected one, a right-click opens the context menu, R turns it to face the pointer,
    // "," and "." turn it, Alt+arrows nudge it (edits/selection.js, gestures.js, turning.js, context_actions.js).
    const selection = new Selection({ view, inspector, editor: pathEditor, panels });
    window.alphaMapsSelection = selection;
    const turning = new Turning({ view, settings, selection, inspector, editor: pathEditor, placement, panels, changes,
      report });
    const menu = new ContextMenu({ panels });
    window.alphaMapsMenu = menu;
    const teleport = new GroundTeleport({ view, settings });
    const actions = new ContextActions({ view, selection, inspector, editor: pathEditor, carry, pathTab,
      focus: window.alphaMapsFocus, turning, adder, teleport, report });
    // the panels' action bar: the context menu's own items (one way in)
    inspector.setTools({ placement, dialogs: inspector.dialogs, paths: pathDraft, quests: questStore,
      actionsFor: (target) => actions.menuFor(target, null).items });
    const gestures = new Gestures({ view, settings, selection, placement, editor: pathEditor, carry, turning, menu,
      actions, changes, panels, report });
    // the Wowhead Classic reference: the overlay, the NPC panel's section, the gap list (wowhead/wowhead_reference.js)
    const wowhead = new WowheadReference({ view, layers: view.minimapLayers, changes, inspector, editor: pathEditor,
      checks: pathChecks, dialogs, selection, focus: window.alphaMapsFocus, teleport, report });
    inspector.setReference(wowhead);
    window.alphaMapsWowhead = wowhead;
    // the selected wandering NPC's radius, dragged by its handle (paths/wander_handle.js)
    gestures.wander = new WanderHandle({ view, changes, inspector, placement });
    window.alphaMapsWander = gestures.wander;
    placement.onPlaced = (kind, id) => {   // a new spawn: selected, its panel open with Respawn time ready to type
      selection.select({ kind, id, key: `${kind}${id}` });
      inspector.prepare(`${kind}${id}`, 'respawn');
    };
    registerMapEditing(view.minimapLayers, { view, changes, carry, editor: pathEditor, selection, menu, actions,
      settings, report });
    // the selected NPC's whole path and its group on both maps, whatever O and the other layers say: last, on top
    view.pathOfSpawn = (id) => pathDraft.pathOf(id);
    registerSelectedLayer(view.minimapLayers);
    wireModeButtons(toolbar, { view, changes, settings, inspector });
    registerSearchCommands(commands, { search, ignored: () => view.minimapLayers.option('spawns.ignored') === true });
    output.box = new CommandBox(document.body, commands, settings);
    // Every binding in one place (input/keymap.js): read from the settings, a conflict said in the command output,
    // the cheat sheet on "?".
    keymap.onConflict = (a, b) => report([{ kind: 'error', text: `Key conflict: ${a.binding} is both "${a.label}" `
      + `(${a.setting}) and "${b.label}" (${b.setting}).` }]);
    keymap.useSettings(settings);
    new CheatSheet({ panels });
    new MapSearch({ layers: view.minimapLayers, search, box: output.box });
    window.alphaMapsSearch3d = new SearchIn3D({ view, search, settings, layers: view.minimapLayers });
  } catch (error) {
    message.textContent = `The 3D view could not start: ${error.message || error}`;
    message.hidden = false;
    openPanel(true);
    throw error;
  }
}

// The toolbar's mode buttons, lit while their mode is on: the path view (O), the top view (T), play (P), and the cheat
// sheet (?). Each runs its key's action (keymap.trigger: one way in). While playing the toolbar says editing is off.
function wireModeButtons(toolbar, { view, changes, inspector }) {
  const key = (id) => keymap.binding(id).toUpperCase();
  const modes = [
    ['paths', 'Paths', 'view.paths', 'NPC paths, wander circles and formations', () => view.paths.shown],
    ['top', 'Top view', 'view.top', 'Straight down, with a height cut', () => view.camera.top !== null],
    ['play', 'Play', 'view.play', 'Play all motion; editing is off while playing', () => view.playClock.playing],
  ];
  toolbar.addSeparator();
  for (const [id, label, action, title, pressed] of modes) {
    const button = toolbar.addButton({ id, label, title: `${title} (${key(action)})`, pressed,
      run: () => { keymap.trigger(action); setTimeout(() => toolbar.refresh(), 50); } });
    const hint = document.createElement('span');
    hint.className = 'toolbar-key';
    hint.textContent = key(action);
    button.append(hint);
  }
  const playing = toolbar.addStatus({ id: 'playing', text: () => {
    if (changes.locked === null) return '';
    const only = view.playClock.only;
    return only === null ? `Playing: editing is off. ${key('view.play')} stops.`
      : `Playing only ${inspector.nameOf(only) || only}: editing is off. ${key('view.play_one')} stops.`;
  } });
  playing.classList.add('toolbar-playing');
  toolbar.addButton({ id: 'keys', label: '?', title: `Every key and mouse binding (${keymap.binding('help.keys')})`,
    run: () => keymap.trigger('help.keys') });
  let last = '';
  setInterval(() => {   // the modes change by keys too: their buttons follow
    const now = modes.map((mode) => mode[4]()).join() + changes.locked;
    if (now !== last) { last = now; toolbar.refresh(); playing.hidden = changes.locked === null; }
  }, 200);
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
