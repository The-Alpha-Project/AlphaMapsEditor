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
import { createMdxMaterial } from './mdx_material.js';
import { attachmentMatrices, groupMatrices, nodePose } from './mdx_pose.js';
import { moveClock, playClock, stillClock, textureMatrix } from './mdx_tracks.js';

const MAX_WARM_UP_SECONDS = 30;
export const MOTIONS = ['stand', 'walk', 'run'];   // the bones texture's row blocks (rowOf)

export class MdxModel {
  // clocks: the play key's phase clocks per model (render.play_clocks), rows of the bones texture.
  constructor({ path, data, textures, shared, wmoLight, memory, particles, category = 'doodads', variant = null,
    clocks = 4 }) {
    Object.assign(this, { path, data, textures, shared, wmoLight, memory, particles, category, clocks });
    this.replaceable = (variant && variant.textures) || {};
    this.geosets = (variant && variant.geosets) || null;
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
    // Rows of the bones texture: per motion (MOTIONS: standing, walking, running) one row per phase clock, then
    // one row that stays the identity, the still pose, for instances that never move (game objects of the
    // types in render.play_still_go_types; streaming/model_streamer.js rowOf).
    this.stillRow = MOTIONS.length * clocks;
    this.bones = (meta.groupCount || 0) > 0 && data.stillInverse
      ? { value: bonesTexture(meta.groupCount, this.stillRow + 1) } : null;
    // Walking and running animations play at speed / (the sequence's move speed x the model's scale), as the
    // client's DetermineWalkRunTimeScale; set by the walkers (movement/npc_walkers.js): {walk, run}.
    this.moveRates = { walk: 1, run: 1 };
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
      const tint = nodeExtras.still_color !== undefined
        ? [...nodeExtras.still_color, nodeExtras.still_alpha] : null;
      const skinned = this.bones !== null && geometry.getAttribute('group') !== undefined;
      this.parts.push({ geometry, material: this.material(fields.material, fields.pivot >= 0, tint, skinned),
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

  // The play key's bones (needs this.animation, the 'animation' job's result): for each phase clock the pose at
  // its time, each matrix group's matrix times the inverse of its still matrix, written as the bones texture's
  // rows. All instances on one clock move together; instances are spread over the clocks.
  // clocks: the phase clocks drawn instances use (all when not known).
  animateSkeleton(seconds, rows = null) {
    const animation = this.animation;
    const texture = this.bones.value;
    const pixels = texture.image.data;
    const width = texture.image.width;
    const inverse = this.data.stillInverse;
    const product = new Array(16);
    for (let clock = 0; clock < this.stillRow; clock += 1) {
      if (rows !== null && rows !== undefined && !rows.has(clock)) continue;
      const motion = MOTIONS[Math.floor(clock / this.clocks)];
      const phase = (clock % this.clocks) / this.clocks;
      const at = motion === 'stand' ? playClock(animation, seconds, phase, this.rule)
        : moveClock(animation, seconds, phase, motion, this.moveRates[motion]);
      const pose = nodePose(animation.nodes, at);
      this.playAttachments[clock] = attachmentMatrices(animation.nodes, pose);   // worn items follow these
      texture.addUpdateRange(clock * width * 4, width * 4);   // only the rows posed go to the GPU
      const groups = groupMatrices(pose, animation.groups);
      groups.forEach((g, index) => {
        const s = inverse.subarray(index * 16, index * 16 + 16);
        for (let column = 0; column < 4; column += 1) {
          for (let row = 0; row < 4; row += 1) {
            product[column * 4 + row] = g[row] * s[column * 4] + g[4 + row] * s[column * 4 + 1]
              + g[8 + row] * s[column * 4 + 2] + g[12 + row] * s[column * 4 + 3];
          }
        }
        const at = (clock * width + index * 3) * 4;
        for (let row = 0; row < 3; row += 1) {
          pixels[at + row * 4] = product[row];
          pixels[at + row * 4 + 1] = product[4 + row];
          pixels[at + row * 4 + 2] = product[8 + row];
          pixels[at + row * 4 + 3] = product[12 + row];
        }
      });
    }
    texture.needsUpdate = true;
    this.poseVersion += 1;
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
  material(index, billboard = false, tint = null, skinned = false) {
    const key = `${index}|${billboard ? 'billboard' : ''}|${tint === null ? '' : tint.map((v) => v.toFixed(3)).join(',')}`
      + (skinned ? '|skinned' : '');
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
      skinned ? this.bones : null);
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

// A float texture of `groups` x 3 texels (a matrix's three rows) by `clocks` rows, every matrix the identity.
function bonesTexture(groups, clocks) {
  const data = new Float32Array(groups * 3 * clocks * 4);
  for (let clock = 0; clock < clocks; clock += 1) {
    for (let group = 0; group < groups; group += 1) {
      for (let row = 0; row < 3; row += 1) data[((clock * groups + group) * 3 + row) * 4 + row] = 1;
    }
  }
  const texture = new DataTexture(data, groups * 3, clocks, RGBAFormat, FloatType);
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}
