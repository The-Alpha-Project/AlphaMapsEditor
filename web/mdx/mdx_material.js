// MDX materials for instanced doodads (extractor/models/mdx.py, the GLB's
// material per geoset layer):
//
//   alphaMode OPAQUE / MASK (cutoff 0.75) / BLEND, and extras.blend:
//     add         one + one          (filter mode 3)
//     add_alpha   alpha + one        (4)
//     modulate    destination x source (5)
//     modulate2x  destination x source x 2 (6)
//   doubleSided (shading 0x10), KHR_materials_unlit (shading 0x01)
//
// Light, as the client's static entities (WorldClient/MapDoodadDef.cpp,
// approximated): outside, the sun as on the terrain (ambient + direct x N.L);
// inside a WMO, the doodad's own colour (MODD) from a fixed interior
// direction (interiorSunDir) plus half of it as ambient; with the work light,
// plain texture. Per instance: instanceLight = (r, g, b, inside ? 1 : 0); outside, rgb
// scales the sun's light (1 for doodads, dimmer for ignored spawns: streaming/spawn_streamer.js). Units and
// game objects inside buildings have their own light, a = 2 (INSTANCE_LIGHT_GLSL, lights/entity_light.js).
// Fog as everywhere; additive layers fade to black, so they do not glow in fog.
// A layer with a texture animation (TXAN) moves its uv by the animation's transform: the still pose
// now (mdx/mdx_model.js), every frame once the play key runs.
// Vertices on billboarded bones (the GLB's _PIVOT: per vertex its bone's pivot
// and 1) turn to face the camera around that pivot, as the client turns the
// bone: the model's forward axis toward the camera, its up axis up the screen.
// The other vertices of such a part (pivot.w = 0) stay as they are.

import {
  AddEquation, BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, DstColorFactor, FrontSide, GLSL3, Group,
  InstancedBufferAttribute, InstancedMesh, OneFactor, ShaderMaterial, SrcAlphaFactor, SrcColorFactor, Vector3, Vector4,
  ZeroFactor,
} from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';

export const MASK_CUTOFF = 0.75;
// CMapStaticEntity::interiorSunDir, world axes (x north, y west, z up).
export const INTERIOR_DIRECTION = worldToThree(-0.30822, -0.30822, -0.9, new Vector3()).normalize();

// The light of one instance (instanceLight), for its normal n (three.js world axes), shared with the
// particles (particles/particle_material.js):
//   a = 0  outside: the sun (ambient + direct x N.L) times rgb
//   a = 1  a WMO doodad inside: its colour from the interior direction plus half of it as ambient
//   a = 2  a unit or game object inside (lights/entity_light.js): rgb = direct + 256 x ambient, each 0..255,
//          lit as the client's CMapStaticEntity::SelectLights: ambient + direct x N.L from the interior direction
// Inside, the work light shows the plain texture.
export const INSTANCE_LIGHT_GLSL = /* glsl */ `
vec3 instanceLit(vec4 light, vec3 n) {
  float facing = max(dot(n, -uInteriorDirection), 0.0);
  if (light.a > 1.5) {
    vec3 ambient = floor(light.rgb / 256.0);
    vec3 direct = light.rgb - ambient * 256.0;
    return mix(min((ambient + direct * facing) / 255.0, vec3(1.0)), vec3(1.0), uWorkLight);
  }
  if (light.a > 0.5) {
    return mix(min(light.rgb * 0.5 + light.rgb * facing, vec3(1.0)), vec3(1.0), uWorkLight);
  }
  return min(uAmbient + uDirect * max(dot(n, -uLightDirection), 0.0), vec3(1.0)) * light.rgb;
}
`;

