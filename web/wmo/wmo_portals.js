// What the 0.5.3 client lets the camera see of the outside while it is inside a
// building (WorldClient/WorldScene.cpp: Render, LocateViewer3; Map.cpp:
// LocateViewerMapObjs; MapObjRender.cpp: IntRender, RRenderThruPortals,
// RTransformPortal; WorldScene.cpp: ClipPortal). Owned by PortalView, asked
// once per frame:
//
//   const rects = portalView.update(camera, instances, terrain)      terrain: the TerrainStreamer
//     null      the camera is outside: everything is drawn as usual
//     [rects]   the camera is inside an interior WMO group: the terrain (fine, WDL and
//               terrain liquid) is drawn only inside these screen rectangles, the portals
//               into outdoor groups seen through the building's portals; none: no terrain
//
// The client's rules:
//   viewer   a ray from the camera 1 760 yards straight down. If it meets a WMO group
//            before the terrain, and that group is interior (flags without 0x08), the camera
//            is inside it; an outdoor group (0x08) or the terrain first: outside.
//            Added here for the flying camera: with the terrain first, the camera is still inside
//            when it is within the box of the interior group whose floor is below it, and either an
//            interior roof of the same building is right above it or the floor lies at most 6 yards
//            under the terrain (Orgrimmar's Cleft of Shadow: the terrain runs 1-4 yards above its
//            floor, under its roof and where it is open to the canyon; in the game a player there is
//            always below it).
//   walk     from the camera's group through its portal references, at most 10 deep, never
//            straight back: a portal counts when the camera is on its side of the plane
//            ((normal . camera + d) x side >= 0, not checked when the portal reaches behind
//            the near plane), when its screen rectangle (clipped to the view) overlaps the
//            rectangle it was reached through, and the overlap is not empty. The overlap is
//            where the next group is seen; a portal into an outdoor group adds it to the
//            outside's rectangles (each portal once).
// Outdoor groups: the client's viewer rule tests 0x08 alone, but 0.5.3 marks most outdoor parts of its
// cities with 0x40 only (Stormwind: 4 groups with 0x08, 93 with 0x40; Orgrimmar's canyon). The client's
// camera never leaves the ground, so there that only limits what is seen from the streets; this view's
// camera flies, and over Stormwind the whole of Elwynn vanished. Here a group is outdoor with 0x08 or
// 0x40, the test the client uses for lighting (flags & 0x48), for the viewer and for the portals' far side.
// Not done (the client does them): the outside's WMOs, doodads and spawns are not limited to
// the rectangles (they are depth-tested against the building, which hides them where the
// terrain needed hiding), the ray through portal polygons (VectorIntersectPortals), and groups
// of the building itself are still drawn by distance and frustum rather than by the walk.

import { Matrix4, Raycaster, Vector3, Vector4 } from 'three';

export const TERRAIN_LAYER = 1;
export const SKY_LAYER = 2;
const DOWN_YARDS = 1760;
const MAX_LEVEL = 10;
const OUTDOOR = 0x48;   // 0x08 or 0x40: see 'Outdoor groups' above
const ALWAYS_DRAWN = 0x10000;
const MAX_RECTS = 4;   // more are drawn as their union (each one is a pass over the terrain)
const EDGE = 0.019444443;   // the client's ClipPortal tolerance
const DOWN = new Vector3(0, -1, 0);
const UP = new Vector3(0, 1, 0);
const SUNKEN_FLOOR = 6;   // yards; see locate()

export class PortalView {
  constructor() {
    this.raycaster = new Raycaster();
    this.raycaster.layers.enableAll();
    this.viewer = null;   // {instance, group} or null
    this.toClip = new Matrix4();
    this.localCamera = new Vector3();
    this.inverse = new Matrix4();
    this.point = new Vector4();
  }

  // camera: the three.js camera (world matrices current); instances: placed WMOs ({group, placement, record});
  // terrain: the TerrainStreamer, for the ground under the camera (groundBelow).
  update(camera, instances, terrain) {
    this.viewer = this.locate(camera, instances, terrain);
    if (this.viewer === null) return null;
    return this.walk(camera, this.viewer);
  }

  // --- The camera's group (LocateViewer3) ------------------------------------------------

