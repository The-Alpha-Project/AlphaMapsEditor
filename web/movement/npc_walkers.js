// NPCs walking their routes while playing (step 3.8b). Owner of the walkers: which spawn walks which route,
// and placing their model instances each frame.
//
//   const walkers = new NpcWalkers({ settings, store, spawns, floorAt, liquidOver, buildings })
//   walkers.update(clock, eye)     once per frame after the play clock, before the models are animated
//   draftOf(spawnId) -> {column: value}   the NPC's spawn columns as the draft edits them (edits/npc_draft.js
//                                  spawnEdits; '~carried': not shown); pathsOf(document) -> the document's paths as
//                                  the draft has them (paths/path_draft.js); both given by renderer/world_view.js
//   walkers.rebuild()              play started: the routes built again from the loaded tiles and the draft, so an
//                                  unsaved move, movement type or wander distance is what plays (renderer/
//                                  world_view.js); a carried NPC does not walk
//   walkers.reset()                play stopped: every walker back on its spawn point as the draft has it, standing
//
// Editing requires play to be off (edits/change_set.js lock), so no NPC is ever edited while it walks.
//
// A walker's place is a pure function of the play clock's seconds (movement/npc_routes.js): nothing steps from
// frame to frame, so an NPC coming into view stands where its route has taken it, and stopping play leaves
// everyone where they are. Every walker is placed, its model instance and its marker (cheap); within
// render.play_radius it also stands on the floor and plays Walk or Run while moving and Stand while waiting:
//   floor     floorAt (wmo/wmo_portals.js): from 1.5 yards above the route's height down (never the terrain over
//             Undercity or a bridge over the walker), a WMO floor (streets, bridges, buildings) before the
//             terrain when higher or near the route's height (the Cleft of Shadow), as the client's collision
//             keeps a unit on what it walks on; the route's own height where none is found
//   liquid    over a floor, a liquid (liquidOver, liquid/camera_liquid.js) deeper than 0.75 x the unit's collision
//             box height (its model's CLID box x its scale) makes it swim as the client's UpdateSwimmingStatus: it
//             floats that far under the surface (SetWaterSurfaceElevation) and plays Swim while moving and
//             SwimIdle while waiting; in shallower liquid it walks on the floor. Looked up per yard and kept
//             (most walkers repeat their routes), cleared when buildings come or go; new spots at most every
//             FLOOR_EVERY_FRAMES frames within FLOOR_BUDGET_MS, none for walkers portal culling hides; the
//             walker keeps its last floor's height over its route at a spot not looked up yet (so it does
//             not sink to the route's height and pop up again), the route's own height before its first floor
//   motion    streaming/model_streamer.js setMotion: the instance's rows of its bones texture; the animation
//             plays at speed / (the sequence's move speed x the model's scale), as the client's
//             DetermineWalkRunTimeScale (one rate per model, from the first walker of it)
//   portals   the instance is linked again (its WMO group, model_streamer link) after every yard it walked
// Which spawns walk (app/spawns/creatures/movement.py): type 2 with a path, at the walking speed (the run speed
// with the template's always-run flag); type 1 wanders within its radius. Paths only scripts walk do not move.
// A moving formation's leader walks its path (whatever its type) and its members follow it (FormationRoute,
// step 3.8c) at the leader's speed and motion; a member waits until its leader's route is loaded (the
// leader's tile), and follows a leader without a path where it stands.
// NPCs drawn as markers (no model, or beyond the model radius) walk too: their marker follows the same place
// (streaming/spawn_streamer.js moveEntry).

import { Matrix4, Quaternion, Vector3 } from 'three';
import { dataIssues } from '../issues/data_issues.js';
import { moveSpeed } from '../mdx/mdx_tracks.js';
import { worldToThree } from '../renderer/coordinates.js';
import { FormationRoute, RUN_SPEED, StaticRoute, WALK_SPEED, WanderRoute, waypointRoute } from './npc_routes.js';

