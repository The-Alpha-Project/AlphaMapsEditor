// Owner of the camera and how it moves: a free-flying camera in world
// coordinates (x north, y west, z up), facing as alpha_world orientations
// (0 = north, pi/2 = west). Settings (all live):
//
//   camera.base_speed x camera.speed_multipliers[level] yards per second,
//   x camera.sprint_multiplier while Shift is held; keys 1-9 pick the level.
//   camera.fov, camera.mouse_sensitivity (degrees per pixel).
//
// Keys and mouse through the keymap (input/keymap.js): camera.forward/back/left/right (W S A D), camera.up (Q) or
// camera.up_alt (Space), camera.down (E) or camera.down_alt (C), camera.sprint (Shift) held; camera.speed (1-9) picks
// the level. camera.look (RightDrag): hold and move to look around. A press that moves no more than
// inspector.click_tolerance_px pixels before it is let go turns nothing: it is a click (main.js hands clicks to
// their actions: inspect, the stack); the camera turns only once the pointer has moved further, by all of the way it
// moved. Keys typed into form fields are not camera keys (the keymap's typing rule).
//
// The start comes from the settings (world.start_*) unless `start` names
// other values (main.js reads them from the page address).

import { PerspectiveCamera, Vector3 } from 'three';
import { keymap } from '../input/keymap.js';
import { worldToThree } from '../renderer/coordinates.js';

const MAX_PITCH = Math.PI / 2 - 0.01;

export class FlyCamera {
  constructor(canvas, settings, start) {
    this.settings = settings;
    this.camera = new PerspectiveCamera(settings.value('camera.fov'), 1, 1, 1000);
    const first = (key, setting) => (start[key] === undefined ? settings.value(setting) : start[key]);
    this.world = { x: first('x', 'world.start_x'), y: first('y', 'world.start_y'), z: first('z', 'world.start_z') };
    this.facing = first('facing', 'world.start_facing');
    this.pitch = start.pitch === undefined ? 0 : Math.min(Math.max(start.pitch, -MAX_PITCH), MAX_PITCH);
    this.level = settings.value('camera.speed_level');
    this.looking = false;
    this.press = null;          // the right button's press: {x, y, dx, dy, dragging}
    this.moved = true;
    this.listen(canvas);
    this.place();
  }

  applySettings() {
    this.camera.fov = this.settings.value('camera.fov');
    this.camera.updateProjectionMatrix();
  }

  setAspect(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setFar(far) {
    if (Math.abs(this.camera.far - far) < 1) return;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  // Unit vector the camera looks along, world axes.
  forward() {
    const flat = Math.cos(this.pitch);
    return { x: Math.cos(this.facing) * flat, y: Math.sin(this.facing) * flat, z: Math.sin(this.pitch) };
  }

  speed() {
    const multipliers = String(this.settings.value('camera.speed_multipliers')).split(',').map(Number);
    const level = Math.min(Math.max(this.level, 1), multipliers.length);
    const sprint = keymap.held('camera.sprint') ? this.settings.value('camera.sprint_multiplier') : 1;
    return this.settings.value('camera.base_speed') * multipliers[level - 1] * sprint;
  }

  // Called once per frame with the seconds since the last frame.
  update(seconds) {
    const forward = this.forward();
    const right = { x: Math.sin(this.facing), y: -Math.cos(this.facing) };   // world: 90 degrees clockwise
    let along = 0;
    let side = 0;
    let up = 0;
    if (keymap.typing({ target: document.activeElement })) return;   // keys held in a form field move nothing
    if (keymap.held('camera.forward')) along += 1;
    if (keymap.held('camera.back')) along -= 1;
    if (keymap.held('camera.right')) side += 1;
    if (keymap.held('camera.left')) side -= 1;
    if (keymap.held('camera.up') || keymap.held('camera.up_alt')) up += 1;
    if (keymap.held('camera.down') || keymap.held('camera.down_alt')) up -= 1;
    if (along === 0 && side === 0 && up === 0) return;
    const step = this.speed() * seconds;
    this.world.x += (forward.x * along + right.x * side) * step;
    this.world.y += (forward.y * along + right.y * side) * step;
    this.world.z += (forward.z * along + up) * step;
    this.place();
  }

  place() {
    worldToThree(this.world.x, this.world.y, this.world.z, this.camera.position);
    const forward = this.forward();
    const target = worldToThree(this.world.x + forward.x, this.world.y + forward.y, this.world.z + forward.z,
      new Vector3());
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
    this.moved = true;
  }

  listen(canvas) {
    keymap.on('camera.speed', (event) => { this.level = Number(event.code.slice(5)); return true; });
    window.addEventListener('keydown', (event) => {
      // a held key's default (Space scrolling the page) is not wanted
      if (!keymap.typing(event) && !event.ctrlKey && !event.metaKey && !event.altKey
        && keymap.heldCodes().has(event.code)) event.preventDefault();
    });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    canvas.addEventListener('pointerdown', (event) => {
      if (!keymap.mouse('camera.look', event, 'drag')) return;
      this.looking = true;
      this.press = { x: event.clientX, y: event.clientY, dx: 0, dy: 0, dragging: false };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointerup', (event) => {
      if (!this.looking || this.press === null) return;
      this.looking = false;
      canvas.releasePointerCapture(event.pointerId);
      this.press = null;
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!this.looking || this.press === null) return;
      const press = this.press;
      if (!press.dragging) {
        press.dx += event.movementX;
        press.dy += event.movementY;
        const tolerance = this.settings.value('inspector.click_tolerance_px');
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= tolerance) return;
        press.dragging = true;
        this.turn(press.dx, press.dy);
        return;
      }
      this.turn(event.movementX, event.movementY);
    });
  }

  turn(dx, dy) {
    const radians = (this.settings.value('camera.mouse_sensitivity') * Math.PI) / 180;
    this.facing -= dx * radians;
    this.pitch = Math.min(Math.max(this.pitch - dy * radians, -MAX_PITCH), MAX_PITCH);
    this.place();
  }
}

