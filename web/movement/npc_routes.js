// Where a walking NPC is, as a pure function of the play clock's seconds and its route (step 3.8b): no state
// that steps from frame to frame, so an NPC that comes into view stands where it would be, and two looks at the
// same second agree. World axes (x north, y west, z up); facings are radians about z, 0 = north.
//
//   const route = waypointRoute(path, speed, emoteAt)   a type-2 spawn's path (app/spawns/creatures/movement.py);
//                                                 emoteAt(script) -> {animation, pause} | null: what a point's
//                                                 script plays (paths/point_scripts.js)
//   const route = new WanderRoute(wanderer, seed) a type-1 spawn: its schedule is drawn from a fixed seed
//   const route = new StaticRoute(position, facing)       a formation leader without a path: it stands
//   const route = new FormationRoute(leader, link, speed) a formation member (step 3.8c), from its leader's route
//   route.at(seconds) -> {x, y, z, facing, moving, emote}   emote: the animation a stopped NPC plays, or undefined
//   route.turnAt(seconds) -> {facing, previous, since}    the facing at that second, the one before it and when
//                                                          it changed (LegRoute, StaticRoute, FormationRoute)
//
// Waypoints as alpha-core walks them (WaypointMovement.py): from the spawn straight to the point nearest it,
// then on through the points in order, round and round, at `speed` yards a second; at each point it waits the
// point's wait, facing the point's orientation when it has one (not 0 or 100) and waits, else the way it came.
// A point whose script is an emote (alpha-core's EMOTE command) plays it on arrival and pauses the walk
// `pause` seconds (CreatureAI.player_interacted): the stop is the longer of the two; the emote is shown looping
// for the pause (the client plays it once, then stands).
// Wandering as alpha-core does it (WanderingMovement.py): it first rests 4-10 s, then draws how many moves to
// make (0-8; 0-2 when the radius is at most 1 yard): none rests 4-10 s again; otherwise it walks to that many
// random points in the circle around its spawn (uniform over the disc, at least 0.1 yards out), one after the
// other, and rests 4-10 s after the last; walking at 2.5 yards a second. alpha-core draws from the server's
// random generator and drops points the map rejects; here every point is taken and the draws come from a
// generator seeded per spawn (see Deviations in ARKITEKTUR), so every load shows the same walk.

export const WALK_SPEED = 2.5;   // alpha-core etc/config: Unit.Defaults.walk_speed (every creature)
export const RUN_SPEED = 7.0;    // Unit.Defaults.run_speed (waypoint walkers with the always-run flag)

export function waypointRoute(path, speed, emoteAt = () => null) {
  const [sx, sy, sz] = path.position;
  const points = path.points.map(([, x, y, z, orientation, wait, , script]) => {
    const emote = script ? emoteAt(script) : null;
    const seconds = wait / 1000;
    return { x, y, z, orientation, wait: emote === null ? seconds : Math.max(seconds, emote.pause),
      emote: emote === null ? null : emote.animation, emotePause: emote === null ? 0 : emote.pause };
  });
  let first = 0;
  points.forEach((p, i) => {
    const best = points[first];
    if (Math.hypot(p.x - sx, p.y - sy, p.z - sz) < Math.hypot(best.x - sx, best.y - sy, best.z - sz)) first = i;
  });
  const ordered = [...points.slice(first), ...points.slice(0, first)];
  let facing = path.orientation || 0;
  const leg = (from, to, start) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (Math.hypot(to.x - from.x, to.y - from.y) > 0.01) facing = Math.atan2(to.y - from.y, to.x - from.x);
    const walk = length / speed;
    const turns = to.wait > 0 && to.orientation !== 0 && to.orientation !== 100;
    return { from, to, start, arrive: start + walk, end: start + walk + to.wait, facing,
      waitFacing: turns ? to.orientation : facing };
  };
  const intro = leg({ x: sx, y: sy, z: sz }, ordered[0], 0);
  const cycle = [];
  let time = 0;
  for (let i = 0; i < ordered.length && ordered.length > 1; i += 1) {
    const next = leg(ordered[i], ordered[(i + 1) % ordered.length], time);
    cycle.push(next);
    time = next.end;
  }
  return new LegRoute(intro, cycle, time, path.orientation || 0);
}

