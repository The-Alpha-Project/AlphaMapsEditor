// The path check (path tools, 2026-12-11): what is wrong with the path of the NPC being edited (its panel focused,
// or one of its points selected: path_view.js `only`), from what is loaded. Paths are the one part with no source in
// the client's data, and many of alpha-core's come from later versions, so the check says where a path does not
// fit this world:
//   floor   a point more than FLOOR_FAR yards above or below every floor there (the terrain and every building
//           surface straight below a high point: renderer/floor_near.js floorsAt); no floor loaded: not judged
//   water   a point deeper than WATER_DEEP yards under a liquid's surface (liquid/camera_liquid.js surfaceOver)
//   steep   a leg (to the next point, the last back to the first: alpha-core walks round) steeper than STEEP_DEGREES
//   wall    a leg whose line, RAY_LIFT yards above both points, crosses a building or goes into the terrain
//           (renderer/line_of_sight.js buildingsBlock, terrainBlocks; doodads are not walls here)
// Shown on the path (a red ring on a point, a red line on a leg, this module's own overlay), in its NPC's Path tab
// (paths/path_tab.js, the selected point) and logged as data issues (issues/data_issues.js 'path_problem', key
// 'c<spawn>|<point>|<kind>').
//
//   const checks = new PathChecks({ view, paths })     paths: paths/path_draft.js
//   checks.version                       grows whenever a result changes (the Path tab redraws on it)
//   checks.problemsAt(node) -> [{label, text, title}]   for a selected node ({spawn, index})
//   checks.of(spawnId) -> {points: Map(index -> [problem]), legs: [{from, to, kind, text}], count} | null
//   checks.run(spawnId) -> the same, checked now (tests; the tick checks the edited NPC by itself)

import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments, Points, PointsMaterial, Vector3 } from 'three';
import { dataIssues } from '../issues/data_issues.js';
import { worldToThree } from '../renderer/coordinates.js';
import { floorsAt } from '../renderer/floor_near.js';

export const FLOOR_FAR = 2.5;       // yards: a point this far from every floor is in the air or under the ground
export const WATER_DEEP = 1.0;      // yards under a surface: the NPC swims there
export const STEEP_DEGREES = 50;    // steeper legs are cliffs, not slopes (an NPC walks them anyway: it looks wrong)
const RAY_LIFT = 1.5;               // yards above the points the wall ray runs (a unit's middle, over kerbs and steps)
const MIN_LEG = 0.3;                // yards: shorter legs are not judged for slope
const EVERY_MS = 400;               // how often the tick looks for a change
const LABELS = { floor: 'Floor', water: 'Water', steep: 'Slope', wall: 'Wall' };
const RED = 0xff3344;

