// Particles drawn as the 0.5.3 client draws them (CParticleEmitter2::RenderParticles,
// IRenderParticle; MdlParticleEmitter2.cpp: SetMaterialBlendMode, CreateParticleMaterial):
// every particle is a quad in view space around its position, 2 x scale wide, with the
// emitter's texture cell, its colour and alpha times the texture; a tail is a quad
// from the particle back along its velocity (x tail length) on screen, scale wide.
// Owned by ParticleMaterials: one material per emitter, shared by every instance
// of the model, drawn as a part of the model's InstancedMesh (mdx/mdx_model.js).
//
//   blend 0 alpha (source alpha, 1 - source alpha)   1 add (source alpha, one)
//         2 modulate (destination x source)           3 modulate 2x
//         4 alpha key (alpha tested, writes depth)
//   No depth writes but for alpha key; never culled; lit (flag 0x8000 off: the
//   client's fixed-function light on a normal facing the camera), fogged (0x40000 off).
//   0x100000 scales the particles with the model; 0x8000000 lays head quads in
//   the model's xy plane instead of facing the camera.
//
//   const materials = new ParticleMaterials(shared, wmoLight, textures)
//   const { geometry, material } = materials.part(emitter, snapshot)    (and later materials.release)
//   materials.setEnabled(on)          render.particles, live
//   materials.programVariants()       for GpuUploader.warmUp

import {
  AddEquation, BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, DstColorFactor, GLSL3, Group,
  InstancedBufferAttribute, InstancedMesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Sphere,
  SrcAlphaFactor, SrcColorFactor, Vector3, ZeroFactor,
} from 'three';
import { INTERIOR_DIRECTION } from '../mdx/mdx_material.js';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';
import { CLAMP } from '../renderer/texture_pool.js';
import { FLAG, MIN_TAIL_SPEED, STYLE } from './particle_simulation.js';

const ALPHA_KEY_CUTOFF = 0.75;
const BLENDS = ['alpha', 'add', 'modulate', 'modulate2x', 'alphakey'];
// Drawn after the models' own layers (renderOrder = layer index).
export const PARTICLE_RENDER_ORDER = 100;

