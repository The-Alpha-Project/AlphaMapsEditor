// The Path tab of an NPC's panel (group movement and events, step 1; before it, a path point had a panel of its
// own): the NPC's path as the draft has it, its points, the selected point and the path tools. Plain data for
// panels/panel_sections.js through the spawn inspector (inspector/spawn_inspector.js, inspector/npc_sections.js).
//   Path      a summary: points, one round's length and time, whose it is (its own, or its NPC type's), what the
//             path check found; actions: Add points (N), Put all points on the ground, Reverse, Remove path. An NPC
//             without a path: Give a path (the same as N on its panel).
//   Point N   only while a point of this NPC's path is selected (a click on it in the 3D view or the map, or in the
//             list below): set apart. Stop here (a time: "10 s", "1 min", 0 or "no"; presets as buttons), While
//             stopped, faces (used only when it stops, as alpha-core turns: WaypointMovement._should_use_facing),
//             At this point, play (an emote: alpha-core plays it on arrival and pauses the walk; another kind of
//             script is shown, kept), its position, and what the path check found at it and on its leg to the next
//             (paths/path_checks.js); actions Duplicate, Add points after it, Delete.
//   Points    every point in walking order, its stop and what it plays: a click selects it.
//   then the panel's extra sections (the Wowhead reference, wowhead/wowhead_reference.js).
// Every change is one undo step through the path editor (paths/path_editor.js), so Save, undo and the play lock
// work as for any edit. The selected point's NPC panel shows this tab (edits/selection.js); another tab, or another
// panel focused, ends the point's selection.
//
//   const pathTab = new PathTab({ editor, paths, scripts, inspector, changes, checks })
//   pathTab.tab(spawnId, { stored, movement, pathActions, extra }) -> {count, problem, dirty, sections}
//       stored    the detail's path summary (detail.movement.path), shown while its tiles' paths are not loaded
//       movement  the spawn's movement type as the draft has it (2: walks a path)
//   pathTab.prepare('stop')   the selected point's Stop here opens ready to type (the context menu's "Stop for…")

import { formatFacing, formatDuration, parseDuration, parseFacing } from '../panels/units.js';
import { keymap } from '../input/keymap.js';
import { PATH_OWNERS } from './path_draft.js';

export const STOP_PRESETS = [[0, 'No stop'], [5000, '5 s'], [10000, '10 s'], [30000, '30 s'], [60000, '1 min']];
const NO_TURN = new Set([0, 100]);   // alpha-core: these orientations mean "do not turn"
const FULL_TURN = Math.PI * 2;       // north, stored so (0 is "do not turn")
const WALK_SPEED = 2.5;
const WAYPOINTS = 2;
const WHOSE = { guid: 'its own', entry: 'shared by its NPC type', special: 'a special path (read only)' };

