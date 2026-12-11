// One MDX model variant on the GPU (a doodad, an NPC or a game object), built
// from a decoded 'model' job: a list of parts, each a geometry (the geoset's
// layers merged per material by the worker) with its material. A ModelStreamer
// draws every part as one InstancedMesh for all instances of the variant.
// Built in slices like a WMO; textures are TexturePool layers.
//
// A variant is the model with what a display sets (app/lookups/owner.py):
//   textures   {replaceable id: url}: the textures the client puts on the
//              model's replaceable slots (creature skins 11-13, a humanoid's
//              baked texture 1 and hair 6). A slot without one stays untextured,
//              as for doodads and game objects, which the client never fills.
//   geosets    a Set of the geosets (selection groups) to show, or null for all:
//              a humanoid base model holds every hair style and clothing variant.
//   alpha      the display's model alpha (CreatureDisplayInfo, 0..1; 1 when absent): every geoset's alpha
//              times this, and an opaque or alpha-keyed layer alpha blended while it is below 1, as the client's
//              ModelSetVertexAlpha (Engine/Source/Model/ModelMisc.cpp GeosetSetVertexAlpha; Unit_C.cpp
//              UpdateUnitAlpha). The unit's worn items and its mount take its alpha too (linked models).
//
//   model = new MdxModel(...); while (!model.step(deadline)) {...}; await model.ready
//   model.parts -> [{geometry, material, renderOrder}], model.radius (yards, unscaled)
//   model.dispose()
//
// Particle emitters (the GLB's scene extras) are simulated once per model for a few seconds
// (particles/particle_simulation.js; the emitter's life span, at most 30 s) and kept as they are then:
// one part per emitter, drawn after the model's own layers (particles/particle_material.js). The same
// seed per model and emitter makes every load and every instance look the same.

import { DataTexture, FloatType, Matrix4, NearestFilter, RGBAFormat } from 'three';
import { packedGeometry, unpackModel } from '../models/packed_geometry.js';
import { CLAMP } from '../renderer/texture_pool.js';
import { geometryBytes } from '../stats/gpu_memory.js';
import { PARTICLE_RENDER_ORDER, rewriteParticles } from '../particles/particle_material.js';
import { ParticleSimulation, seedOf } from '../particles/particle_simulation.js';
import { dataIssues } from '../issues/data_issues.js';
import { createMdxMaterial } from './mdx_material.js';
import { attachmentMatrices, geosetStill, nodePose, writeSkin } from './mdx_pose.js';
import {
  animationGroup, moveClock, playClock, StandSchedule, standClock, stateClock, stillClock, textureMatrix,
} from './mdx_tracks.js';

const MAX_WARM_UP_SECONDS = 30;
export const MOTIONS = ['stand', 'walk', 'run', 'swim', 'swimidle'];   // the bones texture's row blocks (rowOf)

