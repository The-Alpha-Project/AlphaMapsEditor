// Owner of the NPCs and game objects around the camera, from the SpawnStore.
// Each spawn becomes an instance of a model variant in its ModelStreamer (an
// NPC's display sets the model's textures and, for humanoids, its geosets; a
// game object shows its model as it is), and a marker wherever no model of it
// is drawn. Settings (all live):
//
//   lod.model_preload_radius     models are loaded for spawns inside it
//   lod.model_render_radius      models are drawn inside it (never beyond the fog)
//   lod.marker_radius            markers are drawn inside it (never beyond the fog)
//   spawns.load_creatures        NPCs on/off;   spawns.creature_display   model | marker
//   spawns.load_gameobjects      GOs on/off;    spawns.gameobject_display model | marker
//   spawns.show_ignored          also show ignored spawns (content 0.5.3 does not have), dimmed
//   spawns.ignored_brightness    how dim
//   spawns.marker_size           marker height scale, yards
//   render.show_effect_markers   mark game objects whose model is only particle emitters or ribbons
//                                (off by default)
//   render.show_invisible_objects  mark real game objects the client draws nothing for (display 0:
//                                traps, triggers) with a small, faint, pale marker (on by default)
//   streaming.concurrency_models simultaneous model fetches
//
// Placement, as the client: an NPC turned by its orientation around the up
// axis and scaled by the scale the app worked out (Unit_C.cpp); a game object
// turned by its quaternion and scaled by its size (GameObject_C.cpp:
// UpdateMatrix). Light: outside the sun, as for doodads outside; on the floor of an interior WMO group the
// client's light for units and game objects inside (lights/entity_light.js), worked out when link() places it.
// Worn models (a humanoid display's helmet and shoulder pads, and the weapons
// the server gives the NPC) are instances of their own item variants, placed at
// the host model's attachment points in its bind pose: they sit where the
// client puts them before any animation turns the bones (no animations yet).
// Game objects whose display is a WMO (seven displays: a ship, a moonwell, towers; none spawned) are placed as
// buildings (addBuilding); displays the client data lacks are shown as markers.
// An NPC's stand and emote states (creature_addon, step 3.8d) pick what it plays while it stands, frozen or
// playing (unitState); its Stand varies while playing by the client's pick (mdx/mdx_tracks.js StandSchedule).
// Placement (step 4.5a): a spawn with `preview` (edits/placement.js) is drawn half see-through, is never picked
// (entry.preview), and moves with placeGameObject(id, [x, y, z], orientation) without being built again (an NPC's,
// edit UI step 3, with placeCreature).
// Edits (step 4.3): a game object is shown as the draft has it (draft(id, spawn) -> the spawn as edited, from
// edits/draft_view.js), and refreshGameObject(id) builds it again after the draft or the stored spawn changed;
// an NPC likewise (NPC step B: creatureDraft(id, spawn), refreshCreature(id): its model, mount, rider and worn
// items built again).

import { Matrix4, Quaternion, Vector3 } from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { SpawnMarkers } from '../spawns/spawn_markers.js';
import { dataIssues } from '../issues/data_issues.js';
import { ModelStreamer, rowOf } from './model_streamer.js';
import { EntityLight } from '../lights/entity_light.js';

const GRID_CELL = 64;            // yards, for the marker plan
const MARKER_REPLAN_MS = 150;    // at most this often while models come and go
const TINT = { creature: [1.0, 0.82, 0.2], gameobject: [0.3, 0.8, 1.0], invisible: [0.92, 0.92, 1.0] };
const INVISIBLE_SIZE = 0.6;      // of spawns.marker_size
const INVISIBLE_OPACITY = 0.45;
const UP = new Vector3(0, 1, 0);
const PREVIEW_ALPHA = 0.5;      // the placement preview, half see-through
const REPLAN_PLACED_MS = 250;   // a moved preview not drawn yet asks for a plan at most this often
const MOUNT_ATTACHMENT = 0;   // ATTACH_MOUNTMAIN: where the client links the rider to its mount
const RIDING = Object.freeze({ name: 'Mount', mode: 'loop' });   // ANIM_STATE_MOUNTED -> ANIM_MOUNT

