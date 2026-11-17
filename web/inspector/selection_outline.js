// The outline of the selected object (the GO inspector, step 4): the edges of its box in
// inspector.highlight_color (live), clear where the object is seen and faint where something stands in front of
// it, so it reads without hiding the object. It does not move or blink (motion waits for the play key).
//
//   const outline = new SelectionOutline(scene, settings, { behind = true })
//                                      behind: false leaves out the faint part where something stands in front
//                                      (the search's outlines: nothing shows through terrain or objects)
//   outline.show({matrix, min, max})   box in the object's own axes, matrix to the scene (three.js axes)
//   outline.hide(), outline.shown
//   outline.setStrong(strong)          full strength (the focused or hovered panel's object) or dimmed (the others,
//                                      when several panels are open)
//   outline.applySettings()
//   outline.dispose()                  out of the scene for good

import { BoxGeometry, Color, EdgesGeometry, Group, LineBasicMaterial, LineSegments, Matrix4, Vector3 } from 'three';

const SEEN_OPACITY = 0.95;
const HIDDEN_OPACITY = 0.28;
const PAD = 0.04;              // of the box's size on each side, so the lines do not run inside the model's faces
const MIN_SIZE = 0.2;          // yards: a flat object still gets a box
const RENDER_ORDER = 10000;    // after the world
const DIM = 0.45;              // of the opacities, for the outlines of panels not in focus
const EDGES = new EdgesGeometry(new BoxGeometry(1, 1, 1));   // shared by every outline

export class SelectionOutline {
  constructor(scene, settings, { behind = true } = {}) {
    this.settings = settings;
    this.scene = scene;
    const edges = EDGES;
    this.seen = new LineBasicMaterial({ transparent: true, opacity: SEEN_OPACITY, depthWrite: false, fog: false });
    this.behind = new LineBasicMaterial({ transparent: true, opacity: HIDDEN_OPACITY, depthTest: false,
      depthWrite: false, fog: false });
    this.group = new Group();
    this.group.name = 'selection outline';
    this.group.matrixAutoUpdate = false;
    this.group.visible = false;
    const parts = behind ? [[this.behind, RENDER_ORDER], [this.seen, RENDER_ORDER + 1]] : [[this.seen, RENDER_ORDER + 1]];
    for (const [material, order] of parts) {
      const lines = new LineSegments(edges, material);
      lines.matrixAutoUpdate = false;
      lines.frustumCulled = false;
      lines.renderOrder = order;
      this.group.add(lines);
    }
    scene.add(this.group);
    this.applySettings();
  }

  applySettings() {
    const color = new Color(String(this.settings.value('inspector.highlight_color')));
    this.seen.color.copy(color);
    this.behind.color.copy(color);
  }

  show({ matrix, min, max }) {
    const size = new Vector3().subVectors(max, min);
    const centre = new Vector3().addVectors(min, max).multiplyScalar(0.5);
    for (const axis of ['x', 'y', 'z']) size[axis] = Math.max(size[axis] * (1 + 2 * PAD), MIN_SIZE);
    this.group.matrix.copy(matrix).multiply(new Matrix4().makeTranslation(centre).scale(size));
    this.group.visible = true;
    this.group.updateMatrixWorld(true);   // the scene does not walk its matrices (renderer/world_view.js)
  }

  hide() {
    this.group.visible = false;
  }

  get shown() {
    return this.group.visible;
  }

  setStrong(strong) {
    const scale = strong ? 1 : DIM;
    this.seen.opacity = SEEN_OPACITY * scale;
    this.behind.opacity = HIDDEN_OPACITY * scale;
  }

  dispose() {
    this.scene.remove(this.group);
    this.seen.dispose();
    this.behind.dispose();
  }
}
