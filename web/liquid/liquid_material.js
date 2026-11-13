// Liquid surfaces as the 0.5.3 client draws them (WorldClient/WorldScene.cpp:
// RenderWater, RenderOcean, RenderMagma; MapWater.cpp; MapObjRender.cpp:
// RenderLiquid_0), owned by LiquidMaterials: one material per rule, shared by
// every tile and building. All opaque, fogged, seen from both sides.
//
//   terrain river   colour from the light's water colours 2 -> 3: above water by the vertex's depth byte
//                   (/ 9 * 0.2142857, capped at 1: fully "deep" from 42 depth units), with the camera
//                   in river water by the distance from the camera (squared / 225, so fully "deep" from
//                   15 yards) (MapWater.cpp RenderRiver0V: camLiquid); lit by the sun from above,
//                   plus the lake texture at world x, y * 0.14 (texture blend Add)
//   terrain ocean   colour from water colours 0 -> 1 by the vertex's depth byte (* 21/36 * 0.0375,
//                   capped at 1; the deepest row darkened to 75 % brightness), lit, plus the ocean
//                   texture at world x, y * 0.11
//   terrain magma   the lava texture at the vertex's s, t * 3/256, unlit (scrolling 0.025 per second
//                   comes with the play key; the still frame is at time 0)
//   terrain slime   not drawn: the client's CChunkLiquid::Render has no case for it
//   WMO water       one texture per cell (the vertex's column and row), plus a colour (Add): outside the
//                   light's water colour 3, lit; inside the liquid material's diffuse colour, unlit.
//                   Texture lake, or fast water for liquid type 8 (one group, in Stormwind)
//   WMO magma, slime  the lava or slime texture at the vertex's s, t / 256, unlit
//
// Textures: the client's 30 frames per liquid (XTextures\<set>\<name>.<1-30>.blp, 1.25 seconds a
// loop); the still frame is frame 1. They are model textures: the texture pool and its KTX2/DXT path.
// While the play key runs (animate): frame floor(fmod(t, loop) / loop * 30) (CMap::GetLiquidTexture),
// the other 29 frames acquired on the first play; terrain magma scrolls u by frac(t * 0.025)
// (CChunkLiquid::RenderMagma0V).
// The client's specular water pixel shader (Ocean0.bls, an option) is not done.

import { BufferAttribute, BufferGeometry, DoubleSide, GLSL3, Group, Mesh, ShaderMaterial, Vector3 } from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';
import { REPEAT } from '../renderer/texture_pool.js';

export const LIQUID_KINDS = { river: 0x04, ocean: 0x08, magma: 0x10, slime: 0x20 };

// The client's texture sets (CMap::liquidTexBaseName), frame 1.
const TEXTURES = {
  lake: 'xtextures/river/lake_a',
  fast: 'xtextures/river/fast_a',
  ocean: 'xtextures/ocean/ocean_h',
  lava: 'xtextures/lava/lava',
  slime: 'xtextures/slime/slime',
};
const FRAMES = 30;
// Frames 0.5.3 has per texture set: all 30, but fast water has 16 (fast_a.1-16); its later frames repeat the
// first 16 (the client asks for 30 and would find nothing for 17-30).
const FRAMES_PRESENT = { fast: 16 };
const LOOP_SECONDS = 1.25;
const MAGMA_SCROLL = 0.025;

