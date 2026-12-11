// Which spawn (game object or NPC) lies under a point of the 3D view (the spawn inspector, step 4). Read only.
//
//   const picker = new SpawnPicker()
//   picker.pick(view, ndc) -> null | {key, id, distance, box: {matrix, min, max}}
//       view  the WorldView (its camera, spawns, buildings and line of sight); ndc: {x, y} in -1..1
//       box   the object's box to outline: min/max in its own axes, matrix to the scene (three.js axes)
//   picker.gameObjectsBlock(view, origin, direction, reach, skip) -> boolean   whether a drawn game object model
//       (not a WMO one: those are buildings, renderer/line_of_sight.js) lies on the ray within reach (three.js axes);
//       skip: a key left out (search/search_3d.js: a beam's own match)
//   picker.boxOf(view, key) -> null | box   the box of a spawn entry ('g<spawn id>', 'c<spawn id>') as shown now, without a
//                                           click (an outline found again after Go or a map switch)
//
// Pickable, as shown on the screen:
//   model     a game object or NPC drawn as its model: its parts' triangles (bind pose) under the ray, placed where
//             the NPC walks now
//   building  a game object whose display is a WMO (streaming/spawn_streamer.js addBuilding): its groups' meshes
//   marker    a game object shown as a marker (no model drawn, invisible objects while render.show_invisible_objects
//             is on, effect-only ones while render.show_effect_markers is on): the marker's diamond
// The nearest hit counts only if nothing the client would hit first lies before it: the
// terrain's surface, buildings and doodads (renderer/line_of_sight.js pickBlocked), so an object behind a wall or a
// hill is not picked through it.

import { Box3, DoubleSide, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Sphere, Vector3 } from 'three';

const MARKER_STRETCH = 1.6;   // spawns/spawn_markers.js: a 1 x 1.6 x 1 diamond at marker size 1
const BLOCK_MARGIN = 0.25;    // yards before the hit that must be clear

export class SpawnPicker {
  constructor() {
    this.raycaster = new Raycaster();
    this.probe = new Mesh(undefined, new MeshBasicMaterial({ side: DoubleSide }));
    this.sphere = new Sphere();
    this.boxes = new WeakMap();   // MdxModel -> its parts' box (glTF axes)
  }

