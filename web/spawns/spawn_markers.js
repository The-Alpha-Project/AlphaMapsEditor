// Spawn markers: a small upright diamond where a spawn stands but no model of
// it is drawn (marker mode, beyond the model radius, a display without a
// model, or a model still loading). One InstancedMesh for all of them, a tint
// per instance; unlit and fogged like everything else, so they read at any
// time of day. A marker set can be faint (opacity below 1, drawn without depth
// writes): for objects the client draws nothing for, such as traps.
//
//   new SpawnMarkers(scene, shared, { opacity, name })
//   markers.set(count, write)      write(index, matrix, tint) for each marker; rewrites all
//   markers.move(index, matrix)    one marker moved in place; markers.flush() once per frame after moves
//   markers.mesh                   the InstancedMesh, in the scene
//   markerProgramVariants(...)     for the start-up warm-up

import { DynamicDrawUsage, GLSL3, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, OctahedronGeometry,
  ShaderMaterial } from 'three';
import { FOG_GLSL } from '../renderer/scene_uniforms.js';

const MIN_CAPACITY = 256;
const STRETCH = 1.6;   // taller than wide, so a marker reads as a standing figure

const VERTEX = /* glsl */ `
in vec3 instanceTint;
out vec3 vTint;
out float vDistance;
void main() {
  vec4 viewPosition = viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  vDistance = length(viewPosition.xyz);
  vTint = instanceTint * (0.65 + 0.35 * normalize(normal).y);   // a little shape, no light
}
`;

const FRAGMENT = /* glsl */ `
uniform float uOpacity;
in vec3 vTint;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}
void main() {
  outColor = vec4(applyFog(vTint, vDistance), uOpacity);
}
`;

function createMaterial(shared, opacity = 1) {
  return new ShaderMaterial({
    transparent: opacity < 1,
    depthWrite: opacity >= 1,
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uFogEnabled: shared.uFogEnabled,
      uFogColor: shared.uFogColor,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
      uOpacity: { value: opacity },
    },
  });
}

function createGeometry() {
  const geometry = new OctahedronGeometry(0.5, 0);
  geometry.applyMatrix4(new Matrix4().makeScale(1, STRETCH, 1));
  geometry.deleteAttribute('uv');
  return geometry;
}

export class SpawnMarkers {
  constructor(scene, shared, { opacity = 1, name = 'spawn markers' } = {}) {
    this.scene = scene;
    this.name = name;
    this.geometry = createGeometry();
    this.material = createMaterial(shared, opacity);
    this.mesh = null;
    this.capacity = 0;
    this.count = 0;
  }

  // write(index, matrix, tint): fill marker `index`'s matrix (Matrix4) and tint ([r, g, b]).
  set(count, write) {
    if (count > this.capacity) this.grow(count);
    if (this.mesh === null) return;
    const tints = this.geometry.getAttribute('instanceTint');
    const matrix = new Matrix4();
    const tint = [0, 0, 0];
    for (let index = 0; index < count; index += 1) {
      write(index, matrix, tint);
      this.mesh.setMatrixAt(index, matrix);
      tints.setXYZ(index, tint[0], tint[1], tint[2]);
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    tints.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    this.count = count;
  }

  // One marker's matrix, in place (a walking NPC's marker); the bounds are refreshed once per frame by flush().
  move(index, matrix) {
    if (this.mesh === null || index >= this.count) return;
    this.mesh.setMatrixAt(index, matrix);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.moved = true;
  }

  flush() {
    if (!this.moved || this.mesh === null) return;
    this.mesh.computeBoundingSphere();
    this.moved = false;
  }

  grow(count) {
    const capacity = Math.max(MIN_CAPACITY, count * 2);
    if (this.mesh !== null) {
      this.scene.remove(this.mesh);
      this.mesh.dispose();
    }
    const tints = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    tints.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('instanceTint', tints);
    this.mesh = new InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.matrixAutoUpdate = false;   // at the origin: the instance matrices are world matrices
    this.mesh.name = this.name;
    this.scene.add(this.mesh);
    this.capacity = capacity;
  }

  dispose() {
    if (this.mesh !== null) {
      this.scene.remove(this.mesh);
      this.mesh.dispose();
      this.mesh = null;
    }
    this.capacity = 0;
    this.count = 0;
  }

  get bytes() {
    return this.capacity * (64 + 12);
  }
}

// The marker program, as an instanced mesh to draw once at start-up (GpuUploader.warmUp).
export function markerProgramVariants(shared) {
  const geometry = createGeometry();
  geometry.setAttribute('instanceTint', new InstancedBufferAttribute(new Float32Array(3), 3));
  const materials = [createMaterial(shared), createMaterial(shared, 0.5)];
  const group = new Group();
  for (const material of materials) group.add(new InstancedMesh(geometry, material, 1));
  return { group, materials };
}