export class MdxModel {
  // clocks: the play key's phase clocks per model (render.play_clocks), rows of the bones texture.
  constructor({ path, data, textures, shared, wmoLight, memory, particles, category = 'doodads', variant = null,
    clocks = 4 }) {
    Object.assign(this, { path, data, textures, shared, wmoLight, memory, particles, category, clocks });
    this.replaceable = (variant && variant.textures) || {};
    this.geosets = (variant && variant.geosets) || null;
    this.alpha = variant && variant.alpha !== undefined ? variant.alpha : 1;
    // A game object plays the sequence the client picks for its type and state (mdx/mdx_tracks.js goSequence).
    this.rule = (variant && variant.rule) || null;
    const { rows, meta } = unpackModel(data);
    this.meta = meta;
    this.pending = rows;
    this.radius = meta.radius || 1;
    this.parts = [];
    this.materials = new Map();
    this.acquired = [];
    this.particleParts = [];
    this.textureAnimated = [];   // {material, animation}: layers with a texture animation
    // Skinning for the play key (mdx/mdx_material.js SKINNED): a model the loader worker posed keeps each
    // vertex's matrix group; the bones texture holds per group and clock its matrix relative to the still pose
    // (identity until it plays), the tracks come from the worker on the first play (animation).
    // Rows of the bones texture: per motion (MOTIONS: standing, walking, running, swimming, floating) one row per phase clock, then
    // one row that stays the identity, the still pose, for instances that never move (game objects of the
    // types in render.play_still_go_types; streaming/model_streamer.js rowOf).
    // After it, per stand or emote state an instance holds (stateRow, step 3.8d) one row per phase clock, added
    // as instances need them (the texture grows).
    this.stillRow = MOTIONS.length * clocks;
    // Animated geosets (GEOA tracks; the worker numbered them, meta.geosetColumns): after the group matrices, one
    // texel per geoset and row, its colour and alpha at the row's clock (poseRow); every row starts at the
    // frozen pose's values, and the still row keeps them.
    this.geosetStills = geosetStills(meta);
    this.bones = (meta.groupCount || 0) > 0 && data.stillInverse
      ? { value: bonesTexture(meta.groupCount, this.stillRow + 1, this.geosetStills) } : null;
    this.states = [];             // per state block: {key, state, base}; its rows base .. base + clocks - 1
    this.stateBases = new Map();  // state key -> base row, or null when the model lacks the animation
    this.frozenRows = new Set();  // state rows still to be posed at their frozen pose (posePending)
    // A unit's Stand variations while playing (variant.variations: NPCs): one schedule per phase clock, seeded by
    // the variant (the display) and the clock (mdx_tracks.js StandSchedule), made on the first play.
    this.variations = Boolean(variant && variant.variations);
    this.variantKey = (variant && variant.key) || path;
    this.standSchedules = null;
    // Walking and running animations play at speed / (the sequence's move speed x the model's scale), as the
    // client's DetermineWalkRunTimeScale; set by the walkers (movement/npc_walkers.js): {walk, run}.
    this.moveRates = { walk: 1, run: 1, swim: 1, swimidle: 1 };
    this.animation = null;
    this.lastAnimated = 0;
    this.usedClocks = null;   // the rows drawn instances use (streaming/model_streamer.js rowOf)
    this.playAttachments = [];   // per row, while playing: attachment id -> 16 numbers (model space, glTF axes)
    this.poseVersion = 0;        // grows with every skeleton update
    this.emitters = [...(meta.emitters || [])];
    this.bytes = 0;
    this.ready = null;
  }

  step(deadline) {
    while (this.pending.length > 0) {
      const { row, fields } = this.pending.shift();
      if (!this.shows(fields.node)) continue;
      const geometry = packedGeometry(this.data, row, fields);
      this.bytes += geometryBytes(geometry);
      // A geoset's later layers draw over its earlier ones (the material's extras.layer).
      const gltf = this.meta.materials[fields.material];
      const layer = (gltf.extras && gltf.extras.layer) || 0;
      const nodeExtras = (this.meta.nodes[fields.node] || {}).extras || {};
      const skinned = this.bones !== null && geometry.getAttribute('group') !== undefined;
      // An animated geoset of a skinned part takes its colour and alpha from its column, per row; else the tint.
      const column = skinned && nodeExtras.geoset_column !== undefined
        ? { index: this.meta.groupCount * 3 + nodeExtras.geoset_column, fades: nodeExtras.geoset_fades === true } : null;
      const tint = column === null && nodeExtras.still_color !== undefined
        ? [...nodeExtras.still_color, nodeExtras.still_alpha] : null;
      if (column === null && nodeExtras.geoset_column !== undefined && Math.trunc(nodeExtras.still_alpha * 255) <= 0) {
        this.bytes -= geometryBytes(geometry);   // built for playing, but this part cannot play: hidden at the
        geometry.dispose();                       // frozen pose as before
        continue;
      }
      this.parts.push({ geometry, material: this.material(fields.material, fields.pivot >= 0, tint, skinned, column),
        renderOrder: layer, skinned });
      if (performance.now() >= deadline) break;
    }
    if (this.pending.length > 0) return false;
    while (this.emitters.length > 0) {
      this.addParticles(this.emitters.shift());
      if (performance.now() >= deadline) return false;
    }
    if (this.ready === null) {
      this.memory.add(this.category, this.bytes);
      this.ready = Promise.all(this.acquired.map((entry) => this.textures.ready(entry)));
    }
    return true;
  }

