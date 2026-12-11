// The Group tab of an NPC's panel (group movement and events, step 1: shown, read only; editing is step 2): its
// formation as alpha-core keeps it in creature_groups (GET /api/creatures/<spawn id>, detail.movement.group,
// app/spawns/creatures/movement.py). Plain data for panels/panel_sections.js; no elements here.
//
//   groupTab(detail, { pick }) -> {count, problem, sections}
//       count     the group's size (leader and members), or null without a group
//       problem   why the tab has a red dot (members that no longer exist), or null
//       pick(spawnId)   a click on the leader or a member: that NPC's panel opens on its Group tab
//
// alpha-core (CreatureGroupManager): each member stands `dist` yards from its leader at `angle` from the leader's
// facing (anticlockwise: 0 ahead, a quarter turn left); an angle above 2π is read as degrees. The group's flags:
// 0x01 the members walk the leader's path in formation, 0x02 they fight together, 0x04 they return together after
// a fight, 0x08 they respawn together. Only the leader's own path and its point scripts run.

export const GROUP_FLAGS = [[0x01, 'walk the leader\'s path in formation'], [0x02, 'fight together'],
  [0x04, 'return together after a fight'], [0x08, 'respawn together']];
const SIDES = ['ahead', 'ahead-left', 'left', 'behind-left', 'behind', 'behind-right', 'right', 'ahead-right'];
const WHY = {
  readOnly: 'creature_groups: editing comes in the next step (formation editing)',
  gone: 'creature_groups names a spawn that is not in spawns_creatures (a data issue: alpha-core skips it)',
};

export function groupTab(detail, { pick = null } = {}) {
  const id = detail.id;
  const group = detail.movement.group;
  if (group === null) {
    return { count: null, problem: null, sections: [{ title: 'Group', summary: 'Not in a group: it moves on its own.',
      actions: [{ label: 'Make a group', disabled: true, title: WHY.readOnly }], rows: [] }] };
  }
  const leads = group.leader === id;
  const named = (spawn, name) => `${name || 'NPC'} · ${spawn}`;
  const link = (spawn, text, extra = {}) => (pick === null || spawn === id ? { text, ...extra }
    : { text, pick: () => pick(spawn), title: 'Open its panel on the Group tab', ...extra });
  const rows = [['Leader', group.leader_exists
    ? link(group.leader, named(group.leader, group.leader_name), { current: leads })
    : { text: `spawn ${group.leader} (gone)`, muted: true, title: WHY.gone }]];
  const gone = [];
  for (const member of group.members) {
    if (!member.exists) { gone.push(member); continue; }
    rows.push([member.name || 'NPC', link(member.spawn, `${placeWords(member)} · ${member.spawn}`,
      { current: member.spawn === id, title: `dist ${member.distance}, angle ${member.angle}, flags ${member.flags}` })]);
  }
  const flags = GROUP_FLAGS.filter(([bit]) => group.flags & bit).map(([, words]) => words);
  const unknown = group.flags & ~0x0f;
  if (unknown) flags.push(`flags 0x${unknown.toString(16)}`);
  rows.push(['Together they', { text: flags.length === 0 ? 'only stand together' : flags.join(', '),
    title: `creature_groups.flags, all rows together: 0x${group.flags.toString(16)}`, readOnly: WHY.readOnly }]);
  const size = group.members.filter((member) => member.exists).length + (group.leader_exists ? 1 : 0);
  const sections = [{ title: 'Formation', aside: `${size} in the group`, summary: summaryOf(group, id), rows }];
  let problem = null;
  if (gone.length > 0 || !group.leader_exists) {
    const lines = gone.map((member) => [`Spawn ${member.spawn}`, { text: 'no longer exists', readOnly: WHY.gone }]);
    if (!group.leader_exists) lines.unshift([`Leader ${group.leader}`, { text: 'no longer exists', readOnly: WHY.gone }]);
    problem = `${lines.length} member${lines.length === 1 ? '' : 's'} no longer exist${lines.length === 1 ? 's' : ''}`;
    sections.push({ title: 'Problems', rows: lines });
  }
  return { count: size, problem, sections };
}

function summaryOf(group, id) {
  const others = group.members.filter((member) => member.exists).length;
  if (group.leader === id) {
    return `Leads ${others} other${others === 1 ? '' : 's'}${group.moving ? ', who walk its path in formation' : ''}.`;
  }
  return `Follows ${group.leader_name || `NPC ${group.leader}`}${group.moving ? ' on its path' : ''}.`;
}

// "3 yd behind-left": where a member stands from its leader, by the leader's facing.
export function placeWords(member) {
  const radians = Math.abs(member.angle) > Math.PI * 2 ? (member.angle * Math.PI) / 180 : member.angle;
  const turn = (((radians / (Math.PI * 2)) % 1) + 1) % 1;
  const side = SIDES[Math.round(turn * 8) % 8];
  const yards = Math.round(member.distance * 10) / 10;
  return yards === 0 ? 'on the leader' : `${yards} yd ${side}`;
}
