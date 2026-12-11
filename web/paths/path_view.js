// NPC movement shown in the world (step 3.8a), toggled with render.paths_key (O), off when the page opens.
// The data comes from the MovementStore (movement/movement_store.js), asked for while the view is on.
//
//   const paths = new PathView({ scene, settings, store, spawns, terrain, pathsOf, version })
//       pathsOf(document) -> the document's paths as the draft has them (paths/path_draft.js); version() grows
//       whenever they change: everything is built again then
//   paths.update(eye)      once per frame, after the spawns are culled
//   paths.nodeAt(clientX, clientY, camera, canvas) -> node | null   the shown path node nearest the pointer within
//                          NODE_PICK_PX: {spawn, owner, key, point, index, world [x, y, z], path} (owner null: a
//                          special path, read only)
//   paths.setSelected(node | null)    a ring on the selected node (paths/path_editor.js)
//   paths.setGhost(segments | null)   thin lines [[from, to], ...] in world axes: a node being drawn
//   paths.dispose()
//
// What is drawn, for the NPCs whose spawn point or any path node lies within render.paths_radius of the camera (a
// long route that passes near is shown, wherever its NPC stands; the movement tiles are fetched PATH_REACH beyond
// the radius, as a path is listed in its spawn's tile):
//   waypoint paths   a line through the points in their order, closed when the NPC walks it round and round
//                    (movement type 2), a dot per point, the point's number (and its wait, "4 · 30s") within
//                    render.paths_label_radius; a dashed line from the spawn to the point it starts at (the
//                    nearest, as alpha-core starts); one colour per NPC; points on the same spot share a label
//   script paths     a spawn's own path when the spawn does not walk by itself (only server scripts walk it):
//                    the same, open and dimmed; hidden with render.paths_show_script off
//   wanderers        a circle of the wander radius on the ground around the spawn
//   formations       a thin line from each member to its leader
// An NPC's drawing follows its creature: hidden while portal culling hides the creature, hidden with the
// creature when it is ignored and spawns.show_ignored is off. Lines are merged per tile (four draw calls a
// tile), rebuilt only when the shown NPCs change; labels are sprites, only near the camera.

import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, Group, LineBasicMaterial, LineDashedMaterial, LineSegments,
  Points, PointsMaterial, Raycaster, Sprite, SpriteMaterial, Vector3,
} from 'three';
import { worldToThree } from '../renderer/coordinates.js';
import { keymap } from '../input/keymap.js';

const NODE_PICK_PX = 9;         // how near the pointer a node must be to be picked
const PATH_REACH = 1100;        // yards beyond render.paths_radius whose movement tiles are fetched (about two tiles)

const LIFT = 0.15;              // yards above the points and the ground, against z-fighting
const CIRCLE_SEGMENTS = 48;
const REBUILD_MS = 200;         // how often the shown NPCs are checked
const DIM_OPACITY = 0.35;
const LABEL_HEIGHT = 0.032;     // sprite height as a share of the view (size does not shrink with distance)
const GOLDEN = 0.6180339887;

