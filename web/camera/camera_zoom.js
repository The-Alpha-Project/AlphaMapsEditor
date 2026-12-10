// The wheel in the 3D view (step 4): the camera moves forward or back, towards the point under the pointer
// (the keymap's camera.zoom, input/keymap.js; the top view's zoom is camera/top_view.js, the same binding).
//
//   new CameraZoom({ view, settings, focus, placement })
//
// A notch (camera.zoom_per_notch, 1.15) takes the camera that share of the way towards the surface under the
// pointer (renderer/line_of_sight.js, through Placement.pointUnder), or back away from it, never closer than
// MIN_YARDS; its facing stays. Right after F (the camera not moved by anything else since: CameraFocus.anchored)
// it moves along the line to the selection instead, so the selection stays in the middle. Over the sky (nothing
// under the pointer) it moves SKY_YARDS along the view. Only over the 3D view: over a panel or a field the wheel is
// theirs (it scrolls, or steps a number).

import { keymap } from '../input/keymap.js';

const MIN_YARDS = 1.5;
const MAX_YARDS = 1500;
const SKY_YARDS = 10;

export class CameraZoom {
  constructor({ view, settings, focus, placement }) {
    Object.assign(this, { view, settings, focus, placement });
    view.canvas.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
  }

  onWheel(event) {
    const camera = this.view.camera;
    if (camera.top !== null || !keymap.mouse('camera.zoom', event, 'wheel')) return;
    event.preventDefault();
    const notches = Math.sign(event.deltaY) * Math.max(1, Math.round(Math.abs(event.deltaY) / 100));
    const factor = Number(this.settings.value('camera.zoom_per_notch') ?? 1.15) ** notches;   // < 1: in
    const anchor = this.focus.anchored();
    const target = anchor !== null ? anchor : this.pointUnder(event);
    const world = camera.world;
    if (target === null) {   // the sky: straight along the view
      const forward = camera.forward();
      const step = -Math.sign(notches) * SKY_YARDS;
      world.x += forward.x * step;
      world.y += forward.y * step;
      world.z += forward.z * step;
    } else {
      const d = Math.hypot(world.x - target.x, world.y - target.y, world.z - target.z);
      const next = Math.min(Math.max(d * factor, MIN_YARDS), MAX_YARDS);
      const keep = d < 1e-6 ? 0 : next / d;
      world.x = target.x + (world.x - target.x) * keep;
      world.y = target.y + (world.y - target.y) * keep;
      world.z = target.z + (world.z - target.z) * keep;
    }
    camera.place();
    if (anchor !== null) this.focus.anchor.placed = this.focus.snapshot();   // still on the selection
  }

  pointUnder(event) {
    const point = this.placement.pointUnder(event.clientX, event.clientY);
    return point === null ? null : { x: point[0], y: point[1], z: point[2] };
  }
}
