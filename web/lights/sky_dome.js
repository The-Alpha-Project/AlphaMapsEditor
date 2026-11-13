// The sky: a sphere around the camera coloured by the light's six sky
// colours, zenith to horizon, at the client's band angles (DNSky::GenSphere,
// m_stripSizes: 0, 0.35, 0.41, 0.46, 0.49 and 0.5 x pi from straight up).
// Below the horizon it keeps the horizon colour, which is also the fog's.
// The client's sun-side fading and clouds are left out.

import { BackSide, GLSL3, Mesh, ShaderMaterial, SphereGeometry } from 'three';

const VERTEX = /* glsl */ `
out vec3 vDirection;
void main() {
  vDirection = position;
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  gl_Position.z = gl_Position.w;   // always at the far plane
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uSky[6];
in vec3 vDirection;
out vec4 outColor;
const float BAND_ANGLE[6] = float[6](0.0, 0.35, 0.41, 0.46, 0.49, 0.5);
void main() {
  float angle = acos(clamp(normalize(vDirection).y, -1.0, 1.0)) / 3.14159265;   // 0 up, 0.5 horizon
  vec3 color = uSky[5];
  for (int band = 0; band < 5; band++) {
    if (angle >= BAND_ANGLE[band] && angle < BAND_ANGLE[band + 1]) {
      float t = (angle - BAND_ANGLE[band]) / (BAND_ANGLE[band + 1] - BAND_ANGLE[band]);
      color = mix(uSky[band], uSky[band + 1], t);
    }
  }
  outColor = vec4(color, 1.0);
}
`;

export class SkyDome {
  constructor(shared) {
    this.material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: BackSide,
      depthWrite: false,
      uniforms: { uSky: shared.uSky },
    });
    this.mesh = new Mesh(new SphereGeometry(1, 32, 24), this.material);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
  }

  // Centred on the camera, inside the far plane.
  // The scene does not walk matrices each frame (renderer/world_view.js), so the sky updates its own.
  follow(camera) {
    this.mesh.position.copy(camera.position);
    this.mesh.scale.setScalar(camera.far * 0.5);
    this.mesh.updateMatrixWorld();
  }
}