const UP = new Vector3(0, 1, 0);
const FLOOR_BUDGET_MS = 0.5;
const FLOOR_EVERY_FRAMES = 2;   // a lookup in a big WMO (Stormwind) costs about 0.8 ms: at most one every other frame
const FLOOR_REACH = 6;          // yards below the route's height a floor is looked for
const FLOOR_CACHE_LIMIT = 100000;
const RELINK_YARDS = 1;
const LINK_HEIGHT = 1.5;        // yards above the route's height the floor lookup starts (wmo/wmo_portals.js)
const SWIM_DEPTH = 0.75;        // x the collision box height: deeper liquid makes a unit swim (Unit_C.cpp)

export class NpcWalkers {
  constructor({ settings, store, spawns, floorAt, liquidOver, buildings, pathsOf = (document) => document.paths,
    draftOf = () => ({}), emoteAt = () => null }) {
    Object.assign(this, { settings, store, spawns, floorAt, liquidOver, buildings, pathsOf, draftOf, emoteAt });
    this.walkers = new Map();     // instance key 'c<spawn id>' -> {route, motion, speed}
    this.followers = new Map();   // member key -> its formation link, until its leader's route is known
    this.seenVersion = -1;
    this.addedTiles = new Set();
    this.floors = new Map();      // spot -> floor height (three.js y)
    this.floorsFor = -1;          // the buildings' version the floors were found with
    this.position = new Vector3();
    this.quaternion = new Quaternion();
    this.scale = new Vector3();
    this.stats = { walkers: 0, placed: 0, floorLookups: 0, ms: 0 };
  }

  rebuild() {
    this.walkers.clear();
    this.followers.clear();
    this.addedTiles.clear();
    this.seenVersion = -1;
  }

  reset() {
    const store = this.spawns.spawns.creatures;
    for (const key of this.walkers.keys()) {
      const id = Number(key.slice(1));
      const stored = store.get(id);
      if (stored === undefined) continue;
      const shown = this.spawns.creatureDraft(id, stored);
      if (shown === null) continue;   // carried: not shown
      if (this.spawns.models.instances.has(key)) this.spawns.models.setMotion(key, null);
      const walker = this.walkers.get(key);
      if (walker.emoting !== undefined && this.spawns.models.instances.has(key)) {
        walker.emoting = undefined;
        this.spawns.models.setState(key, walker.ownState);
      }
      this.spawns.placeCreature(id, shown.position, shown.orientation);
    }
  }

  // A spawn's draft edits, and whether it walks at all: not when carried, nor when its movement type is edited
  // to another than `type` (1 wander, 2 waypoints).
  edited(spawnId, type) {
    const edits = this.draftOf(spawnId) || {};
    const carried = Array.isArray(edits['~carried']);
    const moved = edits.movement_type !== undefined && edits.movement_type !== type;
    return { edits, walks: !carried && !moved };
  }

