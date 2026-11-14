// The sky: a sphere around the camera coloured by the light's six sky
// colours, zenith to horizon, at the client's band angles (DNSky::GenSphere,
// m_stripSizes: 0, 0.35, 0.41, 0.46, 0.49 and 0.5 x pi from straight up).
// Below the horizon it keeps the horizon colour, which is also the fog's.
// At dawn and dusk the four middle bands darken by direction (DNSky::SetColors, step 3.9): darkness is the
// client's dark table over the day (0 at 03:00, 1 at 06:30, 0 at 07:00; 0 at 20:30, 1 at 21:30, 0 at 24:00)
// times the light's highlightSky; each band moves towards band 1 by darkness on the sun's side (azimuth 45
// degrees, north-west) and towards the zenith colour on the far side, by the fade table over the azimuth.
// The client draws 16 directions and blends between them; here it is per pixel.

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
uniform float uDarkness;
in vec3 vDirection;
out vec4 outColor;
const float BAND_ANGLE[6] = float[6](0.0, 0.35, 0.41, 0.46, 0.49, 0.5);
// DNSky::m_fadeTable: [azimuth / 2 pi, fade], wrapping.
const vec2 FADE[6] = vec2[6](vec2(0.125, 1.0), vec2(0.375, 0.0), vec2(0.5, -0.5), vec2(0.625, -0.7),
  vec2(0.75, -0.5), vec2(0.875, 0.0));
float fadeAt(float key) {
  int next = 6;
  for (int i = 5; i >= 0; i--) if (key <= FADE[i].x) next = i;
  int previous;
  if (next == 6) { next = 0; previous = 5; } else if (next == 0) { previous = 5; } else { previous = next - 1; }
  float span = FADE[next].x - FADE[previous].x;
  if (span < 0.0) span += 1.0;
  float position = key - FADE[previous].x;
  if (position < 0.0) position += 1.0;
  return mix(FADE[previous].y, FADE[next].y, position / span);
}
vec3 band(int index, float fade) {
  if (index == 0 || index == 5) return uSky[index];
  vec3 middle = mix(uSky[index], uSky[1], uDarkness);
  if (fade >= 0.0) return mix(uSky[index], middle, (1.0 - fade) * uDarkness);
  vec3 dark = mix(middle, uSky[0], uDarkness * 0.7);
  return mix(middle, dark, -fade * uDarkness);
}
void main() {
  vec3 direction = normalize(vDirection);
  float angle = acos(clamp(direction.y, -1.0, 1.0)) / 3.14159265;   // 0 up, 0.5 horizon
  // World azimuth (x north, y west): three.js (x, y, z) = (-y, z, -x).
  float azimuth = atan(-direction.x, -direction.z) / 6.28318531;
  if (azimuth < 0.0) azimuth += 1.0;
  float fade = fadeAt(azimuth);
  vec3 color = uSky[5];
  for (int index = 0; index < 5; index++) {
    if (angle >= BAND_ANGLE[index] && angle < BAND_ANGLE[index + 1]) {
      float t = (angle - BAND_ANGLE[index]) / (BAND_ANGLE[index + 1] - BAND_ANGLE[index]);
      color = mix(band(index, fade), band(index + 1, fade), t);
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
      uniforms: { uSky: shared.uSky, uDarkness: { value: 0 } },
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