  locate(camera, instances, terrain) {
    const origin = camera.position;
    this.raycaster.set(origin, DOWN);
    this.raycaster.far = DOWN_YARDS;
    const ground = terrain.groundBelow(this.raycaster);
    const groundDistance = ground === undefined ? DOWN_YARDS : ground.distance;
    const candidates = this.candidates(origin, instances);
    // The nearest interior floor below, wherever the ground is (the outdoor groups are only tested up to it:
    // most of a city is outdoor groups, and only an interior group can put the camera inside).
    const floor = this.nearestHit(candidates, false, DOWN_YARDS);
    if (floor === null) return null;
    if (floor.distance < groundDistance) {
      const outdoor = this.nearestHit(candidates, true, floor.distance);
      return outdoor === null ? floor.at : null;
    }
    // The ground comes first. The client's camera never gets there (a player inside walks on the
    // building's floor, below such ground); this view's camera does. It is inside too when it is within
    // the floor's group box and either that building's interior roof is right above it (a hall or cave the
    // terrain cuts through) or the floor lies at most SUNKEN_FLOOR yards under the ground (terrain skimming
    // over a sunken floor open to the sky, as in parts of the Cleft). A cellar's box ends at the ground,
    // below a camera standing over it, so cellars do not count.
    if (!floor.inBox) return null;
    if (floor.distance - groundDistance <= SUNKEN_FLOOR) return floor.at;
    this.raycaster.set(origin, UP);
    const roof = this.nearestHit(candidates.filter((candidate) => candidate.instance === floor.at.instance), false,
      DOWN_YARDS);
    this.raycaster.set(origin, DOWN);
    return roof === null ? null : floor.at;
  }

  // The nearest hit of the raycaster in the interior (outdoor false) or outdoor groups, closer than `within`.
  nearestHit(candidates, outdoor, within) {
    let nearest = null;
    let distance = within;
    for (const { instance, node, index, inBox } of candidates) {
      const info = instance.record.model.portalGroups[index];
      if (info === undefined || Boolean(info.flags & OUTDOOR) !== outdoor) continue;
      for (const mesh of node.children) {
        if (!mesh.isMesh) continue;   // liquids are child groups, left out as in the client
        const hit = this.raycaster.intersectObject(mesh, false)[0];
        if (hit !== undefined && hit.distance < distance) {
          distance = hit.distance;
          nearest = { distance, at: { instance, group: index }, inBox };
        }
      }
    }
    return nearest;
  }

  // The WMO group nodes whose box holds the camera's ground position and reaches below it.
  candidates(origin, instances) {
    const found = [];
    const world = { x: -origin.z, y: -origin.x, z: origin.y };   // three.js -> game axes
    for (const instance of instances) {
      if (instance.group === null || instance.parts === null) continue;
      const [low, high] = instance.placement.bounds;
      if (world.x < low[0] || world.x > high[0] || world.y < low[1] || world.y > high[1] || world.z < low[2]) continue;
      this.inverse.copy(instance.group.matrixWorld).invert();
      const c = this.localCamera.copy(origin).applyMatrix4(this.inverse);
      for (const { object: node } of instance.parts) {   // the WMO's group nodes (wmo/wmo_model.js)
        const index = node.userData.wmoGroup;
        const bounds = node.userData.bounds;
        if (index === undefined || bounds === undefined) continue;
        if (c.x < bounds.min[0] || c.x > bounds.max[0] || c.z < bounds.min[2] || c.z > bounds.max[2]) continue;
        if (c.y < bounds.min[1] - 1) continue;
        found.push({ instance, node, index, inBox: c.y <= bounds.max[1] });
      }
    }
    return found;
  }

  // --- The walk through the portals (IntRender, RRenderThruPortals) ------------------------

  walk(camera, { instance, group }) {
    const model = instance.record.model;
    const portals = model.meta.portals;
    if (!portals) return [];
    this.toClip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(instance.group.matrixWorld);
    this.localCamera.copy(camera.position).applyMatrix4(this.inverse.copy(instance.group.matrixWorld).invert());
    const state = { model, portals, near: camera.near, screen: new Map(), visited: new Set(), rects: [] };
    this.through(state, group, -1, { l: -1, r: 1, t: -1, b: 1 }, 0);
    return state.rects.length <= MAX_RECTS ? state.rects : [union(state.rects)];
  }