  pick(view, ndc) {
    const camera = view.camera.camera;
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, camera);
    this.raycaster.far = Infinity;
    const spawns = view.spawns;
    const effects = view.settings.value('render.show_effect_markers') === true;
    const invisibles = view.settings.value('render.show_invisible_objects') === true;
    let best = null;
    for (const entry of spawns.entries.values()) {
      if ((entry.type !== 'gameobject' && entry.type !== 'creature') || entry.preview
        || !spawns.showsType(entry.type, entry.ignored)) continue;
      const hit = entry.building ? this.hitBuilding(view, entry)
        : entry.instance !== null && entry.instance.drawn && !entry.instance.hidden ? this.hitModel(spawns, entry)
          : this.hitMarker(spawns, entry, effects, invisibles);
      if (hit !== null && (best === null || hit.distance < best.distance)) best = { ...hit, key: entry.key };
    }
    if (best === null) return null;
    const ray = this.raycaster.ray;
    if (best.distance > BLOCK_MARGIN
      && view.lineOfSight.pickBlocked(ray.origin, ray.direction, best.distance - BLOCK_MARGIN, best.key)) return null;
    return { ...best, id: Number(best.key.slice(1)) };
  }

  gameObjectsBlock(view, origin, direction, reach, skip = null) {
    this.raycaster.set(origin, direction);
    this.raycaster.far = reach;
    const spawns = view.spawns;
    for (const entry of spawns.entries.values()) {
      if (entry.type !== 'gameobject' || entry.key === skip || entry.building || entry.preview) continue;
      if (entry.instance === null || !entry.instance.drawn || entry.instance.hidden) continue;
      const hit = this.hitModel(spawns, entry);
      if (hit !== null && hit.distance < reach) return true;
    }
    return false;
  }

  boxOf(view, key) {
    const entry = view.spawns.entries.get(key);
    if (entry === undefined) return null;
    if (entry.building) {
      const instance = view.wmos.instances.get(key);
      return instance === undefined || !instance.parts ? null : buildingBox(instance);
    }
    const instance = entry.instance;
    if (instance !== null && instance.drawn) {
      const model = view.spawns.models.modelOf(instance.variant.key);
      if (model === null) return null;
      const box = this.modelBox(model);
      return { matrix: instance.matrix.clone(), min: box.min.clone(), max: box.max.clone() };
    }
    const marker = entry.marker;
    if (marker === undefined || marker.plan !== view.spawns.markerPlan) return null;
    return markerBox(view.spawns.markerMatrix(entry, marker.size).clone());
  }

  hitModel(spawns, entry) {
    const instance = entry.instance;
    const model = spawns.models.modelOf(instance.variant.key);
    if (model === null) return null;
    // The sphere around the parts' box (model.radius is 1 for a model whose GLB names none, such as a portcullis
    // 8.7 yards tall).
    const box = this.modelBox(model);
    box.getBoundingSphere(this.sphere).applyMatrix4(instance.matrix);
    if (!this.raycaster.ray.intersectsSphere(this.sphere)) return null;
    this.probe.matrixWorld.copy(instance.matrix);
    let distance = Infinity;
    for (const part of model.parts) {
      if (part.geometry.getAttribute('position') === undefined || part.geometry.index === null) continue;
      this.probe.geometry = part.geometry;
      const hits = this.raycaster.intersectObject(this.probe, false);
      if (hits.length > 0) distance = Math.min(distance, hits[0].distance);
    }
    if (distance === Infinity) return null;
    return { distance, box: { matrix: instance.matrix.clone(), min: box.min.clone(), max: box.max.clone() } };
  }

  modelBox(model) {
    let box = this.boxes.get(model);
    if (box === undefined) {
      box = new Box3();
      for (const part of model.parts) {
        if (part.geometry.getAttribute('position') === undefined || part.geometry.index === null) continue;
        if (part.geometry.boundingBox === null) part.geometry.computeBoundingBox();
        box.union(part.geometry.boundingBox);
      }
      this.boxes.set(model, box);
    }
    return box;
  }

  hitBuilding(view, entry) {
    const instance = view.wmos.instances.get(entry.key);
    if (instance === undefined || instance.group === null || !instance.group.visible || !instance.parts) return null;
    const ray = this.raycaster.ray;
    let distance = Infinity;
    for (const part of instance.parts) {
      if (!ray.intersectsSphere(part.sphere)) continue;
      for (const mesh of part.object.children) {
        if (!mesh.isMesh || mesh.userData.liquidKind !== undefined) continue;
        const hits = this.raycaster.intersectObject(mesh, false);
        if (hits.length > 0) distance = Math.min(distance, hits[0].distance);
      }
    }
    if (distance === Infinity) return null;
    return { distance, box: buildingBox(instance) };
  }

  // The marker as planned this frame (spawn_streamer.js planMarkers): only a marker on the screen is picked.
  hitMarker(spawns, entry, effects, invisibles) {
    const marker = entry.marker;
    if (marker === undefined || marker.plan !== spawns.markerPlan) return null;
    if ((entry.effect && !effects) || (entry.invisible && !invisibles)) return null;
    const matrix = spawns.markerMatrix(entry, marker.size).clone();
    const centre = new Vector3().setFromMatrixPosition(matrix);
    this.sphere.set(centre, (marker.size * MARKER_STRETCH) / 2);
    const point = this.raycaster.ray.intersectSphere(this.sphere, new Vector3());
    if (point === null) return null;
    return { distance: point.distanceTo(this.raycaster.ray.origin), box: markerBox(matrix) };
  }
}

// A placed WMO's groups' boxes, in the scene's axes.
function buildingBox(instance) {
  const box = new Box3();
  for (const part of instance.parts) {
    const bounds = part.object.userData.bounds;
    if (bounds === undefined) continue;
    box.union(new Box3(new Vector3().fromArray(bounds.min), new Vector3().fromArray(bounds.max))
      .applyMatrix4(part.object.matrixWorld));
  }
  return { matrix: new Matrix4(), min: box.min, max: box.max };
}

function markerBox(matrix) {
  const half = new Vector3(0.5, MARKER_STRETCH / 2, 0.5);
  return { matrix, min: half.clone().negate(), max: half };
}