export class PathChecks {
  constructor({ view, paths }) {
    Object.assign(this, { view, paths });
    this.version = 0;
    this.results = new Map();   // spawn -> result
    this.signatures = new Map();
    this.overlay = null;
    this.materials = {
      ring: new PointsMaterial({ color: RED, size: 22, sizeAttenuation: false, transparent: true, opacity: 0.9,
        depthTest: false }),
      leg: new LineBasicMaterial({ color: RED, transparent: true, opacity: 0.95, depthTest: false }),
    };
    this.last = 0;
    const tick = (now) => {
      if (now - this.last >= EVERY_MS) { this.last = now; this.update(); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // The edited NPC's path checked again when it, the loaded buildings or the loaded terrain changed.
  update() {
    const paths = this.view.paths;
    const spawn = paths === undefined ? null : paths.only;
    if (spawn === null || spawn === undefined) { this.draw(null); return; }
    const path = this.paths.pathOf(spawn);
    const signature = path === null ? '' : `${JSON.stringify(path.points)}|${this.view.wmos.version}|`
      + `${this.view.streamer.fine.size}`;
    if (this.signatures.get(spawn) !== signature) {
      this.signatures.set(spawn, signature);
      this.run(spawn);
    }
    this.draw(spawn);
  }

  of(spawnId) {
    return this.results.get(spawnId) ?? null;
  }

  problemsAt(node) {
    const result = this.of(node.spawn);
    if (result === null) return [];
    const found = (result.points.get(node.index) || []).map((problem) => ({ label: LABELS[problem.kind],
      text: problem.text, title: problem.title }));
    for (const leg of result.legs) {
      if (leg.from === node.index) found.push({ label: LABELS[leg.kind], text: leg.text, title: leg.title });
    }
    return found;
  }

  run(spawnId) {
    const path = this.paths.pathOf(spawnId);
    if (path === null || path.points.length === 0) {
      if (this.results.delete(spawnId)) this.version += 1;
      return null;
    }
    const points = path.points;
    const result = { points: new Map(), legs: [], count: 0 };
    const note = (kind, index, detail) => {
      dataIssues.note('path_problem', `c${spawnId}|${points[index][0]}|${kind}`, { spawn: spawnId, index, ...detail });
    };
    points.forEach((item, index) => {
      const [, x, y, z] = item;
      const found = [];
      const floors = floorsAt(this.view, x, y);
      if (floors.length > 0) {
        const nearest = floors.reduce((best, h) => (Math.abs(h - z) < Math.abs(best - z) ? h : best));
        const off = z - nearest;
        if (Math.abs(off) > FLOOR_FAR) {
          found.push({ kind: 'floor', text: `${Math.abs(off).toFixed(1)} yd ${off > 0 ? 'above' : 'under'} the floor`,
            title: `The nearest floor here is at ${nearest.toFixed(1)}; "Put all points on the ground" moves it there` });
        }
      }
      const depth = this.depthAt(x, y, z);
      if (depth !== null && depth > WATER_DEEP) {
        found.push({ kind: 'water', text: `${depth.toFixed(1)} yd under water: it swims here`,
          title: 'A liquid surface above the point (terrain or building water)' });
      }
      if (found.length > 0) {
        result.points.set(index, found);
        for (const problem of found) note(problem.kind, index, { text: problem.text, x, y, z });
      }
    });
    if (points.length > 1) {
      for (let index = 0; index < points.length; index += 1) {
        const next = (index + 1) % points.length;
        if (points.length === 2 && index === 1) break;   // two points: one leg, walked both ways
        const [, ax, ay, az] = points[index];
        const [, bx, by, bz] = points[next];
        const run = Math.hypot(bx - ax, by - ay);
        const rise = bz - az;
        const to = `point ${next + 1}`;
        if (run >= MIN_LEG) {
          const degrees = (Math.atan2(Math.abs(rise), run) * 180) / Math.PI;
          if (degrees > STEEP_DEGREES) {
            const leg = { from: index, to: next, kind: 'steep', text: `${Math.round(degrees)}° ${rise > 0 ? 'up' : 'down'} to ${to}`,
              title: `Steeper than ${STEEP_DEGREES}°: a cliff, not a slope` };
            result.legs.push(leg);
            note('steep', index, { text: leg.text });
          }
        }
        const blocked = this.blocked([ax, ay, az], [bx, by, bz]);
        if (blocked !== null) {
          const leg = { from: index, to: next, kind: 'wall', text: `goes through ${blocked} on the way to ${to}`,
            title: `A line ${RAY_LIFT} yd above both points crosses it` };
          result.legs.push(leg);
          note('wall', index, { text: leg.text });
        }
      }
    }
    result.count = [...result.points.values()].reduce((sum, list) => sum + list.length, 0) + result.legs.length;
    const before = JSON.stringify(this.results.get(spawnId) ?? null, replacer);
    this.results.set(spawnId, result);
    if (JSON.stringify(result, replacer) !== before) {
      this.version += 1;
      this.drawn = null;
    }
    return result;
  }

  // How deep under a liquid's surface a point is, or null (none above it within 50 yards).
  depthAt(x, y, z) {
    const view = this.view;
    if (view.cameraLiquid === undefined) return null;
    const point = worldToThree(x, y, z, new Vector3());
    const surface = view.cameraLiquid.surfaceOver(point, view.streamer, view.wmos, 50);
    return surface === null ? null : surface - point.y;
  }

  // 'a building' or 'the ground' between two points, RAY_LIFT above them, or null.
  blocked(a, b) {
    const sight = this.view.lineOfSight;
    if (sight === undefined) return null;
    const from = worldToThree(a[0], a[1], a[2] + RAY_LIFT, new Vector3());
    const to = worldToThree(b[0], b[1], b[2] + RAY_LIFT, new Vector3());
    const reach = from.distanceTo(to);
    if (reach < 0.05) return null;
    const direction = to.clone().sub(from).normalize();
    if (sight.buildingsBlock(from, direction, reach)) return 'a building';
    if (sight.terrainBlocks(from, direction, reach)) return 'the ground';
    return null;
  }

  // The overlay: red rings on the points with a problem, red lines on the legs with one (the edited NPC only).
  draw(spawnId) {
    const result = spawnId === null ? null : this.of(spawnId);
    const signature = result === null ? '' : `${spawnId}|${this.version}|${this.paths.version}`;
    if (signature === this.drawn) return;
    this.drawn = signature;
    if (this.overlay !== null) {
      this.view.scene.remove(this.overlay.rings, this.overlay.legs);
      this.overlay.rings.geometry.dispose();
      this.overlay.legs.geometry.dispose();
      this.overlay = null;
    }
    if (result === null || result.count === 0) return;
    const points = this.paths.pathOf(spawnId)?.points ?? [];
    const at = (index) => {
      const item = points[index];
      return item === undefined ? null : worldToThree(item[1], item[2], item[3] + 0.6, new Vector3());
    };
    const rings = [...result.points.keys()].map(at).filter((p) => p !== null);
    const legs = result.legs.flatMap((leg) => [at(leg.from), at(leg.to)]).filter((p) => p !== null);
    const make = (Kind, list, material) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(list.flatMap((p) => [p.x, p.y, p.z])), 3));
      const object = new Kind(geometry, material);
      object.frustumCulled = false;
      object.renderOrder = 9996;
      return object;
    };
    this.overlay = { rings: make(Points, rings, this.materials.ring), legs: make(LineSegments, legs, this.materials.leg) };
    this.view.scene.add(this.overlay.rings, this.overlay.legs);
  }
}

function replacer(key, value) {
  return value instanceof Map ? [...value.entries()] : value;
}