  // The play key (animation/play_clock.js): texture animations at the clock, particles stepped on by `step`
  // seconds and written again. Shared by every instance of the model (one material, one geometry).
  animate(seconds, step) {
    if (this.textureAnimated.length > 0) {
      const clock = playClock(this.meta, seconds, 0, this.rule);
      for (const { material, animation } of this.textureAnimated) {
        const m = textureMatrix(animation, clock);
        material.uniforms.uUvRow0.value.set(m[0], m[1], m[2]);
        material.uniforms.uUvRow1.value.set(m[3], m[4], m[5]);
      }
    }
    if (step > 0 && this.particles.enabled) {
      for (const part of this.particleParts) {
        part.simulation.run(step);
        rewriteParticles(part.geometry, part.emitter, part.simulation.snapshot());
      }
    }
  }

  // Whether animate() has anything to move.
  get moves() {
    return this.textureAnimated.length > 0 || this.particleParts.length > 0;
  }

  // The play key's bones (needs this.animation, the 'animation' job's result): for each row the pose at its
  // clock, each matrix group's matrix times the inverse of its still matrix, written as the bones texture's row.
  // Rows: per motion and phase clock (standing: Stand, or its variations by the client's pick for a unit), the
  // still row (never posed), then the state rows (stateRow). All instances on one row move together; instances
  // are spread over the clocks. rows: the rows drawn instances use (all when not known).
  animateSkeleton(seconds, rows = null) {
    const all = rows === null || rows === undefined;
    const wanted = all ? this.allRows() : rows;
    for (const row of wanted) this.poseRow(row, this.clockOf(row, seconds, false));
    this.finishPose();
  }

  // State rows made since the last call, at their frozen pose (before anything played; while stopped after play
  // at `seconds`), so a sitting NPC sits even when frozen. Needs this.animation. -> whether any was posed.
  posePending(seconds) {
    if (this.frozenRows.size === 0) return false;
    for (const row of this.frozenRows) this.poseRow(row, this.clockOf(row, seconds, seconds <= 0));
    this.frozenRows.clear();
    this.finishPose();
    return true;
  }

  // Play stopped (animation/play_clock.js): every row back to the frozen pose, as before anything played. The
  // motion rows to the identity (the still pose), the state rows posed frozen again (posePending, next frame),
  // texture animations at their start; particles keep their simulation.
  resetPose() {
    if (this.textureAnimated.length > 0) {   // as built (the still clock)
      const clock = stillClock(this.meta, this.rule);
      for (const { material, animation } of this.textureAnimated) {
        const m = textureMatrix(animation, clock);
        material.uniforms.uUvRow0.value.set(m[0], m[1], m[2]);
        material.uniforms.uUvRow1.value.set(m[3], m[4], m[5]);
      }
    }
    if (this.bones === null) return;
    const texture = this.bones.value;
    const fresh = bonesTexture(this.meta.groupCount, texture.image.height, this.geosetStills);
    texture.image.data.set(fresh.image.data);
    fresh.dispose();
    this.freshBones = true;   // the whole texture goes up (finishPose)
    this.playAttachments = [];
    for (const { base } of this.states) for (let row = base; row < base + this.clocks; row += 1) this.frozenRows.add(row);
    this.finishPose();
  }

  // The base row of a stand or emote state ({name, mode}, mdx_tracks.js stateClock) for this model, made on
  // first use; null when the model has no such animation (the instance stands) or cannot be posed.
  stateRow(state) {
    if (this.bones === null) return null;
    const key = `${state.name.toLowerCase()}|${state.mode}`;
    if (this.stateBases.has(key)) return this.stateBases.get(key);
    let base = null;
    if (animationGroup(this.meta, state.name) === null) {
      dataIssues.note('animation_missing', `${this.path}|${state.name}`, { model: this.path, animation: state.name });
    } else {
      base = this.stillRow + 1 + this.states.length * this.clocks;
      this.states.push({ key, state, base });
      this.growBones(base + this.clocks);
      for (let row = base; row < base + this.clocks; row += 1) this.frozenRows.add(row);
    }
    this.stateBases.set(key, base);
    return base;
  }

  allRows() {
    const rows = [];
    for (let row = 0; row < this.stillRow; row += 1) rows.push(row);
    for (const { base } of this.states) for (let row = base; row < base + this.clocks; row += 1) rows.push(row);
    return rows;
  }

