// An NPC moved, and its own path (path tools, 2026-12-11): alpha-core walks a waypoint NPC from its spawn point to its
// path's points, so an NPC moved away from its path walks back to it. The setting edit.npc_moves_path says what a
// move does with the NPC's own path (creature_movement):
//   ask      (the default) the path stays; the command output offers "Move its path along too" (a click moves
//            it by the same amount, one undo step of its own)
//   always   the path moves by the same amount in the same undo step (through the change set's expander: a drag,
//            the nudge keys, a typed position, the map, putting down a carried NPC, all the same)
//   never    the path stays and nothing is said
// A path the NPC's type shares (creature_movement_template) never moves with one of its spawns.
//
//   new PathFollow({ changes, paths, settings, inspector, report })

import { error, info } from '../commands/commands.js';
import { PATH_OWNERS, POINTS } from './path_draft.js';

const AXES = ['position_x', 'position_y', 'position_z'];
const round = (value) => Number(value.toFixed(4));

export class PathFollow {
  constructor({ changes, paths, settings, inspector, report }) {
    Object.assign(this, { changes, paths, settings, inspector, report });
    this.offers = new Map();   // spawn -> {delta: [dx, dy, dz], at: [x, y, z] where the NPC stood when offered}
    changes.addExpander((list, { preview }) => this.expand(list, preview));
  }

  mode() {
    const value = this.settings.value('edit.npc_moves_path');
    return value === 'always' || value === 'never' ? value : 'ask';
  }

  expand(list, preview) {
    const moves = new Map();   // spawn -> [dx, dy, dz]
    const touched = new Set(list.filter((change) => change.owner === PATH_OWNERS.guid).map((change) => change.key));
    for (const change of list) {
      const axis = change.owner === 'creature' ? AXES.indexOf(change.field) : -1;
      if (axis < 0 || typeof change.from !== 'number' || typeof change.to !== 'number') continue;
      if (touched.has(change.key)) continue;   // the edit sets the path itself (a copy, a delete)
      if (!moves.has(change.key)) moves.set(change.key, [0, 0, 0]);
      moves.get(change.key)[axis] = change.to - change.from;
    }
    const mode = this.mode();
    const more = [];
    for (const [spawn, delta] of moves) {
      if (delta.every((d) => Math.abs(d) < 1e-4)) continue;
      const path = this.paths.pathOf(spawn);
      if (path === null || path.owner !== PATH_OWNERS.guid || path.points.length === 0) continue;
      if (mode === 'always') more.push(this.shifted(path, delta));
      else if (mode === 'ask' && !preview) this.offer(spawn, delta, list);
    }
    return more;
  }

  shifted(path, delta) {
    const nodes = this.paths.allNodes(path.owner, path.key);
    const to = nodes.map((item) => [item[0], round(item[1] + delta[0]), round(item[2] + delta[1]), round(item[3] + delta[2]),
      ...item.slice(4)]);
    return { owner: path.owner, key: path.key, field: POINTS, from: nodes, to };
  }

  // After the move is in the draft: one line with a click that moves the path too (moves since add up).
  offer(spawn, delta, list) {
    const old = this.offers.get(spawn);
    const total = old === undefined ? delta : old.delta.map((d, i) => d + delta[i]);
    const at = AXES.map((axis) => list.find((change) => change.key === spawn && change.field === axis)?.to);
    this.offers.set(spawn, { delta: total, at });
    if (old !== undefined) return;   // the line is out already; its click takes the new total
    setTimeout(() => {
      const name = this.inspector.nameOf(`c${spawn}`) || `NPC ${spawn}`;
      this.report([{ ...info(`${name} moved; its path stayed where it was. Click here to move its path along too `
        + '(setting edit.npc_moves_path: ask, always or never).'), action: () => this.report(this.apply(spawn)) }]);
    }, 0);
  }

  apply(spawn) {
    const offer = this.offers.get(spawn);
    this.offers.delete(spawn);
    if (offer === undefined) return [info('Its path has moved along already.')];
    const now = AXES.map((axis) => this.changes.valueOf('creature', spawn, axis)?.value);
    if (now.some((value, i) => offer.at[i] !== undefined && value !== offer.at[i])) {
      return [error('The NPC moved again or the move was undone since: its path stays. Move the NPC once more.')];
    }
    const path = this.paths.pathOf(spawn);
    if (path === null || path.owner !== PATH_OWNERS.guid) return [error('It has no path of its own now.')];
    if (!this.changes.edit([this.shifted(path, offer.delta)], `move NPC ${spawn}'s path along`)) {
      return [error(this.changes.locked !== null ? `${this.changes.locked}.` : 'The path could not be moved.')];
    }
    const yards = Math.hypot(...offer.delta);
    return [info(`Its path moved ${yards.toFixed(1)} yd along - Ctrl+Z undoes.`)];
  }
}
