// Owner of how much new geometry reaches the GPU per frame. three.js uploads
// a mesh's buffers at its first draw; when the camera turns toward a city,
// hundreds of WMO groups and doodad meshes come into view at once and their
// first draws cost 88-92 ms in one frame (measured). So an object that has
// never been drawn may only become visible while the frame's budget
// (streaming.first_draw_mb, live) lasts; the rest show a frame or two later.
// At least one object goes each frame, however large.
//
//   budget.startFrame(preloading)  once per frame, before the streamers decide what is visible
//   budget.allow(object, bytes)  -> true if the object may be drawn this frame

const MB = 1024 * 1024;

export class FirstDrawBudget {
  constructor(settings) {
    this.settings = settings;
    this.spent = 0;
    this.granted = 0;
    this.waiting = 0;        // objects held back this frame
    this.drawn = new WeakSet();
  }

  // preloading: the start-up preload runs (renderer/start_preload.js): streaming.preload_first_draw_mb instead.
  startFrame(preloading = false) {
    this.preloading = preloading;
    this.spent = 0;
    this.granted = 0;
    this.waiting = 0;
  }

  allow(object, bytes) {
    if (this.drawn.has(object)) return true;
    const budget = this.settings.value(this.preloading ? 'streaming.preload_first_draw_mb' : 'streaming.first_draw_mb') * MB;
    if (this.granted > 0 && this.spent + bytes > budget) {
      this.waiting += 1;
      return false;
    }
    this.drawn.add(object);
    this.spent += bytes;
    this.granted += 1;
    return true;
  }
}