  through(state, groupIndex, parentIndex, viewRect, level) {
    if (level > MAX_LEVEL) return;
    const info = state.model.portalGroups[groupIndex];
    if (info === undefined || info.flags & ALWAYS_DRAWN) return;
    for (let k = 0; k < info.portalCount; k += 1) {
      const reference = state.portals.references[info.portalStart + k];
      if (reference === undefined) continue;
      const [portalIndex, toIndex, side] = reference;
      if (toIndex === 0xffff || toIndex === parentIndex) continue;
      const screen = this.screenRect(state, portalIndex);
      if (screen.empty) continue;
      if (!screen.behind) {
        const [, , nx, ny, nz, d] = state.portals.portals[portalIndex];
        let distance = nx * this.localCamera.x + ny * this.localCamera.y + nz * this.localCamera.z + d;
        if (side < 0) distance = -distance;
        if (distance < 0) continue;
      }
      const rect = screen.rect;
      if (rect.l > viewRect.r || rect.r < viewRect.l || rect.t > viewRect.b || rect.b < viewRect.t) continue;
      const overlap = { l: Math.max(rect.l, viewRect.l), r: Math.min(rect.r, viewRect.r),
        t: Math.max(rect.t, viewRect.t), b: Math.min(rect.b, viewRect.b) };
      if (Math.abs(overlap.r - overlap.l) < 0.001 || Math.abs(overlap.b - overlap.t) < 0.001) continue;
      const to = state.model.portalGroups[toIndex];
      if (to !== undefined && to.flags & OUTDOOR && !state.visited.has(portalIndex)) {
        state.rects.push(overlap);
        state.visited.add(portalIndex);
      }
      this.through(state, toIndex, groupIndex, overlap, level + 1);
    }
  }

  // RTransformPortal: the portal's rectangle on screen (normalised device coordinates), once per walk.
  screenRect(state, portalIndex) {
    const cached = state.screen.get(portalIndex);
    if (cached !== undefined) return cached;
    const [start, count] = state.portals.portals[portalIndex];
    const vertices = state.portals.vertices;
    const polygon = [];
    let behind = false;
    for (let i = 0; i < count; i += 1) {
      const v = (start + i) * 3;
      this.point.set(vertices[v], vertices[v + 1], vertices[v + 2], 1).applyMatrix4(this.toClip);
      if (this.point.w < state.near) behind = true;
      polygon.push([this.point.x, this.point.y, this.point.w]);
    }
    const clipped = clipToView(polygon);
    let result;
    if (clipped.length === 0) {
      result = { empty: true };
    } else if (behind) {
      result = { empty: false, behind, rect: { l: -1, r: 1, t: -1, b: 1 } };
    } else {
      const rect = { l: Infinity, r: -Infinity, t: Infinity, b: -Infinity };
      for (const [x, y, w0] of clipped) {
        const w = Math.abs(w0) < 0.001 ? 0.00001 : w0;
        rect.l = Math.min(rect.l, x / w); rect.r = Math.max(rect.r, x / w);
        rect.t = Math.min(rect.t, y / w); rect.b = Math.max(rect.b, y / w);
      }
      result = { empty: false, behind, rect };
    }
    state.screen.set(portalIndex, result);
    return result;
  }
}

// ClipPortal: the polygon (clip-space x, y, w) clipped to the four sides of the view (x <= w, -x <= w,
// y <= w, -y <= w), with the client's tolerance.
function clipToView(polygon) {
  const planes = [[-1, 0], [1, 0], [0, -1], [0, 1]];   // n . (x, y) + w >= 0 is inside
  let current = polygon;
  for (const [nx, ny] of planes) {
    if (current.length === 0) return [];
    const distances = current.map(([x, y, w]) => nx * x + ny * y + w);
    const sides = distances.map((d) => (d > EDGE ? 1 : d < -EDGE ? 2 : 0));
    const next = [];
    for (let i = 0; i < current.length; i += 1) {
      const j = (i + 1) % current.length;
      if (sides[i] !== 2) next.push(current[i]);
      if (sides[i] !== 0 && sides[j] !== 0 && sides[i] !== sides[j]) {
        const t = distances[i] / (distances[i] - distances[j]);
        next.push(current[i].map((value, axis) => (current[j][axis] - value) * t + value));
      }
    }
    current = next;
  }
  return current;
}

function union(rects) {
  return rects.reduce((all, rect) => ({ l: Math.min(all.l, rect.l), r: Math.max(all.r, rect.r),
    t: Math.min(all.t, rect.t), b: Math.max(all.b, rect.b) }));
}

// Per group index of a WMO: {flags, portalStart, portalCount}, from its GLB's group nodes.
export function portalGroupsOf(meta) {
  const groups = [];
  for (const node of meta.nodes) {
    const extras = node.extras || {};
    if (extras.group === undefined) continue;
    groups[extras.group] = { flags: extras.flags || 0, portalStart: extras.portal_start || 0,
      portalCount: extras.portal_count || 0 };
  }
  return groups;
}