export class PathView {
  constructor({ scene, settings, store, spawns, terrain, pathsOf = (document) => document.paths, version = () => 0,
    flyCamera = null, scriptLabel = () => null }) {
    Object.assign(this, { scene, settings, store, spawns, terrain, pathsOf, version, flyCamera, scriptLabel });
    this.only = null;   // an NPC whose path shows with the view off: the one being edited (setOnly)
    this.labelScale = 1;
    this.builtVersion = version();
    this.selected = null;
    this.marker = null;
    this.ghost = null;
    this.tiles = new Map();   // tile key -> {npcs, object, signature}, built from the store's documents
    this.group = new Group();
    this.group.name = 'npc paths';
    this.group.visible = false;
    this.scene.add(this.group);
    this.shown = false;
    this.lastCheck = 0;
    this.labels = new Map();        // label key -> Sprite
    this.textures = new Map();      // label text -> {texture, aspect}
    this.raycaster = new Raycaster();
    this.raycaster.ray.direction.set(0, -1, 0);
    this.materials = {
      line: new LineBasicMaterial({ vertexColors: true }),
      dim: new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: DIM_OPACITY, depthWrite: false }),
      link: new LineDashedMaterial({ vertexColors: true, dashSize: 0.6, gapSize: 0.4 }),
      formation: new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }),
      points: new PointsMaterial({ vertexColors: true, size: 7, sizeAttenuation: false }),
      dimPoints: new PointsMaterial({ vertexColors: true, size: 5, sizeAttenuation: false, transparent: true,
        opacity: DIM_OPACITY, depthWrite: false }),
      selected: new PointsMaterial({ color: 0xffffff, size: 13, sizeAttenuation: false, transparent: true,
        opacity: 0.9, depthTest: false, depthWrite: false }),
      ghost: new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false,
        depthWrite: false }),
    };
    // render.paths_key, through the keymap (input/keymap.js); taken away again in dispose()
    this.offKey = keymap.on('view.paths', () => {
      this.shown = !this.shown;
      this.group.visible = this.active;
      this.lastCheck = 0;
      return true;
    });
  }

  // The NPC being edited (its panel focused, or a point of its path selected): its path shows even with the view
  // off (O), alone; null: none.
  setOnly(spawnId) {
    if (this.only === spawnId) return;
    this.only = spawnId;
    this.group.visible = this.shown || spawnId !== null;
    this.lastCheck = 0;
  }

  get active() {
    return this.shown || this.only !== null;
  }

  update(eye) {
    if (!this.active) return;
    if (this.version() !== this.builtVersion) this.forget();
    const radius = this.settings.value('render.paths_radius');
    this.store.request(eye, radius + PATH_REACH);
    for (const [key, stored] of this.store.tiles) {
      if (stored.state === 'loaded' && !this.tiles.has(key)) this.add(key, stored.document);
    }
    const now = performance.now();
    if (now - this.lastCheck < REBUILD_MS) return;
    this.lastCheck = now;
    const labelRadius = this.settings.value('render.paths_label_radius');
    const wantedLabels = new Set();
    for (const tile of this.tiles.values()) {
      const shown = tile.npcs.filter((npc) => (this.shown || npc.id === this.only) && this.npcShown(npc, eye, radius));
      const script = this.settings.value('render.paths_show_script') !== false;
      const signature = `${script}|${shown.map((npc) => npc.id).join(',')}`;
      if (signature !== tile.signature) {
        tile.signature = signature;
        this.rebuild(tile, shown);
      }
      tile.shown = shown;
      for (const npc of shown) {
        for (const label of npc.labels) {
          label.hidden = label.dim && !script;
          if (label.hidden) continue;
          if (Math.hypot(label.world[0] - eye.x, label.world[1] - eye.y, label.world[2] - eye.z) <= labelRadius) {
            wantedLabels.add(label.key);
            this.showLabel(label);
          }
        }
      }
    }
    for (const [key, sprite] of this.labels) sprite.visible = wantedLabels.has(key);
    this.scaleLabels();
  }

  // The labels' size on screen kept in the top view: there a fixed-size sprite is measured in yards (an orthographic
  // camera), so it is scaled by the perspective's cot(fov / 2) x the view's half-height.
  scaleLabels() {
    const fly = this.flyCamera;
    const scale = fly !== null && fly.top !== null ? fly.perspective.projectionMatrix.elements[5] * fly.top.half : 1;
    if (Math.abs(scale - this.labelScale) < 1e-6) return;
    this.labelScale = scale;
    for (const sprite of this.labels.values()) this.sizeLabel(sprite);
  }

  sizeLabel(sprite) {
    sprite.scale.set(LABEL_HEIGHT * sprite.userData.aspect * this.labelScale, LABEL_HEIGHT * this.labelScale, 1);
    sprite.updateMatrix();
    sprite.updateMatrixWorld();
  }

  // Everything built goes (the draft changed): built again from the documents on this frame.
  forget() {
    this.builtVersion = this.version();
    for (const tile of this.tiles.values()) {
      if (tile.object === null) continue;
      this.group.remove(tile.object);
      tile.object.traverse((object) => { if (object.geometry) object.geometry.dispose(); });
    }
    this.tiles.clear();
    for (const sprite of this.labels.values()) {
      this.group.remove(sprite);
      sprite.material.dispose();
    }
    this.labels.clear();
    this.lastCheck = 0;
  }

  nodeAt(clientX, clientY, camera, canvas) {
    if (!this.active) return null;
    const rect = canvas.getBoundingClientRect();
    const v = new Vector3();
    let best = null;
    for (const tile of this.tiles.values()) {
      for (const npc of tile.shown || []) {
        for (const node of npc.nodes) {
          v.copy(node.three).project(camera);
          if (v.z > 1 || v.z < -1) continue;   // behind the camera or beyond the far plane
          const sx = rect.left + ((v.x + 1) / 2) * rect.width;
          const sy = rect.top + ((1 - v.y) / 2) * rect.height;
          const d = Math.hypot(sx - clientX, sy - clientY);
          if (d <= NODE_PICK_PX && (best === null || d < best.d)) best = { d, node };
        }
      }
    }
    return best === null ? null : best.node;
  }

  setSelected(node) {
    this.selected = node;
    if (this.marker !== null) {
      this.group.remove(this.marker);
      this.marker.geometry.dispose();
      this.marker = null;
    }
    if (node === null) return;
    const geometry = new BufferGeometry();
    const p = toThree(node.world, LIFT);
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([p.x, p.y, p.z]), 3));
    this.marker = new Points(geometry, this.materials.selected);
    this.marker.frustumCulled = false;
    this.marker.renderOrder = 9995;
    this.group.add(this.marker);
  }

  setGhost(segments) {
    if (this.ghost !== null) {
      this.scene.remove(this.ghost);
      this.ghost.geometry.dispose();
      this.ghost = null;
    }
    if (segments === null || segments.length === 0) return;
    const list = segments.flatMap(([a, b]) => [toThree(a, LIFT), toThree(b, LIFT)]);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(list.flatMap((p) => [p.x, p.y, p.z])), 3));
    this.ghost = new LineSegments(geometry, this.materials.ghost);
    this.ghost.frustumCulled = false;
    this.ghost.renderOrder = 9994;
    this.ghost.matrixAutoUpdate = false;
    this.ghost.updateMatrixWorld(true);
    this.scene.add(this.ghost);   // shown while drawing, with the path view on or off
  }

  // One entry per NPC with something to draw, in three.js axes.
  add(key, document) {
    const npcs = new Map();
    const npcOf = (id, position, ignored) => {
      if (!npcs.has(id)) {
        npcs.set(id, { id, position: toThree(position), world: position, ignored, color: colorOf(id), lines: [],
          dimLines: [], links: [], formation: [], points: [], dimPoints: [], labels: [], circle: null, nodes: [] });
      }
      return npcs.get(id);
    };
    for (const path of this.pathsOf(document)) {
      const npc = npcOf(path.spawn, path.position, path.ignored);
      addPath(npc, path, this.scriptLabel);
    }
    for (const wanderer of document.wanderers) {
      npcOf(wanderer.spawn, wanderer.position, wanderer.ignored).circle = { radius: wanderer.radius, heights: null };
    }
    for (const link of document.formations) {
      const npc = npcOf(link.member, link.member_position, false);
      npc.formation.push(toThree(link.member_position, 1), toThree(link.leader_position, 1));
    }
    this.tiles.set(key, { npcs: [...npcs.values()], object: null, signature: null });
  }

  npcShown(npc, eye, radius) {
    const [x, y, z] = npc.world;
    const near = ([px, py, pz]) => Math.hypot(px - eye.x, py - eye.y, pz - eye.z) <= radius;
    if (!near([x, y, z]) && !npc.nodes.some((node) => near(node.world))) return false;
    if (npc.ignored && this.settings.value('spawns.show_ignored') !== true) return false;
    const instance = this.spawns.models.instances.get(`c${npc.id}`);
    return !(instance !== undefined && instance.drawn && instance.hidden);   // portal culling hides the creature
  }

  // The tile's merged lines and points for the NPCs shown now.
  rebuild(tile, shown) {
    if (tile.object !== null) {
      this.group.remove(tile.object);
      tile.object.traverse((object) => { if (object.geometry) object.geometry.dispose(); });
    }
    const script = this.settings.value('render.paths_show_script') !== false;
    const parts = { line: [], dim: [], link: [], formation: [], points: [], dimPoints: [] };
    for (const npc of shown) {
      parts.line.push(...npc.lines.map((p) => [p, npc.color]));
      if (script) parts.dim.push(...npc.dimLines.map((p) => [p, npc.color]));
      parts.link.push(...npc.links.map((p) => [p, npc.color]));
      parts.formation.push(...npc.formation.map((p) => [p, npc.color]));
      parts.points.push(...npc.points.map((p) => [p, npc.color]));
      if (script) parts.dimPoints.push(...npc.dimPoints.map((p) => [p, npc.color]));
      if (npc.circle !== null) parts.line.push(...this.circle(npc).map((p) => [p, npc.color]));
    }
    const object = new Group();
    const add = (Kind, list, material) => {
      if (list.length === 0) return;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(list.flatMap(([p]) => [p.x, p.y, p.z])), 3));
      geometry.setAttribute('color', new BufferAttribute(new Float32Array(list.flatMap(([, c]) => [c.r, c.g, c.b])), 3));
      const mesh = new Kind(geometry, material);
      if (material === this.materials.link) mesh.computeLineDistances();
      mesh.frustumCulled = false;
      object.add(mesh);
    };
    add(LineSegments, parts.line, this.materials.line);
    add(LineSegments, parts.dim, this.materials.dim);
    add(LineSegments, parts.link, this.materials.link);
    add(LineSegments, parts.formation, this.materials.formation);
    add(Points, parts.points, this.materials.points);
    add(Points, parts.dimPoints, this.materials.dimPoints);
    tile.object = object;
    this.group.add(object);
  }

  // The wander circle as segment pairs, on the ground where the terrain is near the spawn's height (else at
  // the spawn's height: inside a building or over a missing tile). Kept once every sample found the ground.
  circle(npc) {
    const { radius } = npc.circle;
    if (npc.circle.heights === null || !npc.circle.complete) {
      const heights = [];
      let complete = true;
      const [x, y, z] = npc.world;
      for (let i = 0; i < CIRCLE_SEGMENTS; i += 1) {
        const angle = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
        const px = x + Math.cos(angle) * radius;
        const py = y + Math.sin(angle) * radius;
        this.raycaster.ray.origin.copy(worldToThree(px, py, z + 4, new Vector3()));
        const hit = this.terrain.groundBelow(this.raycaster);
        if (hit === undefined) complete = false;
        heights.push(hit !== undefined && Math.abs(hit.point.y - z) < 6 ? hit.point.y : z);
      }
      npc.circle.heights = heights;
      npc.circle.complete = complete;
    }
    const [x, y] = npc.world;
    const at = (i) => {
      const angle = ((i % CIRCLE_SEGMENTS) / CIRCLE_SEGMENTS) * Math.PI * 2;
      const v = worldToThree(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, 0, new Vector3());
      v.y = npc.circle.heights[i % CIRCLE_SEGMENTS] + LIFT;
      return v;
    };
    const out = [];
    for (let i = 0; i < CIRCLE_SEGMENTS; i += 1) out.push(at(i), at(i + 1));
    return out;
  }

  showLabel(label) {
    let sprite = this.labels.get(label.key);
    if (sprite === undefined) {
      const { texture, aspect } = this.labelTexture(label.text);
      sprite = new Sprite(new SpriteMaterial({ map: texture, sizeAttenuation: false, depthWrite: false,
        transparent: true, opacity: label.dim ? 0.6 : 1 }));
      sprite.userData.aspect = aspect;
      sprite.scale.set(LABEL_HEIGHT * aspect * this.labelScale, LABEL_HEIGHT * this.labelScale, 1);
      sprite.center.set(0.5, -0.4);   // above the point
      sprite.position.copy(label.position);
      sprite.matrixAutoUpdate = false;   // the scene never updates world matrices (renderer/world_view.js)
      sprite.updateMatrix();
      sprite.updateMatrixWorld();
      this.labels.set(label.key, sprite);
      this.group.add(sprite);
    }
  }

  labelTexture(text) {
    let entry = this.textures.get(text);
    if (entry !== undefined) return entry;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = 'bold 30px sans-serif';
    const width = Math.ceil(context.measureText(text).width) + 16;
    canvas.width = width;
    canvas.height = 42;
    context.font = 'bold 30px sans-serif';
    context.textBaseline = 'middle';
    context.lineWidth = 6;
    context.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    context.strokeText(text, 8, 22);
    context.fillStyle = '#ffffff';
    context.fillText(text, 8, 22);
    entry = { texture: new CanvasTexture(canvas), aspect: width / 42 };
    this.textures.set(text, entry);
    return entry;
  }

  dispose() {
    this.offKey();
    this.scene.remove(this.group);
    this.group.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.isSprite) object.material.dispose();
    });
    for (const { texture } of this.textures.values()) texture.dispose();
    for (const material of Object.values(this.materials)) material.dispose();
  }
}

