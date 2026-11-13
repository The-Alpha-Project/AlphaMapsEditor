// Liquid surfaces (cache/liquid, libs/terrain/liquid.py): flat colour per
// kind, as decided for step 2.5b. Rivers and oceans take the light's water
// colours (bands water0 and water2, the near colours the client's water
// texture starts from); magma and slime, which 0.5.3 does not use, get
// fixed colours. Fogged like the terrain, seen from both sides.

import { BufferAttribute, BufferGeometry, DoubleSide, GLSL3, Group, Mesh, ShaderMaterial, Vector3 } from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';

export const LIQUID_KINDS = { river: 0x04, ocean: 0x08, magma: 0x10, slime: 0x20 };
const WATER_BAND = { [LIQUID_KINDS.river]: 0, [LIQUID_KINDS.ocean]: 2 };
const FIXED_COLOR = { [LIQUID_KINDS.magma]: [1.0, 0.35, 0.05], [LIQUID_KINDS.slime]: [0.3, 0.55, 0.1] };
const OPACITY = { [LIQUID_KINDS.river]: 0.75, [LIQUID_KINDS.ocean]: 0.8, [LIQUID_KINDS.magma]: 1.0,
  [LIQUID_KINDS.slime]: 0.9 };

const VERTEX = /* glsl */ `
out float vDistance;
void main() {
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  vDistance = length(viewPosition.xyz);
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uWater[4];
uniform int uBand;
uniform vec3 uFixedColor;
uniform float uOpacity;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}
void main() {
  vec3 color = uBand >= 0 ? uWater[uBand] : uFixedColor;
  outColor = vec4(applyFog(color, vDistance), uOpacity);
}
`;

// One material per kind, shared by every tile.
export function createLiquidMaterials(shared) {
  const materials = new Map();
  for (const kind of Object.values(LIQUID_KINDS)) {
    const band = WATER_BAND[kind] === undefined ? -1 : WATER_BAND[kind];
    const fixed = FIXED_COLOR[kind] || [1, 1, 1];
    materials.set(kind, new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: OPACITY[kind] < 1.0,
      depthWrite: OPACITY[kind] >= 1.0,
      side: DoubleSide,
      uniforms: {
        uWater: shared.uWater,
        uFogEnabled: shared.uFogEnabled,
        uFogColor: shared.uFogColor,
        uFogNear: shared.uFogNear,
        uFogFar: shared.uFogFar,
        uBand: { value: band },
        uFixedColor: { value: new Vector3(...fixed) },
        uOpacity: { value: OPACITY[kind] },
      },
    }));
  }
  return materials;
}

// The liquid materials as meshes to draw once at start-up (GpuUploader.warmUp): a liquid first
// coming into view mid-flight compiled its program then (88 ms, measured at a river).
export function liquidProgramVariants(materials) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
  const group = new Group();
  for (const material of materials.values()) group.add(new Mesh(geometry, material));
  return { group, materials: [...materials.values()] };
}
