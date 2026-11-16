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
import { wireEditControls } from './edits/edit_controls.js';
import { EventStream } from './events/event_stream.js';
import { GoInspector } from './inspector/go_inspector.js';
import { PanelManager } from './panels/panel_manager.js';
import { WorldView } from './renderer/world_view.js';
import { LiveSettings } from './settings/live_settings.js';
import { SettingsTable } from './settings/settings_table.js';
import { StatusPanel } from './status/status_panel.js';
import { Toolbar } from './toolbar/toolbar.js';

// Messages for the command box's output, once it exists (the edit controls report there).
const output = { box: null };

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
  const changes = new ChangeSet();
  window.alphaMapsChanges = changes;
  wireEditControls(changes, new Toolbar(document.querySelector('#toolbar')), {
    report: (text, kind = 'info') => { if (output.box !== null) output.box.show([{ text, kind }]); },
  });

  wirePanel();
  wireEvents(events, settings, status);
  events.connect();
  startWorld(settings);
}

// The 3D view needs the settings; until the settings database answers, the status panel says why.
async function startWorld(settings) {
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
    const inspector = new GoInspector({ view, panels, settings });
    view.camera.onRightClick = (event) => inspector.inspect(event.clientX, event.clientY);
    settings.onChange(() => {
      view.applySettings();
      panels.applySettings();
      inspector.applySettings();
    });
    window.alphaMapsView = view;
    window.alphaMapsInspector = inspector;
    const commands = new Commands();
    registerTeleportCommands(commands, { view, settings });
    registerTimeCommands(commands, { view, settings });
    commands.addHelp(() => keyHelp(settings));
    output.box = new CommandBox(document.body, commands, settings);
  } catch (error) {
    message.textContent = `The 3D view could not start: ${error.message || error}`;
    message.hidden = false;
    openPanel(true);
    throw error;
  }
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
    `  ${upper('camera.up_key')} / ${upper('camera.down_key')} - up / down`,
    `  ${key('minimap.toggle_key')} / ${key('minimap.hide_key')} - full-screen map / hide minimap`,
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
