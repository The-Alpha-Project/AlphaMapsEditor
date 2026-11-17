// The minimap's work layers (minimap/minimap_layers.js): what the editor is doing, from its owners.
//   Selected and open objects   live: a ring in inspector.highlight_color around every game object with an
//                               open panel (inspector/spawn_inspector.js), stronger for the focused one (on)
//   Unsaved changes             live: an amber diamond (the panels' pending colour) at every game object spawn
//                               the change set (edits/change_set.js) holds a pending field for, at its draft
//                               position; new spawns too (on)
//   Data issues                 a red cross at every case of the issues log (issues/data_issues.js) that names a
//                               spawn ('c<id>', 'g<id>') or a place on this map (detail.at) (off)
// Positions of spawns not open in a panel come from the map's overview (every spawn as a point).

import { dataIssues } from '../../issues/data_issues.js';

const PENDING_COLOR = '#ffd479';   // styles.css .editable.pending
const ISSUE_COLOR = '#ff4d4d';
const OWNER = 'gameobject';

export function registerWorkLayers(layers, { inspector, changes, settings }) {
  layers.register({ id: 'work.selection', group: 'Work', label: 'Selected and open objects', initial: true,
    live: true, draw: (frame) => drawSelection(frame, inspector, settings) });
  if (changes !== null) {
    layers.register({ id: 'work.unsaved', group: 'Work', label: 'Unsaved changes', initial: true, live: true,
      swatch: PENDING_COLOR, draw: (frame) => drawUnsaved(frame, changes, inspector) });
  }
  layers.register({ id: 'work.issues', group: 'Work', label: 'Data issues', initial: false, swatch: ISSUE_COLOR,
    version: () => dataIssues.size, draw: drawIssues });
}

function onThisMap(frame, mapId) {
  return frame.world.map.ids.includes(mapId);
}

function draftPosition(changes, key, base) {
  const value = (column, fallback) => {
    const found = changes === null ? undefined : changes.valueOf(OWNER, key, column);
    return found === undefined ? fallback : found.value;
  };
  return { x: value('spawn_positionX', base?.x), y: value('spawn_positionY', base?.y) };
}

function drawSelection(frame, inspector, settings) {
  const color = String(settings.value('inspector.highlight_color'));
  const focused = inspector.selected === null ? null : inspector.selected.key;
  const context = frame.context;
  for (const item of inspector.open.values()) {
    if (item.detail === null || !onThisMap(frame, item.detail.map)) continue;
    const [bx, by] = item.detail.position;
    const { x, y } = item.kind === 'g' ? draftPosition(inspector.changes, item.id, { x: bx, y: by }) : { x: bx, y: by };
    if (!frame.inView(x, y)) continue;
    const [sx, sy] = frame.toScreen(x, y);
    const strong = item.key === focused || item.hovered;
    context.globalAlpha = strong ? 1 : 0.6;
    context.lineWidth = strong ? 2.5 : 1.5;
    context.strokeStyle = 'rgba(0, 0, 0, .8)';
    context.beginPath();
    context.arc(sx, sy, strong ? 8 : 6.5, 0, Math.PI * 2);
    context.stroke();
    context.strokeStyle = color;
    context.lineWidth -= 1;
    context.stroke();
  }
  context.globalAlpha = 1;
}

function drawUnsaved(frame, changes, inspector) {
  const keys = new Set();
  for (const field of changes.pending()) if (field.owner === OWNER) keys.add(field.key);
  if (keys.size === 0) return;
  const overview = frame.data('overview');
  const context = frame.context;
  context.lineWidth = 2;
  for (const key of keys) {
    const open = inspector.open.get(`g${key}`);
    let base = null;
    if (open !== undefined && open.detail !== null) {
      if (!onThisMap(frame, open.detail.map)) continue;
      base = { x: open.detail.position[0], y: open.detail.position[1] };
    } else if (key < 0) {
      const map = changes.valueOf(OWNER, key, 'spawn_map');
      if (map === undefined || !onThisMap(frame, map.value)) continue;
    } else {
      const point = overview === null ? undefined : overview.byId.gameobject.get(key);
      if (point === undefined) continue;   // on another map (or not loaded yet)
      base = { x: point.x, y: point.y };
    }
    const { x, y } = draftPosition(changes, key, base);
    if (x === undefined || y === undefined || !frame.inView(x, y)) continue;
    const [sx, sy] = frame.toScreen(x, y);
    context.beginPath();
    context.moveTo(sx, sy - 7);
    context.lineTo(sx + 7, sy);
    context.lineTo(sx, sy + 7);
    context.lineTo(sx - 7, sy);
    context.closePath();
    context.strokeStyle = 'rgba(0, 0, 0, .8)';
    context.lineWidth = 3.5;
    context.stroke();
    context.strokeStyle = PENDING_COLOR;
    context.lineWidth = 2;
    context.stroke();
  }
}

function describeIssue(issue) {
  return { color: ISSUE_COLOR, name: issue.kind.replaceAll('_', ' '), detail: `Data issue · ${issue.key}` };
}

function drawIssues(frame) {
  const overview = frame.data('overview');
  const map = frame.world.map;
  const context = frame.context;
  context.strokeStyle = ISSUE_COLOR;
  context.lineWidth = 2;
  for (const issue of dataIssues.values()) {
    let at = null;
    const spawn = /^([cg])(\d+)$/.exec(issue.key);
    if (spawn !== null && overview !== null) {
      const point = overview.byId[spawn[1] === 'c' ? 'creature' : 'gameobject'].get(Number(spawn[2]));
      if (point !== undefined) at = point;
    } else if (issue.detail && Array.isArray(issue.detail.at)) {
      const prefix = String(issue.key).split(':')[0];
      if (prefix === String(map.id) || prefix === map.key) at = { x: issue.detail.at[0], y: issue.detail.at[1] };
    }
    if (at === null || !frame.inView(at.x, at.y)) continue;
    const [sx, sy] = frame.toScreen(at.x, at.y);
    context.beginPath();
    context.moveTo(sx - 5, sy - 5);
    context.lineTo(sx + 5, sy + 5);
    context.moveTo(sx + 5, sy - 5);
    context.lineTo(sx - 5, sy + 5);
    context.stroke();
    frame.hoverable(sx, sy, issue, describeIssue);
  }
}
