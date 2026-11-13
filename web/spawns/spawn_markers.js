// Spawn markers: a small upright diamond where a spawn stands but no model of
// it is drawn (marker mode, beyond the model radius, a display without a
// model, or a model still loading). One InstancedMesh for all of them, a tint
// per instance; unlit and fogged like everything else, so they read at any
// time of day.
//
//   markers.set(count, write)      write(index, matrix, tint) for each marker; rewrites all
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
in vec3 vTint;
in float vDistance;
out vec4 outColor;
${FOG_GLSL}
void main() {
  outColor = vec4(applyFog(vTint, vDistance), 1.0);
}
`;

function createMaterial(shared) {
  return new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uFogEnabled: shared.uFogEnabled,
      uFogColor: shared.uFogColor,
      uFogNear: shared.uFogNear,
      uFogFar: shared.uFogFar,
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
  constructor(scene, shared) {
    this.scene = scene;
    this.geometry = createGeometry();
    this.material = createMaterial(shared);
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
    this.mesh.name = 'spawn markers';
    this.scene.add(this.mesh);
    this.capacity = capacity;
  }

  get bytes() {
    return this.capacity * (64 + 12);
  }
}

// The marker program, as an instanced mesh to draw once at start-up (GpuUploader.warmUp).
export function markerProgramVariants(shared) {
  const geometry = createGeometry();
  geometry.setAttribute('instanceTint', new InstancedBufferAttribute(new Float32Array(3), 3));
  const material = createMaterial(shared);
  const group = new Group();
  group.add(new InstancedMesh(geometry, material, 1));
  return { group, materials: [material] };
}
