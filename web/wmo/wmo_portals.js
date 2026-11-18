// What the 0.5.3 client draws of buildings through their portals (WorldClient/WorldScene.cpp:
// Render, LocateViewer3, CullMapObjDefGroup; Map.cpp: LocateViewerMapObjs; MapObjRender.cpp:
// IntRender, ExtRender, RRenderThruPortals, RTransformPortal; WorldScene.cpp: ClipPortal).
// Owned by PortalView, asked once per frame before the streamers:
//
//   const rects = portalView.update(camera, instances, terrain)      terrain: the TerrainStreamer
//     null      the camera is outside: the terrain is drawn as usual
//     [rects]   the camera is inside an interior WMO group: the terrain (fine, WDL and
//               terrain liquid) is drawn only inside these screen rectangles, the portals
//               into outdoor groups seen through the building's portals; none: no terrain
//   portalView.groupShown(uniqueId, group)     whether a WMO group is reached this frame
//   portalView.doodadShown(cull, position, radius)   whether a doodad of the groups in cull is seen
//   portalView.locateAt(position, instances, terrain)  -> {wmo, groups: [group], probe} or null: the interior WMO
//                                                         group a unit stands in (its floor straight below
//                                                         before the terrain), for culling units like doodads;
//                                                         probe: {lightmap, u, v} under it, or null (its light,
//                                                         lights/entity_light.js)
//   portalView.floorAt(position, instances, terrain, reach)  -> the floor height under a walking unit (a WMO
//                                                         floor or the terrain, the higher), or null
//
// What each building shows (its reached groups, each with the screen rectangles it is seen through):
//   outside   (ExtRender) every outdoor group in the view frustum, seen whole, and from each the
//             walk through its portals into the interior groups behind them
//   inside    (IntRender) the camera's building: the walk from the camera's group (seen whole); then,
//             through every outdoor portal's rectangle, its outdoor groups and the walk from them;
//             every other building only through those rectangles (none: not at all)
//   Editor rule: a doodad also counts as part of every group whose box holds its position (some are listed
//   in MODR under a room they do not hang in: the Goldshire inn's chandeliers belong to the upstairs hall
//   but hang over the ground floor, where the walk from below never reaches the hall).
//   groups with flag 0x10000 are always drawn. A group not reached is not drawn, and neither is a
//   doodad (whose groups are its MODR references) unless one of its groups is reached and its
//   bounding sphere overlaps a rectangle of that group (CullDoodads with the portal's frustum).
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
//            The ray also meets the portals: one crossed before the floor puts the camera in that
//            portal's two groups (VectorIntersectPortals), and the walk starts from both.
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
// Units and the terrain's own doodads are linked to the interior group they stand in (locateAt) and culled
// like WMO doodads; outside buildings they are not limited to the outdoor portals' rectangles yet (the
// client does that too while the camera is inside).

import { Frustum, Matrix4, Raycaster, Vector3, Vector4 } from 'three';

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
const LINK_HEIGHT = 1.5;   // yards above a unit where its linking ray starts (CMap::LinkEntity)
const NEAR_FLOOR = 1.5;   // yards from a walker's route height within which a WMO floor beats higher terrain
const MAX_STEPS = 20000;   // portal steps per building and frame, against runaway walks in dense cities
const FULL = Object.freeze({ l: -1, r: 1, t: -1, b: 1 });

export class PortalView {
  constructor() {
    this.raycaster = new Raycaster();
    this.raycaster.layers.enableAll();
    this.viewer = null;   // {instance, group} or null
    this.toClip = new Matrix4();
    this.localCamera = new Vector3();
    this.inverse = new Matrix4();
    this.point = new Vector4();
    this.viewProjection = new Matrix4();
    this.frustum = new Frustum();
    this.reach = new Map();   // WMO unique id -> Map(group index -> [rects])
    this.near = 0.1;
  }