export class PathTab {
  constructor({ editor, paths, scripts, inspector, changes, checks = null }) {
    Object.assign(this, { editor, paths, scripts, inspector, changes, checks });
    this.ready = null;
    editor.onSelect(() => inspector.showKind('c'));
    const tick = () => {   // the draft's paths, the script names and the checks may come later
      const signature = `${paths.version}|${scripts.version}|${checks === null ? 0 : checks.version}`;
      if (signature !== this.seen) { this.seen = signature; inspector.showKind('c'); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  prepare(field) {
    this.ready = field;
    this.inspector.showKind('c');
  }

  tab(spawnId, { stored = null, movement = WAYPOINTS, pathActions = [], extra = [] } = {}) {
    const path = this.paths.pathOf(spawnId);
    const report = (lines) => this.editor.report(lines);
    const key = (id) => keymap.binding(id);
    if (path === null || path.points.length === 0) {
      const section = stored === null
        ? { title: 'Path', summary: movement === WAYPOINTS ? 'Walks a path, but has none yet.' : 'Walks no path.',
          actions: [{ label: 'Give a path', key: key('path.new_node'), title: 'Starts its own path at its spawn point; '
            + 'every click drops a point until Enter or Esc', edits: true, run: () => report(this.editor.startNew()) }],
          rows: [] }
        : { title: 'Path', summary: `${stored.points} point${stored.points === 1 ? '' : 's'} · ${WHOSE[stored.source]}`,
          note: 'Its points show once the map around it is loaded.', rows: [] };
      return { count: stored === null ? null : stored.points, problem: null, dirty: false, sections: [section, ...extra] };
    }
    const selected = this.editor.selected !== null && this.editor.selected.spawn === spawnId ? this.editor.selected : null;
    const all = this.paths.allNodes(path.owner, path.key);
    const carried = path.owner === null ? new Set() : this.paths.carried(path.owner, path.key);
    const shown = all.filter((node) => !carried.has(node[0]));
    const checked = this.checks === null ? null : this.checks.of(spawnId);
    const sections = [this.pathSection(spawnId, path, shown, checked, movement, pathActions)];
    if (selected !== null) {
      const ready = this.ready;
      this.ready = null;
      sections.push(this.pointSection(selected, all, shown, ready));
    }
    sections.push(this.pointList(spawnId, path, shown, selected), ...extra);
    const dirty = path.owner !== null && this.changes.pending().some((field) => field.owner === path.owner
      && field.key === path.key);
    const problem = checked === null || checked.count === 0 ? null
      : `${checked.count} problem${checked.count === 1 ? '' : 's'} on the path`;
    return { count: shown.length, problem, dirty, sections };
  }

  pathSection(spawnId, path, shown, checked, movement, pathActions) {
    let length = 0;
    for (let i = 0; i < shown.length && shown.length > 1; i += 1) {
      const [a, b] = [shown[i], shown[(i + 1) % shown.length]];
      length += Math.hypot(b[1] - a[1], b[2] - a[2], b[3] - a[3]);
    }
    const stops = shown.reduce((sum, n) => sum + n[5] / 1000
      + (this.scripts.emoteOf(n[7]) ? Math.max(0, this.scripts.pauseSeconds - n[5] / 1000) : 0), 0);
    const round = length / WALK_SPEED + stops;
    const whose = path.owner === PATH_OWNERS.entry ? `shared by its NPC type (entry ${path.key}): Save asks first`
      : path.owner === null ? WHOSE.special : WHOSE.guid;
    const report = (lines) => this.editor.report(lines);
    const readOnly = path.owner === null;
    const actions = [
      { label: 'Add points', key: keymap.binding('path.new_node'), disabled: readOnly, edits: true,
        title: 'After the selected point, else after the last; every click drops one until Enter or Esc',
        run: () => report(this.editor.startNew()) },
      { label: 'Put all points on the ground', disabled: readOnly, edits: true,
        title: 'Each point onto the floor nearest its height (one undo step)',
        run: () => report(this.editor.groundPath(spawnId)) },
      { label: 'Reverse', disabled: readOnly, edits: true,
        title: 'It walks the same points the other way round (one undo step)',
        run: () => report(this.editor.reversePath(spawnId)) },
      ...pathActions.map((action) => ({ ...action, edits: true })),
    ];
    const rows = [
      ['Points', `${shown.length}, round and round`],
      ['One round', `${Math.round(length)} yd · about ${formatDuration(round)} walking`],
      ['Whose', whose],
    ];
    if (movement !== WAYPOINTS) {
      rows.push(['Walked', { text: 'only by scripts: Movement is not "Walks a path"', muted: true,
        title: 'Set Movement to "Walks a path" on the Overview tab for it to walk this' }]);
    }
    if (checked !== null) {
      rows.push(['Check', checked.count === 0 ? { text: 'nothing found', muted: true,
        title: 'Floors, water, slopes and walls, from what is loaded' }
        : { text: `${checked.count} problem${checked.count === 1 ? '' : 's'}: the red marks on the path`,
          title: 'Points far from a floor or under water, legs too steep or through a wall (from what is loaded)' }]);
    }
    return { title: 'Path', actions, rows };
  }

  pointSection(node, all, shown, ready) {
    const editor = this.editor;
    const report = (lines) => editor.report(lines);
    const item = all.find((n) => n[0] === node.point);
    if (item === undefined) return { title: 'Point', current: true, rows: [], empty: 'This point is gone.' };
    const [, x, y, z, orientation, wait, , script] = item;
    const readOnly = node.owner === null ? 'A special path (creature_movement_special) is read only' : null;
    const key = (id) => keymap.binding(id);
    const index = shown.findIndex((n) => n[0] === node.point);
    const actions = [
      { label: 'Duplicate', key: key('spawn.copy'), edits: true, run: () => report(editor.duplicateNode(node)),
        disabled: readOnly !== null },
      { label: 'Add points after it', key: key('path.new_node'), edits: true, run: () => report(editor.startNew()),
        disabled: readOnly !== null },
      { label: 'Delete', key: key('spawn.delete'), danger: true, edits: true, run: () => report(editor.deleteNode(node)),
        disabled: readOnly !== null },
    ];
    const editable = (cell) => (readOnly === null ? cell : { text: cell.text, readOnly });
    const turns = !NO_TURN.has(orientation);
    const rows = [
      ['Stop here', editable({ text: wait > 0 ? formatDuration(wait / 1000) : 'no stop', title: `waittime ${wait} ms`,
        edit: { kind: 'text', value: wait > 0 ? formatDuration(wait / 1000) : '0', placeholder: '10 s, 1 min, or 0',
          parse: parseStop, autoOpen: ready === 'stop', commit: (ms) => report(editor.setStop(node, ms)) } })],
      ['', readOnly !== null ? '' : { choice: { value: STOP_PRESETS.some(([ms]) => ms === wait) ? wait : null,
        options: STOP_PRESETS.map(([ms, label]) => ({ value: ms, label })),
        commit: (ms) => report(editor.setStop(node, ms)) } }],
      ['While stopped, faces', editable({ text: turns ? formatFacing(orientation) : 'the way it came',
        muted: wait === 0, title: wait === 0 ? 'Used only when it stops here (alpha-core)' : `orientation ${orientation}`,
        edit: { kind: 'text', value: turns ? String(Math.round(facingOf(orientation))) : '',
          placeholder: 'east, 263, or "no" (does not turn)', parse: parseTurn,
          commit: (radians) => report(editor.setFacing(node, radians)) } })],
      ['At this point, play', this.emoteCell(node, script, readOnly, report)],
      ['Position', editable({ text: `${x.toFixed(1)} · ${y.toFixed(1)} · ${z.toFixed(1)} yd`, title: `x ${x}, y ${y}, z ${z}`,
        edit: { kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'],
          commit: (values) => report(editor.updateNode(node, { position: values }, 'move')) } })],
    ];
    const problems = this.checks === null ? [] : this.checks.problemsAt(node);
    for (const problem of problems) rows.push([problem.label, { text: problem.text, title: problem.title }]);
    return { title: `Point ${index + 1} of ${shown.length}`, current: true, actions, rows };
  }

  pointList(spawnId, path, shown, selected) {
    const rows = shown.map((n, i) => {
      const [point, , , , , wait, , script] = n;
      const parts = [];
      if (wait > 0) parts.push(`stops ${formatDuration(wait / 1000)}`);
      const emote = this.scripts.emoteOf(script);
      if (emote) parts.push(`plays ${this.scripts.name(emote)}`);
      else if (script) parts.push(`script ${script}`);
      return [`${i + 1}`, { text: parts.length === 0 ? 'walks on' : parts.join(' · '), muted: parts.length === 0,
        current: selected !== null && selected.point === point,
        pick: () => this.editor.select(this.editor.findNode(path.owner, path.key, spawnId, point)) }];
    });
    return { title: 'Points', aside: 'a click selects one', rows };
  }

  emoteCell(node, script, readOnly, report) {
    const summary = this.scripts.summary(script);
    const emote = summary === null ? null : summary.emote;
    const pause = this.scripts.pauseSeconds;
    const why = `alpha-core plays it when the NPC gets here and pauses its walk ${pause} s (creature_movement_scripts)`;
    if (script && summary === null) return { text: `script ${script}…`, muted: true };
    if (script && emote === null) {
      return { text: `Runs script ${script} (${summary.commands} command${summary.commands === 1 ? '' : 's'}): kept as it is`,
        readOnly: 'Only a script that plays one emote is edited here; others are kept as they are' };
    }
    const options = [{ value: 0, label: 'Nothing' }, ...this.scripts.oneOff.map(([value, label]) => ({ value, label }))];
    const cell = { text: emote === null ? 'nothing' : this.scripts.name(emote), title: why,
      ...(emote === null ? {} : { id: emote }) };
    if (readOnly !== null) return { ...cell, readOnly };
    return { ...cell, edit: { kind: 'select', value: emote ?? 0, options,
      commit: (value) => report(this.editor.setEmote(node, Number(value))) } };
  }
}

// "10 s", "1 min", "0" or "no": milliseconds.
function parseStop(text) {
  const raw = String(text).trim().toLowerCase();
  if (['', 'no', 'none', 'no stop'].includes(raw)) return { value: 0 };
  const found = parseDuration(raw);
  if (found.error) return found;
  if (found.value < 0) return { error: 'A stop is not negative.' };
  if (found.value > 4294967) return { error: 'At most 49 days.' };
  return { value: found.value * 1000 };
}

// A facing, or "no": 0 (does not turn). North is stored as a full turn, since 0 means "does not turn".
function parseTurn(text) {
  const raw = String(text).trim().toLowerCase();
  if (['', 'no', 'none', 'the way it came'].includes(raw)) return { value: 0 };
  const found = parseFacing(raw);
  if (found.error) return found;
  return { value: found.value < 1e-4 ? FULL_TURN : found.value };
}

function facingOf(radians) {
  return ((((radians * 180) / Math.PI) % 360) + 360) % 360;
}
