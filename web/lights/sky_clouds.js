// The clouds (step 3.9): a port of the 0.5.3 client's DNClouds (WoW/Common/DayNight.cpp; drawn in
// WorldClient/MapRender.cpp). Not a texture from the archives: a 128 x 128 map of four octaves of value noise
// (the client's permutation table, its value table filled with C rand() at start-up, cosine easing), turned
// into cloud heights by the light's cloud density and a fixed sharpness curve, and lit like a bump map from the
// sun (or the moon at night) with the light's cloud colours (bands 10-12). It lies on a cap around the camera
// (radius 22.2 yards, centre 20.4 yards below, rings at 0-30 degrees from the zenith) that fades into the fog
// colour from 4.2 to 8.3 yards out, drawn before the world without depth.
//
//   const clouds = new SkyClouds()
//   clouds.update(light, bodies, progression, step)   step: the noise's time (frozen: 0; playing: one step per
//                                                       0.4 s of the play clock, as the client's full refresh)
//   clouds.densityAt(direction) -> 0..1                 the cloud height towards a body (the glare dims by it)
//   clouds.mesh                                         three.js mesh, follows the camera (follow)
//
// Deviations (see ARKITEKTUR): the client refreshes 32 rows every 0.1 s, so a full map takes 0.4 s; here the
// whole map is made at once for each step. The value table comes from MSVC's rand() from its default seed 1;
// whether the client's first rand() calls go to this table is not known, so the pattern may differ.

import { BufferAttribute, BufferGeometry, CustomBlending, DataTexture, DoubleSide, GLSL3, LinearFilter, Mesh, OneMinusSrcAlphaFactor,
  RepeatWrapping, ShaderMaterial, SrcAlphaFactor, Vector3 } from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { cloudSunScaler, cloudsLitBySun } from './day_night.js';

const SIZE = 128;                 // SkyCloudLOD 0
const SHIFT = 7;
const OCTAVES = 4;
const DELTAS = [16, 32, 64, 128]; // deltaTable[0]
const CAP = 22.222221;            // GenSphere(22.222221)
const PHI_MAX = Math.PI * 0.22222222;
const SHARPNESS = 0.95999998;
const INITIAL_DENSITY = 0.60000002;
const FOG_START = 4.1666665;
const FOG_END = 8.333333;
export const CLOUD_STEP_SECONDS = 0.4;   // 32 of 128 rows every 0.1 s

// DayNight.cpp perm[256].
const PERM = [225, 155, 210, 108, 175, 199, 221, 144, 203, 116, 70, 213, 69, 158, 33, 252, 5, 82, 173, 133, 222, 139,
  174, 27, 9, 71, 90, 246, 75, 130, 91, 191, 169, 138, 2, 151, 194, 235, 81, 7, 25, 113, 228, 159, 205, 253, 134, 142,
  248, 65, 224, 217, 22, 121, 229, 63, 89, 103, 96, 104, 156, 17, 201, 129, 36, 8, 165, 110, 237, 117, 231, 56, 132, 211,
  152, 20, 181, 111, 239, 218, 170, 163, 51, 172, 157, 47, 80, 212, 176, 250, 87, 49, 99, 242, 136, 189, 162, 115, 44,
  43, 124, 94, 150, 16, 141, 247, 32, 10, 198, 223, 255, 72, 53, 131, 84, 57, 220, 197, 58, 50, 208, 11, 241, 28, 3,
  192, 62, 202, 18, 215, 153, 24, 76, 41, 15, 179, 39, 46, 55, 6, 128, 167, 23, 188, 106, 34, 187, 140, 164, 73, 112,
  182, 244, 195, 227, 13, 35, 77, 196, 185, 26, 200, 226, 119, 31, 123, 168, 125, 249, 68, 183, 230, 177, 135, 160, 180,
  12, 1, 243, 148, 102, 166, 38, 238, 251, 37, 240, 126, 64, 74, 161, 40, 184, 149, 171, 178, 101, 66, 29, 59, 146, 61,
  254, 107, 42, 86, 154, 4, 236, 232, 120, 21, 233, 209, 45, 98, 193, 114, 78, 19, 206, 14, 118, 127, 48, 79, 147, 85,
  30, 207, 219, 54, 88, 234, 190, 122, 95, 67, 143, 109, 137, 214, 145, 93, 92, 100, 245, 0, 216, 186, 60, 83, 105, 97,
  204, 52];