class LegRoute {
  constructor(intro, cycle, cycleTime, startFacing) {
    Object.assign(this, { intro, cycle, cycleTime, startFacing });
  }

  at(seconds) {
    const { leg, time } = this.legOf(seconds);
    return legAt(leg, time);
  }

  turnAt(seconds) {
    const { leg, time, index, lap } = this.legOf(seconds);
    const origin = seconds - time;   // the absolute second of the leg's clock's zero
    if (time >= leg.arrive) return { facing: leg.waitFacing, previous: leg.facing, since: origin + leg.arrive };
    let previous = this.startFacing;
    if (index > 0) previous = this.cycle[index - 1].waitFacing;
    else if (index === 0) previous = lap === 0 ? this.intro.waitFacing : this.cycle[this.cycle.length - 1].waitFacing;
    return { facing: leg.facing, previous, since: origin + leg.start };
  }

  // The leg at `seconds`: {leg, time (the leg's clock), index (-1: the intro), lap}.
  legOf(seconds) {
    if (seconds < this.intro.end || this.cycle.length === 0 || this.cycleTime <= 0) {
      return { leg: this.intro, time: Math.min(seconds, this.intro.end), index: -1, lap: 0 };
    }
    const lap = Math.floor((seconds - this.intro.end) / this.cycleTime);
    const time = seconds - this.intro.end - lap * this.cycleTime;
    const index = findLeg(this.cycle, time);
    return { leg: this.cycle[index], time, index, lap };
  }
}

export class StaticRoute {
  constructor([x, y, z], facing) {
    this.place = { x, y, z, facing, moving: false };
  }

  at() {
    return this.place;
  }

  turnAt() {
    return { facing: this.place.facing, previous: this.place.facing, since: 0 };
  }
}

// A formation member as alpha-core's GroupMovement keeps it (compute_relative_position_from): `distance` yards
// (at least 0.2) from its leader at `angle` (radians; degrees when above 2 pi) from the leader's facing, at the
// leader's height plus their spawns' difference (the floor lookup finds the rest). alpha-core steps each
// member towards its slot every update, lagging a little and catching up; here the slot is exact, except:
//   start  it walks from its spawn into its slot first, at `speed` (the leader's speed)
//   turn   when the leader's facing changes the slots swing round: the member walks straight across from the
//          old slot to the new one at `speed` (no jump)
// It faces the leader's facing, as alpha-core turns a member that has stopped to its leader's orientation.
export class FormationRoute {
  // leader: a route with at() and turnAt(); link: the API's formation link.
  constructor(leader, link, speed) {
    this.leader = leader;
    this.speed = speed;
    this.distance = Math.max(0.2, link.distance);
    this.angle = Math.abs(link.angle) > Math.PI * 2 ? link.angle * Math.PI / 180 : link.angle;
    const [x, y, z] = link.member_position;
    this.spawn = { x, y, z };
    this.rise = z - link.leader_position[2];
    const first = this.slot(leader.at(0), leader.turnAt(0).facing);
    this.startTime = Math.hypot(first.x - x, first.y - y, first.z - z) / speed;
    this.startFacing = Math.hypot(first.x - x, first.y - y) > 0.01 ? Math.atan2(first.y - y, first.x - x) : null;
  }

  slot(leader, facing) {
    return { x: leader.x + this.distance * Math.cos(this.angle + facing),
      y: leader.y + this.distance * Math.sin(this.angle + facing), z: leader.z + this.rise };
  }