const VERTEX = /* glsl */ `
#ifdef TERRAIN
in vec2 liquidValue;
#endif
uniform vec3 uAmbient;
uniform vec3 uDirect;
uniform vec3 uLightDirection;
uniform float uRiverByDistance;
uniform float uScroll;
out vec2 vUv;
out float vDepth;
out vec3 vLight;
out float vDistance;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec4 viewPosition = viewMatrix * world;
  gl_Position = projectionMatrix * viewPosition;
  vDistance = length(viewPosition.xyz);
  vec2 worldXY = vec2(-world.z, -world.x);   // three.js axes back to the client's x north, y west
  vLight = min(uAmbient + uDirect * max(-uLightDirection.y, 0.0), vec3(1.0));   // a normal straight up
  vDepth = 0.0;
#if defined(RIVER)
  vec3 toCamera = world.xyz - cameraPosition;
  vDepth = mix(liquidValue.x * (1.0 / 9.0) * 0.21428572, dot(toCamera, toCamera) / 225.0, uRiverByDistance);
  vUv = worldXY * 0.14;
#elif defined(OCEAN)
  vDepth = liquidValue.x * (21.0 / 36.0) * 0.0375;
  vUv = worldXY * 0.11;
#elif defined(TERRAIN)
  vUv = liquidValue * (3.0 / 256.0) + vec2(uScroll, 0.0);
#else
  vUv = uv;   // WMO liquids: declared by three.js for every ShaderMaterial
#endif
}
`;

