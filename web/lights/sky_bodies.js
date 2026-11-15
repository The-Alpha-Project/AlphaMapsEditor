// The sun, the two moons and the sun's and moon's glare (step 3.9), as the 0.5.3 client draws them
// (WoW/Common/DayNight.cpp SetPlanets, DNGlare::Update; WorldClient/MapRender.cpp DNPlanet::Render,
// GenGeometry, DNGlare::Render, Billboard):
//   bodies  a square facing the camera, 12 yards away in the body's direction, its size the body's scale (sun
//           1, moon 1.75, second moon 1, times the scale tables and billbRescale = (3 x the client's near clip 0.111 + 10) / 10),
//           textured (Textures\sunCenter.blp, moon.blp, moon02.blp) and tinted with light band 9; the part below
//           the horizon is cut away and the part within 0.4 x billbRescale above it fades in. Alpha blended.
//   glare   Textures\sunGlare.blp and moonGlare.blp, additive, drawn after the world without depth: its size
//           and alpha grow as the camera looks towards the body (from a cosine of 0.7 to 1: sun 0.5 to 6 times,
//           alpha 0.5 to 1; moon 1 x the moon's size, alpha 0.1 to 1), times the opacity: the glare's fade table
//           over the day, the clouds in front of it (sun: 1 - density; moon: 1 - |2 density - 1|) and whether
//           terrain, a building or a doodad lies between (renderer/line_of_sight.js). The client eases the
//           opacity towards that at one per second; here only while playing, and frozen it is set at once
//           (see Deviations in ARKITEKTUR).
//
//   const bodies = new SkyBodies(texturesBase)
//   bodies.update({ camera, light, positions, settings, playing, frameSeconds, cloudDensity, visible })
//   bodies.sky (meshes drawn before the world), bodies.glare (meshes drawn after it)

import { AdditiveBlending, BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, GLSL3, LinearFilter, Mesh,
  OneMinusSrcAlphaFactor, ShaderMaterial, SrcAlphaFactor, TextureLoader, Vector3, Vector4 } from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { moonGlareFade, sunGlareFade } from './day_night.js';

const DISTANCE = 12;   // yards from the camera
const CLIENT_NEAR = 0.11111111;   // CSimpleCamera's near clip (yards); ours differs, the bodies' size must not
const GLARES = {
  sun: { texture: 'textures/sunglare.png', baseScale: 1, scaleMin: 0.5, scaleMax: 6, alphaMin: 0.5, alphaMax: 1,
    dotMin: 0.7, fade: sunGlareFade },
  moon: { texture: 'textures/moonglare.png', baseScale: 2, scaleMin: 1, scaleMax: 1, alphaMin: 0.1, alphaMax: 1,
    dotMin: 0.7, fade: moonGlareFade },
};

export class SkyBodies {
  constructor(texturesBase) {
    const loader = new TextureLoader();
    // As the client creates them (CGxTexFlags(GxTex_Linear, 0, 0, ...)): clamped, bilinear on the full-size
    // level only (CGxOglTexture: GxTex_Linear uploads level 0 and samples it with GL_LINEAR), no mipmaps.
    const texture = (path) => {
      const t = loader.load(`${texturesBase}/${path}`);
      t.flipY = false;   // the client's texture coordinates: v = 0 at the top
      t.generateMipmaps = false;
      t.minFilter = LinearFilter;
      t.magFilter = LinearFilter;
      return t;
    };
    this.planets = {
      sun: billboard(texture('textures/suncenter.png'), 'sky sun', false),
      moon: billboard(texture('textures/moon.png'), 'sky moon', false),
      moon2: billboard(texture('textures/moon02.png'), 'sky second moon', false),
    };
    this.glares = {
      sun: billboard(texture(GLARES.sun.texture), 'sky sun glare', true),
      moon: billboard(texture(GLARES.moon.texture), 'sky moon glare', true),
    };
    this.opacity = { sun: 0, moon: 0 };
    this.sky = Object.values(this.planets);
    this.glare = Object.values(this.glares);
  }

