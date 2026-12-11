// WMO materials, after the 0.5.3 client (WorldClient/MapObjRender.cpp):
//
//   exterior batch   texture x min(ambient + direct x N.L, 1), the sun's light like the terrain;
//                    unlit materials (flag 0x01) plain texture
//   interior batch   texture x (light map + WMO ambient x factor), lighting off (the client's
//                    default); with render.wmo_interior_light = vertex, texture x (MOCV x 2 + ...)
//                    instead (the client's vertex-light option); render.work_light: plain texture
//   group without light   an interior group whose light maps are all black and vertex colours all 0 (the
//                    data issue wmo_group_without_light; options.noLight): as above (black, as the client), or,
//                    with render.light_unlit_wmo_groups, lit as an exterior batch (the sun and ambient of
//                    lights.lit), over every other light setting, render.work_light included
//
// Blend modes as the GLB's alphaMode (extractor/models/wmo.py): OPAQUE,
// MASK (alpha test at the cutoff) and BLEND. Flag 0x02 (unfogged) leaves
// out fog, 0x04 is drawn double-sided (the GLB's doubleSided). The view
// shares the light, fog and WMO-light uniforms (SceneUniforms, WmoLightUniforms).

import {
  BufferAttribute, BufferGeometry, DoubleSide, FrontSide, GLSL3, Group, Mesh, ShaderMaterial, Vector3, Vector4,
} from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';

const FLAG_UNLIT = 0x01;
const FLAG_UNFOGGED = 0x02;

const VERTEX = /* glsl */ `
#ifdef HAS_UV1
in vec2 uv1;
#endif
#ifdef HAS_MOCV
in vec4 mocv;
#endif
uniform vec3 uAmbient;
uniform vec3 uDirect;
uniform vec3 uLightDirection;

out vec2 vUv;
out vec2 vUv1;
out vec3 vLight;
out vec3 vBaked;
out float vDistance;

void main() {
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  vDistance = length(viewPosition.xyz);
  vUv = uv;
#ifdef HAS_UV1
  vUv1 = uv1;
#else
  vUv1 = vec2(0.0);
#endif
#ifdef HAS_MOCV
  vBaked = mocv.rgb;
#else
  vBaked = vec3(0.0);
#endif
  vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
  float facing = max(dot(worldNormal, -uLightDirection), 0.0);
  vLight = min(uAmbient + uDirect * facing, vec3(1.0));
}
`;

const FRAGMENT = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uMap;       // a TexturePool page; uMapLayer picks the image
uniform float uMapLayer;
uniform sampler2DArray uLightmap;
uniform float uLightmapLayer;
uniform vec4 uColor;
uniform float uAlphaCutoff;
uniform vec3 uWmoAmbient;
uniform float uAmbientFactor;
uniform float uVertexLight;
uniform float uWorkLight;
uniform float uNoLight;          // 1: this batch's group has no light of its own
uniform float uLightUnlit;       // render.light_unlit_wmo_groups
in vec2 vUv;
in vec2 vUv1;
in vec3 vLight;
in vec3 vBaked;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}

