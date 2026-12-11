// The one selection (step 4, edit UI step 1): an NPC, a game object or a path node, the same in the 3D view, the top
// view and on the full-screen map. A spawn is selected when its panel has focus (inspector/spawn_inspector.js), a
// node when the path editor has it (paths/path_editor.js); a click on nothing clears both (the panels stay open,
// none focused). A selected node's NPC panel opens (or is focused) on its Path tab, the node set apart there
// (paths/path_tab.js); focusing another panel, or another tab of that one, ends the node's selection.
//
//   const selection = new Selection({ view, inspector, editor, panels })
//   selection.current() -> target | null     {kind: 'n', node} | {kind: 'g' | 'c', id, key}
//   selection.pick(clientX, clientY) -> target | null   what lies under a point of the 3D view: a path node first
//                                            (while the path view shows), else a spawn (inspector/go_picker.js)
//   selection.select(target | null)          a spawn's panel opens (or gets focus); a node is selected
//   selection.selectAt(clientX, clientY) -> target | null   select what is under the point, or nothing
//   selection.isSelected(target) -> boolean
//   selection.label(target) -> text          "Marshal Dughan", "point 3 of NPC 80334's path"

export class Selection {
  constructor({ view, inspector, editor, panels }) {
    Object.assign(this, { view, inspector, editor, panels });
    // another spawn's panel focused (clicked, or opened) takes the selection from a node; its own NPC's does not
    inspector.onFocused((key) => {
      const node = this.editor.selected;
      if (node !== null && key !== `c${node.spawn}`) this.editor.select(null);
    });
    inspector.onTab((key, tab) => {
      const node = this.editor.selected;
      if (node !== null && key === `c${node.spawn}` && tab !== 'path') this.editor.select(null);
    });
    // a node selected (here, by the path editor itself: one dropped, duplicated): its NPC's panel on Path
    this.shown = null;
    editor.onSelect((node) => {
      const before = this.shown;
      this.shown = node;
      if (node === null || (before !== null && before.spawn === node.spawn && before.owner === node.owner
        && before.key === node.key && before.point === node.point)) return;
      inspector.showTab(`c${node.spawn}`, 'path');
    });
  }

  current() {
    if (this.editor.selected !== null) return { kind: 'n', node: this.editor.selected };
    const spawn = this.inspector.selected;
    return spawn === null ? null : { kind: spawn.kind, id: spawn.id, key: spawn.key };
  }

  pick(clientX, clientY) {
    const paths = this.view.paths;
    if (paths !== undefined && paths.active) {
      const node = paths.nodeAt(clientX, clientY, this.view.camera.camera, this.view.canvas);
      if (node !== null) return { kind: 'n', node };
    }
    const found = this.inspector.pickAt(clientX, clientY);
    return found === null ? null : { kind: found.key[0], id: Number(found.key.slice(1)), key: found.key, box: found.box };
  }

  select(target) {
    if (target === null) {
      this.editor.select(null);
      this.panels.blur();
      return;
    }
    if (target.kind === 'n') {
      this.editor.select(target.node);
      return;
    }
    this.editor.select(null);
    this.inspector.openOrFocus(target.key, target.box ?? null);
  }

  selectAt(clientX, clientY) {
    const target = this.pick(clientX, clientY);
    this.select(target);
    return target;
  }

  isSelected(target) {
    const now = this.current();
    if (now === null || target === null) return false;
    if (target.kind === 'n') {
      return now.kind === 'n' && now.node.owner === target.node.owner && now.node.key === target.node.key
        && now.node.point === target.node.point;
    }
    return now.kind === target.kind && now.id === target.id;
  }

  label(target) {
    if (target.kind === 'n') return `point ${target.node.index + 1} of NPC ${target.node.spawn}'s path`;
    return this.inspector.nameOf(target.key);
  }
}
