// Add an NPC or a game object (step 4.5a; NPCs edit UI step 3): the toolbar's Add opens this standard panel; it
// says which kind (two buttons, the last one chosen kept), and its search finds an NPC type or a game object
// template by name or entry (lazy search). Choosing one starts the placement (edits/placement.js) with the new
// spawn's columns at the app's defaults (GET /api/creature-templates/<entry>/new-spawn: app/spawns/creatures/
// owner.py NEW_SPAWN_DEFAULTS; GET /api/gameobject-templates/<entry>/new-spawn: app/spawns/gameobjects/owner.py
// NEW_SPAWN_DEFAULTS), facing the camera.
//
//   const adder = new AddPanel({ panels, placement, view })
//   adder.open({ at, kind })   at: a world point (the context menu): placed there at once when one is chosen;
//                              kind: 'c' (NPC) or 'g' (game object), else the last one chosen
// The search is ready to type when the panel opens.

import { searchReferences, searchTemplates } from './edit_api.js';
import { npcHit } from '../inspector/spawn_inspector.js';

const PANEL_ID = 'add-spawn';
const SPAWN_COLUMNS = { respawn_min: 'spawn_spawntimemin', respawn_max: 'spawn_spawntimemax',
  anim_progress: 'spawn_animprogress', state: 'spawn_state', flags: 'spawn_flags', visibility_mod: 'spawn_visibility_mod' };
const KINDS = { c: 'an NPC', g: 'a game object' };
const NOT_COPIED = new Set(['spawn_id', 'map', 'position_x', 'position_y', 'position_z', 'orientation']);

export class AddPanel {
  constructor({ panels, placement, view }) {
    Object.assign(this, { panels, placement, view });
    this.hits = new Map();
    this.kind = 'g';
    this.at = null;
  }

  // at: a world point to place it at once (the context menu's "Add an NPC here"), else the placement mode.
  open({ at = null, kind = this.kind } = {}) {
    this.at = at;
    this.kind = kind;
    const panel = this.panels.open(PANEL_ID, { title: `Add ${KINDS[kind]}` });
    const npc = kind === 'c';
    panel.show([{
      title: null,
      note: at !== null ? `Choose ${npc ? 'its NPC type' : 'a template'}: it is placed where you right-clicked, facing `
        + 'the camera.' : `Choose ${npc ? 'its NPC type' : 'a template'}, then left-click places it · Shift+click `
        + 'places and keeps going · Esc cancels.',
      rows: [
        ['Add', { choice: { value: kind, options: [{ value: 'c', label: 'NPC' }, { value: 'g', label: 'Game object' }],
          commit: (value) => this.open({ at, kind: value }) } }],
        ['Search', { text: 'Click to search by name or entry', muted: true, edit: {
          kind: 'search', placeholder: npc ? 'NPC type name or entry' : 'Template name or entry', autoOpen: true,
          search: npc ? (text) => this.searchNpcs(text) : (text) => this.searchObjects(text),
          commit: (item) => (npc ? this.chooseNpc(item) : this.choose(this.hits.get(item.value))),
        } }],
      ],
    }]);
  }

  async searchObjects(text) {
    return (await searchTemplates(text)).map((hit) => {
      this.hits.set(hit.entry, hit);
      return { value: hit.entry, label: `${hit.entry} ${hit.name} · ${hit.type_name}` };
    });
  }

  async searchNpcs(text) {
    return (await searchReferences('creature', text)).map((hit) => ({ value: hit.id, label: `${hit.id} ${hit.label}` }));
  }

  async chooseNpc(item) {
    const entry = item.value;
    const response = await fetch(`/api/creature-templates/${entry}/new-spawn?map=${this.view.map.id}&id=-1`);
    if (!response.ok) return;
    const detail = await response.json();
    const columns = {};
    for (const [column, value] of Object.entries(detail.values.spawn)) if (!NOT_COPIED.has(column)) columns[column] = value;
    const hit = await npcHit(entry, columns);
    if (hit === null) return;
    const name = detail.values.template?.name || `NPC ${entry}`;
    this.place({ kind: 'c', hit, columns, name });
  }

  async choose(hit) {
    const response = await fetch(`/api/gameobject-templates/${hit.entry}/new-spawn?map=${this.view.map.id}&id=-1`);
    const detail = await response.json();
    const columns = { ignored: detail.spawn.ignored ? 1 : 0, spawn_rotation0: 0, spawn_rotation1: 0,
      spawn_rotation2: 0, spawn_rotation3: 0 };
    for (const [from, to] of Object.entries(SPAWN_COLUMNS)) columns[to] = detail.spawn[from];
    this.place({ kind: 'g', hit, columns, name: hit.name });
  }

  place(spec) {
    if (this.at !== null) {
      const at = this.at;
      this.at = null;
      this.panels.close(PANEL_ID);
      this.placement.placeAt(spec, at);
      return;
    }
    this.placement.start(spec);
  }
}