  // A row's clock at `seconds` (frozen: the state's frozen pose).
  clockOf(row, seconds, frozen) {
    const animation = this.animation;
    const phaseIndex = row < this.stillRow ? row % this.clocks : (row - this.stillRow - 1) % this.clocks;
    const phase = phaseIndex / this.clocks;
    if (row > this.stillRow) {
      const block = this.states[Math.floor((row - this.stillRow - 1) / this.clocks)];
      return stateClock(animation, seconds, phase, block.state, frozen) || playClock(animation, seconds, phase);
    }
    const motion = MOTIONS[Math.floor(row / this.clocks)];
    if (motion !== 'stand') return moveClock(animation, seconds, phase, motion, this.moveRates[motion]);
    const schedule = this.standSchedule(phaseIndex);
    return schedule !== null ? standClock(animation, seconds, schedule) : playClock(animation, seconds, phase, this.rule);
  }

  // The Stand schedule of a phase clock, for a unit whose Stand has variations; else null.
  standSchedule(phaseIndex) {
    if (!this.variations || this.rule !== null) return null;
    if (this.standSchedules === null) {
      const group = animationGroup(this.animation, 'stand');
      this.standSchedules = group === null || group.variations.length === 0 ? []
        : Array.from({ length: this.clocks }, (_, index) => new StandSchedule(group, scheduleSeed(this.variantKey, index)));
    }
    return this.standSchedules[phaseIndex] || null;
  }

  // One row of the bones texture posed at `at` (a clock), and its attachment points (worn items follow them).
  poseRow(row, at) {
    const animation = this.animation;
    const texture = this.bones.value;
    const width = texture.image.width;
    const pose = nodePose(animation.nodes, at);
    this.playAttachments[row] = attachmentMatrices(animation.nodes, pose);
    texture.addUpdateRange(row * width * 4, width * 4);   // only the rows posed go to the GPU
    writeSkin(pose, animation.groups, this.data.stillInverse, texture.image.data, row * width * 4);
    // The animated geosets' colour and alpha at this clock (the client's GEOA, as the frozen pose's geosetStill).
    const geosets = animation.geosets || [];
    const base = (row * width + this.meta.groupCount * 3) * 4;
    for (let column = 0; column < geosets.length && column < this.geosetStills.length; column += 1) {
      const { color, alpha } = geosetStill(geosets[column], at);
      texture.image.data.set([color[0], color[1], color[2], alpha], base + column * 4);
    }
  }

  finishPose() {
    // A texture not uploaded yet goes up whole: three.js uploads only the update ranges even the first time.
    if (this.freshBones) this.bones.value.clearUpdateRanges();
    this.freshBones = false;
    this.bones.value.needsUpdate = true;
    this.poseVersion += 1;
  }

  // The bones texture with at least `rows` rows: a taller one with the old rows copied (and new rows the
  // identity), swapped in the shared uniform so every material and particle part sees it.
  growBones(rows) {
    const old = this.bones.value;
    if (old.image.height >= rows) return;
    const texture = bonesTexture(this.meta.groupCount, rows, this.geosetStills);
    texture.image.data.set(old.image.data);
    this.bones.value = texture;
    this.freshBones = true;
    old.dispose();
  }

  // The attachment points at the frozen pose: attachment id -> Matrix4 (model space, glTF axes), as the
  // client places an attached model (posed by the loader worker, mdx/mdx_pose.js).
  attachments() {
    if (this.attachmentMatrices === undefined) {
      this.attachmentMatrices = new Map(Object.entries(this.meta.attachments || {})
        .map(([id, elements]) => [Number(id), new Matrix4().fromArray(elements)]));
    }
    return this.attachmentMatrices;
  }

  addParticles(emitter) {
    const simulation = new ParticleSimulation(emitter, seedOf(`${this.path}|${emitter.id}`));
    simulation.run(Math.min(emitter.life, MAX_WARM_UP_SECONDS) + 1);
    const snapshot = simulation.snapshot();
    if (snapshot.length === 0) return;
    // While playing, the particles follow the emitter's node: its row in the bones texture (loader worker).
    const skinned = this.bones !== null && emitter.group >= 0;
    const part = this.particles.part(emitter, snapshot, simulation.capacity, skinned ? this.bones : null);
    part.simulation = simulation;
    part.emitter = emitter;
    this.particleParts.push(part);
    this.acquired.push(part.entry);
    this.bytes += geometryBytes(part.geometry);
    this.parts.push({ geometry: part.geometry, material: part.material, renderOrder: PARTICLE_RENDER_ORDER, skinned });
  }

  // Whether the variant shows the geoset of this GLB node.
  shows(node) {
    if (this.geosets === null) return true;
    const extras = this.meta.nodes[node].extras || {};
    return this.geosets.has(extras.selection_group || 0);
  }