  // camera: the three.js camera (world matrices current); instances: placed WMOs ({group, parts, placement,
  // record}); terrain: the TerrainStreamer, for the ground under the camera (groundBelow).
  update(camera, instances, terrain) {
    if (this.everything) {   // the top view (camera/top_view.js): every group of every building, the terrain whole
      this.viewer = null;
      this.reach = new Map();
      return null;
    }
    const placed = [...instances].filter((instance) => instance.group !== null && instance.parts !== null);
    this.viewer = this.locate(camera, placed, terrain);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    this.near = camera.near;
    this.reach = new Map();
    const shown = placed.filter((instance) => instance.group.visible);
    const states = new Map();
    const stateOf = (instance) => {
      if (!states.has(instance)) states.set(instance, this.state(camera, instance));
      return states.get(instance);
    };
    if (this.viewer === null) {
      for (const instance of shown) this.extRender(stateOf(instance), FULL);
      return null;
    }
    const own = stateOf(this.viewer.instance);
    own.collect = true;
    for (const group of this.viewer.groups || [this.viewer.group]) {   // IntRender: every group of the camera
      mark(own, group, FULL);
      this.through(own, group, -1, FULL, 0);
    }
    own.collect = false;
    const rects = own.rects.length <= MAX_RECTS ? own.rects : [union(own.rects)];
    for (const rect of rects) {
      for (const instance of shown) this.extRender(stateOf(instance), rect);
    }
    if (!this.reach.has(own.id)) this.reach.set(own.id, own.groups);
    // Seen from inside, a building no outdoor portal shows is not drawn at all.
    for (const instance of shown) {
      if (instance.record.model.meta.portals && !this.reach.has(instance.placement.unique_id)) {
        this.reach.set(instance.placement.unique_id, new Map());
      }
    }
    return rects;
  }

  // The group a unit at position (three.js world) stands in: the nearest WMO floor within LINK_HEIGHT above and
  // anywhere below it, before the terrain.
  locateAt(position, instances, terrain) {
    const origin = this.point3 || (this.point3 = new Vector3());
    origin.set(position.x, position.y + LINK_HEIGHT, position.z);   // CMap::LinkEntity: 1.5 yards above
    this.raycaster.set(origin, DOWN);
    this.raycaster.far = DOWN_YARDS;
    const ground = terrain.groundBelow(this.raycaster);
    const within = ground === undefined ? DOWN_YARDS : ground.distance + 0.01;
    const candidates = this.candidates(origin, instances);
    // Only an interior floor matters (outdoor groups are reached whenever they are in view); an outdoor floor
    // above it puts the unit outside.
    const floor = this.nearestHit(candidates, false, within);
    if (floor === null || this.nearestHit(candidates, true, floor.distance) !== null) return null;
    // The floor's light map and coordinates under the unit (lights/entity_light.js), when the floor has one.
    const { object, uv1 } = floor.hit;
    const probe = object.userData.lightmap === undefined || uv1 === undefined ? null
      : { lightmap: object.userData.lightmap, u: uv1.x, v: uv1.y };
    return { wmo: floor.at.instance.placement.unique_id, groups: [floor.at.group], probe };
  }

  // The floor under a walking unit (movement/npc_walkers.js), looked for from LINK_HEIGHT above `position` (three.js
  // world; the route's own height) down to `reach` yards below it, so walkers below the terrain (Undercity) or
  // under a bridge never see the surface above them. A WMO group's floor (indoor or outdoor: streets, bridges,
  // buildings; the higher of them) takes precedence over the terrain when it is higher, or within NEAR_FLOOR
  // yards of the route's height: in the Cleft of Shadow the terrain runs 1-4 yards above the floor, and a
  // walker there stays on the floor; a cellar further below a walker on the terrain does not pull it down.
  // -> the floor's height (three.js y), or null.
  floorAt(position, instances, terrain, reach) {
    const origin = this.point3 || (this.point3 = new Vector3());
    origin.set(position.x, position.y + LINK_HEIGHT, position.z);
    this.raycaster.set(origin, DOWN);
    const far = reach + LINK_HEIGHT;
    this.raycaster.far = far;
    const ground = terrain.groundBelow(this.raycaster);
    const candidates = this.candidates(origin, instances);
    let wmo = null;
    for (const outdoor of [false, true]) {
      const hit = this.nearestHit(candidates, outdoor, wmo === null ? far : wmo.distance);
      if (hit !== null) wmo = hit;
    }
    this.raycaster.far = DOWN_YARDS;
    const groundY = ground === undefined ? null : origin.y - ground.distance;
    const wmoY = wmo === null ? null : origin.y - wmo.distance;
    if (wmoY !== null && (groundY === null || wmoY >= groundY || Math.abs(wmoY - position.y) <= NEAR_FLOOR)) {
      return wmoY;
    }
    return groundY;
  }

