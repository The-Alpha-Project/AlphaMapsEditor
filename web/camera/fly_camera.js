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
//
// The top view (step 4, UI part 3; camera/top_view.js owns the mode): camera.camera is then an orthographic camera
// straight down, north up, centred on top.x, top.y, standing at the height cut top.cut with its near plane there,
// so everything above the cut is not drawn (roofs, upper floors, tree crowns); top.half yards from the centre to the
// top edge of the view (the zoom). world is (x, y, cut) meanwhile (streaming and levels of detail measure from it).
// The movement keys pan (W north, S south, A west, D east, at 0.6 of the view's height a second; Shift faster),
// up and down move the cut. The look drag does nothing.
//   camera.enterTop({x, y, cut, half}), camera.exitTop()   back where the camera was
//   camera.top                       {x, y, cut, half, anchored} or null; anchored: centred on the selection (T on
//                                    one, or F): the wheel zooms about the centre, until the view is panned
//   camera.zoomTop(ndcX, ndcY, factor)   the half-height times factor, the point under (ndcX, ndcY) kept in place
//   camera.pointTop(ndcX, ndcY) -> {x, y}   the world point under a point of the view

import { OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { keymap } from '../input/keymap.js';
import { worldToThree } from '../renderer/coordinates.js';

const MAX_PITCH = Math.PI / 2 - 0.01;
const TOP_DEPTH = 4000;      // yards below the cut the top view draws
const TOP_HALF = [3, 2500];  // the top view's zoom: yards from the centre to the top edge
const TOP_PAN = 0.6;         // the view's height a second (x camera.sprint_multiplier with Shift)
const TOP_CUT_SPEED = 6;     // yards a second the up and down keys move the cut

export class FlyCamera {
  constructor(canvas, settings, start) {
    this.settings = settings;
    this.perspective = new PerspectiveCamera(settings.value('camera.fov'), 1, 1, 1000);
    this.ortho = new OrthographicCamera(-1, 1, 1, -1, 0, TOP_DEPTH);
    this.top = null;
    this.aspect = 1;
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

  // The camera drawn with: the perspective one, or the top view's orthographic one.
  get camera() {
    return this.top === null ? this.perspective : this.ortho;
  }

  applySettings() {
    this.perspective.fov = this.settings.value('camera.fov');
    this.perspective.updateProjectionMatrix();
  }

  setAspect(aspect) {
    this.aspect = aspect;
    this.perspective.aspect = aspect;
    this.perspective.updateProjectionMatrix();
    if (this.top !== null) this.place();
  }

  setFar(far) {
    if (Math.abs(this.perspective.far - far) < 1) return;
    this.perspective.far = far;
    this.perspective.updateProjectionMatrix();
  }

  enterTop({ x, y, cut, half, anchored = false }) {
    if (this.top === null) this.saved = { world: { ...this.world }, facing: this.facing, pitch: this.pitch };
    this.top = { x, y, cut, half: Math.min(Math.max(half, TOP_HALF[0]), TOP_HALF[1]), anchored };
    this.place();
  }

  exitTop() {
    if (this.top === null) return;
    this.top = null;
    if (this.saved) {
      this.world = { ...this.saved.world };
      this.facing = this.saved.facing;
      this.pitch = this.saved.pitch;
    }
    this.place();
  }

  pointTop(ndcX, ndcY) {
    const { x, y, half } = this.top;
    // screen up is north (+x), screen right is east (-y)
    return { x: x + ndcY * half, y: y - ndcX * half * this.aspect };
  }

  zoomTop(ndcX, ndcY, factor) {
    const before = this.pointTop(ndcX, ndcY);
    const half = Math.min(Math.max(this.top.half * factor, TOP_HALF[0]), TOP_HALF[1]);
    this.top.half = half;
    this.top.x = before.x - ndcY * half;
    this.top.y = before.y + ndcX * half * this.aspect;
    this.place();
  }

  // Unit vector the camera looks along, world axes.
  forward() {
    if (this.top !== null) return { x: 0, y: 0, z: -1 };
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
    if (this.top !== null) { this.updateTop(seconds); return; }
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

  // The top view: the movement keys pan, up and down move the cut.
  updateTop(seconds) {
    if (keymap.typing({ target: document.activeElement })) return;
    let north = 0;
    let west = 0;
    let up = 0;
    if (keymap.held('camera.forward')) north += 1;
    if (keymap.held('camera.back')) north -= 1;
    if (keymap.held('camera.left')) west += 1;
    if (keymap.held('camera.right')) west -= 1;
    if (keymap.held('camera.up') || keymap.held('camera.up_alt')) up += 1;
    if (keymap.held('camera.down') || keymap.held('camera.down_alt')) up -= 1;
    if (north === 0 && west === 0 && up === 0) return;
    if (north !== 0 || west !== 0) this.top.anchored = false;   // panned: the wheel zooms about the pointer again
    const sprint = keymap.held('camera.sprint') ? this.settings.value('camera.sprint_multiplier') : 1;
    const step = this.top.half * 2 * TOP_PAN * sprint * seconds;
    this.top.x += north * step;
    this.top.y += west * step;
    this.top.cut += up * TOP_CUT_SPEED * sprint * seconds;
    this.place();
  }

  place() {
    if (this.top !== null) { this.placeTop(); return; }
    const camera = this.perspective;
    worldToThree(this.world.x, this.world.y, this.world.z, camera.position);
    const forward = this.forward();
    const target = worldToThree(this.world.x + forward.x, this.world.y + forward.y, this.world.z + forward.z,
      new Vector3());
    camera.up.set(0, 1, 0);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    this.moved = true;
  }

  placeTop() {
    const { x, y, cut, half } = this.top;
    const camera = this.ortho;
    camera.left = -half * this.aspect;
    camera.right = half * this.aspect;
    camera.top = half;
    camera.bottom = -half;
    camera.updateProjectionMatrix();
    worldToThree(x, y, cut, camera.position);
    camera.up.copy(worldToThree(1, 0, 0, new Vector3()));   // north up on screen
    camera.lookAt(worldToThree(x, y, cut - 1, new Vector3()));
    camera.updateMatrixWorld();
    this.world = { x, y, z: cut };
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
    if (this.top !== null) return;   // straight down in the top view
    const radians = (this.settings.value('camera.mouse_sensitivity') * Math.PI) / 180;
    this.facing -= dx * radians;
    this.pitch = Math.min(Math.max(this.pitch - dy * radians, -MAX_PITCH), MAX_PITCH);
    this.place();
  }
}