const VERTEX = /* glsl */ `
in vec4 instanceLight;
uniform vec3 uAmbient;
uniform vec3 uDirect;
uniform vec3 uLightDirection;
uniform vec3 uInteriorDirection;
uniform float uWorkLight;
uniform vec3 uUvRow0;   // the layer's texture animation (mdx/mdx_tracks.js): u' = row0 . (u, v, 1)
uniform vec3 uUvRow1;
#ifdef BILLBOARD
in vec4 pivot;
#endif
#ifdef SKINNED
// The play key (mdx/mdx_model.js animateSkeleton): per matrix group and phase clock the group's matrix now
// times the inverse of its still matrix, three texels (its rows) per group, one texture row per clock.
in float group;
in float instancePhase;
uniform highp sampler2D uBones;
#endif
#ifdef GEOSET_ANIMATED
uniform float uGeosetColumn;
out vec4 vGeoset;
#endif
out vec2 vUv;
out vec3 vLight;
out float vDistance;
${INSTANCE_LIGHT_GLSL}
void main() {
#ifdef USE_INSTANCING
  mat4 placed = modelMatrix * instanceMatrix;
#else
  mat4 placed = modelMatrix;
#endif
  vec3 pos = position;
  vec3 nor = normal;
#ifdef SKINNED
  int column = int(group) * 3;
  int row = int(instancePhase);
  vec4 r0 = texelFetch(uBones, ivec2(column, row), 0);
  vec4 r1 = texelFetch(uBones, ivec2(column + 1, row), 0);
  vec4 r2 = texelFetch(uBones, ivec2(column + 2, row), 0);
  mat4 skin = mat4(r0.x, r1.x, r2.x, 0.0, r0.y, r1.y, r2.y, 0.0, r0.z, r1.z, r2.z, 0.0, r0.w, r1.w, r2.w, 1.0);
  pos = (skin * vec4(pos, 1.0)).xyz;
  nor = mat3(skin) * nor;
#endif
#ifdef GEOSET_ANIMATED
  vGeoset = texelFetch(uBones, ivec2(int(uGeosetColumn), row), 0);
#endif
  vec4 viewPosition = viewMatrix * placed * vec4(pos, 1.0);
#ifdef BILLBOARD
  if (pivot.w > 0.5) {
    vec3 center = pivot.xyz;
#ifdef SKINNED
    center = (skin * vec4(center, 1.0)).xyz;
#endif
    // Model axes (glTF): x is minus the client's y, y up, z minus forward; forward faces the camera.
    vec3 local = (position - pivot.xyz) * length(placed[0].xyz);
    viewPosition = viewMatrix * placed * vec4(center, 1.0) + vec4(-local.x, local.y, -local.z, 0.0);
  }
#endif
  gl_Position = projectionMatrix * viewPosition;
  vDistance = length(viewPosition.xyz);
  vUv = vec2(dot(uUvRow0, vec3(uv, 1.0)), dot(uUvRow1, vec3(uv, 1.0)));
  vec3 n = normalize(mat3(placed) * nor);
  vLight = instanceLit(instanceLight, n);
}
`;

const FRAGMENT = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uMap;
uniform float uMapLayer;
uniform vec4 uColor;
in vec2 vUv;
in vec3 vLight;
in float vDistance;
#ifdef GEOSET_ANIMATED
in vec4 vGeoset;
#endif
out vec4 outColor;
${FOG_GLSL}