  at(seconds) {
    const leader = this.leader.at(seconds);
    const turn = this.leader.turnAt(seconds);
    let place = this.slot(leader, turn.facing);
    let moving = leader.moving;
    let facing = leader.facing;
    const turned = Math.atan2(Math.sin(turn.facing - turn.previous), Math.cos(turn.facing - turn.previous));
    const across = 2 * this.distance * Math.abs(Math.sin(turned / 2)) / this.speed;
    if (across > 0 && seconds - turn.since < across) {
      const from = this.slot(leader, turn.previous);
      place = lerp(from, place, (seconds - turn.since) / across);
      moving = true;
      facing = Math.atan2(place.y - from.y, place.x - from.x);
    }
    if (seconds < this.startTime) {
      place = lerp(this.spawn, place, seconds / this.startTime);
      moving = true;
      if (this.startFacing !== null) facing = this.startFacing;
    }
    return { ...place, facing, moving };
  }

  turnAt(seconds) {
    return this.leader.turnAt(seconds);
  }
}

function lerp(a, b, f) {
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f };
}

// The NPC on a leg at `time` (the leg's own clock): walking from -> to, then waiting at `to`.
function legAt(leg, time) {
  if (time < leg.arrive) {
    const f = leg.arrive > leg.start ? (time - leg.start) / (leg.arrive - leg.start) : 1;
    return { x: leg.from.x + (leg.to.x - leg.from.x) * f, y: leg.from.y + (leg.to.y - leg.from.y) * f,
      z: leg.from.z + (leg.to.z - leg.from.z) * f, facing: leg.facing, moving: true };
  }
  const emote = leg.to.emote && time < leg.arrive + leg.to.emotePause ? leg.to.emote : undefined;
  return { x: leg.to.x, y: leg.to.y, z: leg.to.z, facing: leg.waitFacing, moving: false, emote };
}

// The last leg starting at or before `time` (legs sorted by start).
function findLeg(legs, time) {
  let low = 0;
  let high = legs.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (legs[mid].start <= time) low = mid; else high = mid - 1;
  }
  return low;
}

export class WanderRoute {
  // wanderer: {position, radius, orientation} (the API's); seed: an integer per spawn.
  constructor(wanderer, seed) {
    const [x, y, z] = wanderer.position;
    this.home = { x, y, z };
    this.radius = wanderer.radius;
    this.random = mulberry32(seed);
    this.legs = [];               // drawn as far as asked; the same seed always draws the same legs
    this.time = 0;
    this.here = this.home;
    this.facing = wanderer.orientation || 0;
    this.rest(this.randint(4, 10));
  }

  at(seconds) {
    while (this.time <= seconds) this.drawBurst();
    return legAt(this.legs[findLeg(this.legs, seconds)], seconds);
  }

  // The next burst: 0-8 moves (0-2 for a radius of at most 1), then a rest; with no moves only the rest.
  drawBurst() {
    const moves = this.randint(0, this.radius <= 1 ? 2 : 8);
    for (let i = 0; i < moves; i += 1) this.move(this.point());
    this.rest(this.randint(4, 10));
  }

  move(to) {
    const from = this.here;
    if (Math.hypot(to.x - from.x, to.y - from.y) > 0.01) this.facing = Math.atan2(to.y - from.y, to.x - from.x);
    const walk = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / WALK_SPEED;
    this.legs.push({ from, to, start: this.time, arrive: this.time + walk, end: this.time + walk,
      facing: this.facing, waitFacing: this.facing });
    this.time += walk;
    this.here = to;
  }

  rest(seconds) {
    const here = { ...this.here, wait: seconds };
    this.legs.push({ from: here, to: here, start: this.time, arrive: this.time, end: this.time + seconds,
      facing: this.facing, waitFacing: this.facing });
    this.time += seconds;
  }

  // Vector.get_random_point_in_radius: uniform over the disc between 0.1 yards and the radius.
  point() {
    const minimum = 0.1 * 0.1;
    const r = Math.sqrt(this.random() * (this.radius * this.radius - minimum) + minimum);
    const theta = this.random() * Math.PI * 2;
    return { x: this.home.x + r * Math.cos(theta), y: this.home.y + r * Math.sin(theta), z: this.home.z };
  }

  randint(low, high) {
    return low + Math.floor(this.random() * (high - low + 1));
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