  groupShown(uniqueId, group) {
    const groups = this.reach.get(uniqueId);
    return groups === undefined || groups.has(group);
  }

  // cull: {wmo, groups} (streaming/model_streamer.js); position: three.js world; radius: yards.
  doodadShown(cull, position, radius) {
    const groups = this.reach.get(cull.wmo);
    if (groups === undefined) return true;
    let screen = null;
    for (const group of cull.groups) {
      const rects = groups.get(group);
      if (rects === undefined) continue;
      if (screen === null) screen = this.sphereOnScreen(position, radius);
      if (screen === true) return true;
      for (const rect of rects) {
        if (screen.l <= rect.r && screen.r >= rect.l && screen.t <= rect.b && screen.b >= rect.t) return true;
      }
    }
    return false;
  }

  // The sphere's rectangle on screen (normalised device coordinates), or true when it reaches the camera.
  sphereOnScreen(position, radius) {
    const p = this.point.set(position.x, position.y, position.z, 1).applyMatrix4(this.viewProjection);
    if (p.w - radius <= this.near) return true;
    const e = this.viewProjection.elements;
    const rx = (radius * Math.hypot(e[0], e[4], e[8])) / (p.w - radius);
    const ry = (radius * Math.hypot(e[1], e[5], e[9])) / (p.w - radius);
    const x = p.x / p.w;
    const y = p.y / p.w;
    return { l: x - rx, r: x + rx, t: y - ry, b: y + ry };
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
    let floor = this.nearestHit(candidates, false, DOWN_YARDS);
    // VectorIntersectPortals: a portal the ray crosses before the floor puts the camera in the portal's
    // groups (a stairwell, a balcony over a hall).
    const portal = this.nearestPortal(candidates, origin, floor === null ? groundDistance : floor.distance);
    if (portal !== null) {
      if (portal.outdoor) return null;
      floor = { distance: portal.distance, at: portal.at, inBox: true };
    }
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

  // The nearest portal polygon the downward ray crosses within `within` yards, with the client's choice of its
  // two groups (the first is where the camera is): {distance, at: {instance, group, groups}, outdoor} or null.
  nearestPortal(candidates, origin, within) {
    let nearest = null;
    const seen = new Set();
    for (const { instance, index } of candidates) {
      const model = instance.record.model;
      const portals = model.meta.portals;
      const info = model.portalGroups[index];
      if (!portals || info === undefined) continue;
      if (!seen.has(instance)) {
        seen.add(instance);
        this.inverse.copy(instance.group.matrixWorld).invert();
        this.localOrigin = (this.localOrigin || new Vector3()).copy(origin).applyMatrix4(this.inverse);
        this.localDown = (this.localDown || new Vector3()).copy(DOWN).transformDirection(this.inverse);
        this.localScale = new Vector3().setFromMatrixScale(instance.group.matrixWorld).x;
      }
      for (let k = 0; k < info.portalCount; k += 1) {
        const reference = portals.references[info.portalStart + k];
        if (reference === undefined) continue;
        const [portalIndex, toIndex, side] = reference;
        const [start, count, nx, ny, nz, d] = portals.portals[portalIndex];
        const o = this.localOrigin;
        const v = this.localDown;
        const facing = nx * v.x + ny * v.y + nz * v.z;
        if (Math.abs(facing) < 1e-6) continue;
        const startDistance = nx * o.x + ny * o.y + nz * o.z + d;
        const t = -startDistance / facing;
        const distance = t * this.localScale;
        if (t < 0 || distance > (nearest === null ? within : nearest.distance)) continue;
        const point = [o.x + v.x * t, o.y + v.y * t, o.z + v.z * t];
        if (!insidePolygon(point, portals.vertices, start, count, [nx, ny, nz])) continue;
        let first = index;
        let second = toIndex;
        if ((startDistance >= 0) === (side <= 0)) { first = toIndex; second = index; }
        const groups = [first, second].filter((group) => group !== 0xffff && model.portalGroups[group] !== undefined
          && !(model.portalGroups[group].flags & OUTDOOR));
        const firstInfo = model.portalGroups[first];
        nearest = { distance, outdoor: firstInfo === undefined || Boolean(firstInfo.flags & OUTDOOR),
          at: { instance, group: first, groups } };
      }
    }
    return nearest;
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
          nearest = { distance, at: { instance, group: index }, inBox, hit };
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

  // --- The walk through the portals (IntRender, ExtRender, RRenderThruPortals) --------------

  state(camera, instance) {
    const model = instance.record.model;
    const toClip = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(instance.group.matrixWorld);
    const localCamera = camera.position.clone().applyMatrix4(new Matrix4().copy(instance.group.matrixWorld).invert());
    const id = instance.placement.unique_id;
    return { id, instance, model, portals: model.meta.portals, toClip, localCamera, near: camera.near,
      screen: new Map(), visited: new Set(), rects: [], groups: new Map(), collect: false, steps: 0 };
  }

  // ExtRender: the building's outdoor groups in the frustum, seen through rect, and the walk from each.
  extRender(state, rect) {
    if (!state.portals) return;   // no portal data: every group is drawn as before
    this.reach.set(state.id, state.groups);
    for (const { object, sphere } of state.instance.parts) {
      const index = object.userData.wmoGroup;
      const info = state.model.portalGroups[index];
      if (info === undefined || !(info.flags & (OUTDOOR | ALWAYS_DRAWN))) continue;
      if (!this.frustum.intersectsSphere(sphere)) continue;
      mark(state, index, rect);
      if (!(info.flags & ALWAYS_DRAWN)) this.through(state, index, -1, rect, 0);
    }
  }

  through(state, groupIndex, parentIndex, viewRect, level) {
    if (level > MAX_LEVEL || state.steps > MAX_STEPS || !state.portals) return;
    const info = state.model.portalGroups[groupIndex];
    if (info === undefined || info.flags & ALWAYS_DRAWN) return;
    for (let k = 0; k < info.portalCount; k += 1) {
      state.steps += 1;
      const reference = state.portals.references[info.portalStart + k];
      if (reference === undefined) continue;
      const [portalIndex, toIndex, side] = reference;
      if (toIndex === 0xffff || toIndex === parentIndex) continue;
      const screen = this.screenRect(state, portalIndex);
      if (screen.empty) continue;
      if (!screen.behind) {
        const [, , nx, ny, nz, d] = state.portals.portals[portalIndex];
        const c = state.localCamera;
        let distance = nx * c.x + ny * c.y + nz * c.z + d;
        if (side < 0) distance = -distance;
        if (distance < 0) continue;
      }
      const rect = screen.rect;
      if (rect.l > viewRect.r || rect.r < viewRect.l || rect.t > viewRect.b || rect.b < viewRect.t) continue;
      const overlap = { l: Math.max(rect.l, viewRect.l), r: Math.min(rect.r, viewRect.r),
        t: Math.max(rect.t, viewRect.t), b: Math.min(rect.b, viewRect.b) };
      if (Math.abs(overlap.r - overlap.l) < 0.001 || Math.abs(overlap.b - overlap.t) < 0.001) continue;
      const to = state.model.portalGroups[toIndex];
      if (state.collect && to !== undefined && to.flags & OUTDOOR && !state.visited.has(portalIndex)) {
        state.rects.push(overlap);
        state.visited.add(portalIndex);
      }
      mark(state, toIndex, overlap);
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
      this.point.set(vertices[v], vertices[v + 1], vertices[v + 2], 1).applyMatrix4(state.toClip);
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

// Whether a point in a portal's plane lies inside its polygon, tested in the plane of the normal's two minor axes.
function insidePolygon(point, vertices, start, count, normal) {
  const major = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2]) ? 0
    : Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2;
  const a = major === 0 ? 1 : 0;
  const b = major === 2 ? 1 : 2;
  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const pi = (start + i) * 3;
    const pj = (start + j) * 3;
    const ai = vertices[pi + a]; const bi = vertices[pi + b];
    const aj = vertices[pj + a]; const bj = vertices[pj + b];
    if ((bi > point[b]) !== (bj > point[b]) && point[a] < ((aj - ai) * (point[b] - bi)) / (bj - bi) + ai) inside = !inside;
  }
  return inside;
}

function mark(state, group, rect) {
  const rects = state.groups.get(group);
  if (rects === undefined) state.groups.set(group, [rect]);
  else if (rects.length < 8) rects.push(rect);
  else rects[7] = union([rects[7], rect]);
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
