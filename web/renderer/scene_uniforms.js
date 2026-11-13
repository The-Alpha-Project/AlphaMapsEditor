// Owner of the light and fog values every material shares. Materials put
// these uniform objects in their own uniforms by reference, so one apply()
// per frame reaches them all.
//
// Colours are the client's 0..255 values divided by 255, used as they are:
// the whole view works in the client's (gamma) colour space, with three.js
// colour management off (see renderer/world_view.js).

import { Color, Vector3 } from 'three';
import { worldToThree } from './coordinates.js';

export class SceneUniforms {
  constructor() {
    this.uniforms = {
      uAmbient: { value: new Vector3(1, 1, 1) },
      uDirect: { value: new Vector3(1, 1, 1) },
      uLightDirection: { value: new Vector3(0, -1, 0) },   // where the light travels, three.js axes
      uShadowColor: { value: new Vector3(0, 0, 0) },
      uShadowOpacity: { value: 0.0 },
      uSky: { value: Array.from({ length: 6 }, () => new Vector3(1, 1, 1)) },
      uWater: { value: Array.from({ length: 4 }, () => new Vector3(1, 1, 1)) },
      uFogEnabled: { value: 1.0 },
      uRiverByDistance: { value: 0.0 },   // 1 with the camera in river water (liquid/liquid_material.js)
      uFogColor: { value: new Vector3(1, 1, 1) },
      uFogNear: { value: 0.0 },
      uFogFar: { value: 1.0 },
    };
    this.fog = { enabled: true, near: 0, far: 1, color: new Color(1, 1, 1) };
  }

  // light: a LightState from lights/day_light.js; settings: LiveSettings.
  apply(light, settings) {
    const u = this.uniforms;
    setColor(u.uAmbient.value, light.ambient);
    setColor(u.uDirect.value, light.direct);
    setColor(u.uShadowColor.value, light.shadowColor);
    u.uShadowOpacity.value = light.shadowOpacity;
    light.sky.forEach((color, index) => setColor(u.uSky.value[index], color));
    light.water.forEach((color, index) => setColor(u.uWater.value[index], color));
    const direction = light.direction;
    worldToThree(direction.x, direction.y, direction.z, u.uLightDirection.value).normalize();
    this.applyFog(light, settings);
  }

  // Client rule: fog ends at the light's fog end or the view distance, whichever is nearer,
  // starts at the start scaler times that, and has the horizon sky colour (SetFogColors).
  applyFog(light, settings) {
    const u = this.uniforms;
    const view = settings.value('render.view_distance');
    this.fog.enabled = settings.value('render.fog_enabled') === true;
    if (light.lit && Number.isFinite(light.fogEnd) && light.fogEnd > 0) {
      this.fog.far = Math.min(light.fogEnd, view);
      this.fog.near = light.fogStartScalar * this.fog.far;
      this.fog.color.setRGB(light.sky[5][0] / 255, light.sky[5][1] / 255, light.sky[5][2] / 255);
    } else {
      this.fog.far = view;
      this.fog.near = settings.value('render.fog_near_ratio') * view;
      this.fog.color.set(settings.value('render.fog_color'));
    }
    u.uFogEnabled.value = this.fog.enabled ? 1.0 : 0.0;
    u.uFogNear.value = this.fog.near;
    u.uFogFar.value = Math.max(this.fog.far, this.fog.near + 0.001);
    u.uFogColor.value.set(this.fog.color.r, this.fog.color.g, this.fog.color.b);
  }
}

function setColor(target, rgb) {
  target.set(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
}

// GLSL shared by the materials: linear fog over the distance to the camera, like the client's.
export const FOG_GLSL = /* glsl */ `
uniform float uFogEnabled;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;

vec3 applyFog(vec3 color, float distance) {
  float visible = clamp((uFogFar - distance) / (uFogFar - uFogNear), 0.0, 1.0);
  return mix(color, mix(uFogColor, color, visible), uFogEnabled);
}
`;