const VERTEX = /* glsl */ `
in vec4 instanceLight;
in vec2 corner;
in vec4 particleColor;
in vec4 shape;      // scale, spin angle, tail length (0 for a head quad), unused
in vec3 velocity;   // model axes (glTF), for tails
uniform vec3 uAmbient;
uniform vec3 uDirect;
uniform vec3 uLightDirection;
uniform vec3 uInteriorDirection;
uniform float uWorkLight;
uniform float uInheritScale;
uniform float uXYQuads;
#ifdef SKINNED
// The play key: the emitter node's matrix now times the inverse of its still matrix (mdx/mdx_model.js
// animateSkeleton), its row in the model's bones texture, on the instance's phase clock.
in float instancePhase;
uniform highp sampler2D uBones;
uniform float uBoneGroup;
#endif
out vec2 vUv;
out vec4 vColor;
out vec3 vLight;
out float vDistance;

void main() {
#ifdef USE_INSTANCING
  mat4 placed = modelMatrix * instanceMatrix;
#else
  mat4 placed = modelMatrix;
#endif
  mat4 toView = viewMatrix * placed;
  vec3 pos = position;
  vec3 vel = velocity;
#ifdef SKINNED
  int column = int(uBoneGroup) * 3;
  int row = int(instancePhase);
  vec4 r0 = texelFetch(uBones, ivec2(column, row), 0);
  vec4 r1 = texelFetch(uBones, ivec2(column + 1, row), 0);
  vec4 r2 = texelFetch(uBones, ivec2(column + 2, row), 0);
  mat4 skin = mat4(r0.x, r1.x, r2.x, 0.0, r0.y, r1.y, r2.y, 0.0, r0.z, r1.z, r2.z, 0.0, r0.w, r1.w, r2.w, 1.0);
  pos = (skin * vec4(pos, 1.0)).xyz;
  vel = mat3(skin) * vel;
#endif
  vec4 center = toView * vec4(pos, 1.0);
  float scale = shape.x * mix(1.0, length(placed[0].xyz), uInheritScale);
  vec3 viewPosition;
  if (shape.z > 0.0) {
    vec3 back = (toView * vec4(-vel, 0.0)).xyz * shape.z;
    float speed2 = dot(back.xy, back.xy);
    if (speed2 >= ${MIN_TAIL_SPEED}) {
      vec2 side = back.xy * (scale / sqrt(speed2));
      viewPosition = center.xyz + (corner.x > 0.0 ? back : vec3(0.0)) + corner.y * vec3(-side.y, side.x, 0.0);
    } else {
      viewPosition = center.xyz + vec3(corner * scale, 0.0);
    }
  } else {
    float s = sin(shape.y);
    float c = cos(shape.y);
    vec2 turned = vec2(corner.x * c - corner.y * s, corner.y * c + corner.x * s) * scale;
    // In the model's xy plane: emitter x, y (a quarter turn about z) in glTF axes.
    vec3 inPlane = (toView * vec4(-turned.x, 0.0, turned.y, 0.0)).xyz;
    viewPosition = center.xyz + mix(vec3(turned, 0.0), inPlane, uXYQuads);
  }
  gl_Position = projectionMatrix * vec4(viewPosition, 1.0);
  vDistance = length(viewPosition);
  vUv = uv;
  vColor = particleColor;
  vec3 n = transpose(mat3(viewMatrix)) * vec3(0.0, 0.0, 1.0);   // facing the camera
  if (instanceLight.a > 0.5) {
    vec3 tint = instanceLight.rgb;
    vLight = mix(min(tint * 0.5 + tint * max(dot(n, -uInteriorDirection), 0.0), vec3(1.0)), vec3(1.0), uWorkLight);
  } else {
    vLight = min(uAmbient + uDirect * max(dot(n, -uLightDirection), 0.0), vec3(1.0)) * instanceLight.rgb;
  }
}
`;

const FRAGMENT = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uMap;
uniform float uMapLayer;
uniform float uLit;
uniform float uFogged;
in vec2 vUv;
in vec4 vColor;
in vec3 vLight;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}

