// Add a game object (step 4.5a): the toolbar's Add opens this standard panel; its search finds a template by name
// or entry (lazy search), and choosing one starts the placement (edits/placement.js) with the new spawn's columns
// at the app's defaults (GET /api/gameobject-templates/<entry>/new-spawn: app/spawns/gameobjects/owner.py
// NEW_SPAWN_DEFAULTS), facing the camera.
//
//   const adder = new AddPanel({ panels, placement, view })
//   adder.open({ at })   at: a world point (the context menu): placed there at once when a template is chosen
// The search is ready to type when the panel opens.

import { searchTemplates } from './edit_api.js';

const PANEL_ID = 'add-gameobject';
const SPAWN_COLUMNS = { respawn_min: 'spawn_spawntimemin', respawn_max: 'spawn_spawntimemax',
  anim_progress: 'spawn_animprogress', state: 'spawn_state', flags: 'spawn_flags', visibility_mod: 'spawn_visibility_mod' };

export class AddPanel {
  constructor({ panels, placement, view }) {
    Object.assign(this, { panels, placement, view });
    this.hits = new Map();
  }

  // at: a world point to place it at once (the context menu's "Add a game object here"), else the placement mode.
  open({ at = null } = {}) {
    this.at = at;
    const panel = this.panels.open(PANEL_ID, { title: 'Add a game object' });
    panel.show([{
      title: 'Template',
      note: at !== null ? 'Choose a template: it is placed where you right-clicked, facing the camera.'
        : 'Choose a template, then left-click places it · Shift+click places and keeps going · Esc cancels.',
      rows: [['Search', { text: 'Click to search by name or entry', muted: true, edit: {
        kind: 'search', placeholder: 'Template name or entry', autoOpen: true,
        search: async (text) => (await searchTemplates(text)).map((hit) => {
          this.hits.set(hit.entry, hit);
          return { value: hit.entry, label: `${hit.entry} ${hit.name} · ${hit.type_name}` };
        }),
        commit: (item) => this.choose(this.hits.get(item.value)),
      } }]],
    }]);
  }

  async choose(hit) {
    const response = await fetch(`/api/gameobject-templates/${hit.entry}/new-spawn?map=${this.view.map.id}&id=-1`);
    const detail = await response.json();
    const columns = { ignored: detail.spawn.ignored ? 1 : 0, spawn_rotation0: 0, spawn_rotation1: 0,
      spawn_rotation2: 0, spawn_rotation3: 0 };
    for (const [from, to] of Object.entries(SPAWN_COLUMNS)) columns[to] = detail.spawn[from];
    if (this.at !== null) {
      const at = this.at;
      this.at = null;
      this.panels.close(PANEL_ID);
      this.placement.placeAt({ hit, columns, name: hit.name }, at);
      return;
    }
    this.placement.start({ hit, columns, name: hit.name });
  }
}
