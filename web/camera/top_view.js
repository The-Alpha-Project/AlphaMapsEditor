// T = top view (step 4, UI part 3): the 3D view straight down, orthographic, north up, centred on the selection
// (camera/camera_focus.js selection) or on the camera; T again goes back where the camera was. P stays play.
//
//   new TopView({ view, settings, focus, report })
//
// The height cut: the top view's camera stands at the cut and draws only what lies below it (camera/fly_camera.js
// top), so roofs, upper floors and tree crowns above it are not drawn and one can work inside buildings and under
// trees. It starts CUT_ABOVE yards above the floor under the selection or the camera (renderer/floor_near.js
// floorBelow); Shift+wheel moves it (CUT_STEP a notch), the up and down keys too, R puts it back. A small line at
// the bottom says the cut's height and how far it is above that floor.
// Zoom: the wheel (the keymap's camera.zoom, shared with the 3D view: camera/camera_zoom.js), camera.zoom_per_notch a
// notch, towards the point under the pointer, as in 3D; after F (centred on the selection) about the centre, so the
// selection stays there until the view is panned. The movement keys pan, and view.top_pan (MiddleDrag) drags the
// ground along. view.top_rotate_left / _right (Shift+Q, Shift+E) turn the view about its centre,
// camera.top_rotate_step_deg a press (key repeat turns on while held); T again ends it, the next opens north up.
// Everything that works in 3D works in the top view, through the same camera (camera.camera is the orthographic
// one): placing, dragging, Ctrl+clicks and the carried stack, path nodes and N (each casts its ray from the view).
// While it is on: streaming covers the visible area (the radii, page-only overrides of their settings, at least
// the view's half-diagonal, within CAPS), fog is off, and portal culling is off (every group of every building is
// drawn, the terrain whole: wmo/wmo_portals.js everything). Keys and wheel through the keymap (input/keymap.js):
// view.top (T), camera.zoom (Wheel), view.top_cut (Shift+Wheel), view.top_cut_reset (Home), view.top_pan,
// view.top_rotate_left, view.top_rotate_right.

import { info } from '../commands/commands.js';
import { keymap } from '../input/keymap.js';
import { floorBelow } from '../renderer/floor_near.js';

const CUT_ABOVE = 3;          // yards above the floor the cut starts (above an NPC's head, under most ceilings)
const CUT_STEP = 0.5;         // yards a wheel notch moves the cut
const START_HALF = 25;        // yards from the centre to the top edge when the top view opens
const MARGIN = 20;            // yards beyond the view's half-diagonal streamed
// radius settings overridden while the top view is on, each at least the view's reach and at most its cap
const CAPS = {
  'lod.model_render_radius': 700, 'lod.model_preload_radius': 800, 'lod.marker_radius': 1500,
  'lod.doodad_render_radius': 700, 'lod.doodad_preload_radius': 800, 'lod.wmo_render_radius': 2500,
  'lod.wmo_preload_radius': 2600, 'lod.wmo_unload_radius': 3000, 'streaming.preload_radius': 3000,
  'render.paths_radius': 1500,
};