void main() {
  vec4 base = texture(uMap, vec3(vUv, uMapLayer)) * vColor;
#ifdef ALPHA_TEST
  if (base.a < ${ALPHA_KEY_CUTOFF.toFixed(2)}) discard;
#endif
  vec3 color = base.rgb * mix(vec3(1.0), vLight, uLit);
#if defined(ADDITIVE)
  float visible = clamp((uFogFar - vDistance) / (uFogFar - uFogNear), 0.0, 1.0);
  outColor = vec4(color * mix(1.0, visible, uFogEnabled * uFogged), base.a);
#elif defined(MODULATE)
  outColor = vec4(base.rgb, 1.0);
#else
  vec3 fogged = applyFog(color, vDistance);
  outColor = vec4(mix(color, fogged, uFogged), base.a);
#endif
}
`;

export class ParticleMaterials {
  // shared: SceneUniforms.uniforms; wmoLight: WmoLightUniforms; textures: ModelTextures.
  constructor(shared, wmoLight, textures) {
    Object.assign(this, { shared, wmoLight, textures });
    this.materials = new Set();
    this.enabled = true;
  }

  // A model part for one emitter: its geometry (the snapshot's particles) and a new material on the
  // emitter's texture. The caller keeps `entry` (the texture) and gives both back with release().
  // capacity: the most particles the emitter can have alive (room for play to rewrite them in place).
  // bones: the model's bones texture uniform when the particles follow the emitter's node while playing
  // (emitter.group: its row), else null.
  part(emitter, snapshot, capacity = snapshot.length, bones = null) {
    const entry = this.textures.acquire(emitter.texture, CLAMP, CLAMP);
    const material = this.create(BLENDS[emitter.blend] || 'alpha', entry, emitter.flags, bones, emitter.group);
    return { geometry: particleGeometry(emitter, snapshot, capacity), material, entry };
  }

  release(part) {
    part.geometry.dispose();
    part.material.dispose();
    this.materials.delete(part.material);
    this.textures.release(part.entry);
  }

  create(blend, entry, flags, bones = null, boneGroup = -1) {
    const defines = {};
    if (bones !== null) defines.SKINNED = '';
    if (blend === 'alphakey') defines.ALPHA_TEST = '';
    if (blend === 'add') defines.ADDITIVE = '';
    if (blend === 'modulate' || blend === 'modulate2x') defines.MODULATE = '';
    const material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines,
      side: DoubleSide,
      uniforms: {
        uAmbient: this.shared.uAmbient,
        uDirect: this.shared.uDirect,
        uLightDirection: this.shared.uLightDirection,
        uFogEnabled: this.shared.uFogEnabled,
        uFogColor: this.shared.uFogColor,
        uFogNear: this.shared.uFogNear,
        uFogFar: this.shared.uFogFar,
        uWorkLight: this.wmoLight.uWorkLight,
        uInteriorDirection: { value: INTERIOR_DIRECTION },
        uMap: entry.map,
        uMapLayer: entry.layer,
        uLit: { value: flags & FLAG.UNLIT ? 0 : 1 },
        uFogged: { value: flags & FLAG.UNFOGGED ? 0 : 1 },
        uInheritScale: { value: flags & FLAG.INHERIT_SCALE ? 1 : 0 },
        uXYQuads: { value: flags & FLAG.XY_QUADS ? 1 : 0 },
        uBones: bones !== null ? bones : { value: null },
        uBoneGroup: { value: boneGroup },
      },
    });
    applyBlend(material, blend);
    material.visible = this.enabled;
    this.materials.add(material);
    return material;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    for (const material of this.materials) material.visible = enabled;
  }

  // Every particle program (one per blend), as instanced meshes to draw once at start-up.
  programVariants() {
    const geometry = particleGeometry({ style: STYLE.head }, [{ position: [0, 0, 0], velocity: [0, 0, 0],
      color: [1, 1, 1, 1], scale: 1, head: [0, 0], tail: [0, 0], cellSize: [1, 1], spin: 0, tailLength: 0 }]);
    geometry.setAttribute('instanceLight', new InstancedBufferAttribute(new Float32Array(4), 4));
    const skinnedGeometry = geometry.clone();   // the attributes are part of the program key
    skinnedGeometry.setAttribute('instancePhase', new InstancedBufferAttribute(new Float32Array(1), 1));
    const entry = { map: { value: null }, layer: { value: 0 } };
    const group = new Group();
    const materials = [];
    for (const skinned of [false, true]) {
      for (const blend of BLENDS) {
        const material = this.create(blend, entry, 0, skinned ? { value: null } : null, 0);
        this.materials.delete(material);   // warm-up materials are not switched by setEnabled
        material.visible = true;
        group.add(new InstancedMesh(skinned ? skinnedGeometry : geometry, material, 1));
        materials.push(material);
      }
    }
    return { group, materials };
  }
}

function applyBlend(material, blend) {
  if (blend === 'alphakey') return;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  const [source, destination] = {
    alpha: [SrcAlphaFactor, OneMinusSrcAlphaFactor],
    add: [SrcAlphaFactor, OneFactor],
    modulate: [DstColorFactor, ZeroFactor],
    modulate2x: [DstColorFactor, SrcColorFactor],
  }[blend];
  material.blendSrc = source;
  material.blendDst = destination;
}

// Corners as the client's vc / tc tables: (-1, 1) top left at texture (0, 0), ..., (1, -1) at (1, 1).
const CORNERS = [[-1, 1, 0, 0], [-1, -1, 0, 1], [1, 1, 1, 0], [1, -1, 1, 1]];

// One quad per head and one per tail. Model axes (x forward, y left, z up) become glTF's (-y, z, -x).
// capacity: room for this many particles (the simulation's most alive), so play can rewrite them in place.
function particleGeometry(emitter, particles, capacity = particles.length) {
  const head = emitter.style === STYLE.head || emitter.style === STYLE.both;
  const tail = emitter.style === STYLE.tail || emitter.style === STYLE.both;
  const quads = Math.max(capacity, particles.length) * ((head ? 1 : 0) + (tail ? 1 : 0));
  const position = new Float32Array(quads * 12);
  const velocity = new Float32Array(quads * 12);
  const corner = new Float32Array(quads * 8);
  const uv = new Float32Array(quads * 8);
  const color = new Float32Array(quads * 16);
  const shape = new Float32Array(quads * 16);
  const index = new Uint32Array(quads * 6);
  for (let quad = 0; quad < quads; quad += 1) {
    index.set([0, 1, 2, 2, 1, 3].map((offset) => quad * 4 + offset), quad * 6);
    for (let k = 0; k < 4; k += 1) corner.set([CORNERS[k][0], CORNERS[k][1]], (quad * 4 + k) * 2);
  }
  const arrays = { position, velocity, uv, color, shape };
  const { count, center, reach } = fillParticles(arrays, emitter, particles, quads);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('velocity', new BufferAttribute(velocity, 3));
  geometry.setAttribute('corner', new BufferAttribute(corner, 2));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setAttribute('particleColor', new BufferAttribute(color, 4));
  geometry.setAttribute('shape', new BufferAttribute(shape, 4));
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.setDrawRange(0, count * 6);
  geometry.userData.particleArrays = arrays;
  geometry.userData.particleQuads = quads;
  // The sphere around every quad (three.js and the streamer cull with it), with room for the particles to move
  // while playing.
  let radius = 0;
  for (let v = 0; v < count * 4; v += 1) {
    radius = Math.max(radius, Math.hypot(position[v * 3] - center.x, position[v * 3 + 1] - center.y,
      position[v * 3 + 2] - center.z));
  }
  geometry.boundingSphere = new Sphere(center, (radius + reach) * 1.5 + 1);
  return geometry;
}

// Play: the particles written again into a geometry made by particleGeometry (no new buffers).
export function rewriteParticles(geometry, emitter, particles) {
  const arrays = geometry.userData.particleArrays;
  const { count } = fillParticles(arrays, emitter, particles, geometry.userData.particleQuads);
  for (const name of ['position', 'velocity', 'uv', 'particleColor', 'shape']) {
    const attribute = geometry.getAttribute(name);
    attribute.needsUpdate = true;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * 4 * attribute.itemSize);
  }
  geometry.setDrawRange(0, count * 6);
}

// The quads of the particles, from the first, at most `quads`: {count, center, reach}.
function fillParticles(arrays, emitter, particles, quads) {
  const head = emitter.style === STYLE.head || emitter.style === STYLE.both;
  const tail = emitter.style === STYLE.tail || emitter.style === STYLE.both;
  const { position, velocity, uv, color, shape } = arrays;
  let quad = 0;
  let reach = 0;
  const center = new Vector3();
  const add = (particle, cell, tailLength) => {
    if (quad >= quads) return;
    const [x, y, z] = particle.position;
    const [vx, vy, vz] = particle.velocity;
    for (let k = 0; k < 4; k += 1) {
      const v = quad * 4 + k;
      position.set([-y, z, -x], v * 3);
      velocity.set([-vy, vz, -vx], v * 3);
      uv.set([cell[0] + CORNERS[k][2] * particle.cellSize[0], cell[1] + CORNERS[k][3] * particle.cellSize[1]], v * 2);
      color.set(particle.color, v * 4);
      shape.set([particle.scale, particle.spin, tailLength, 0], v * 4);
    }
    const speed = Math.hypot(vx, vy, vz) * tailLength;
    reach = Math.max(reach, Math.abs(particle.scale) * Math.SQRT2 + speed);
    center.x += -y; center.y += z; center.z += -x;
    quad += 1;
  };
  for (const particle of particles) {
    if (head) add(particle, particle.head, 0);
    if (tail) add(particle, particle.tail, Math.max(particle.tailLength, 1e-6));
  }
  if (quad > 0) center.divideScalar(quad);
  return { count: quad, center, reach };
}