  // billboard: the part has per-vertex pivots (GLB _PIVOT) and turns to face the camera; tint: the geoset's
  // colour and alpha at the frozen pose [r, g, b, a] (GEOA, posed by the loader worker), or null.
  // column: {index, fades} for an animated geoset (its colour and alpha per row), or null.
  material(index, billboard = false, tint = null, skinned = false, column = null) {
    if (this.alpha < 1) tint = tint === null ? [1, 1, 1, this.alpha] : [tint[0], tint[1], tint[2], tint[3] * this.alpha];
    const key = `${index}|${billboard ? 'billboard' : ''}|${tint === null ? '' : tint.map((v) => v.toFixed(3)).join(',')}`
      + (skinned ? '|skinned' : '') + (column === null ? '' : `|g${column.index}${column.fades ? 'f' : ''}`);
    let material = this.materials.get(key);
    if (material !== undefined) return material;
    const gltf = this.meta.materials[index];
    const textureInfo = gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorTexture;
    const replaceable = gltf.extras && gltf.extras.replaceable;
    let map = null;
    if (textureInfo !== undefined) {
      const source = this.meta.textures[textureInfo.index];
      map = this.textures.acquire(source.url, source.wrapS, source.wrapT);
    } else if (replaceable !== undefined && this.replaceable[replaceable] !== undefined) {
      // The client's replaceable textures are clamped (TEXS flags 0 in all but four, surveyed).
      map = this.textures.acquire(this.replaceable[replaceable], CLAMP, CLAMP);
    }
    if (map !== null) this.acquired.push(map);
    // A texture animation (TXAN): its transform at the still pose, the start of the Stand sequence.
    const animation = this.meta.textureAnimations && this.meta.textureAnimations[(gltf.extras || {}).texture_animation];
    const uv = animation ? textureMatrix(animation, stillClock(this.meta, this.rule)) : undefined;
    material = createMdxMaterial(this.shared, this.wmoLight, gltf, map, billboard, uv, tint,
      skinned ? this.bones : null, this.alpha < 1 || (column !== null && column.fades),
      column === null ? null : column.index);
    if (animation) this.textureAnimated.push({ material, animation });
    this.materials.set(key, material);
    return material;
  }

  dispose() {
    if (this.bones !== null) this.bones.value.dispose();
    for (const part of this.parts) part.geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    for (const part of this.particleParts) this.particles.release(part);   // its texture too
    const own = new Set(this.particleParts.map((part) => part.entry));
    for (const entry of this.acquired) if (!own.has(entry)) this.textures.release(entry);
    if (this.ready !== null) this.memory.remove(this.category, this.bytes);
    this.parts = [];
    this.materials.clear();
    this.acquired = [];
    this.particleParts = [];
    this.textureAnimated = [];
  }
}

// A phase clock's Stand schedule seed: the variant's key and the clock, so every load gives the same schedules.
function scheduleSeed(path, clock) {
  let hash = 2166136261;
  const text = `${path}|${clock}`;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

// A float texture of `groups` x 3 texels (a matrix's three rows) by `clocks` rows, every matrix the identity.
// An animated geoset's frozen colour and alpha per column (node extras from the worker), [r, g, b, a] each.
function geosetStills(meta) {
  const stills = new Array(meta.geosetColumns || 0).fill(null).map(() => [1, 1, 1, 1]);
  for (const node of meta.nodes || []) {
    const extras = node.extras || {};
    if (extras.geoset_column === undefined || extras.geoset_column >= stills.length) continue;
    stills[extras.geoset_column] = [...(extras.still_color || [1, 1, 1]), extras.still_alpha ?? 1];
  }
  return stills;
}

function bonesTexture(groups, clocks, stills = []) {
  const width = groups * 3 + stills.length;
  const data = new Float32Array(width * clocks * 4);
  for (let clock = 0; clock < clocks; clock += 1) {
    for (let group = 0; group < groups; group += 1) {
      for (let row = 0; row < 3; row += 1) data[(clock * width + group * 3 + row) * 4 + row] = 1;
    }
    stills.forEach((still, column) => data.set(still, (clock * width + groups * 3 + column) * 4));
  }
  const texture = new DataTexture(data, width, clocks, RGBAFormat, FloatType);
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}