const VALUES = valueTable();
const COSERP = Array.from({ length: 256 }, (_, i) => (1 - Math.cos((i * Math.PI) / 256)) * 0.5);
const CLOUD_TABLE = cloudTable(Math.trunc((1 - INITIAL_DENSITY) * 255));   // SetDensity(0.6), then SetSharpness

export class SkyClouds {
  constructor() {
    this.heights = new Uint8Array(SIZE * SIZE);
    this.noise = new Float32Array(SIZE * SIZE);
    this.bumpX = new Float32Array(SIZE * SIZE);
    this.bumpY = new Float32Array(SIZE * SIZE);
    this.pixels = new Uint8Array(SIZE * SIZE * 4);
    this.texture = new DataTexture(this.pixels, SIZE, SIZE);
    this.texture.magFilter = LinearFilter;
    this.texture.minFilter = LinearFilter;
    this.texture.wrapS = this.texture.wrapT = RepeatWrapping;
    this.noiseStep = -1;
    this.density = -1;
    this.litKey = '';
    this.material = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uMap: { value: this.texture }, uFogColor: { value: new Vector3() } },
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,   // the client draws it without culling
      // Blended, but drawn with the opaque objects before the world (three.js draws its transparent list last).
      blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor,
    });
    this.mesh = new Mesh(capGeometry(), this.material);
    this.mesh.name = 'sky clouds';
    this.mesh.frustumCulled = false;
  }

  // light: the light state (lights/day_light.js); bodies: lights/day_night.js bodies(); step: the noise's time.
  update(light, bodies, progression, step) {
    const density = Math.trunc((1 - light.cloudDensity) * 255) & 0xff;
    let changed = false;
    if (step !== this.noiseStep || density !== this.density) {
      this.makeNoise(step & 0xffff, density);
      this.noiseStep = step;
      this.density = density;
      changed = true;
    }
    const body = cloudsLitBySun(progression) ? bodies.sun : bodies.moon;
    const sun = sunTexel(body.direction);
    const scaler = cloudSunScaler(progression);
    const key = [light.cloud[1], light.cloud[2], light.cloud[3], sun.x.toFixed(2), sun.y.toFixed(2), scaler.toFixed(3)]
      .join('|');
    if (changed || key !== this.litKey) {
      this.light(light, sun, scaler);
      this.litKey = key;
    }
    const fog = light.sky[5];
    this.material.uniforms.uFogColor.value.set(fog[0] / 255, fog[1] / 255, fog[2] / 255);
  }

  // DNClouds::Update (a full refresh, FullUpdate): the noise and the heights.
  makeNoise(timeX, density) {
    const permZ0 = PERM[timeX >> 8];
    const permZ1 = PERM[((timeX >> 8) + 1) & 0xff];
    const fz = COSERP[timeX & 0xff];
    const lastBumpY = new Float32Array(SIZE);
    for (let y = 0; y < SIZE; y += 1) {
      let lastBumpX = 0;
      const rows = [];
      for (let oct = 0; oct < OCTAVES; oct += 1) {
        const valueY = (y * DELTAS[oct]) & 0xffff;
        const minY = valueY >> 8;
        const maxY = (minY + 1) & 0xff;
        rows.push({ fy: COSERP[valueY & 0xff], p00: PERM[(minY + permZ0) & 0xff], p10: PERM[(maxY + permZ0) & 0xff],
          p01: PERM[(minY + permZ1) & 0xff], p11: PERM[(maxY + permZ1) & 0xff], amplitude: 1 / (1 << oct) });
      }
      for (let x = 0; x < SIZE; x += 1) {
        const index = (y << SHIFT) + x;
        let sum = 0;
        for (let oct = 0; oct < OCTAVES; oct += 1) {
          const r = rows[oct];
          const valueX = (timeX + x * DELTAS[oct]) & 0xffff;
          const iv = valueX >> 8;
          const x000 = VALUES[PERM[(r.p00 + iv) & 0xff]];
          const x100 = VALUES[PERM[(r.p00 + iv + 1) & 0xff]] - x000;
          const x010 = VALUES[PERM[(r.p10 + iv) & 0xff]];
          const x110 = VALUES[PERM[(r.p10 + iv + 1) & 0xff]] - x010;
          const x001 = VALUES[PERM[(r.p01 + iv) & 0xff]];
          const x101 = VALUES[PERM[(r.p01 + iv + 1) & 0xff]] - x001;
          const x011 = VALUES[PERM[(r.p11 + iv) & 0xff]];
          const x111 = VALUES[PERM[(r.p11 + iv + 1) & 0xff]] - x011;
          const fx = COSERP[valueX & 0xff];
          const x0 = fx * x100 + x000;
          const x2 = fx * x101 + x001;
          const x1 = fx * x110 + x010;
          const y0 = (x1 - x0) * r.fy + x0;
          const x3 = fx * x111 + x011;
          const y1 = (x3 - x2) * r.fy + x2;
          sum += ((y1 - y0) * fz + y0) * r.amplitude;
          if (oct === 2) {   // the bump from the first three octaves
            this.bumpX[index] = lastBumpX - sum;
            this.bumpY[index] = lastBumpY[x] - sum;
            lastBumpX = sum;
            lastBumpY[x] = sum;
          }
        }
        this.noise[index] = sum;
        const height = Math.min(255, Math.max(0, Math.trunc(sum * 64 + 128))) - density;
        this.heights[index] = height >= 0 ? CLOUD_TABLE[height] : 0;
      }
    }
  }

  // DNClouds::BumpMap: the texels' colour from the cloud colours and the body's direction.
  light(light, sun, scaler) {
    const ambient = light.cloud[2].map((v) => v / 255);
    const sunColor = light.cloud[1].map((v) => v / 255);
    const emissive = light.cloud[3].map((v) => v / 255);
    const pixels = this.pixels;
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const index = (y << SHIFT) + x;
        const height = this.heights[index];
        const at = index * 4;
        if (height) {
          const shade = (((255 - height) >> 1) + 64) / 255;
          const color = [ambient[0] * shade + emissive[0], ambient[1] * shade + emissive[1],
            ambient[2] * shade + emissive[2]];
          const lx = sun.x - x;
          const ly = sun.y - y;
          const bx = this.bumpX[index];
          const by = this.bumpY[index];
          let dot = (lx * bx + ly * by + 16) / Math.sqrt((bx * bx + by * by + 1) * (lx * lx + ly * ly + 256));
          if (dot > 0) {
            dot *= scaler;
            for (let c = 0; c < 3; c += 1) color[c] += dot * sunColor[c];
          }
          for (let c = 0; c < 3; c += 1) pixels[at + c] = Math.min(255, Math.max(0, Math.trunc(Math.min(color[c], 1) * 255)));
          pixels[at + 3] = height;
        } else if (x >= 1) {
          pixels[at] = pixels[at - 4];
          pixels[at + 1] = pixels[at - 3];
          pixels[at + 2] = pixels[at - 2];
          pixels[at + 3] = 0;
        } else {
          pixels[at + 3] = 0;
        }
      }
    }
    this.texture.needsUpdate = true;
  }

  // DNClouds::GetDensity: the cloud height (0..1) in the texel a body at 12 yards in `direction` maps to.
  densityAt(direction) {
    const t = toTexture({ x: direction.x * 12, y: direction.y * 12, z: direction.z * 12 });
    const x = Math.min(SIZE - 1, Math.max(0, Math.trunc(t.x)));
    const y = Math.min(SIZE - 1, Math.max(0, Math.trunc(t.y)));
    return this.heights[(y << SHIFT) + x] / 255;
  }

  // Centred on the camera (the cap's vertices are camera-relative already).
  follow(camera) {
    this.mesh.position.copy(camera.position);
    this.mesh.updateMatrixWorld();
  }
}

