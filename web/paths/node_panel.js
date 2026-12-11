// A path point's panel (step 4, edit UI step 4): opens when a point is selected (a click on it, or one just
// dropped) and follows the draft; closes when no point is selected. The same panel layout as the spawns'
// (panels/panel_sections.js): the title, an action bar, then
//   Stop      Stop here (a time: "10 s", "1 min", 0 or "no" for none; presets as buttons), While stopped, faces (only
//             used when it stops, as alpha-core turns: WaypointMovement._should_use_facing), At this point, play
//             (an emote: alpha-core plays it on arrival and pauses the walk; another kind of script is shown, kept)
//   Path      a summary: points, length, one round, who walks it (its own, or its NPC type's: N spawns)
//   Place     the point's position (x, y, z)
//   Problems  what the path check found at this point and on its leg to the next (paths/path_checks.js), only when
//             there is something; the Path section counts the whole path's and has the path tools (ground, reverse)
// Every change is one undo step through the path editor (paths/path_editor.js), so Save, undo and the play lock
// work as for any edit.
//
//   const nodes = new NodePanel({ panels, editor, paths, scripts, inspector, changes, checks })
//   nodes.prepare('stop')     the next panel opens with Stop here ready to type (the context menu's "Stop for…")

import { formatFacing, formatDuration, parseDuration, parseFacing } from '../panels/units.js';
import { keymap } from '../input/keymap.js';
import { PATH_OWNERS } from './path_draft.js';

const PANEL_ID = 'path-node';
export const STOP_PRESETS = [[0, 'No stop'], [5000, '5 s'], [10000, '10 s'], [30000, '30 s'], [60000, '1 min']];
const NO_TURN = new Set([0, 100]);   // alpha-core: these orientations mean "do not turn"
const FULL_TURN = Math.PI * 2;       // north, stored so (0 is "do not turn")
const WALK_SPEED = 2.5;

export class NodePanel {
  constructor({ panels, editor, paths, scripts, inspector, changes, checks = null }) {
    Object.assign(this, { panels, editor, paths, scripts, inspector, changes, checks });
    this.ready = null;
    editor.onSelect(() => this.refresh());
    changes.onChange(() => this.refresh());
    const tick = () => {   // the draft's paths, the script names and the checks may come later
      const signature = `${paths.version}|${scripts.version}|${checks === null ? 0 : checks.version}`;
      if (signature !== this.seen) { this.seen = signature; this.refresh(); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  prepare(field) {
    this.ready = field;
    this.refresh();
  }

  refresh() {
    const node = this.editor.selected;
    if (node === null) {
      if (this.panels.get(PANEL_ID) !== undefined) this.panels.close(PANEL_ID);
      return;
    }
    // closed by its x: the point is no longer selected
    const panel = this.panels.get(PANEL_ID) ?? this.panels.open(PANEL_ID, { title: '',
      onClose: () => { if (this.editor.selected !== null) this.editor.select(null); } });
    const name = this.inspector.nameOf(`c${node.spawn}`) || `NPC ${node.spawn}`;
    panel.setTitle(`Point ${node.index + 1} · path of ${name}`);
    const ready = this.ready;
    this.ready = null;
    panel.show(this.sections(node, ready), { locked: this.changes.locked });
  }

  sections(node, ready) {
    const editor = this.editor;
    const report = (lines) => editor.report(lines);
    const nodes = this.paths.allNodes(node.owner, node.key);
    const item = nodes.find((n) => n[0] === node.point);
    if (item === undefined) return [{ title: null, rows: [], empty: 'This point is gone.' }];
    const [, x, y, z, orientation, wait, , script] = item;
    const readOnly = node.owner === null ? 'A special path (creature_movement_special) is read only' : null;
    const key = (id) => keymap.binding(id);
    const actions = [
      { label: 'Duplicate', key: key('spawn.copy'), run: () => report(editor.duplicateNode(node)), disabled: readOnly !== null },
      { label: 'Add points after it', key: key('path.new_node'), run: () => report(editor.startNew()),
        disabled: readOnly !== null },
      { label: 'Delete', key: key('spawn.delete'), danger: true, run: () => report(editor.deleteNode(node)),
        disabled: readOnly !== null },
    ];
    const editable = (cell) => (readOnly === null ? cell : { text: cell.text, readOnly });
    const turns = !NO_TURN.has(orientation);
    const stop = {
      title: 'Stop', summary: `Point ${node.index + 1} of ${nodes.length}`, actions,
      rows: [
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
      ],
    };
    const place = { title: 'Place', rows: [
      ['Position', editable({ text: `${x.toFixed(1)} · ${y.toFixed(1)} · ${z.toFixed(1)} yd`, title: `x ${x}, y ${y}, z ${z}`,
        edit: { kind: 'numbers', values: [x, y, z], labels: ['x', 'y', 'z'],
          commit: (values) => report(editor.updateNode(node, { position: values }, 'move')) } })],
    ] };
    const sections = [stop, this.pathSection(node, nodes), place];
    const problems = this.checks === null ? [] : this.checks.problemsAt(node);
    if (problems.length > 0) {
      sections.push({ title: 'Problems', rows: problems.map((problem) => [problem.label, { text: problem.text,
        title: problem.title }]) });
    }
    return sections;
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

  pathSection(node, nodes) {
    const carried = this.paths.carried(node.owner, node.key);
    const shown = nodes.filter((n) => !carried.has(n[0]));
    let length = 0;
    for (let i = 0; i < shown.length && shown.length > 1; i += 1) {
      const [a, b] = [shown[i], shown[(i + 1) % shown.length]];
      length += Math.hypot(b[1] - a[1], b[2] - a[2], b[3] - a[3]);
    }
    const stops = shown.reduce((sum, n) => sum + n[5] / 1000
      + (this.scripts.emoteOf(n[7]) ? Math.max(0, this.scripts.pauseSeconds - n[5] / 1000) : 0), 0);
    const round = length / WALK_SPEED + stops;
    const whose = node.owner === PATH_OWNERS.entry ? `shared by its NPC type (entry ${node.key}): Save asks first`
      : node.owner === null ? 'a special path (read only)' : 'its own';
    const report = (lines) => this.editor.report(lines);
    const readOnly = node.owner === null;
    const actions = [
      { label: 'Put all points on the ground', disabled: readOnly, title: 'Each point onto the floor nearest its height (one undo step)',
        run: () => report(this.editor.groundPath(node.spawn)) },
      { label: 'Reverse', disabled: readOnly, title: 'It walks the same points the other way round (one undo step)',
        run: () => report(this.editor.reversePath(node.spawn)) },
    ];
    const checked = this.checks === null ? null : this.checks.of(node.spawn);
    const rows = [
      ['Points', `${shown.length}, round and round`],
      ['One round', `${Math.round(length)} yd · about ${formatDuration(round)} walking`],
      ['Whose', whose],
    ];
    if (checked !== null) {
      rows.push(['Check', checked.count === 0 ? { text: 'nothing found', muted: true,
        title: 'Floors, water, slopes and walls, from what is loaded' }
        : { text: `${checked.count} problem${checked.count === 1 ? '' : 's'}: the red marks on the path`,
          title: 'Points far from a floor or under water, legs too steep or through a wall (from what is loaded)' }]);
    }
    return { title: 'Path', actions, rows };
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