  // positions: lights/day_night.js bodies(); visible(name): whether nothing blocks the line to that body
  // (asked only when the glare could show); cloudDensity(direction) -> 0..1.
  update({ camera, light, positions, settings, playing, frameSeconds, cloudDensity, visible, progression }) {
    const rescale = (CLIENT_NEAR * 3 + 10) * 0.1;   // billbRescale, from the client's camera near clip
    const tint = light.cloud[0].map((v) => v / 255);
    const show = { sun: settings.value('render.sky_sun'), moon: settings.value('render.sky_moons'),
      moon2: settings.value('render.sky_moons') };
    for (const name of ['sun', 'moon', 'moon2']) {
      const mesh = this.planets[name];
      mesh.visible = show[name];
      if (!mesh.visible) continue;
      place(mesh, camera, positions[name].direction, positions[name].scale * rescale, rescale * 0.4);
      mesh.material.uniforms.uColor.value.set(tint[0], tint[1], tint[2], 1);
    }
    const forward = camera.getWorldDirection(new Vector3());
    for (const name of ['sun', 'moon']) {
      const mesh = this.glares[name];
      const glare = GLARES[name];
      const direction = positions[name].direction;
      let target = 0;
      if (settings.value('render.sky_glare') && show[name]) {
        const density = cloudDensity(direction);
        const clouds = name === 'sun' ? 1 - density : 1 - Math.abs(density - 0.5 + (density - 0.5));
        target = clouds * glare.fade(progression);
        if (target !== 0 && !visible(name, direction)) target = 0;
      }
      this.opacity[name] = playing ? ease(this.opacity[name], target, frameSeconds) : target;
      const towards = threeDirection(direction);
      const dot = Math.max(forward.dot(towards), glare.dotMin);
      const share = (dot - glare.dotMin) / (1 - glare.dotMin);
      let scale = glare.scaleMin + (glare.scaleMax - glare.scaleMin) * share;
      // The moon's glare: m_scaleMin = m_scaleMax = the moon's m_scale (already x billbRescale) x billbRescale.
      if (name === 'moon') scale = positions.moon.scale * rescale * rescale;
      const alpha = (glare.alphaMin + (glare.alphaMax - glare.alphaMin) * share) * this.opacity[name];
      mesh.visible = alpha > 0;
      if (!mesh.visible) continue;
      place(mesh, camera, direction, scale * glare.baseScale * rescale, 0);
      mesh.material.uniforms.uColor.value.set(tint[0], tint[1], tint[2], Math.trunc(alpha * 255) / 255);
    }
  }
}

// GlareBase::Update: one per second towards the target.
function ease(current, target, seconds) {
  if (target > current) return Math.min(target, current + seconds);
  if (target < current) return Math.max(target, current - seconds);
  return current;
}

function threeDirection(direction) {
  return worldToThree(direction.x, direction.y, direction.z, new Vector3()).normalize();
}

// The square at the camera + 12 yards towards `direction`, facing the camera (Billboard: x the direction, y
// horizontal, z = x cross y), `size` yards across; fade > 0: cut below the horizon and faded within `fade`.
function place(mesh, camera, direction, size, fade) {
  const u = mesh.material.uniforms;
  const x = { x: direction.x, y: direction.y, z: direction.z };
  const flat = Math.hypot(x.x, x.y) || 1;
  const y = { x: -x.y / flat, y: x.x / flat, z: 0 };
  const z = { x: x.y * y.z - x.z * y.y, y: x.z * y.x - x.x * y.z, z: x.x * y.y - x.y * y.x };
  worldToThree(x.x * DISTANCE, x.y * DISTANCE, x.z * DISTANCE, u.uCenter.value);
  worldToThree(y.x, y.y, y.z, u.uAxisY.value);
  worldToThree(z.x, z.y, z.z, u.uAxisZ.value);
  u.uSize.value = size;
  u.uHeight.value = x.z * DISTANCE;
  u.uFade.value = fade;
  mesh.position.copy(camera.position);
  mesh.updateMatrixWorld();
}

// A square of the client's corners (0, +-0.5, +-0.5) and texture coordinates.
function billboard(map, name, additive) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(12), 3));   // placed in the shader
  geometry.setAttribute('corner', new BufferAttribute(new Float32Array([-0.5, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5]), 2));
  geometry.setIndex([0, 2, 1, 1, 2, 3]);
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uMap: { value: map }, uColor: { value: new Vector4(1, 1, 1, 1) }, uCenter: { value: new Vector3() },
      uAxisY: { value: new Vector3() }, uAxisZ: { value: new Vector3() }, uSize: { value: 1 },
      uHeight: { value: 0 }, uFade: { value: 0 },
    },
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    transparent: additive,
    // A body is blended before the world (three.js would draw its transparent list last); glare adds after it.
    blending: additive ? AdditiveBlending : CustomBlending,
    blendSrc: SrcAlphaFactor,
    blendDst: OneMinusSrcAlphaFactor,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

const VERTEX = /* glsl */ `
in vec2 corner;
uniform vec3 uCenter;
uniform vec3 uAxisY;
uniform vec3 uAxisZ;
uniform float uSize;
uniform float uHeight;
out vec2 vUv;
out float vHeight;
void main() {
  vec3 local = uCenter + (corner.x * uAxisY + corner.y * uAxisZ) * uSize;
  vUv = vec2(corner.x + 0.5, 0.5 - corner.y);
  vHeight = uHeight + corner.y * uSize;   // the client adds the corner's z to the centre's height
  vec4 viewPosition = modelViewMatrix * vec4(local, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  gl_Position.z = gl_Position.w * 0.999999;
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform vec4 uColor;
uniform float uFade;
in vec2 vUv;
in float vHeight;
out vec4 outColor;
void main() {
  vec4 color = texture(uMap, vUv) * uColor;
  if (uFade > 0.0) {
    if (vHeight < 0.0) discard;
    color.a *= clamp(vHeight / uFade, 0.0, 1.0);
  }
  outColor = color;
}
`;