export class SpawnStreamer {
  constructor({ scene, loader, settings, shared, wmoLight, memory, residency, textures, particles, firstDraws,
    spawns, placements, draft = (id, spawn) => spawn, creatureDraft = (id, spawn) => spawn }) {
    Object.assign(this, { settings, spawns, placements, draft, creatureDraft });
    this.worn = [];        // worn items still at their bind-pose points: {key, hostKey, hostMatrix, attachment}
    this.wornAll = [];     // every worn item, to follow its creature's animation while playing
    this.seenReady = -1;
    this.models = new ModelStreamer({ scene, loader, settings, shared, wmoLight, memory, residency, textures,
      particles, firstDraws, config: {
        name: 'spawns',
        category: 'spawns',
        radii: () => ({ preload: settings.value('lod.model_preload_radius'),
          render: settings.value('lod.model_render_radius') }),
        concurrency: () => settings.value('streaming.concurrency_models'),
        shows: (kind) => this.showsModel(kind),
        still: (instance) => instance.goType !== undefined && this.stillTypes.has(instance.goType),
        relight: (instance, found) => this.relight(instance, found),
      } });
    this.entityLight = new EntityLight(loader);
    this.markers = new SpawnMarkers(scene, shared.uniforms);
    this.faintMarkers = new SpawnMarkers(scene, shared.uniforms, { opacity: INVISIBLE_OPACITY,
      name: 'invisible object markers' });
    this.entries = new Map();     // 'c<id>' | 'g<id>' -> {key, type, ignored, position (three.js), instance}
    this.grid = new Map();        // cell key -> entries in it
    this.variants = new Map();    // variant key -> variant
    this.seenVersion = -1;
    this.lastMarkers = null;      // {x, y, z, fogFar, drawVersion, at}
    this.eyeThree = new Vector3();
    this.shownMarkers = 0;
    this.brightness = settings.value('spawns.ignored_brightness');
    this.stillTypes = goTypes(settings.value('render.play_still_go_types'));
  }

  applySettings() {
    this.stillTypes = goTypes(this.settings.value('render.play_still_go_types'));
    const brightness = this.settings.value('spawns.ignored_brightness');
    if (brightness !== this.brightness) {
      this.brightness = brightness;
      for (const instance of this.models.instances.values()) {
        if (!instance.kind.endsWith('_ignored')) continue;
        if (instance.light[3] === 0) instance.light.fill(brightness, 0, 3);
        instance.linkVersion = -1;   // lit inside: link() works its light out again
      }
    }
    this.models.invalidate();
    this.lastMarkers = null;
  }

  update(eye, fogFar) {
    this.poseWorn();
    if (this.spawns.version !== this.seenVersion) this.addSpawns();
    this.models.update(eye, fogFar);
    if (this.needsMarkers(eye, fogFar)) this.planMarkers(eye, fogFar);
  }

  // --- What is shown --------------------------------------------------------------

  // Model instance kinds are '<type>' or '<type>_ignored'.
  showsModel(kind) {
    const type = kind.startsWith('creature') ? 'creature' : 'gameobject';
    const mode = this.settings.value(type === 'creature' ? 'spawns.creature_display' : 'spawns.gameobject_display');
    return mode === 'model' && this.showsType(type, kind.endsWith('_ignored'));
  }

  showsType(type, ignored) {
    const load = this.settings.value(type === 'creature' ? 'spawns.load_creatures' : 'spawns.load_gameobjects');
    return load === true && (!ignored || this.settings.value('spawns.show_ignored') === true);
  }

  // --- Spawns into instances ------------------------------------------------------------

  addSpawns() {
    this.seenVersion = this.spawns.version;
    for (const [id, spawn] of this.spawns.creatures) {
      if (!this.entries.has(`c${id}`)) this.addCreature(id, this.creatureDraft(id, spawn));
    }
    for (const [id, spawn] of this.spawns.gameobjects) {
      if (!this.entries.has(`g${id}`)) this.addGameObject(id, spawn);
    }
    this.lastMarkers = null;
  }

