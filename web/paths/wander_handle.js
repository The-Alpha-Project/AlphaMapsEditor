// The wander radius handle (path tools, 2026-12-11): the selected NPC, when it wanders (movement type 1), shows its
// wander circle as the draft has it, with a handle on its east side; dragging the handle (the drag gesture,
// edits/gestures.js) sets wander_distance to the distance from the spawn point to the pointer's place on the
// ground, live while dragging (the change set's preview), one undo step at the release; Esc puts it back.
//
//   const wander = new WanderHandle({ view, changes, inspector, placement })
//   wander.handleAt(clientX, clientY) -> true when the pointer is on the handle
//   wander.startDrag(), wander.dragTo(clientX, clientY), wander.endDrag() -> lines, wander.cancel()
//   wander.current -> {spawn, centre: [x, y, z], radius} | null   what is drawn

import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineLoop, Points, PointsMaterial, Vector3 } from 'three';
import { info } from '../commands/commands.js';
import { worldToThree } from '../renderer/coordinates.js';
import { floorNear } from '../renderer/floor_near.js';

const WANDER = 1;
const SEGMENTS = 48;
const HANDLE_PX = 12;      // pixels around the handle that take the press
const MIN_RADIUS = 0.5;
const MAX_RADIUS = 100;
const LIFT = 0.25;
const COLOR = 0xffd34d;

export class WanderHandle {
  constructor({ view, changes, inspector, placement }) {
    Object.assign(this, { view, changes, inspector, placement });
    this.current = null;
    this.drawn = '';
    this.dragging = null;   // {spawn, from}
    this.objects = null;
    this.materials = {
      circle: new LineBasicMaterial({ color: COLOR, transparent: true, opacity: 0.9, depthTest: false }),
      handle: new PointsMaterial({ color: COLOR, size: 14, sizeAttenuation: false, depthTest: false }),
    };
    const tick = () => { this.update(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  // The selected NPC's circle as the draft has it (none while playing, or when it does not wander).
  target() {
    const focused = this.inspector.selected;
    if (focused === null || focused.kind !== 'c' || this.changes.locked !== null) return null;
    const stored = this.view.spawnStore.creatures.get(focused.id);
    if (stored === undefined) return null;
    const value = (field, base) => {
      const found = this.changes.valueOf('creature', focused.id, field);
      return found === undefined ? base : found.value;
    };
    if (value('movement_type', stored.movement_type) !== WANDER) return null;
    const shown = this.view.spawns.creatureDraft(focused.id, stored) || stored;
    return { spawn: focused.id, centre: [...shown.position], radius: Number(value('wander_distance', stored.wander_distance ?? 0)) };
  }

  update() {
    const target = this.target();
    this.current = target;
    const signature = target === null ? '' : `${target.spawn}|${target.centre.join(',')}|${target.radius}|${this.dragging !== null}`;
    if (signature === this.drawn) return;
    this.drawn = signature;
    this.clear();
    if (target === null) return;
    const [x, y, z] = target.centre;
    const radius = Math.max(target.radius, 0.01);
    // on the floors near the spawn's height; while dragging at its height (cheap), on the floors at the release
    const heightAt = (px, py) => (this.dragging !== null ? z : floorNear(this.view, px, py, z));
    const ring = [];
    for (let i = 0; i < SEGMENTS; i += 1) {
      const angle = (i / SEGMENTS) * Math.PI * 2;
      const px = x + Math.cos(angle) * radius;
      const py = y + Math.sin(angle) * radius;
      ring.push(worldToThree(px, py, heightAt(px, py) + LIFT, new Vector3()));
    }
    const handle = this.handleWorld(target);
    const make = (Kind, list, material) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(list.flatMap((p) => [p.x, p.y, p.z])), 3));
      const object = new Kind(geometry, material);
      object.frustumCulled = false;
      object.renderOrder = 9997;
      return object;
    };
    this.objects = [make(LineLoop, ring, this.materials.circle),
      make(Points, [worldToThree(handle[0], handle[1], handle[2] + LIFT, new Vector3())], this.materials.handle)];
    this.view.scene.add(...this.objects);
  }

  clear() {
    if (this.objects === null) return;
    this.view.scene.remove(...this.objects);
    for (const object of this.objects) object.geometry.dispose();
    this.objects = null;
  }

  // The handle on the circle's east side (world +x).
  handleWorld(target) {
    const [x, y, z] = target.centre;
    return [x + target.radius, y, this.dragging !== null ? z : floorNear(this.view, x + target.radius, y, z)];
  }

  handleAt(clientX, clientY) {
    const target = this.current;
    if (target === null) return false;
    const [hx, hy, hz] = this.handleWorld(target);
    const camera = this.view.camera.camera;
    camera.updateMatrixWorld();
    const p = worldToThree(hx, hy, hz + LIFT, new Vector3()).project(camera);
    if (p.z > 1 || p.z < -1) return false;
    const rect = this.view.canvas.getBoundingClientRect();
    const sx = rect.left + ((p.x + 1) / 2) * rect.width;
    const sy = rect.top + ((1 - p.y) / 2) * rect.height;
    return Math.hypot(sx - clientX, sy - clientY) <= HANDLE_PX;
  }

  startDrag() {
    const target = this.current;
    if (target === null) return false;
    this.dragging = { spawn: target.spawn, from: target.radius, to: target.radius, centre: target.centre };
    return true;
  }

  dragTo(clientX, clientY) {
    const drag = this.dragging;
    if (drag === null) return;
    const point = this.placement.pointUnder(clientX, clientY);
    if (point === null) return;
    const radius = Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, Math.hypot(point[0] - drag.centre[0], point[1] - drag.centre[1])));
    drag.to = Math.round(radius * 10) / 10;
    this.changes.preview(() => this.changes.edit([{ owner: 'creature', key: drag.spawn, field: 'wander_distance',
      from: drag.from, to: drag.to }], 'wander radius'));
  }

  endDrag() {
    const drag = this.dragging;
    this.dragging = null;
    if (drag === null) return [];
    this.changes.endPreview();
    if (drag.to === drag.from) return [];
    this.changes.edit([{ owner: 'creature', key: drag.spawn, field: 'wander_distance', from: drag.from, to: drag.to }],
      `wander radius of NPC ${drag.spawn}`);
    return [info(`Wanders within ${drag.to} yd of its spawn point - Ctrl+Z undoes.`)];
  }

  cancel() {
    if (this.dragging === null) return;
    this.dragging = null;
    this.changes.endPreview();
  }
}
