// Entry point of the client. Read top-down: build the parts, wire events, load.
// Step 1 shows only the status page; the 3D view replaces it in step 3.

import { EventStream } from './events/event_stream.js';
import { LiveSettings } from './settings/live_settings.js';
import { SettingsTable } from './settings/settings_table.js';
import { StatusPanel } from './status/status_panel.js';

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

  wireEvents(events, settings, status);
  events.connect();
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
    pill.textContent = connected ? 'live' : 'återansluter…';
    pill.className = `pill ${connected ? 'pill-ok' : 'pill-waiting'}`;
  });
}

function showError(element) {
  return (error) => { element.textContent = String(error.message || error); };
}

main();