  addCreature(id, spawn) {
    if (spawn === null) return null;   // not shown in the draft (carried: edits/carry.js)
    const [x, y, z] = spawn.position;
    const position = worldToThree(x, y, z, new Vector3());
    const display = spawn.display === null ? undefined : this.spawns.creatureDisplays.get(spawn.display);
    let instance = null;
    const mount = this.mountOf(id, spawn);
    if (display !== undefined && display.model !== null && mount !== null) {
      instance = this.addMounted(id, spawn, display, mount, position);
    } else if (display !== undefined && display.model !== null) {
      const matrix = new Matrix4().compose(position, new Quaternion().setFromAxisAngle(UP, spawn.orientation),
        new Vector3().setScalar(spawn.scale));
      const variant = spawn.preview ? this.creatureVariant(spawn.display, display, alphaOf(display) * PREVIEW_ALPHA)
        : this.creatureVariant(spawn.display, display);   // the placement preview (edits/placement.js): half see-through
      instance = this.addInstance(`c${id}`, variant, 'creature', spawn, matrix);
      const state = unitState(id, spawn);
      if (instance !== undefined && state !== undefined) instance.state = state;
      this.addWorn(id, spawn, display, matrix);
    }
    // The unit's collision box height (the swim depth is 0.75 x it, movement/npc_walkers.js): its model's CLID
    // box times its scale; a mounted unit's is its mount's (the client sizes the box from the unit's model).
    const mountDisplay = mount === null ? null : mount.display;
    const height = mountDisplay !== null ? mountDisplay.collision_height
      : display === undefined ? null : display.collision_height;
    const collisionHeight = height === null || height === undefined ? null
      : height * (mountDisplay !== null ? 1 : spawn.scale);
    this.addEntry({ key: `c${id}`, type: 'creature', ignored: spawn.ignored, position, instance, collisionHeight,
      preview: spawn.preview === true });
  }

  // A walking NPC's place (three.js), from movement/npc_walkers.js: its entry follows, so its marker walks too
  // (moved in place while it shows; the grid cell changes when it walks into another).
  moveEntry(key, position) {
    const entry = this.entries.get(key);
    if (entry === undefined || entry.position.equals(position)) return;
    const before = cellKey(Math.floor(entry.position.x / GRID_CELL), Math.floor(entry.position.z / GRID_CELL));
    entry.position.copy(position);
    const after = cellKey(Math.floor(position.x / GRID_CELL), Math.floor(position.z / GRID_CELL));
    if (after !== before) {
      const old = this.grid.get(before);
      if (old !== undefined) old.splice(old.indexOf(entry), 1);
      if (!this.grid.has(after)) this.grid.set(after, []);
      this.grid.get(after).push(entry);
    }
    if (entry.marker !== undefined && entry.marker.plan === this.markerPlan) {   // its slot in the current plan
      entry.marker.markers.move(entry.marker.index, this.markerMatrix(entry, entry.marker.size));
    }
  }

  // Once per frame after the walkers moved markers: their bounds again.
  flushMarkers() {
    this.markers.flush();
    this.faintMarkers.flush();
  }

  // The mount's display when the client would draw one ({id, display}), else null; a mount 0.5.3 lacks is noted.
  mountOf(id, spawn) {
    if (!spawn.mount) return null;
    const display = this.spawns.creatureDisplays.get(spawn.mount.display);
    if (!spawn.mount.exists || display === undefined || display.model === null) {
      dataIssues.note('mount_not_shown', `c${id}`, { mount: spawn.mount.display });
      return null;
    }
    return { id: spawn.mount.display, display };
  }

  // A mounted NPC as the client draws it (Unit_C.cpp CreateUnitMount, GetMountModel): the mount's model is the
  // unit's model, at its place and facing and at scale 1 (GetMountScale), standing, walking and holding the
  // unit's stand state; the creature rides it, linked at the mount's attachment 0 (ATTACH_MOUNTMAIN) at its own
  // scale, playing Mount (ANIM_STATE_MOUNTED), its worn items on it. Both are as see-through as the creature's
  // display (the client's vertex alpha reaches the linked models). -> the mount's instance (key 'c<id>').
  addMounted(id, spawn, display, mount, position) {
    const alpha = alphaOf(display);
    const mountMatrix = new Matrix4().compose(position, new Quaternion().setFromAxisAngle(UP, spawn.orientation),
      new Vector3().setScalar(1));
    const mountVariant = this.creatureVariant(mount.id, mount.display, alpha);
    const instance = this.addInstance(`c${id}`, mountVariant, 'creature', spawn, mountMatrix, 1);
    if (instance === undefined) return instance;
    const state = unitState(id, spawn);
    if (state !== undefined) instance.state = state;
    const seat = (mount.display.attachments || {})[MOUNT_ATTACHMENT] || [0, 0, 0];
    const riderMatrix = new Matrix4().multiplyMatrices(mountMatrix,
      new Matrix4().makeTranslation(seat[0], seat[1], seat[2])).scale(new Vector3().setScalar(spawn.scale));
    const riderKey = `c${id}:rider`;
    const rider = this.addInstance(riderKey, this.creatureVariant(spawn.display, display), 'creature', spawn,
      riderMatrix);
    if (rider === undefined) return instance;
    rider.state = RIDING;
    this.hostLight(rider, instance);
    const follow = { key: riderKey, hostKey: mountVariant.key, hostInstance: `c${id}`, hostMatrix: mountMatrix,
      attachment: MOUNT_ATTACHMENT, scale: spawn.scale, applied: -1, hostApplied: null };
    this.worn.push(follow);
    this.wornAll.push(follow);
    this.addWorn(id, spawn, display, riderMatrix, rider, instance);
    return instance;
  }