void main() {
#ifdef HAS_MAP
  vec4 base = texture(uMap, vec3(vUv, uMapLayer)) * uColor;
#else
  vec4 base = uColor;
#endif
#ifdef ALPHA_TEST
  if (base.a < uAlphaCutoff) discard;
#endif
#if defined(INTERIOR)
  vec3 baked = mix(texture(uLightmap, vec3(vUv1, uLightmapLayer)).rgb, vBaked * 2.0, uVertexLight);
  vec3 light = mix(baked + uWmoAmbient * uAmbientFactor, vec3(1.0), uWorkLight);
  light = mix(light, vLight, uNoLight * uLightUnlit);
#elif defined(UNLIT)
  vec3 light = vec3(1.0);
#else
  vec3 light = vLight;
#endif
  vec3 color = base.rgb * light;
#ifndef UNFOGGED
  color = applyFog(color, vDistance);
#endif
#ifdef BLEND
  outColor = vec4(color, base.a);
#else
  outColor = vec4(color, 1.0);
#endif
}
`;

// Light uniforms every WMO material shares, set from the settings.
export class WmoLightUniforms {
  constructor() {
    this.uAmbientFactor = { value: 0.0 };
    this.uVertexLight = { value: 0.0 };
    this.uWorkLight = { value: 0.0 };
    this.uLightUnlit = { value: 0.0 };
  }

  apply(settings) {
    this.uAmbientFactor.value = settings.value('render.wmo_interior_ambient');
    this.uVertexLight.value = settings.value('render.wmo_interior_light') === 'vertex' ? 1.0 : 0.0;
    this.uWorkLight.value = settings.value('render.work_light') === true ? 1.0 : 0.0;
    this.uLightUnlit.value = settings.value('render.light_unlit_wmo_groups') === true ? 1.0 : 0.0;
  }
}

// gltf: the GLB's material; options: {map, lightmap (ModelTextures entries or null), interior, hasUv1,
// hasMocv, ambient (0..255 RGBA), noLight (the group has no light: render.light_unlit_wmo_groups)}. An entry's uniform objects are shared, so a texture loaded later shows.
export function createWmoMaterial(shared, wmoLight, gltf, options) {
  const flags = (gltf.extras && gltf.extras.wmo_flags) || 0;
  const mode = gltf.alphaMode || 'OPAQUE';
  const defines = {};
  if (options.map) defines.HAS_MAP = '';
  if (options.interior) defines.INTERIOR = '';
  else if (flags & FLAG_UNLIT || (gltf.extensions && gltf.extensions.KHR_materials_unlit)) defines.UNLIT = '';
  if (flags & FLAG_UNFOGGED) defines.UNFOGGED = '';
  if (mode === 'MASK') defines.ALPHA_TEST = '';
  if (mode === 'BLEND') defines.BLEND = '';
  if (options.hasUv1) defines.HAS_UV1 = '';
  if (options.hasMocv) defines.HAS_MOCV = '';
  const color = (gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorFactor) || [1, 1, 1, 1];
  const ambient = options.ambient || [0, 0, 0, 255];
  return new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines,
    side: gltf.doubleSided ? DoubleSide : FrontSide,
    transparent: mode === 'BLEND',
    depthWrite: mode !== 'BLEND',
    uniforms: {
      uAmbient: shared.uAmbient,
      uDirect: shared.uDirect,
      uLightDirection: shared.uLightDirection,
      uFogEnabled: shared.uFogEnabled,
      uFogColor: shared.uFogColor,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
      uAmbientFactor: wmoLight.uAmbientFactor,
      uVertexLight: wmoLight.uVertexLight,
      uWorkLight: wmoLight.uWorkLight,
      uLightUnlit: wmoLight.uLightUnlit,
      uNoLight: { value: options.noLight ? 1.0 : 0.0 },
      uMap: options.map ? options.map.map : { value: null },
      uMapLayer: options.map ? options.map.layer : { value: 0 },
      uLightmap: options.lightmap ? options.lightmap.map : { value: null },
      uLightmapLayer: options.lightmap ? options.lightmap.layer : { value: 0 },
      uColor: { value: new Vector4(...color) },
      uAlphaCutoff: { value: gltf.alphaCutoff === undefined ? 0.5 : gltf.alphaCutoff },
      uWmoAmbient: { value: new Vector3(ambient[0] / 255, ambient[1] / 255, ambient[2] / 255) },
    },
  });
}

// Every program variant a WMO material can need, as meshes to draw once at start-up
// (GpuUploader.warmUp): a first use mid-flight blocks a frame for tens of milliseconds.
// The materials must be kept, so three.js keeps their programs.
export function wmoProgramVariants(shared, wmoLight) {
  const texture = { map: { value: null }, layer: { value: 0 } };   // stands in for a ModelTextures entry
  // three.js keys programs on the geometry's attributes too: interior batches carry uv1 and mocv,
  // exterior ones do not, so each variant is drawn with the attributes it will really have.
  const exterior = warmGeometry(false);
  const interior = warmGeometry(true);
  const group = new Group();
  const materials = [];
  for (const map of [texture, null]) {
    for (const light of ['interior', 'unlit', 'lit']) {
      for (const flags of [0, FLAG_UNFOGGED]) {
        for (const alphaMode of ['OPAQUE', 'MASK', 'BLEND']) {
          for (const doubleSided of [false, true]) {
            const gltf = { alphaMode, doubleSided, extras: { wmo_flags: flags | (light === 'unlit' ? FLAG_UNLIT : 0) } };
            const isInterior = light === 'interior';
            const material = createWmoMaterial(shared, wmoLight, gltf, {
              map, lightmap: isInterior ? texture : null, interior: isInterior, hasUv1: isInterior, hasMocv: isInterior,
            });
            materials.push(material);
            group.add(new Mesh(isInterior ? interior : exterior, material));
          }
        }
      }
    }
  }
  return { group, materials };
}

function warmGeometry(interior) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(9), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
  if (interior) {
    geometry.setAttribute('uv1', new BufferAttribute(new Float32Array(6), 2));
    geometry.setAttribute('mocv', new BufferAttribute(new Uint8Array(12), 4, true));
  }
  return geometry;
}
