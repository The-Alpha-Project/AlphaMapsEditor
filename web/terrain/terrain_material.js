// The fine terrain's shader, after the 0.5.3 client (WorldClient/MapChunkRender.cpp):
//
//   - up to four layers per chunk; layer 0 opaque, layers 1-3 blended over it
//     with their alpha maps (the tile's atlas: R G B = layers 1 2 3, A = shadow);
//   - tileset textures repeat 8 times per chunk (once per quad: GEO_TO_TEX);
//   - vertex lighting as the client's fixed-function light: ambient plus the
//     direct colour times N.L, clamped to 1;
//   - the shadow map (MCSH) blends towards the shadow colour (a third of the
//     ambient colour) by the light's shadow opacity, as the client's extra pass;
//   - linear fog over the distance to the camera.
//
// Per vertex, `layers` holds the chunk's four layer textures as indices into
// the tile's texture list (255 = no layer); uLayerOf maps those to layers of
// the shared texture array (terrain/terrain_textures.js).

import { GLSL3, ShaderMaterial } from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';

export const MAX_TILE_TEXTURES = 32;
const REPEATS_PER_CHUNK = 8.0;

const VERTEX = /* glsl */ `
in vec2 textureUv;
in vec2 atlasUv;
in uvec4 layers;

uniform vec3 uAmbient;
uniform vec3 uDirect;
uniform vec3 uLightDirection;

out vec2 vTextureUv;
out vec2 vAtlasUv;
flat out uvec4 vLayers;
out vec3 vLight;
out float vDistance;

void main() {
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  vTextureUv = textureUv * ${REPEATS_PER_CHUNK.toFixed(1)};
  vAtlasUv = atlasUv;
  vLayers = layers;
  float facing = max(dot(normalize(normal), -uLightDirection), 0.0);
  vLight = min(uAmbient + uDirect * facing, vec3(1.0));
  vDistance = length(viewPosition.xyz);
}
`;

const FRAGMENT = /* glsl */ `
precision highp sampler2DArray;

uniform sampler2DArray uTextures;
uniform sampler2DArray uAtlas;     // a TexturePool page; uAtlasLayer is this tile's atlas
uniform float uAtlasLayer;
uniform int uLayerOf[${MAX_TILE_TEXTURES}];
uniform vec3 uShadowColor;
uniform float uShadowOpacity;

in vec2 vTextureUv;
in vec2 vAtlasUv;
flat in uvec4 vLayers;
in vec3 vLight;
in float vDistance;

out vec4 outColor;

${FOG_GLSL}

vec3 layerColor(uint index) {
  int layer = index < ${MAX_TILE_TEXTURES}u ? uLayerOf[index] : 0;
  return texture(uTextures, vec3(vTextureUv, float(layer))).rgb;
}

void main() {
  vec4 atlas = texture(uAtlas, vec3(vAtlasUv, uAtlasLayer));
  vec3 alpha = atlas.rgb;
  vec3 color = layerColor(vLayers.x);
  if (vLayers.y != 255u) color = mix(color, layerColor(vLayers.y), alpha.r);
  if (vLayers.z != 255u) color = mix(color, layerColor(vLayers.z), alpha.g);
  if (vLayers.w != 255u) color = mix(color, layerColor(vLayers.w), alpha.b);
  color *= vLight;
  color = mix(color, uShadowColor, uShadowOpacity * atlas.a);
  outColor = vec4(applyFog(color, vDistance), 1.0);
}
`;

// shared: SceneUniforms.uniforms; textures: TerrainTextures.uniform; atlas: a TexturePool slot.
export function createTerrainMaterial(shared, textures, atlas, layerOf) {
  console.assert(layerOf.length <= MAX_TILE_TEXTURES, 'too many textures in one tile', layerOf.length);
  const padded = new Int32Array(MAX_TILE_TEXTURES);
  padded.set(layerOf);
  return new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uAmbient: shared.uAmbient,
      uDirect: shared.uDirect,
      uLightDirection: shared.uLightDirection,
      uShadowColor: shared.uShadowColor,
      uShadowOpacity: shared.uShadowOpacity,
      uFogEnabled: shared.uFogEnabled,
      uFogColor: shared.uFogColor,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
      uTextures: textures,
      uAtlas: { value: atlas.texture },
      uAtlasLayer: { value: atlas.layer },
      uLayerOf: { value: padded },
    },
  });
}
