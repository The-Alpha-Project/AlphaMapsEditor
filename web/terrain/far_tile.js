// One far terrain (WDL) tile on the GPU, from a decoded 'wdl' job: the
// coarse mesh with skirts, coloured by the tile's minimap image (which has
// the client's own lighting baked in, so no light is added here). Fogged
// like the fine terrain. Owns its geometry, material and minimap layer in
// the TexturePool.

import { BufferAttribute, BufferGeometry, DoubleSide, GLSL3, Mesh, ShaderMaterial, Vector4 } from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';
import { CLAMP } from '../renderer/texture_pool.js';
import { geometryBytes } from '../stats/gpu_memory.js';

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
precision highp sampler2DArray;
uniform sampler2DArray uMap;
uniform float uMapLayer;
uniform float uHasMap;
uniform vec4 uColor;
in vec2 vUv;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}
void main() {
  vec3 color = uColor.rgb * mix(vec3(1.0), texture(uMap, vec3(vUv, uMapLayer)).rgb, uHasMap);
  outColor = vec4(applyFog(color, vDistance), 1.0);
}
`;

export class FarTile {
  constructor({ data, shared, memory, pool }) {
    this.memory = memory;
    this.pool = pool;
    this.map = null;
    if (data.image !== null) {
      this.map = pool.allocate(data.image.size, CLAMP, CLAMP, true);
      pool.write(this.map, data.image.levels);
    }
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
        uMap: { value: this.map === null ? null : this.map.texture },
        uMapLayer: { value: this.map === null ? 0 : this.map.layer },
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
    this.memory.add('far terrain', this.bytes);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    if (this.map !== null) this.pool.free(this.map);
    this.memory.remove('far terrain', this.bytes);
  }
}