  // An NPC built again: its instances (model or mount, rider, worn items), marker and entry go, and it is added as
  // the draft and the store have it.
  refreshCreature(id) {
    const key = `c${id}`;
    const entry = this.entries.get(key);
    if (entry !== undefined) {
      this.entries.delete(key);
      const cell = this.grid.get(cellKey(Math.floor(entry.position.x / GRID_CELL), Math.floor(entry.position.z / GRID_CELL)));
      if (cell !== undefined) cell.splice(cell.indexOf(entry), 1);
    }
    this.models.removeInstance(key);
    this.models.removeInstances(`${key}:`);
    const own = (worn) => !worn.key.startsWith(`${key}:`);
    this.worn = this.worn.filter(own);
    this.wornAll = this.wornAll.filter(own);
    const spawn = this.spawns.creatures.get(id);
    if (spawn !== undefined) this.addCreature(id, this.creatureDraft(id, spawn));
    this.lastMarkers = null;
    this.models.invalidate();
  }

  // An NPC's draft moved or turned it (edits/npc_draft.js): its instance moved in place, keeping its scale, so it is
  // never rebuilt (no marker while its model would be added again); its worn items and rider follow its matrix
  // (followWorn). Into another grid cell: built again there.
  placeCreature(id, [x, y, z], orientation) {
    const key = `c${id}`;
    const instance = this.models.instances.get(key);
    if (instance === undefined) { this.refreshCreature(id); return; }
    const position = worldToThree(x, y, z, new Vector3());
    const scale = new Vector3().setFromMatrixScale(instance.matrix);
    const cell = cellKey(Math.floor(position.x / GRID_CELL), Math.floor(position.z / GRID_CELL));
    if (instance.cell !== cell) { this.refreshCreature(id); return; }
    this.models.moveInstance(key, new Matrix4().compose(position, new Quaternion().setFromAxisAngle(UP, orientation),
      scale));
    this.moveEntry(key, position);
    this.followWorn();
  }

  // A game object built again: its instance, marker and entry go, and it is added as the draft and the store have it
  // now (or not at all when the store no longer holds it). A WMO game object is left as it is (none is spawned).
  refreshGameObject(id) {
    const key = `g${id}`;
    const entry = this.entries.get(key);
    if (entry !== undefined && entry.building) return;
    if (entry !== undefined) {
      this.entries.delete(key);
      const cell = this.grid.get(cellKey(Math.floor(entry.position.x / GRID_CELL), Math.floor(entry.position.z / GRID_CELL)));
      if (cell !== undefined) cell.splice(cell.indexOf(entry), 1);
    }
    this.models.removeInstance(key);
    const spawn = this.spawns.gameobjects.get(id);
    if (spawn !== undefined) this.addGameObject(id, spawn);
    this.lastMarkers = null;
    this.models.invalidate();
  }

  // The placement preview moved: its instance and entry in place (no rebuild), turned by `orientation` alone.
  placeGameObject(id, [x, y, z], orientation, scale) {
    const key = `g${id}`;
    const position = worldToThree(x, y, z, new Vector3());
    const rotation = new Quaternion().setFromAxisAngle(UP, orientation);
    this.models.moveInstance(key, new Matrix4().compose(position, rotation, new Vector3().setScalar(scale)));
    this.moveEntry(key, position);
    const instance = this.models.instances.get(key);
    const cell = cellKey(Math.floor(position.x / GRID_CELL), Math.floor(position.z / GRID_CELL));
    if (instance !== undefined && instance.cell !== cell) {
      this.refreshGameObject(id);   // into the grid cell it stands in now (the store has its new place)
    } else if (instance !== undefined && !instance.drawn && performance.now() - (this.placedPlan || 0) > REPLAN_PLACED_MS) {
      this.placedPlan = performance.now();   // planned where it stands now; not every frame: a plan takes a few
      this.models.invalidate();
    }
  }