// A path's segments, points, labels and the dashed link from the spawn to the point it starts at.
function addPath(npc, path, scriptLabel) {
  const dim = path.script_only;
  const points = path.points.map(([, x, y, z]) => toThree([x, y, z], LIFT));
  path.points.forEach(([point, x, y, z], index) => npc.nodes.push({ spawn: path.spawn, owner: path.owner ?? null,
    key: path.key ?? null, point, index, world: [x, y, z], three: points[index], path }));
  const lines = dim ? npc.dimLines : npc.lines;
  for (let i = 0; i + 1 < points.length; i += 1) lines.push(points[i], points[i + 1]);
  if (!dim && points.length > 2) lines.push(points[points.length - 1], points[0]);   // round and round
  (dim ? npc.dimPoints : npc.points).push(...points);
  // One label per spot: a path that goes out and back passes its points twice ("5 / 15").
  const spots = new Map();
  path.points.forEach(([, x, y, z, , wait, , script], index) => {
    const number = index + 1;   // its place in the order (a node added on the page has no stored number yet)
    const spot = `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(z * 2)}`;
    if (!spots.has(spot)) spots.set(spot, { parts: [], position: points[index], world: [x, y, z], first: number });
    const does = script ? scriptLabel(script) : null;
    spots.get(spot).parts.push([number, wait > 0 ? `stop ${formatWait(wait)}` : null, does].filter(Boolean).join(' · '));
  });
  for (const { parts, position, world, first } of spots.values()) {
    npc.labels.push({ key: `${npc.id}|${dim ? 's' : 'w'}|${first}`, text: parts.join(' / '), position, world, dim,
      hidden: false });
  }
  if (!dim && points.length > 0) {
    let nearest = 0;
    path.points.forEach(([, x, y, z], index) => {
      const [bx, by, bz] = path.points[nearest].slice(1, 4);
      const [sx, sy, sz] = path.position;
      if (Math.hypot(x - sx, y - sy, z - sz) < Math.hypot(bx - sx, by - sy, bz - sz)) nearest = index;
    });
    npc.links.push(toThree(path.position, LIFT), points[nearest]);
  }
}

function formatWait(ms) {
  const seconds = ms / 1000;
  return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} min` : `${Math.round(seconds * 10) / 10} s`;
}

function toThree([x, y, z], lift = 0) {
  return worldToThree(x, y, z + lift, new Vector3());
}

// A stable colour per NPC: hues spread by the golden ratio over the spawn ids.
function colorOf(id) {
  return new Color().setHSL((id * GOLDEN) % 1, 0.8, 0.58);
}