void main() {
#ifdef HAS_MAP
  vec4 base = texture(uMap, vec3(vUv, uMapLayer)) * uColor;
#else
  vec4 base = uColor;
#endif
#ifdef GEOSET_ANIMATED
  if (vGeoset.a < 0.5 / 255.0) discard;   // the client draws no geoset whose alpha is 0
#if defined(GEOSET_OWN_OPAQUE) || defined(GEOSET_OWN_MASK)
  if (vGeoset.a >= 254.5 / 255.0) {
#ifdef GEOSET_OWN_MASK
    if (base.a < uColor.a * ${MASK_CUTOFF.toFixed(2)}) discard;
#endif
    base.a = uColor.a;
  }
#endif
  base *= vGeoset;
#endif
#ifdef ALPHA_TEST
  if (base.a < ${MASK_CUTOFF.toFixed(2)}) discard;
#endif
#ifdef UNLIT
  vec3 color = base.rgb;
#else
  vec3 color = base.rgb * vLight;
#endif
#if defined(ADDITIVE)
  float visible = clamp((uFogFar - vDistance) / (uFogFar - uFogNear), 0.0, 1.0);
  outColor = vec4(color * mix(1.0, visible, uFogEnabled), base.a);
#elif defined(MODULATE)
  outColor = vec4(base.rgb, 1.0);
#else
  outColor = vec4(applyFog(color, vDistance), base.a);
#endif
}
`;

export const MDX_BLENDS = ['opaque', 'mask', 'blend', 'add', 'add_alpha', 'modulate', 'modulate2x'];

// The blend of a GLB material, one of MDX_BLENDS.
export function blendOf(gltf) {
  const extra = gltf.extras && gltf.extras.blend;
  if (extra) return extra;
  if (gltf.alphaMode === 'MASK') return 'mask';
  if (gltf.alphaMode === 'BLEND') return 'blend';
  return 'opaque';
}

// shared: SceneUniforms.uniforms; wmoLight: WmoLightUniforms (its work light); gltf: the GLB's material;
// map: a ModelTextures entry or null; billboard: the geometry has per-vertex pivots;
// uv: the layer's texture transform [a, b, c, d, e, f] (mdx/mdx_tracks.js textureMatrix), identity by default.
// tint: the geoset's colour and alpha [r, g, b, a] (GEOA at the frozen pose), multiplying the layer's colour;
// bones: the model's bones texture uniform ({value: DataTexture}) for a part skinned by the play key, or null;
// seeThrough: the display's alpha is below 1, or the geoset fades (opaque and alpha-keyed layers blend);
// geosetColumn: an animated geoset's texel column in the bones texture (its colour and alpha per row, multiplying
// the layer's; alpha 0 is not drawn, as the client skips a geoset whose alpha is 0), or null.
export function createMdxMaterial(shared, wmoLight, gltf, map, billboard = false, uv = [1, 0, 0, 0, 1, 0],
  tint = null, bones = null, seeThrough = false, geosetColumn = null) {
  const own = blendOf(gltf);
  // A see-through display (mdx/mdx_model.js alpha): opaque and alpha-keyed layers are alpha blended (the
  // client raises a layer's blend mode below GxBlend_Alpha to GxBlend_Alpha).
  const blend = seeThrough && (own === 'opaque' || own === 'mask') ? 'blend' : own;
  const unlit = Boolean(gltf.extensions && gltf.extensions.KHR_materials_unlit);
  const defines = {};
  if (map) defines.HAS_MAP = '';
  if (unlit) defines.UNLIT = '';
  if (blend === 'mask') defines.ALPHA_TEST = '';
  if (blend === 'add' || blend === 'add_alpha') defines.ADDITIVE = '';
  if (blend === 'modulate' || blend === 'modulate2x') defines.MODULATE = '';
  if (billboard) defines.BILLBOARD = '';
  if (bones !== null) defines.SKINNED = '';
  if (bones !== null && geosetColumn !== null) {
    defines.GEOSET_ANIMATED = '';
    // A fading geoset's opaque or alpha-keyed layer blends; at full alpha it acts as its own blend again (the
    // client restores the layer's blend mode when the geoset's alpha is 255).
    if (blend !== own && own === 'opaque') defines.GEOSET_OWN_OPAQUE = '';
    if (blend !== own && own === 'mask') defines.GEOSET_OWN_MASK = '';
  }
  const base = (gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorFactor) || [1, 1, 1, 1];
  const color = tint === null ? base : base.map((value, index) => value * tint[index]);
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines,
    side: gltf.doubleSided ? DoubleSide : FrontSide,
    uniforms: {
      uAmbient: shared.uAmbient,
      uDirect: shared.uDirect,
      uLightDirection: shared.uLightDirection,
      uFogEnabled: shared.uFogEnabled,
      uFogColor: shared.uFogColor,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
      uWorkLight: wmoLight.uWorkLight,
      uInteriorDirection: { value: INTERIOR_DIRECTION },
      uMap: map ? map.map : { value: null },
      uMapLayer: map ? map.layer : { value: 0 },
      uColor: { value: new Vector4(...color) },
      uUvRow0: { value: new Vector3(uv[0], uv[1], uv[2]) },
      uUvRow1: { value: new Vector3(uv[3], uv[4], uv[5]) },
      uBones: bones !== null ? bones : { value: null },
      uGeosetColumn: { value: geosetColumn === null ? 0 : geosetColumn },
    },
  });
  applyBlend(material, blend);
  return material;
}

function applyBlend(material, blend) {
  if (blend === 'opaque' || blend === 'mask') return;
  material.transparent = true;
  material.depthWrite = false;
  if (blend === 'blend') return;
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  const factors = {
    add: [OneFactor, OneFactor],
    add_alpha: [SrcAlphaFactor, OneFactor],
    modulate: [DstColorFactor, ZeroFactor],
    modulate2x: [DstColorFactor, SrcColorFactor],
  }[blend];
  material.blendSrc = factors[0];
  material.blendDst = factors[1];
}

// Every program variant an MDX material can need, as instanced meshes to draw once at start-up
// (GpuUploader.warmUp). The materials must be kept, so three.js keeps their programs.
export function mdxProgramVariants(shared, wmoLight) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
  geometry.setAttribute('instanceLight', new InstancedBufferAttribute(new Float32Array(4), 4));
  const billboardGeometry = geometry.clone();   // the attributes must match: they are part of the program key
  billboardGeometry.setAttribute('pivot', new BufferAttribute(new Float32Array(12), 4));
  const skinnedGeometry = geometry.clone();
  skinnedGeometry.setAttribute('group', new BufferAttribute(new Float32Array(3), 1));
  skinnedGeometry.setAttribute('instancePhase', new InstancedBufferAttribute(new Float32Array(1), 1));
  const skinnedBillboardGeometry = billboardGeometry.clone();
  skinnedBillboardGeometry.setAttribute('group', new BufferAttribute(new Float32Array(3), 1));
  skinnedBillboardGeometry.setAttribute('instancePhase', new InstancedBufferAttribute(new Float32Array(1), 1));
  const bones = { value: null };
  const map = { map: { value: null }, layer: { value: 0 } };   // stands in for a ModelTextures entry
  const group = new Group();
  const materials = [];
  const combinations = [];
  for (const texture of [map, null]) {
    for (const blend of MDX_BLENDS) {
      for (const doubleSided of [false, true]) {
        for (const unlit of [false, true]) combinations.push({ texture, blend, doubleSided, unlit, billboard: false });
      }
    }
  }
  for (const blend of MDX_BLENDS) {   // billboards: textured only
    for (const doubleSided of [false, true]) {
      for (const unlit of [false, true]) combinations.push({ texture: map, blend, doubleSided, unlit, billboard: true });
    }
  }
  for (const blend of MDX_BLENDS) {   // skinned by the play key: textured, with and without billboards
    for (const doubleSided of [false, true]) {
      for (const unlit of [false, true]) {
        for (const billboard of [false, true]) {
          combinations.push({ texture: map, blend, doubleSided, unlit, billboard, skinned: true });
        }
      }
    }
  }
  for (const blend of MDX_BLENDS) {   // animated geosets (GEOA while playing): skinned, textured, no billboards
    for (const doubleSided of [false, true]) {
      combinations.push({ texture: map, blend, doubleSided, unlit: false, billboard: false, skinned: true, geoset: true });
    }
  }
  for (const { texture, blend, doubleSided, unlit, billboard, skinned = false, geoset = false } of combinations) {
    const gltf = {
      alphaMode: { mask: 'MASK', opaque: 'OPAQUE' }[blend] || 'BLEND',
      extras: ['add', 'add_alpha', 'modulate', 'modulate2x'].includes(blend) ? { blend } : {},
      doubleSided,
      extensions: unlit ? { KHR_materials_unlit: {} } : undefined,
    };
    const material = createMdxMaterial(shared, wmoLight, gltf, texture, billboard, undefined, null,
      skinned ? bones : null, false, geoset ? 0 : null);
    materials.push(material);
    const shape = skinned ? (billboard ? skinnedBillboardGeometry : skinnedGeometry)
      : (billboard ? billboardGeometry : geometry);
    group.add(new InstancedMesh(shape, material, 1));
  }
  return { group, materials };
}