// DNClouds::Collide and WorldToTexture: where a body's direction meets the clouds' own sphere (radius 800,
// centre 736 below the camera), in texels.
function sunTexel(direction) {
  const d = { x: direction.x * 12, y: direction.y * 12, z: direction.z * 12 };
  const a = d.x * d.x + d.y * d.y + d.z * d.z;
  const b = d.z * 1472;
  const c = -98304;
  const r = (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  return toTexture({ x: d.x * r, y: d.y * r, z: d.z * r });
}

function toTexture(local) {
  const s = { x: local.x, y: local.y, z: local.z + 736 };
  const length = Math.hypot(s.x, s.y, s.z) || 1;
  let angle = Math.acos(Math.min(1, Math.max(-1, s.z / length)));
  if (angle > PHI_MAX) angle = PHI_MAX;
  const texRadius = (angle * 0.5) / (PHI_MAX - PHI_MAX * 0.25);
  const flat = Math.hypot(local.x, local.y);
  const nx = flat > 0.00001 ? local.x / flat : 0;
  const ny = flat > 0.00001 ? local.y / flat : 0;
  return { x: (nx * texRadius + 0.5) * SIZE, y: (ny * texRadius + 0.5) * SIZE };
}

// DNClouds::GenSphere(22.2): four rings 10 degrees apart from the zenith, 16 points each, the cap's centre 0.92 of
// its radius below the camera; texture coordinates out to radius 0.5 at the last ring. Three.js axes.
function capGeometry() {
  const positions = [];
  const uvs = [];
  const index = [];
  const zOffset = -CAP * 0.92;
  const step = PHI_MAX * 0.25;
  const point = new Vector3();
  for (let ring = 0; ring < 4; ring += 1) {
    const phi = ring * step;
    const texRadius = 0.5 * (ring / 3);
    for (let k = 0; k < 16; k += 1) {
      const theta = (k * Math.PI * 2) / 16;
      const sn = Math.sin(theta);
      const cs = Math.cos(theta);
      // The client's vertex (x = sin phi sn, y = cs sin phi, z = cos phi) in world axes, texture (sn, cs) * radius.
      worldToThree(Math.sin(phi) * sn * CAP, cs * Math.sin(phi) * CAP, Math.cos(phi) * CAP + zOffset, point);
      positions.push(point.x, point.y, point.z);
      uvs.push(sn * texRadius + 0.5, cs * texRadius + 0.5);
      if (ring === 0) break;   // the zenith is one point
    }
  }
  const ringStart = (ring) => (ring === 0 ? 0 : 1 + (ring - 1) * 16);
  for (let ring = 1; ring < 4; ring += 1) {
    for (let k = 0; k < 16; k += 1) {
      const a = ringStart(ring) + k;
      const b = ringStart(ring) + ((k + 1) % 16);
      if (ring === 1) {
        index.push(0, a, b);
      } else {
        const c = ringStart(ring - 1) + k;
        const d = ringStart(ring - 1) + ((k + 1) % 16);
        index.push(c, a, b, c, b, d);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(index);
  return geometry;
}

// ValueTableInit: 1 - 2 rand() / 32767, with MSVC's rand() from seed 1.
function valueTable() {
  let seed = 1;
  const rand = () => {
    seed = (Math.imul(seed, 214013) + 2531011) >>> 0;
    return (seed >>> 16) & 0x7fff;
  };
  return Float32Array.from({ length: 256 }, () => 1 - 2 * (rand() * 0.000030518509));
}

// SetSharpness: 255 - sharpness^(i delta) x 255, delta from the density at the time.
function cloudTable(density) {
  const table = new Uint8Array(256);
  let value = 0;
  const delta = (255 - density) * 0.00390625;
  for (let i = 0; i < 256; i += 1) {
    table[i] = Math.trunc(255 - SHARPNESS ** value * 255);
    value += delta;
  }
  return table;
}

const VERTEX = /* glsl */ `
out vec2 vUv;
out float vDistance;
void main() {
  vUv = uv;
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  vDistance = length(viewPosition.xyz);
  gl_Position = projectionMatrix * viewPosition;
  gl_Position.z = gl_Position.w * 0.999999;   // in front of the dome, behind everything else (no depth test)
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uFogColor;
in vec2 vUv;
in float vDistance;
out vec4 outColor;
void main() {
  vec4 texel = texture(uMap, vUv);
  float fog = clamp((vDistance - ${FOG_START.toFixed(6)}) / (${FOG_END.toFixed(6)} - ${FOG_START.toFixed(6)}), 0.0, 1.0);
  outColor = vec4(mix(texel.rgb, uFogColor, fog), texel.a);
}
`;