  update(clock, eye) {
    if (clock.seconds <= 0) return;   // never played: everyone at their spawns
    const started = performance.now();
    this.store.request(eye, this.settings.value('lod.model_render_radius'));
    if (this.store.version !== this.seenVersion) this.addRoutes();
    if (this.buildings() !== this.floorsFor || this.floors.size > FLOOR_CACHE_LIMIT) {
      this.floors.clear();
      this.floorsFor = this.buildings();
    }
    const models = this.spawns.models;
    const radius = this.settings.value('render.play_radius');
    this.frame = (this.frame || 0) + 1;
    const floorDeadline = this.frame % FLOOR_EVERY_FRAMES === 0 ? performance.now() + FLOOR_BUDGET_MS : 0;
    let placed = 0;
    let lookups = 0;
    for (const [key, walker] of this.walkers) {
      if (clock.only != null && key !== clock.only) continue;   // playing one NPC: the others stay where they stand
      const instance = models.instances.get(key);   // undefined: the NPC is drawn as a marker only
      const entry = this.spawns.entries.get(key);
      if (instance === undefined && entry === undefined) continue;
      const at = walker.route.at(clock.seconds);
      worldToThree(at.x, at.y, at.z, this.position);
      const near = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z) <= radius;
      let swimming = false;
      if (near) {
        const spot = `${Math.round(at.x)},${Math.round(at.y)},${Math.round(at.z)}`;
        let ground = this.floors.get(spot);
        if (ground === undefined && !(instance !== undefined && instance.hidden) && performance.now() < floorDeadline) {
          ground = this.groundAt(this.position);
          lookups += 1;
          if (ground !== null) this.floors.set(spot, ground);
          else dataIssues.note('route_without_floor', key, { x: at.x, y: at.y, z: at.z });
        }
        if (ground !== undefined && ground !== null) {
          const stand = standing(ground, entry === undefined ? null : entry.collisionHeight);
          walker.lift = stand.y - this.position.y;
          walker.swimming = stand.swim;
          this.position.y = stand.y;
          swimming = stand.swim;
        } else if (ground === undefined && walker.lift !== undefined) {
          this.position.y += walker.lift;   // not looked up yet: as high over its route as at its last floor
          swimming = walker.swimming;
        }
      }
      if (instance !== undefined) {
        this.place(instance, walker, at.facing);
        placed += 1;
      }
      this.spawns.moveEntry(key, this.position);   // its marker walks with it
      if (instance !== undefined && clock.playing) {   // stopped: everyone keeps the pose they stopped in
        let motion = null;
        if (near && swimming) motion = at.moving ? 'swim' : 'swimidle';
        else if (near && at.moving) motion = walker.motion;
        if (motion !== null) this.rate(instance, walker, motion);
        models.setMotion(key, motion);
        this.emote(instance, walker, near && !at.moving ? at.emote : undefined);
      }
    }
    this.spawns.flushMarkers();
    models.refreshBounds();
    this.stats = { walkers: this.walkers.size, placed, floorLookups: lookups, ms: performance.now() - started };
  }

  // A path point's emote while the walker stops there (npc_routes.js): its state for that while, then its own.
  emote(instance, walker, animation) {
    if (animation !== undefined) {
      if (walker.emoting !== animation) {
        if (walker.emoting === undefined) walker.ownState = instance.state;
        walker.emoting = animation;
        this.spawns.models.setState(instance.key, { name: animation, mode: 'loop' });
      }
    } else if (walker.emoting !== undefined) {
      walker.emoting = undefined;
      this.spawns.models.setState(instance.key, walker.ownState);
    }
  }

  // The ground under a walker at `position` (three.js; the route's height): its floor, and the surface of a
  // liquid over that floor up to LINK_HEIGHT above the route's height. -> {floor, surface (or null)}, or null.
  groundAt(position) {
    const floor = this.floorAt(position, FLOOR_REACH);
    if (floor === null) return null;
    const below = this.below || (this.below = new Vector3());
    const surface = this.liquidOver(below.set(position.x, floor, position.z), position.y + LINK_HEIGHT - floor);
    return { floor, surface };
  }

  // The instance at this.position facing `facing`, written only when it changed; linked again after a yard.
  place(instance, walker, facing) {
    const last = walker.placed;
    if (last !== undefined && last.facing === facing && last.position.distanceToSquared(this.position) < 1e-6) return;
    this.quaternion.setFromAxisAngle(UP, facing);
    const matrix = new Matrix4().compose(this.position, this.quaternion, this.scale.setScalar(instance.scale));
    this.spawns.models.moveInstance(instance.key, matrix);
    walker.placed = { facing, position: this.position.clone() };
    if (walker.linkedAt === undefined || walker.linkedAt.distanceTo(this.position) > RELINK_YARDS) {
      walker.linkedAt = this.position.clone();
      instance.linkVersion = -1;   // model_streamer link() places it in its WMO group again
    }
  }

  // The model's walking or running rate, from the first walker of it (the client's DetermineWalkRunTimeScale).
  rate(instance, walker, motion) {
    const model = this.spawns.models.modelOf(instance.variant.key);
    if (model === null || model.rateSet?.[motion]) return;
    const speed = moveSpeed(model.animation || model.meta, motion);
    model.moveRates[motion] = speed > 0 ? walker.speed / (speed * instance.scale) : 1;
    model.rateSet = { ...(model.rateSet || {}), [motion]: true };
  }

  addRoutes() {
    this.seenVersion = this.store.version;
    for (const [key, tile] of this.store.tiles) {
      if (tile.state !== 'loaded' || this.addedTiles.has(key)) continue;
      this.addedTiles.add(key);
      for (const path of this.pathsOf(tile.document)) {
        if (path.script_only || path.points.length === 0) continue;
        if (!this.edited(path.spawn, 2).walks) continue;
        const speed = path.always_run ? RUN_SPEED : WALK_SPEED;
        this.walkers.set(`c${path.spawn}`, { route: waypointRoute(path, speed, this.emoteAt),
          motion: path.always_run ? 'run' : 'walk', speed });
      }
      for (const wanderer of tile.document.wanderers) {
        const { edits, walks } = this.edited(wanderer.spawn, 1);
        if (walks) this.addWanderer(wanderer.spawn, wanderer, edits);
      }
      for (const link of tile.document.formations) {
        if (link.moves) this.followers.set(`c${link.member}`, link);
      }
    }
    this.addDraftWanderers();
    this.addFollowers();
  }

  // A wanderer as the draft has it: its spawn point, orientation and wander distance edited.
  addWanderer(spawnId, wanderer, edits) {
    const [x, y, z] = wanderer.position;
    const radius = edits.wander_distance ?? wanderer.radius;
    if (!(radius > 0)) return;
    const home = { position: [edits.position_x ?? x, edits.position_y ?? y, edits.position_z ?? z], radius,
      orientation: edits.orientation ?? wanderer.orientation };
    this.walkers.set(`c${spawnId}`, { route: new WanderRoute(home, seedOf(spawnId)), motion: 'walk', speed: WALK_SPEED });
  }

  // NPCs the draft makes wander (movement type edited to 1) that the tiles do not: from the loaded spawn.
  addDraftWanderers() {
    for (const [id, spawn] of this.spawns.spawns.creatures) {
      const key = `c${id}`;
      if (this.walkers.has(key)) continue;
      const { edits, walks } = this.edited(id, 1);
      if (!walks || edits.movement_type !== 1) continue;
      const shown = this.spawns.creatureDraft(id, spawn);
      if (shown === null) continue;
      this.addWanderer(id, { position: shown.position, radius: edits.wander_distance ?? spawn.wander_distance ?? 0,
        orientation: shown.orientation }, edits);
    }
  }

  // Formation members whose leader's route is known: a walker's (loaded with its tile), or where it stands.
  addFollowers() {
    for (const [key, link] of this.followers) {
      let leader = this.walkers.get(`c${link.leader}`);
      if (leader === undefined) {
        if (link.leader_walks) continue;   // its leader's tile is not loaded yet
        const run = link.leader_always_run;
        leader = { route: new StaticRoute(link.leader_position, link.leader_orientation), motion: run ? 'run' : 'walk',
          speed: run ? RUN_SPEED : WALK_SPEED };
      }
      this.walkers.set(key, { route: new FormationRoute(leader.route, link, leader.speed), motion: leader.motion,
        speed: leader.speed });
      this.followers.delete(key);
    }
  }
}

// A wanderer's seed: its spawn id, mixed (a fixed value per spawn, so every load walks the same).
function seedOf(spawnId) {
  return Math.imul(spawnId ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
}

// Where a unit stands on `ground` ({floor, surface}): in liquid deeper than 0.75 x its collision box height it
// swims, its position that far under the surface (Unit_C.cpp UpdateSwimmingStatus, SetWaterSurfaceElevation);
// in shallower liquid it walks on the floor. Without a known height (no CLID box) it stays on the surface, as
// before. -> {y, swim}
function standing(ground, collisionHeight) {
  if (ground.surface === null) return { y: ground.floor, swim: false };
  if (collisionHeight === null || collisionHeight === undefined) return { y: ground.surface, swim: false };
  const sink = collisionHeight * SWIM_DEPTH;
  if (ground.surface - ground.floor > sink) return { y: ground.surface - sink, swim: true };
  return { y: ground.floor, swim: false };
}