export class TopView {
  constructor({ view, settings, focus, report = () => {} }) {
    Object.assign(this, { view, settings, focus, report });
    this.floor = null;
    this.indicator = document.createElement('p');
    this.indicator.className = 'top-indicator';
    this.indicator.hidden = true;
    document.body.append(this.indicator);
    keymap.on('view.top', () => { this.report(this.toggle()); return true; });
    keymap.on('view.top_cut_reset', () => {
      if (!this.on) return false;
      this.resetCut();
      return true;
    });
    const turn = (sign) => () => {
      if (!this.on) return false;
      this.view.camera.turnTop((sign * Number(this.settings.value('camera.top_rotate_step_deg') ?? 15) * Math.PI) / 180);
      return true;
    };
    keymap.on('view.top_rotate_left', turn(1));
    keymap.on('view.top_rotate_right', turn(-1));
    view.canvas.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    const tick = () => { this.tick(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  get on() {
    return this.view.camera.top !== null;
  }

  toggle() {
    const camera = this.view.camera;
    if (this.on) {
      camera.exitTop();
      this.overrides(null);
      this.view.portalView.everything = false;
      this.indicator.hidden = true;
      return [info('Top view off: back where the camera was.')];
    }
    const target = this.focus.selection();
    const x = target === null ? camera.world.x : target.centre.x;
    const y = target === null ? camera.world.y : target.centre.y;
    // the floor under the selection (its feet: a little under its centre) or under the camera's eye
    const height = target === null ? camera.world.z : target.centre.z;
    this.floor = floorBelow(this.view, x, y, height);
    camera.enterTop({ x, y, cut: this.floor + CUT_ABOVE, half: START_HALF });
    this.view.portalView.everything = true;
    return [info(`Top view${target === null ? '' : ` on ${target.label}`}: wheel zooms, ${keymap.binding('view.top_pan')} `
      + `pans, ${keymap.binding('view.top_rotate_left')} and ${keymap.binding('view.top_rotate_right')} turn it, Shift+wheel `
      + `moves the height cut (${keymap.binding('view.top_cut_reset')} resets it), ${keymap.binding('view.top')} goes back.`)];
  }

  resetCut() {
    const top = this.view.camera.top;
    this.floor = floorBelow(this.view, top.x, top.y, top.cut);
    top.cut = this.floor + CUT_ABOVE;
    this.view.camera.place();
  }

  onWheel(event) {
    if (!this.on) return;
    const notches = Math.sign(event.deltaY) * Math.max(1, Math.round(Math.abs(event.deltaY) / 100));
    if (keymap.mouse('view.top_cut', event, 'wheel')) {
      event.preventDefault();
      this.view.camera.top.cut -= notches * CUT_STEP;   // the wheel away from you raises it
      this.view.camera.place();
    } else if (keymap.mouse('camera.zoom', event, 'wheel')) {
      event.preventDefault();
      // centred on the selection (T on one, or F): about the centre, so it stays there; else towards the pointer
      const rect = this.view.canvas.getBoundingClientRect();
      const anchored = this.view.camera.top.anchored;
      const ndcX = anchored ? 0 : ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = anchored ? 0 : -((event.clientY - rect.top) / rect.height) * 2 + 1;
      this.view.camera.zoomTop(ndcX, ndcY, Number(this.settings.value('camera.zoom_per_notch') ?? 1.15) ** notches);
    }
  }

  // Each frame while on: the streaming radii for the visible area, fog off, the indicator.
  tick() {
    if (!this.on) return;
    const top = this.view.camera.top;
    this.view.portalView.everything = true;   // also after a map switch made the portal view again
    const reach = top.half * Math.hypot(1, this.view.camera.aspect) + MARGIN;
    this.overrides(reach);
    const above = this.floor === null ? null : top.cut - this.floor;
    this.indicator.textContent = `Top view · cut at ${top.cut.toFixed(1)}`
      + `${above === null ? '' : ` (${above >= 0 ? '+' : ''}${above.toFixed(1)} over the floor)`}`
      + ` · ${(top.half * 2).toFixed(0)} yd across`
      + `${top.angle === 0 ? '' : ` · turned ${Math.round((top.angle * 180) / Math.PI)}°`} · Shift+wheel: cut · ${keymap.binding('view.top_cut_reset')}: reset`
      + ` · ${keymap.binding('view.top')}: back`;
    this.indicator.hidden = false;
  }

  overrides(reach) {
    for (const [key, cap] of Object.entries(CAPS)) {
      if (reach === null) this.settings.override(key, null);
      else this.settings.override(key, Math.max(Number(this.settings.stored(key)) || 0, Math.min(reach, cap)));
    }
    this.settings.override('render.fog_enabled', reach === null ? null : false);
  }
}