  addGameObject(id, stored) {
    const spawn = this.draft(id, stored);
    if (spawn === null) return;   // deleted in the draft (edits/draft_view.js)
    const [x, y, z] = spawn.position;
    const position = worldToThree(x, y, z, new Vector3());
    const display = spawn.display === null ? undefined : this.spawns.gameobjectDisplays.get(spawn.display);
    let instance = null;
    const effect = display !== undefined && display.effect_only === true;
    const invisible = display !== undefined && display.invisible === true;
    const building = display !== undefined && display.model !== null && display.wmo === true;
    if (!spawn.exists) dataIssues.note('gameobject_without_template', `g${id}`, { entry: spawn.entry });
    else if (display !== undefined && display.model === null && !invisible) {
      dataIssues.note('gameobject_display_missing', `g${id}`, { display: spawn.display });
    }
    if (building && !spawn.ignored) this.addBuilding(id, spawn, display, position);
    if (display !== undefined && display.model !== null && !display.wmo && !effect) {
      // World axes to three.js axes, as positions: (x, y, z) -> (-y, z, -x); w stays.
      const [qx, qy, qz, qw] = spawn.rotation;
      const rotation = new Quaternion(-qy, qz, -qx, qw).normalize();
      const matrix = new Matrix4().compose(position, rotation, new Vector3().setScalar(spawn.scale));
      instance = this.addInstance(`g${id}`, this.modelVariant(display.model, goRule(spawn), spawn.preview ? PREVIEW_ALPHA : 1), 'gameobject', spawn,
        matrix);
      if (instance !== undefined) instance.goType = spawn.type;   // gameobject_template.type
    }
    this.addEntry({ key: `g${id}`, type: 'gameobject', ignored: spawn.ignored, position, instance, effect,
      invisible, building: building && !spawn.ignored, preview: spawn.preview === true });
  }

