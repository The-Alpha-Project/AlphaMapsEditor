// Owner of the start-up preload (step 3.6, item 3): when the page opens, the area around the camera is loaded,
// built and drawn once behind a progress bar, so the first frames the user sees do not stream. While it runs
// the frame's streaming budget is streaming.preload_budget_ms (streaming/streaming_budget.js) and the
// first-draw budget streaming.preload_first_draw_mb (renderer/first_draw_budget.js), since the frame rate
// behind the bar does not matter, and the camera turns round in TURN_STEPS steps (each once nothing has been
// outstanding for SETTLE_MS), so the buildings, doodads and NPCs on every side are uploaded too; then it faces where it started.
// Settings: streaming.start_preload (off: the view opens at once, as before), streaming.preload_max_seconds
// (the bar goes whatever is left then). Keys and the mouse do not move the camera meanwhile.
//
//   const preload = new StartPreload({ view, settings })
//   preload.update()     once per frame, first: -> true while it runs (the camera is its)
//   preload.active, preload.finished (a promise; window.alphaMapsView.preload.finished for scripts)

const TURN_STEPS = 8;
const SETTLE_MS = 300;        // nothing outstanding this long (and SETTLE_FRAMES frames) before the next step:
                              // a fetch that is slow to start (a cold disk) leaves short gaps with nothing in flight
const SETTLE_FRAMES = 5;
const FIRST_STEP_SHARE = 0.5; // of the bar: the first view loads most

export class StartPreload {
  constructor({ view, settings }) {
    Object.assign(this, { view, settings });
    this.active = false;
    this.step = 0;
    this.quiet = 0;
    this.peak = 0;
    this.finished = new Promise((resolve) => { this.resolve = resolve; });
    this.overlay = null;
  }

  start() {
    if (!this.settings.value('streaming.start_preload')) {
      this.resolve();
      return;
    }
    const camera = this.view.camera;
    this.facing = camera.facing;
    this.started = performance.now();
    this.active = true;
    this.overlay = overlay();
  }

  update() {
    if (!this.active) return false;
    const left = this.outstanding();
    this.peak = Math.max(this.peak, left);
    this.quiet = left === 0 ? this.quiet + 1 : 0;
    if (left > 0 || this.quietSince === undefined) this.quietSince = left > 0 ? undefined : performance.now();
    const settled = this.quiet >= SETTLE_FRAMES && performance.now() - this.quietSince >= SETTLE_MS;
    const timedOut = performance.now() - this.started > this.settings.value('streaming.preload_max_seconds') * 1000;
    if (settled || timedOut) {
      this.step += 1;
      this.quiet = 0;
      this.quietSince = undefined;
      this.peak = 0;
      if (this.step >= TURN_STEPS || timedOut) {
        this.finish();
        return false;
      }
      const camera = this.view.camera;
      camera.facing = this.facing + (this.step * 2 * Math.PI) / TURN_STEPS;
      camera.place();
    }
    this.show(left);
    return true;
  }

  finish() {
    const camera = this.view.camera;
    camera.facing = this.facing;
    camera.place();
    this.active = false;
    this.overlay.root.remove();
    this.overlay = null;
    this.seconds = (performance.now() - this.started) / 1000;
    this.resolve();
  }

  show(left) {
    const within = this.peak > 0 ? 1 - left / this.peak : 1;
    const later = (1 - FIRST_STEP_SHARE) / (TURN_STEPS - 1);
    const done = this.step === 0 ? FIRST_STEP_SHARE * within
      : FIRST_STEP_SHARE + later * (this.step - 1 + within);
    this.overlay.bar.style.width = `${Math.round(done * 100)}%`;
    this.overlay.text.textContent = `Loading the area around the camera… ${Math.round(done * 100)} %`
      + (left > 0 ? ` (${left} left)` : '');
  }

  // Work not done yet: fetches queued or running, models and buildings being built, textures waiting for the GPU,
  // objects waiting for their first draw.
  outstanding() {
    const v = this.view;
    const t = v.streamer.stats();
    const sum = (s) => s.queued + s.active + s.building;
    return t.fineQueued + t.fineActive + t.farQueued + t.farActive + t.texturesQueued + t.texturesActive
      + t.attachWaiting + sum(v.wmos.stats()) + sum(v.doodads.stats()) + sum(v.spawns.stats())
      + v.modelTextures.queue.queued + v.modelTextures.queue.active + v.pool.queuedUploads
      + v.placements.queue.queued + v.placements.queue.active + v.spawnStore.queue.queued + v.spawnStore.queue.active
      + v.firstDraws.waiting;
  }
}

function overlay() {
  const root = document.createElement('div');
  root.className = 'preload';
  root.setAttribute('role', 'progressbar');
  const text = document.createElement('p');
  const track = document.createElement('div');
  track.className = 'preload-track';
  const bar = document.createElement('div');
  bar.className = 'preload-bar';
  track.append(bar);
  root.append(text, track);
  document.body.append(root);
  return { root, text, bar };
}