const FRAGMENT = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uMap;
uniform float uMapLayer;
uniform vec3 uWater[4];
uniform vec3 uColor;
in vec2 vUv;
in float vDepth;
in vec3 vLight;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}
void main() {
  vec3 texel = texture(uMap, vec3(vUv, uMapLayer)).rgb;
  float depth = clamp(vDepth, 0.0, 1.0);
#if defined(RIVER)
  vec3 color = mix(uWater[2], uWater[3], depth) * vLight + texel;
#elif defined(OCEAN)
  vec3 deep = uWater[1];
  // The client's last of 64 colour rows is the deep colour at 75 % brightness (HSV value).
  vec3 darkened = deep * 0.75;
  vec3 color = mix(uWater[0], mix(deep, darkened, smoothstep(62.0 / 64.0, 1.0, depth)), depth) * vLight + texel;
#elif defined(WMO_WATER_LIT)
  vec3 color = uWater[3] * vLight + texel;
#elif defined(WMO_WATER_INTERIOR)
  vec3 color = uColor + texel;
#else
  vec3 color = texel;   // magma and slime: unlit, white vertex colour
#endif
  outColor = vec4(applyFog(min(color, vec3(1.0)), vDistance), 1.0);
}
`;

// Material keys: 'river', 'ocean', 'magma' (terrain); 'wmo water lake', 'wmo water fast',
// 'wmo interior <set> <r,g,b>', 'wmo magma', 'wmo slime' (buildings).
export class LiquidMaterials {
  // textures: ModelTextures; texturesBase: the textures step's URL base (MapCatalog.base('textures')).
  constructor(shared, textures, texturesBase) {
    Object.assign(this, { shared, textures, texturesBase });
    this.materials = new Map();
    this.entries = new Map();   // texture set -> ModelTextures entry (frame 1)
    this.frames = null;         // texture set -> [entry per frame], acquired on the first play
  }

  // The play key's motion (animation/play_clock.js): seconds of play, or null for the still frame.
  animate(seconds) {
    if (seconds !== null && this.frames === null) {
      this.frames = new Map([...this.entries.keys()].map((set) => [set,
        Array.from({ length: FRAMES }, (_, index) => this.frameEntry(set, index + 1))]));
    }
    const frame = seconds === null ? 0 : Math.trunc(((seconds % LOOP_SECONDS) / LOOP_SECONDS) * FRAMES) % FRAMES;
    for (const material of this.materials.values()) {
      const set = material.userData.set;
      const entry = frame === 0 || this.frames === null ? this.entries.get(set) : this.frames.get(set)[frame];
      if (entry.map.value === null) continue;   // that frame is still loading: keep the last one
      material.uniforms.uMap = entry.map;
      material.uniforms.uMapLayer = entry.layer;
      material.uniforms.uScroll.value = seconds === null ? 0 : (seconds * MAGMA_SCROLL) % 1;
    }
  }

  frameEntry(set, frame) {
    const present = FRAMES_PRESENT[set] || FRAMES;
    frame = ((frame - 1) % present) + 1;
    if (frame === 1) return this.entries.get(set);
    const url = new URL(`${this.texturesBase}/${TEXTURES[set]}.${frame}.png`, self.location.href).href;
    return this.textures.acquire(url, REPEAT, REPEAT, -1);
  }

  // The material for a terrain liquid kind (LIQUID_KINDS), or null where the client draws nothing (slime).
  terrain(kind) {
    if (kind === LIQUID_KINDS.river) return this.get('river', { RIVER: '', TERRAIN: '' }, 'lake');
    if (kind === LIQUID_KINDS.ocean) return this.get('ocean', { OCEAN: '', TERRAIN: '' }, 'ocean');
    if (kind === LIQUID_KINDS.magma) return this.get('magma', { TERRAIN: '' }, 'lava');
    return null;
  }

  // The material for a WMO liquid node (GLB extras: liquid, texture, interior, color).
  wmo(extras) {
    if (extras.liquid === 'magma') return this.get('wmo magma', {}, 'lava');
    if (extras.liquid === 'slime') return this.get('wmo slime', {}, 'slime');
    const set = extras.texture === 'fast' ? 'fast' : 'lake';
    if (!extras.interior) return this.get(`wmo water ${set}`, { WMO_WATER_LIT: '' }, set);
    const color = (extras.color || [255, 255, 255, 255]).slice(0, 3);
    return this.get(`wmo interior ${set} ${color.join(',')}`, { WMO_WATER_INTERIOR: '' }, set, color);
  }

  get(key, defines, set, color = null) {
    let material = this.materials.get(key);
    if (material !== undefined) return material;
    const entry = this.texture(set);
    material = createMaterial(this.shared, defines, entry,
      color === null ? new Vector3(1, 1, 1) : new Vector3(color[0] / 255, color[1] / 255, color[2] / 255));
    material.userData.set = set;
    this.materials.set(key, material);
    return material;
  }

  texture(set) {
    let entry = this.entries.get(set);
    if (entry === undefined) {
      const url = new URL(`${this.texturesBase}/${TEXTURES[set]}.1.png`, self.location.href).href;
      entry = this.textures.acquire(url, REPEAT, REPEAT, -1);   // kept for the page's life
      this.entries.set(set, entry);
    }
    return entry;
  }

  // Every program a liquid can need, as meshes to draw once at start-up (GpuUploader.warmUp); their
  // geometries have the attributes each variant reads (three.js keys programs by them too).
  programVariants() {
    const terrain = new BufferGeometry();
    terrain.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    terrain.setAttribute('liquidValue', new BufferAttribute(new Float32Array(6), 2));
    const wmo = new BufferGeometry();
    wmo.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    wmo.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
    wmo.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
    const group = new Group();
    const materials = [];
    for (const kind of [LIQUID_KINDS.river, LIQUID_KINDS.ocean, LIQUID_KINDS.magma]) {
      materials.push(this.terrain(kind));
      group.add(new Mesh(terrain, materials[materials.length - 1]));
    }
    for (const extras of [{ liquid: 'water', texture: 'lake' }, { liquid: 'water', interior: true },
      { liquid: 'magma' }]) {
      materials.push(this.wmo(extras));
      group.add(new Mesh(wmo, materials[materials.length - 1]));
    }
    return { group, materials };
  }
}

function createMaterial(shared, defines, entry, color) {
  return new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines,
    side: DoubleSide,
    uniforms: {
      uWater: shared.uWater,
      uAmbient: shared.uAmbient,
      uDirect: shared.uDirect,
      uLightDirection: shared.uLightDirection,
      uRiverByDistance: shared.uRiverByDistance,
      uFogEnabled: shared.uFogEnabled,
      uFogColor: shared.uFogColor,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
      uMap: entry.map,
      uMapLayer: entry.layer,
      uColor: { value: color },
      uScroll: { value: 0 },
    },
  });
}
