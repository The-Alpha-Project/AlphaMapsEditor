// One far terrain (WDL) tile on the GPU, from a decoded 'wdl' job: the
// coarse mesh with skirts, coloured by the tile's minimap image (which has
// the client's own lighting baked in, so no light is added here). Fogged
// like the fine terrain. Owns its geometry, texture and material.

import {
  BufferAttribute, BufferGeometry, DoubleSide, GLSL3, LinearFilter, LinearMipmapLinearFilter, Mesh,
  ShaderMaterial, Texture, Vector4,
} from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';
import { geometryBytes, textureBytes } from '../stats/gpu_memory.js';

const VERTEX = /* glsl */ `
out vec2 vUv;
out float vDistance;
void main() {
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  vUv = uv;
  vDistance = length(viewPosition.xyz);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform float uHasMap;
uniform vec4 uColor;
in vec2 vUv;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}
void main() {
  vec3 color = uColor.rgb * mix(vec3(1.0), texture(uMap, vUv).rgb, uHasMap);
  outColor = vec4(applyFog(color, vDistance), 1.0);
}
`;

export class FarTile {
  constructor({ data, shared, memory }) {
    this.memory = memory;
    this.map = data.image === null ? null : minimapTexture(data.image);
    this.material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: DoubleSide,
      uniforms: {
        uFogEnabled: shared.uFogEnabled,
        uFogColor: shared.uFogColor,
        uFogNear: shared.uFogNear,
        uFogFar: shared.uFogFar,
        uMap: { value: this.map },
        uHasMap: { value: this.map === null ? 0.0 : 1.0 },
        uColor: { value: new Vector4(...data.color) },
      },
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
    geometry.setAttribute('uv', new BufferAttribute(data.uv, 2));
    geometry.setIndex(new BufferAttribute(data.indices, 1));
    geometry.computeBoundingSphere();
    this.mesh = new Mesh(geometry, this.material);
    this.mesh.name = `wdl ${data.extras.row}_${data.extras.col}`;
    this.mesh.position.fromArray(data.translation);
    this.mesh.updateMatrix();
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrixWorld(true);
    this.mesh.matrixWorldAutoUpdate = false;   // never moves: the scene's matrix walk skips it
    this.bytes = geometryBytes(geometry);
    if (this.map !== null) this.bytes += textureBytes(this.map.image.width, this.map.image.height);
    this.memory.add('far terrain', this.bytes);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    if (this.map !== null) {
      this.map.dispose();
      this.map.image.close();
    }
    this.memory.remove('far terrain', this.bytes);
  }
}

// glTF uv: v = 0 is the image's top row, so no flip.
function minimapTexture(bitmap) {
  const texture = new Texture(bitmap);
  texture.flipY = false;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
