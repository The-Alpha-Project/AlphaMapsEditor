// Owner of the start-up preload (step 3.6, item 3): when the page opens, the area around the camera is loaded,
// built and drawn once behind a progress bar, so the first frames the user sees do not stream. While it runs
// the frame's streaming budget is streaming.preload_budget_ms (streaming/streaming_budget.js) and the
// first-draw budget streaming.preload_first_draw_mb (renderer/first_draw_budget.js), since the frame rate
// behind the bar does not matter, and the camera turns round in TURN_STEPS steps (each once nothing has been
// outstanding for SETTLE_MS), so the buildings, doodads and NPCs on every side are uploaded too; then it faces where it started.
// Settings: streaming.startup_preload (off by default: the view opens at once and streams as usual),
// streaming.preload_max_seconds (the bar goes whatever is left then), streaming.preload_radius (while it runs every
// streaming radius is at most this, through cappedSettings; 0: the normal radii). The bar's Skip button, or Esc,
// ends it at once; normal streaming goes on from there. Keys and the mouse do not move the camera meanwhile.
//
//   const preload = new StartPreload({ view, settings })
//   preload.update()     once per frame, first: -> true while it runs (the camera is its)
//   preload.skip()       end it now
//   preload.active, preload.seconds, preload.skipped,
//   preload.finished     a promise (window.alphaMapsView.preload.finished for scripts)
//   cappedSettings(settings, () => preload) -> the settings as the streamers see them: the radii in CAPPED at most
//                        streaming.preload_radius while the preload runs

import { keymap } from '../input/keymap.js';

const TURN_STEPS = 8;
const SETTLE_MS = 300;        // nothing outstanding this long (and SETTLE_FRAMES frames) before the next step:
                              // a fetch that is slow to start (a cold disk) leaves short gaps with nothing in flight
const SETTLE_FRAMES = 5;
const FIRST_STEP_SHARE = 0.5; // of the bar: the first view loads most
const CAPPED = new Set(['render.view_distance', 'lod.wmo_preload_radius', 'lod.wmo_render_radius',
  'lod.doodad_preload_radius', 'lod.doodad_render_radius', 'lod.model_preload_radius', 'lod.model_render_radius',
  'lod.marker_radius']);

export function cappedSettings(settings, preloadOf) {
  const capped = Object.create(settings);
  capped.value = (key) => {
    const value = settings.value(key);
    const preload = preloadOf();
    if (!CAPPED.has(key) || preload === undefined || !preload.active) return value;
    const radius = settings.value('streaming.preload_radius');
    return radius > 0 ? Math.min(value, radius) : value;
  };
  return capped;
}

export class StartPreload {
  constructor({ view, settings }) {
    Object.assign(this, { view, settings });
    this.active = false;
    this.step = 0;
    this.quiet = 0;
    this.peak = 0;
    this.finished = new Promise((resolve) => { this.resolve = resolve; });
    this.overlay = null;
    this.skipped = false;
    this.seconds = 0;
  }

  start() {
    if (!this.settings.value('streaming.startup_preload')) {
      this.resolve();
      return;
    }
    const camera = this.view.camera;
    this.facing = camera.facing;
    this.started = performance.now();
    this.active = true;
    this.overlay = overlay(() => this.skip());
    this.onKey = (event) => {
      if (!keymap.matches('escape', event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();   // not the minimap's or a panel's Esc as well
      this.skip();
    };
    window.addEventListener('keydown', this.onKey, { capture: true });
  }

  skip() {
    if (!this.active) return;
    this.skipped = true;
    this.finish();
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
    window.removeEventListener('keydown', this.onKey, { capture: true });
    this.seconds = (performance.now() - this.started) / 1000;
    this.view.applySettings();   // the normal radii again: the streamers plan anew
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

function overlay(skip) {
  const root = document.createElement('div');
  root.className = 'preload';
  root.setAttribute('role', 'progressbar');
  const text = document.createElement('p');
  const track = document.createElement('div');
  track.className = 'preload-track';
  const bar = document.createElement('div');
  bar.className = 'preload-bar';
  track.append(bar);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'preload-skip';
  button.textContent = 'Skip';
  button.title = 'Stop preloading and stream as usual (Esc)';
  button.addEventListener('click', skip);
  root.append(text, track, button);
  document.body.append(root);
  return { root, text, bar };
}
