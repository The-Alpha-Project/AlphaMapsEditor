// The 3D view's mouse for editing (step 4, edit UI step 1): the same gestures for NPCs, game objects and path nodes,
// in the 3D view and the top view (the full-screen map has the same through minimap/map_editing.js). Every gesture
// is a keymap binding (input/keymap.js):
//   select (LeftClick)            what is under the pointer becomes the selection (edits/selection.js): a spawn's
//                                 panel opens or gets focus, a node is ringed; a click on nothing clears it
//   drag.move (LeftDrag)          only the selected spawn or node, and only once the pointer has moved more than
//                                 edit.drag_threshold_px from the press: it follows the surface under the pointer
//                                 (edits/placement.js) and is put down at the release, one undo step; Esc puts it back.
//                                 A press on anything else is a click, never a move.
//   context.menu (RightClick)     the menu of what is under the pointer (edits/context_actions.js); a spawn or node
//                                 is selected too. A right drag stays the camera's look (camera/fly_camera.js).
//   stack.pickup, stack.place (Ctrl+LeftClick, Ctrl+RightClick)   the carried stack (edits/carry.js), as before
//   the wander handle             a drag on the selected wandering NPC's handle sets its radius (paths/wander_handle.js)
// A click is a press let go within inspector.click_tolerance_px. While placing, drawing path nodes or turning (R)
// those modes take the left button (edits/placement.js, paths/path_editor.js, edits/turning.js).
//
//   new Gestures({ view, settings, selection, placement, editor, carry, turning, menu, actions, changes, panels,
//     report })

import { keymap } from '../input/keymap.js';

const DRAG_PX = 6;   // edit.drag_threshold_px when the settings database does not have it yet (a pending migration)

export class Gestures {
  constructor({ view, settings, selection, placement, editor, carry, turning, menu, actions, changes, panels, report }) {
    Object.assign(this, { view, settings, selection, placement, editor, carry, turning, menu, actions, changes, report });
    this.wander = null;   // the wander radius handle (paths/wander_handle.js), set by main.js
    this.press = null;   // {x, y, button, busy, drag: target | null, dragging, pointerId}
    const canvas = view.canvas;
    canvas.addEventListener('pointerdown', (event) => this.down(event));
    canvas.addEventListener('pointermove', (event) => this.move(event));
    canvas.addEventListener('pointerup', (event) => this.up(event));
    canvas.addEventListener('pointercancel', () => this.cancelDrag());
    panels.onEscape(() => {
      if (this.press === null || !this.press.dragging) return false;
      this.cancelDrag();
      return true;
    });
  }

  busy() {
    return this.placement.active || this.editor.drawing !== null || this.turning.active !== null;
  }

  down(event) {
    const busy = this.busy();
    let drag = null;
    if (!busy && keymap.mouse('drag.move', event, 'drag') && this.changes.locked === null) {
      if (this.wander !== null && this.wander.handleAt(event.clientX, event.clientY)) drag = { kind: 'w' };
      else {
        const target = this.selection.pick(event.clientX, event.clientY);
        if (target !== null && this.selection.isSelected(target)) drag = target;
      }
    }
    this.press = { x: event.clientX, y: event.clientY, button: event.button, busy, drag, dragging: false,
      pointerId: event.pointerId, point: null };
  }

  move(event) {
    const press = this.press;
    if (press === null || press.drag === null) return;
    if (!press.dragging) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= (this.settings.value('edit.drag_threshold_px') ?? DRAG_PX)) return;
      press.dragging = true;
      this.view.canvas.setPointerCapture(press.pointerId);
      if (press.drag.kind === 'w') {
        if (!this.wander.startDrag()) { press.drag = null; return; }
      } else if (press.drag.kind !== 'n') {
        const { kind, id } = press.drag;
        this.placement.startMove({ kind, id, name: this.selection.label(press.drag), drag: true });
        if (!this.placement.active) { press.drag = null; return; }   // playing meanwhile, or not loaded
      }
    }
    if (press.drag.kind === 'w') {
      this.wander.dragTo(event.clientX, event.clientY);
    } else if (press.drag.kind === 'n') {
      const point = this.placement.pointUnder(event.clientX, event.clientY);
      if (point === null) return;
      press.point = point;
      const node = press.drag.node;
      this.changes.preview(() => this.editor.moveNode(node, point));
    } else {
      this.placement.dragTo(event.clientX, event.clientY);
    }
  }

  up(event) {
    const press = this.press;
    this.press = null;
    if (press === null || press.button !== event.button) return;
    if (press.dragging) {
      if (this.view.canvas.hasPointerCapture(press.pointerId)) this.view.canvas.releasePointerCapture(press.pointerId);
      if (press.drag === null) return;
      if (press.drag.kind === 'w') {
        this.report(this.wander.endDrag());
      } else if (press.drag.kind === 'n') {
        this.changes.endPreview();
        if (press.point !== null) this.report(this.editor.moveNode(press.drag.node, press.point));
      } else {
        this.placement.endDrag();
      }
      return;
    }
    if (press.busy) return;   // placing, drawing or turning took the click
    if (press.drag !== null && press.drag.kind === 'w') return;   // a press on the wander handle that did not drag
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > this.settings.value('inspector.click_tolerance_px')) {
      return;   // a drag (the right button: the camera's look)
    }
    this.click(event);
  }

  click(event) {
    const { clientX: x, clientY: y } = event;
    if (keymap.mouse('stack.pickup', event, 'click')) {
      this.report(this.carry.pickUpAt(x, y));
    } else if (keymap.mouse('stack.place', event, 'click')) {
      this.report(this.carry.placeAt(x, y));
    } else if (keymap.mouse('select', event, 'click')) {
      this.selection.selectAt(x, y);
    } else if (keymap.mouse('context.menu', event, 'click')) {
      const target = this.selection.pick(x, y);
      if (target !== null) this.selection.select(target);
      const point = this.placement.pointUnder(x, y);
      this.menu.show(x, y, this.actions.menuFor(target, point));
    }
  }

  cancelDrag() {
    const press = this.press;
    this.press = null;
    if (press === null || !press.dragging || press.drag === null) return;
    if (press.drag.kind === 'w') this.wander.cancel();
    else if (press.drag.kind === 'n') this.changes.endPreview();
    else this.placement.stop();
  }
}
