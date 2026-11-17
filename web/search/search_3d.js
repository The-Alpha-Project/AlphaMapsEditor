// The active search in the 3D view (search/search_state.js; typed in the command box or with .find): the
// matches near the camera get the selection's outline (inspector/selection_outline.js, at most OUTLINES of them,
// nearest first, within OUTLINE_YARDS and drawn), and every match of the map gets a thin vertical beam from its
// spot up BEAM_YARDS, faint, so a match far away can be found. Neither shows through terrain, buildings or
// objects (depth-tested; the outlines without their faint "behind" part). Non-matches stay as they are. Read only; looked at again every CHECK_MS (models load, the camera moves).
//
//   new SearchIn3D({ view, search, settings, layers })   layers: the minimap's, for the map's points (overview)

import { BufferGeometry, Color, Float32BufferAttribute, LineBasicMaterial, LineSegments, Vector3 } from 'three';
import { SpawnPicker } from '../inspector/go_picker.js';
import { SelectionOutline } from '../inspector/selection_outline.js';
import { worldToThree } from '../renderer/coordinates.js';

const OUTLINES = 24;
const OUTLINE_YARDS = 80;
const BEAM_YARDS = 40;
const BEAM_OPACITY = 0.45;
const CHECK_MS = 300;
const RENDER_ORDER = 9990;

export class SearchIn3D {
  constructor({ view, search, settings, layers }) {
    Object.assign(this, { view, search, settings, layers });
    this.picker = new SpawnPicker();
    this.outlines = [];
    this.beams = null;
    this.beamSignature = '';
    search.onChange((_, what) => { if (what !== 'hover') this.update(); });
    view.onMapChange(() => { this.beamSignature = ''; this.dropOutlines(); });
    setInterval(() => this.update(), CHECK_MS);
  }

  // The current map's matches with world positions: [{key ('c<id>' | 'g<id>' | null), x, y, z}].
  points() {
    const active = this.search.active;
    if (active === null) return [];
    const overview = this.layers.data('overview');
    const locations = this.layers.data('locations');
    const found = [];
    for (const key of active.onMap) {
      const [type, idText] = key.split(':');
      const id = Number(idText);
      if (type === 'tel') {
        const place = locations === null ? undefined : locations.find((one) => one.entry === id);
        if (place !== undefined) found.push({ key: null, x: place.x, y: place.y, z: place.z });
        continue;
      }
      const point = overview === null ? undefined : overview.byId[type === 'npc' ? 'creature' : 'gameobject'].get(id);
      if (point !== undefined) found.push({ key: `${type === 'npc' ? 'c' : 'g'}${id}`, x: point.x, y: point.y, z: point.z });
    }
    return found;
  }

  update() {
    if (this.view.switching) return;
    const points = this.points();
    this.updateBeams(points);
    this.updateOutlines(points);
  }

  updateBeams(points) {
    const signature = `${this.search.version}|${this.view.map.id}|${points.length}`;
    if (signature === this.beamSignature) return;
    this.beamSignature = signature;
    if (this.beams !== null) {
      this.view.scene.remove(this.beams);
      this.beams.geometry.dispose();
      this.beams.material.dispose();
      this.beams = null;
    }
    if (points.length === 0) return;
    const positions = [];
    const bottom = new Vector3();
    const top = new Vector3();
    for (const point of points) {
      worldToThree(point.x, point.y, point.z, bottom);
      worldToThree(point.x, point.y, point.z + BEAM_YARDS, top);
      positions.push(bottom.x, bottom.y, bottom.z, top.x, top.y, top.z);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    const material = new LineBasicMaterial({ color: new Color(String(this.settings.value('inspector.highlight_color'))),
      transparent: true, opacity: BEAM_OPACITY, depthWrite: false, fog: false });
    this.beams = new LineSegments(geometry, material);
    this.beams.name = 'search beams';
    this.beams.renderOrder = RENDER_ORDER;
    this.beams.frustumCulled = false;
    this.beams.matrixAutoUpdate = false;
    this.beams.updateMatrixWorld(true);   // the scene does not walk its matrices (renderer/world_view.js)
    this.view.scene.add(this.beams);
  }

  updateOutlines(points) {
    const camera = this.view.camera.world;
    const near = points.filter((point) => point.key !== null)
      .map((point) => ({ ...point, distance: Math.hypot(point.x - camera.x, point.y - camera.y, point.z - camera.z) }))
      .filter((point) => point.distance <= OUTLINE_YARDS)
      .sort((a, b) => a.distance - b.distance);
    let used = 0;
    for (const point of near) {
      if (used >= OUTLINES) break;
      const box = this.picker.boxOf(this.view, point.key);
      if (box === null) continue;
      if (this.outlines.length <= used) this.outlines.push(new SelectionOutline(this.view.scene, this.settings, { behind: false }));
      this.outlines[used].show(box);
      used += 1;
    }
    for (let i = used; i < this.outlines.length; i += 1) this.outlines[i].hide();
    this.shownOutlines = used;
  }

  dropOutlines() {
    for (const outline of this.outlines) outline.hide();
  }
}
