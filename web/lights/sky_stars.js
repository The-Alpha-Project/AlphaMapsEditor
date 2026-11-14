// The stars (step 3.9): the client's model Environments\Stars\Stars.mdx (seven patches of stars, textures
// Stars.blp and Stars2.blp, alpha blended; no tracks, so 0.5.3's stars do not twinkle), centred on the camera
// and drawn before the world (DNStars in WoW/Common/DayNight.cpp, WorldClient/MapRender.cpp, MapLoad.cpp). Its
// alpha is the day's star table x 254 + 1, out of 255, and it is drawn only above 1: full from 00:00 to 03:00,
// gone by 04:30, back from 22:30 (lights/day_night.js starsAlpha).
//
//   const stars = new SkyStars({ loader, modelsBase })
//   stars.update(camera, alpha, enabled)
//   stars.group   three.js group, added to the sky layer

import { CustomBlending, DoubleSide, GLSL3, Group, Mesh, OneMinusSrcAlphaFactor, ShaderMaterial, SrcAlphaFactor,
  TextureLoader } from 'three';
import { packedGeometry, unpackModel } from '../models/packed_geometry.js';

const MODEL = 'environments/stars/stars.glb';

export class SkyStars {
  constructor({ loader, modelsBase }) {
    this.group = new Group();
    this.group.name = 'sky stars';
    this.group.visible = false;
    this.materials = [];
    this.alpha = { value: 0 };
    loader.request('model', { url: new URL(`${modelsBase}/${MODEL}`, self.location.origin).href })
      .then((data) => this.build(data), (error) => console.warn('stars:', error));
  }

  build(data) {
    const { rows, meta } = unpackModel(data);
    const textures = new TextureLoader();
    const maps = new Map();
    for (const { row, fields } of rows) {
      const gltf = meta.materials[fields.material];
      const info = gltf.pbrMetallicRoughness && gltf.pbrMetallicRoughness.baseColorTexture;
      if (info === undefined) continue;
      const source = meta.textures[info.index];
      const url = source.url;
      if (!maps.has(url)) {
        const map = textures.load(url);
        map.flipY = false;   // glTF texture coordinates
        map.wrapS = source.wrapS;   // the model's TEXS flags: the patches' coordinates run from -0.7 to 2.5
        map.wrapT = source.wrapT;
        maps.set(url, map);
      }
      const material = new ShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: { uMap: { value: maps.get(url) }, uAlpha: this.alpha },
        depthTest: false,
        depthWrite: false,
        side: DoubleSide,
        blending: CustomBlending,   // blended, drawn with the opaque objects before the world
        blendSrc: SrcAlphaFactor,
        blendDst: OneMinusSrcAlphaFactor,
      });
      const mesh = new Mesh(packedGeometry(data, row, fields), material);
      mesh.frustumCulled = false;
      mesh.renderOrder = -9;   // after the dome, before the sun and moons (lights/sky.js)
      mesh.layers.mask = this.group.layers.mask;   // the sky layer, set on the group before the model arrived
      this.group.add(mesh);
    }
  }

  // alpha: the star table (0..1); the client's vertex alpha is that x 254 + 1, drawn only above 1 of 255.
  update(camera, alpha, enabled) {
    const level = Math.trunc(alpha * 254 + 1);
    this.group.visible = enabled && level > 1 && this.group.children.length > 0;
    this.alpha.value = level / 255;
    this.group.position.copy(camera.position);
    this.group.updateMatrixWorld(true);
  }
}

const VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewPosition;
  gl_Position.z = gl_Position.w * 0.999999;
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform float uAlpha;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec4 texel = texture(uMap, vUv);
  outColor = vec4(texel.rgb, texel.a * uAlpha);
}
`;