  // A game object whose display is a WMO (a ship, a moonwell, a tower), placed as the client places it: a map
  // object (CWorld::ObjectCreate, CMap::CreateMapObjDef) at the spawn, turned by its facing (GAMEOBJECT_FACING,
  // the spawn's orientation) around the up axis, at scale 1 (the template's size is not used), with doodad set 0.
  // Drawn, culled and lit by the WMO streamer like the map's own buildings. None is spawned in alpha-core's data.
  addBuilding(id, spawn, display, position) {
    const rotation = new Quaternion().setFromAxisAngle(UP, spawn.orientation);
    const [x, y, z] = spawn.position;
    this.placements.addObject({
      unique_id: `g${id}`, model: display.model.replace(/^models\/v\d+\//, ''), exists: true,
      translation: position.toArray(), rotation: rotation.toArray(), scale: 1, doodad_set: 0, name_set: 0, flags: 0,
      bounds: [[x, y, z], [x, y, z]], fitBounds: true,
    });
  }

  // Helmet, shoulders and weapons at the display model's attachment points (glTF axes, before scaling): the
  // bind-pose points from the lookups until the creature's model is loaded, then the points of its frozen
  // pose (mdx/mdx_model.js attachments; poseWorn).
  // A mounted creature's items are on its rider instance (rider) and lit as its mount (lit).
  addWorn(id, spawn, display, hostMatrix, rider = null, lit = null) {
    const worn = [...(display.equipment || []), ...(spawn.weapons || [])];
    const hostKey = this.creatureVariant(spawn.display, display).key;
    const hostInstance = rider === null ? `c${id}` : rider.key;
    worn.forEach((item, index) => {
      const point = display.attachments && display.attachments[item.attachment];
      if (point === undefined) return;
      const matrix = new Matrix4().multiplyMatrices(hostMatrix, new Matrix4().makeTranslation(point[0], point[1], point[2]));
      const key = `c${id}:${index}`;
      const instance = this.addInstance(key, this.itemVariant(item, alphaOf(display)), 'creature', spawn, matrix);
      const host = lit || this.models.instances.get(`c${id}`);
      if (instance !== undefined && host !== undefined) this.hostLight(instance, host);
      const worn = { key, hostKey, hostInstance, hostMatrix, attachment: item.attachment, applied: -1,
        hostApplied: null };
      this.worn.push(worn);
      this.wornAll.push(worn);
    });
  }

  // An attached model is lit as its host (the client lights linked models with their host's light).
  hostLight(instance, host) {
    instance.host = host;
    (host.wornItems || (host.wornItems = [])).push(instance);
    instance.light = [...host.light];
  }

  // While playing: each worn item follows its creature's attachment point on the creature's row of its bones
  // texture (streaming/model_streamer.js rowOf: its motion and phase clock), whenever that skeleton was posed
  // again or the creature moved (a walker, movement/npc_walkers.js). A row not posed (a walker beyond the play
  // radius) uses the frozen pose's points.
  followWorn() {
    this.wornAll = this.wornAll.filter((worn) => this.models.instances.has(worn.key));
    for (const worn of this.wornAll) {
      const model = this.models.modelOf(worn.hostKey);
      const host = this.models.instances.get(worn.hostInstance);
      if (model === null || host === undefined) continue;
      if (model.poseVersion === worn.applied && host.matrix === worn.hostApplied) continue;
      const points = model.playAttachments[rowOf(host, model, this.models.stillOf(host))];
      let point = points && points[worn.attachment] && new Matrix4().fromArray(points[worn.attachment]);
      if (!point) point = model.attachments().get(worn.attachment);
      if (point === undefined) continue;
      worn.applied = model.poseVersion;
      worn.hostApplied = host.matrix;
      this.models.moveInstance(worn.key, attached(host.matrix, point, worn.scale));
    }
  }

  // Worn items whose creature model is ready move to its posed attachment points.
  poseWorn() {
    if (this.models.readyVersion === this.seenReady) return;
    this.seenReady = this.models.readyVersion;
    this.worn = this.worn.filter((worn) => {
      if (!this.models.instances.has(worn.key)) return false;
      const model = this.models.modelOf(worn.hostKey);
      if (model === null) return true;
      const point = model.attachments().get(worn.attachment);
      if (point !== undefined) this.models.moveInstance(worn.key, attached(worn.hostMatrix, point, worn.scale));
      return false;
    });
  }

  // An item model with its texture on replaceable slot 2.
  // A worn item, as see-through as its creature's display (alpha 0..1).
  itemVariant(item, alpha = 1) {
    const key = `i${item.model}|${item.texture}${alpha < 1 ? `|${alpha}` : ''}`;
    let variant = this.variants.get(key);
    if (variant === undefined) {
      variant = { key, url: cacheUrl(item.model), textures: item.texture ? { 2: cacheUrl(item.texture) } : {},
        geosets: null, alpha };
      this.variants.set(key, variant);
    }
    return variant;
  }

  // After link(): a creature's or game object's new light, also given to the creature's worn items (which keep it).
  relight(instance, found) {
    if (instance.host !== undefined) return undefined;
    const light = this.lightOf(instance, found);
    if (light !== undefined) for (const item of instance.wornItems || []) this.models.setLight(item, [...light]);
    return light;
  }

  // A linked unit's light (streaming/model_streamer.js relight): inside a building the client's light for it
  // (lights/entity_light.js), else the sun; ignored spawns dimmed. Undefined while its light map loads.
  lightOf(instance, found) {
    const brightness = instance.kind.endsWith('_ignored') ? this.brightness : 1;
    if (found === null || found.probe === null) return [brightness, brightness, brightness, 0];
    const light = this.entityLight.light(found.probe, brightness, () => { instance.linkVersion = -1; });
    return light === null ? undefined : light;
  }

  addInstance(key, variant, type, spawn, matrix, scale = spawn.scale) {
    const brightness = spawn.ignored ? this.brightness : 1;
    const light = [brightness, brightness, brightness, 0];   // outside light, dimmed for ignored spawns
    this.models.addInstance(key, variant, spawn.ignored ? `${type}_ignored` : type, matrix, scale, light, 'link');
    return this.models.instances.get(key);
  }

  addEntry(entry) {
    this.entries.set(entry.key, entry);
    const cell = cellKey(Math.floor(entry.position.x / GRID_CELL), Math.floor(entry.position.z / GRID_CELL));
    if (!this.grid.has(cell)) this.grid.set(cell, []);
    this.grid.get(cell).push(entry);
  }

  // An NPC display: its model with the display's textures and, for a humanoid, its geosets.
  // alpha: the display's own, or a rider's for a mount (the client's vertex alpha reaches the linked models).
  creatureVariant(displayId, display, alpha = alphaOf(display)) {
    const key = `c${displayId}${alpha !== alphaOf(display) ? `|${alpha}` : ''}`;
    let variant = this.variants.get(key);
    if (variant === undefined) {
      const textures = {};
      for (const [slot, path] of Object.entries(display.textures)) textures[slot] = cacheUrl(path);
      variant = { key, url: cacheUrl(display.model), textures,
        geosets: display.geosets === null ? null : new Set(display.geosets), variations: true, alpha };
      this.variants.set(key, variant);
    }
    return variant;
  }

  // A game object's model as it is (the client fills no replaceable textures for game objects), posed and played
  // on the sequence the client picks for its type and state (rule: goRule).
  modelVariant(model, rule, alpha = 1) {
    const key = `m${model}|${rule}${alpha !== 1 ? `|${alpha}` : ''}`;
    let variant = this.variants.get(key);
    if (variant === undefined) {
      variant = { key, url: cacheUrl(model), textures: null, geosets: null, rule, alpha };
      this.variants.set(key, variant);
    }
    return variant;
  }

  // --- Markers -------------------------------------------------------------------

  needsMarkers(eye, fogFar) {
    const last = this.lastMarkers;
    if (last === null || last.fogFar !== fogFar) return true;
    if (last.drawVersion !== this.models.drawVersion && performance.now() - last.at >= MARKER_REPLAN_MS) return true;
    return Math.hypot(eye.x - last.x, eye.y - last.y, eye.z - last.z) >= this.settings.value('streaming.requeue_distance');
  }

  // Markers for the spawns inside the marker radius that are shown but have no model drawn.
  planMarkers(eye, fogFar) {
    this.markerPlan = (this.markerPlan || 0) + 1;
    this.lastMarkers = { x: eye.x, y: eye.y, z: eye.z, fogFar, drawVersion: this.models.drawVersion,
      at: performance.now() };
    worldToThree(eye.x, eye.y, eye.z, this.eyeThree);
    const reach = Math.min(this.settings.value('lod.marker_radius'), fogFar);
    const size = this.settings.value('spawns.marker_size');
    const dim = this.settings.value('spawns.ignored_brightness');
    const shows = { creature: [this.showsType('creature', false), this.showsType('creature', true)],
      gameobject: [this.showsType('gameobject', false), this.showsType('gameobject', true)] };
    const effects = this.settings.value('render.show_effect_markers') === true;
    const invisibles = this.settings.value('render.show_invisible_objects') === true;
    const chosen = [];
    const faint = [];
    for (const cell of this.cellsNear(reach)) {
      for (const entry of cell) {
        if (!shows[entry.type][entry.ignored ? 1 : 0]) continue;
        if (entry.effect && !effects) continue;
        if (entry.invisible && !invisibles) continue;
        if (entry.building || (entry.instance !== null && entry.instance.drawn)) continue;
        if (entry.position.distanceTo(this.eyeThree) > reach) continue;
        (entry.invisible ? faint : chosen).push(entry);
      }
    }
    this.writeMarkers(this.markers, chosen, size, dim, (entry) => TINT[entry.type]);
    this.writeMarkers(this.faintMarkers, faint, size * INVISIBLE_SIZE, dim, () => TINT.invisible);
    this.shownMarkers = chosen.length + faint.length;
  }

  // Each marker stands on its spawn point (the diamond is 1.6 tall at size 1), or where its NPC walked.
  writeMarkers(markers, entries, size, dim, tintOf) {
    markers.set(entries.length, (index, matrix, tint) => {
      const entry = entries[index];
      entry.marker = { markers, plan: this.markerPlan, index, size };   // moveEntry moves it in place
      matrix.copy(this.markerMatrix(entry, size));
      const brightness = entry.ignored ? dim : 1;
      const base = tintOf(entry);
      tint[0] = base[0] * brightness;
      tint[1] = base[1] * brightness;
      tint[2] = base[2] * brightness;
    });
  }

  markerMatrix(entry, size) {
    const matrix = this.markerScratch || (this.markerScratch = new Matrix4());
    const lift = this.liftScratch || (this.liftScratch = new Vector3());
    lift.copy(entry.position);
    lift.y += size * 0.8;
    return matrix.makeScale(size, size, size).setPosition(lift);
  }

  cellsNear(radius) {
    const found = [];
    const low = { x: Math.floor((this.eyeThree.x - radius) / GRID_CELL), z: Math.floor((this.eyeThree.z - radius) / GRID_CELL) };
    const high = { x: Math.floor((this.eyeThree.x + radius) / GRID_CELL), z: Math.floor((this.eyeThree.z + radius) / GRID_CELL) };
    for (let x = low.x; x <= high.x; x += 1) {
      for (let z = low.z; z <= high.z; z += 1) {
        const cell = this.grid.get(cellKey(x, z));
        if (cell !== undefined) found.push(cell);
      }
    }
    return found;
  }

  // A map switch: models and markers of this map go.
  // Portal culling of units inside buildings, as the client links a unit to the WMO group it stands in
  // (streaming/model_streamer.js link and cull).
  cull(locate, isShown, version) {
    this.models.link(locate, version);
    this.models.cull(isShown);
  }

  dispose() {
    this.worn = [];
    this.wornAll = [];
    this.models.dispose();
    for (const markers of [this.markers, this.faintMarkers]) markers.dispose();
    this.entries.clear();
    this.grid.clear();
  }

  stats() {
    return { ...this.models.stats(), markers: this.shownMarkers, creatures: this.spawns.creatures.size,
      gameobjects: this.spawns.gameobjects.size, tiles: this.spawns.tiles.size, failedTiles: this.spawns.failed };
  }
}

function cacheUrl(path) {
  return new URL(`/cache/${path}`, self.location.origin).href;
}

function cellKey(x, z) {
  return `${x},${z}`;
}

// The game object types the client drives by state (GameObject_C.cpp CGGameObject_C::PostInit: the
// CGGameObject_C_TypeAnimated types): door, button, quest giver, chest, trap, spell focus, text, goober,
// transport, area damage, fishing node, ritual. The others stay on Stand.
const STATE_DRIVEN_TYPES = new Set([0, 1, 2, 3, 6, 8, 9, 10, 11, 12, 17, 18]);

// The client's sequence choice for a spawn (mdx/mdx_tracks.js goSequence): its type and state (spawn_state;
// 0 active, 1 ready; 2, destroyed, has no spawns and counts as ready here).
function goRule(spawn) {
  if (!STATE_DRIVEN_TYPES.has(spawn.type)) return 'stand';
  return spawn.state === 0 ? 'opened' : 'closed';
}

// render.play_still_go_types: gameobject_template types, comma-separated (a manual override, default none).
function goTypes(text) {
  return new Set(String(text || '').split(',').map((part) => part.trim()).filter((part) => part !== '')
    .map(Number).filter(Number.isInteger));
}

// What a standing NPC plays for its stand state (Unit.h UNITSTANDSTATE; Unit_C.cpp s_standStateAnims and
// ChooseAnimation; the names are g_animationNames', matched to the model's sequences by their first word). 0
// (standing) and 2 (sitting on a chair, which the client shows standing: ANIM_STATE_IDLE) have none.
const STAND_STATES = {
  1: { name: 'SitGround', mode: 'loop' },      // sitting
  3: { name: 'Sleep', mode: 'loop' },          // sleeping
  4: { name: 'SitChairLow', mode: 'loop' },
  5: { name: 'SitChairMed', mode: 'loop' },
  6: { name: 'SitChairHigh', mode: 'loop' },
  7: { name: 'Death', mode: 'end' },           // dead: Death held at its end
  8: { name: 'KneelLoop', mode: 'loop' },      // kneeling
};

// An NPC's state while standing: its emote state's animation, replayed (the client plays it over the stand
// state, except on a sleeping unit: Unit_C.cpp PlayEmoteAnimation), else its stand state's; undefined: Stand.
// An emote state the client does not play (app/spawns/routes.py: not in 0.5.3's Emotes.dbc, EmoteFlags 0x2,
// no animation) is ignored, as the client does, and noted as a data issue.
export function unitState(id, spawn) {
  const emote = spawn.emote;
  if (emote) {
    if (emote.problem !== null) {
      dataIssues.note('emote_not_played', `c${id}`, { emote_state: emote.state, problem: emote.problem });
    } else if (spawn.stand_state !== 3) {
      return { name: emote.animation, mode: 'loop' };
    }
  }
  return STAND_STATES[spawn.stand_state];
}

// An attached model's world matrix: its host's, times the attachment point, times its own scale (a rider).
function attached(hostMatrix, point, scale = 1) {
  const matrix = new Matrix4().multiplyMatrices(hostMatrix, point);
  return scale === 1 ? matrix : matrix.scale(new Vector3().setScalar(scale));
}

// A creature display's model alpha (CreatureDisplayInfo, 0-255) as 0..1.
function alphaOf(display) {
  return display.alpha === undefined ? 1 : display.alpha / 255;
}
