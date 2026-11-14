// Owner of the sky (step 3.9), drawn as the 0.5.3 client draws it (DayNightRenderSky, DayNightRenderGlares):
// before the world the dome (lights/sky_dome.js), the stars (sky_stars.js), the sun, the moon and the second
// moon (sky_bodies.js) and the clouds (sky_clouds.js); after the world the sun's and the moon's glare. All
// follow the time of day (.time, render.time_of_day; lights/day_night.js); what moves by itself, the clouds'
// drift and the glare's easing, moves only while playing (animation/play_clock.js). Under water the client
// draws no sky (the screen clears to the fog colour); the glare stays.
//
//   const sky = new Sky({ shared, loader, catalog, settings })
//   sky.objects()    {before: [meshes on the sky layer], after: [meshes on layer 0]}
//   sky.update({ camera, light, clock, frameSeconds, underWater, lineOfSight })   once per frame
//
// Settings (live, all on by default): render.sky_sun, render.sky_moons, render.sky_stars, render.sky_clouds,
// render.sky_glare; render.sky_day, the game day for the second moon's 1.7-day cycle (default 0).

import { Vector3 } from 'three';
import { SkyBodies } from './sky_bodies.js';
import { CLOUD_STEP_SECONDS, SkyClouds } from './sky_clouds.js';
import { SkyDome } from './sky_dome.js';
import { SkyStars } from './sky_stars.js';
import { bodies, skyDarkness, starsAlpha } from './day_night.js';
import { worldToThree } from '../renderer/coordinates.js';

const SIGHT_EVERY_FRAMES = 16;   // the glare's line of sight is checked this often (0.4-2 ms each)

export class Sky {
  constructor({ shared, loader, catalog, settings }) {
    this.settings = settings;
    this.dome = new SkyDome(shared);
    this.stars = new SkyStars({ loader, modelsBase: catalog.base('models') });
    this.bodies = new SkyBodies(catalog.base('textures'));
    this.clouds = new SkyClouds();
    this.frame = 0;
    this.sight = { sun: { frame: -Infinity, clear: true }, moon: { frame: -Infinity, clear: true } };
    // Drawn before the world in this order (three.js draws its opaque list by render order first).
    this.dome.mesh.renderOrder = -10;
    // The stars' meshes carry -9 themselves (a Group's own renderOrder would sort its children before everything).
    this.bodies.planets.sun.renderOrder = -8;
    this.bodies.planets.moon.renderOrder = -7;
    this.bodies.planets.moon2.renderOrder = -6;
    this.clouds.mesh.renderOrder = -5;
    for (const glare of this.bodies.glare) glare.renderOrder = 1000;
  }

  objects() {
    return { before: [this.dome.mesh, this.stars.group, ...this.bodies.sky, this.clouds.mesh], after: this.bodies.glare };
  }

  update({ camera, light, clock, frameSeconds, underWater, lineOfSight }) {
    this.frame += 1;
    const settings = this.settings;
    const progression = light.progression;
    const positions = bodies(progression, settings.value('render.sky_day'));
    const sky = !underWater;
    this.dome.mesh.visible = sky;
    this.dome.material.uniforms.uDarkness.value = skyDarkness(progression, light.darkness);
    this.dome.follow(camera);
    this.stars.update(camera, starsAlpha(progression), sky && settings.value('render.sky_stars'));
    const clouds = sky && settings.value('render.sky_clouds');
    this.clouds.mesh.visible = clouds;
    if (clouds) {
      const step = clock.seconds > 0 ? Math.floor(clock.seconds / CLOUD_STEP_SECONDS) : 0;
      this.clouds.update(light, positions, progression, step);
      this.clouds.follow(camera);
    }
    const origin = camera.position;
    const reach = camera.far;
    this.bodies.update({
      camera, light, positions, progression, near: camera.near, settings, playing: clock.playing, frameSeconds,
      cloudDensity: (direction) => (clouds ? this.clouds.densityAt(direction) : 0),
      visible: (name, direction) => this.clear(name, direction, origin, reach, lineOfSight),
    });
    if (!sky) for (const mesh of this.bodies.sky) mesh.visible = false;
  }

  // Whether nothing blocks the line to a body, checked every SIGHT_EVERY_FRAMES frames.
  clear(name, direction, origin, reach, lineOfSight) {
    const entry = this.sight[name];
    if (this.frame - entry.frame >= SIGHT_EVERY_FRAMES) {
      const towards = worldToThree(direction.x, direction.y, direction.z, new Vector3()).normalize();
      entry.clear = !lineOfSight.blocked(origin, towards, reach);
      entry.frame = this.frame;
    }
    return entry.clear;
  }
}
