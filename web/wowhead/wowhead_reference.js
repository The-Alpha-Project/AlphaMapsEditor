// The Wowhead Classic reference on the page (2026-12-11): where Wowhead says an NPC or object stands and walks,
// handed over by the Wowhead bookmarklet from the user's own browser (wowhead/bookmarklet.js) or pasted by the user
// from its page (the fallback); the editor fetches nothing (app/wowhead/parse.py says why). Kept in our database
// (app/wowhead/owner.py). Shown dimmed and dashed, labelled "Wowhead Classic", never mixed up with our data:
//   the overlay      in 3D (its own group: dashed lines, small points, a label at each reference's first point)
//                    and on both maps (the layer 'reference.wowhead', group Reference, in the Show menu); one
//                    choice for both, kept per browser with the map layers' choices; the NPC panel's checkbox
//                    "Show the Wowhead overlay" sets it too
//   the NPC panel    "Reference (Wowhead)", folded (closed until opened, its hint says what it holds): the checkbox, how it matched (by entry or by name), its positions and
//                    the nearest one's distance from this spawn, its path, the zone and how exact it is there;
//                    Use this position (the spawn onto the nearest Wowhead position, on our floor, one undo step),
//                    Use this path (its own path made of Wowhead's points on our floors, movement type waypoints,
//                    one undo step; then the path check runs and "Put all points on the ground" is offered, never
//                    done by itself), Paste from Wowhead… (a dialog with a text box), the page's address to open in
//                    the browser, and the gap list
//   the gap list     NPCs on this map with a Wowhead path that walk none here, in the command output; a click on
//                    one selects it and puts the camera in front of it
//   the bookmarklet  receive.html posts what it brought and passes the reference to every open editor tab (CHANNEL);
//                    each says "From Wowhead: Stormwind Guard: 12 positions, 1 path" with "Show it" (the overlay
//                    on, then our nearest spawn of it selected and in front of the camera, else the camera at
//                    Wowhead's first position on this map), and answers so receive.html can close
// Heights: Wowhead has none; each point stands on the floor nearest the height of our spawn of the same entry
// (renderer/floor_near.js), else the camera's.
//
//   const wowhead = new WowheadReference({ view, layers, changes, inspector, editor, checks, dialogs, selection,
//     focus, teleport, report })
//   wowhead.sections(item) -> [section]   the NPC panel's (inspector/spawn_inspector.js)
//   wowhead.on / wowhead.setOn(boolean)

import { BufferAttribute, BufferGeometry, CanvasTexture, Group, LineDashedMaterial, LineSegments,
  Points, PointsMaterial, Sprite, SpriteMaterial, Vector3 } from 'three';
import { error, info } from '../commands/commands.js';
import { worldToThree } from '../renderer/coordinates.js';
import { floorNear } from '../renderer/floor_near.js';
import { PATH_OWNERS, POINTS } from '../paths/path_draft.js';
import { CHANNEL, summary } from './bookmarklet.js';

export const LAYER = 'reference.wowhead';
const LABEL = 'Wowhead Classic';
const COLOR = 0xb8c4d6;           // a pale grey-blue: a reference, not ours
const NEAR_YARDS = 500;           // 3D: references with a point this near the camera are drawn
const REDRAW_MOVE = 120;          // yards the camera moves before the 3D overlay is placed again
const WAYPOINTS = 2;
const SOURCES = { page: 'the page', bookmarklet: 'the bookmarklet', text: 'coordinates' };
const round = (value) => Number(value.toFixed(4));

export class WowheadReference {
  constructor({ view, layers, changes, inspector, editor, checks, dialogs, selection, focus, teleport, report }) {
    Object.assign(this, { view, layers, changes, inspector, editor, checks, dialogs, selection, focus, teleport,
      report });
    this.maps = new Map();        // map id -> {state: 'loading' | 'loaded', list}
    this.entries = new Map();     // 'kind|entry|map' -> document | null (none) | 'loading'
    this.version = 0;
    this.listeners = [];
    this.group = null;
    this.drawn = null;            // {version, map, x, y, wmos, on}
    layers.register({ id: LAYER, group: 'Reference', label: LABEL, initial: false, version: () => this.version,
      draw: (frame) => this.drawMap(frame) });
    const tick = () => { this.draw3d(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    this.channel = new BroadcastChannel(CHANNEL);
    this.channel.onmessage = (event) => {
      if (event.data?.type === 'imported') this.received(event.data.doc);
    };
  }

  // --- the bookmarklet -------------------------------------------------------------------------------------

  received(doc) {
    this.forget();
    this.report([{ ...info(`From Wowhead: ${summary(doc)}. Click here to show it.`), action: () => this.show(doc) }]);
    this.channel.postMessage({ type: 'shown', kind: doc.kind, entry: doc.entry });
  }

  async show(doc) {
    this.setOn(true);
    const mapId = this.view.map.ids[0];
    const store = doc.kind === 'npc' ? this.view.spawnStore.creatures : this.view.spawnStore.gameobjects;
    const response = await fetch(`/api/wowhead/${doc.kind}/${doc.entry}?map=${mapId}`).catch(() => null);
    const local = response !== null && response.ok ? await response.json() : null;
    const points = local === null ? [] : [...local.points, ...local.paths.flat()];
    let best = null;
    for (const [id, spawn] of store) {
      if (spawn.entry !== doc.entry && !(spawn.entries || []).includes(doc.entry)) continue;
      const here = { x: spawn.position[0], y: spawn.position[1] };
      const near = nearest(points, here);
      const distance = near === null ? 0 : near.distance;
      if (best === null || distance < best.distance) best = { id, distance };
    }
    if (best !== null) {
      const kind = doc.kind === 'npc' ? 'c' : 'g';
      const key = `${kind}${best.id}`;
      this.selection.select({ kind, id: best.id, key });
      await this.inspector.loaded(key);
      this.report(this.focus.go());
      return;
    }
    if (points.length > 0) {
      const [x, y] = points[0];
      await this.teleport.go({ x, y });
      this.report([info(`Wowhead's first position for ${doc.name || doc.entry} (none of ours is loaded near it).`)]);
      return;
    }
    const zones = doc.zones.map((zone) => `${zone.name} (map ${zone.map})`).join(', ');
    this.report([info(`${doc.name || doc.entry} is not on this map on Wowhead: ${zones || 'no zone'}.`)]);
  }

  get on() {
    return this.layers.option(LAYER) === true;
  }

  setOn(value) {
    this.layers.setOption(LAYER, value);
    this.changed();
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  changed() {
    this.version += 1;
    this.layers.redraw();
    for (const listener of this.listeners) listener();
  }

  // --- data ------------------------------------------------------------------------------------------------

  mapList(mapId) {
    const found = this.maps.get(mapId);
    if (found !== undefined) return found.state === 'loaded' ? found.list : [];
    this.maps.set(mapId, { state: 'loading', list: [] });
    fetch(`/api/wowhead?map=${mapId}`).then((r) => (r.ok ? r.json() : [])).then((list) => {
      this.maps.set(mapId, { state: 'loaded', list });
      this.changed();
    }).catch(() => this.maps.delete(mapId));
    return [];
  }

  of(kind, entry, mapId) {
    const key = `${kind}|${entry}|${mapId}`;
    const found = this.entries.get(key);
    if (found !== undefined) return found;
    this.entries.set(key, 'loading');
    fetch(`/api/wowhead/${kind}/${entry}?map=${mapId}`).then((r) => (r.ok ? r.json() : null)).then((doc) => {
      this.entries.set(key, doc);
      this.changed();
    }).catch(() => this.entries.delete(key));
    return 'loading';
  }

  forget() {
    this.maps.clear();
    this.entries.clear();
    this.changed();
  }

  // The height reference for a reference's points: our nearest spawn of its entry, else the camera's height.
  heightFor(doc, x, y) {
    let best = null;
    for (const spawn of this.view.spawnStore.creatures.values()) {
      if (spawn.entry !== doc.entry && !(spawn.entries || []).includes(doc.entry)) continue;
      const d = Math.hypot(spawn.position[0] - x, spawn.position[1] - y);
      if (best === null || d < best[0]) best = [d, spawn.position[2]];
    }
    return best !== null && best[0] < 400 ? best[1] : this.view.camera.world.z;
  }

  floorAt(x, y, reference) {
    const z = floorNear(this.view, x, y, reference);
    return z === undefined || z === null ? reference : z;
  }

  // --- the panel -------------------------------------------------------------------------------------------

  sections(item) {
    if (item.kind !== 'c' || item.detail === null) return [];
    const entry = item.detail.entry ?? item.detail.values?.spawn?.spawn_entry1;
    const mapId = this.view.map.ids[0];
    const doc = entry === undefined ? null : this.of('npc', entry, mapId);
    const rows = [['Overlay', { toggle: { checked: this.on, label: 'Show the Wowhead overlay',
      change: (checked) => this.setOn(checked) }, title: `Dimmed and dashed, labelled "${LABEL}", in 3D and on the maps` }]];
    const actions = [
      { label: 'Paste from Wowhead…', title: 'The fallback when the bookmarklet fails: open its Wowhead page in your '
        + 'browser, copy it, paste it here',
        run: () => this.paste(entry, mapId) },
      { label: 'Gaps on this map', title: 'NPCs with a Wowhead path that walk none here', run: () => this.gaps(mapId) },
    ];
    const page = `https://www.wowhead.com/classic/npc=${entry}`;
    if (doc === 'loading') rows.push(['', { text: 'Looking…', muted: true }]);
    else if (doc === null) {
      rows.push(['Wowhead', { text: 'nothing received for this NPC yet', muted: true,
        title: `Open ${page} in your browser and click the Wowhead bookmarklet (Status and settings has it); `
          + 'Paste from Wowhead… if that fails' }]);
    } else {
      const here = this.inspector.placeOf(item.key);
      const near = here === null ? null : nearest(doc.points, here);
      rows.push(['Matched', { text: doc.match === 'entry' ? `by NPC type (entry ${doc.entry})`
        : `by name: "${doc.name}" is entry ${doc.entry} on Wowhead`, muted: doc.match === 'entry' }]);
      rows.push(['Positions', near === null ? `${doc.points.length}` : {
        text: `${doc.points.length} · the nearest ${near.distance.toFixed(1)} yd from here`,
        actions: [{ label: 'Use this position', title: 'This spawn onto the nearest Wowhead position, on our floor '
          + '(one undo step)', run: () => this.report(this.usePosition(item, doc)) }] }]);
      if (doc.paths.length > 0) {
        const path = doc.paths[0];
        rows.push(['Path', { text: `${path.length} points · ${Math.round(length(path))} yd round`
          + `${doc.paths.length > 1 ? ` (and ${doc.paths.length - 1} more)` : ''}`,
          actions: [{ label: 'Use this path', title: 'Its own path made of these points on our floors, waypoints '
            + '(one undo step); the path check runs after', run: () => this.report(this.usePath(item, doc)) }] }]);
      } else {
        rows.push(['Path', { text: 'none on Wowhead', muted: true }]);
      }
      for (const zone of doc.zones) {
        rows.push(['Zone', { text: `${zone.name}: ${zone.calibrated ? 'calibrated' : 'map bounds'}`
          + `${zone.error === null ? '' : ` · our spawns ${zone.error} yd off (median)`}`
          + `${zone.redrawn && !zone.calibrated ? ' · redrawn after 1.12: may be off' : ''}`, muted: true }]);
      }
      rows.push([doc.format === 'bookmarklet' ? 'Received' : 'Pasted', { text: `${doc.pasted_at} `
        + `(${SOURCES[doc.format] ?? doc.format})`, muted: true,
      title: 'Click the bookmarklet on its page again (or paste again) to refresh it' }]);
    }
    rows.push(['Page', { text: page, muted: true, title: 'Open it in your browser (nothing is fetched here)',
      actions: [{ label: 'Open', run: () => window.open(page, '_blank', 'noopener') }] }]);
    const hint = doc === 'loading' ? 'looking…' : doc === null ? 'nothing received yet'
      : `${LABEL}: ${doc.points.length} position${doc.points.length === 1 ? '' : 's'}`
        + `${doc.paths.length > 0 ? `, ${doc.paths.length === 1 ? 'a path' : `${doc.paths.length} paths`}` : ''}`;
    // folded like "More for this spawn": closed until opened, the state kept while the page lives
    return [{ title: 'Reference (Wowhead)', tone: 'reference', aside: LABEL, fold: { id: 'npc-wowhead', hint },
      actions, rows,
      note: 'Wowhead shows Classic (1.12), not 0.5.3: a reference to check against, not a source to copy blindly.' }];
  }

  async paste(entry, mapId) {
    const answer = await this.dialogs.ask({ title: 'Paste from Wowhead',
      message: `Open https://www.wowhead.com/classic/npc=${entry} in your browser, show its source (Ctrl+U), `
        + 'select all and copy, and paste it here. Lines of "x, y" (% of the zone\'s map) work too: a line naming '
        + 'the zone first, and a line "path" before a patrol\'s points.',
      field: { placeholder: 'The page\'s source, or coordinates', rows: 10 },
      buttons: [{ label: 'Read it', value: 'read', kind: 'primary' }, { label: 'Cancel', value: 'cancel', kind: 'cancel' }] });
    if (answer.value !== 'read' || !answer.text.trim()) return;
    try {
      const response = await fetch('/api/wowhead/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: answer.text, kind: 'npc', entry, map: mapId }) });
      const doc = await response.json();
      if (!response.ok) { this.report([error(doc.error || 'It could not be read.')]); return; }
      this.forget();
      this.report([info(`Read from Wowhead (${SOURCES[doc.format] ?? doc.format}): ${summary(doc)}.`)]);
    } catch (failure) {
      this.report([error(`It could not be sent: ${failure.message}`)]);
    }
  }

  usePosition(item, doc) {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const here = this.inspector.placeOf(item.key);
    const near = here === null ? null : nearest(doc.points, here);
    if (near === null) return [error('No Wowhead position to use.')];
    const [x, y] = near.point;
    const z = this.floorAt(x, y, here.z);
    const from = [here.x, here.y, here.z];
    const to = [round(x), round(y), round(z)];
    this.changes.edit(['position_x', 'position_y', 'position_z'].map((field, i) => ({ owner: 'creature', key: item.id,
      field, from: from[i], to: to[i] })), `Wowhead position for NPC ${item.id}`);
    return [info(`Moved ${near.distance.toFixed(1)} yd onto Wowhead's position (on our floor at ${z.toFixed(1)}) - `
      + 'Ctrl+Z undoes.')];
  }

  usePath(item, doc) {
    if (this.changes.locked !== null) return [error(`${this.changes.locked}.`)];
    const path = doc.paths[0];
    const here = this.inspector.placeOf(item.key);
    let reference = here === null ? this.view.camera.world.z : here.z;
    const nodes = path.map(([x, y], i) => {
      const z = this.floorAt(x, y, reference);
      reference = z;   // a path climbs and falls gradually: the next point's floor nearest this one's
      return [-(i + 1), round(x), round(y), round(z), 0, 0, 0, 0];
    });
    const current = this.editor.paths.pathOf(item.id);
    const owner = PATH_OWNERS.guid;
    const before = current !== null && current.owner === owner ? this.editor.paths.allNodes(owner, item.id) : [];
    const stored = this.view.spawnStore.creatures.get(item.id);
    const type = this.changes.valueOf('creature', item.id, 'movement_type');
    const movement = type === undefined ? stored?.movement_type : type.value;
    const edits = [{ owner, key: item.id, field: POINTS, from: before, to: nodes }];
    if (movement !== WAYPOINTS) edits.push({ owner: 'creature', key: item.id, field: 'movement_type', from: movement, to: WAYPOINTS });
    if (!this.changes.edit(edits, `Wowhead path for NPC ${item.id}`)) return [error('The path could not be set.')];
    const lines = [info(`Its own path is now Wowhead's ${nodes.length} points on our floors (waypoints) - Ctrl+Z undoes.`)];
    if (current !== null && current.owner === PATH_OWNERS.entry) {
      lines.push(info(`Its NPC type's shared path stays (entry ${current.key}); this NPC walks its own from now on.`));
    }
    // the path check, then the offer (never done by itself)
    setTimeout(() => {
      const result = this.checks === null ? null : this.checks.run(item.id);
      if (result === null) return;
      if (result.count === 0) { this.report([info('Path check: nothing found.')]); return; }
      this.report([info(`Path check: ${result.count} problem${result.count === 1 ? '' : 's'} (the red marks).`),
        { ...info('Click here to put all its points on the ground (one undo step).'),
          action: () => this.report(this.editor.groundPath(item.id)) }]);
    }, 300);
    return lines;
  }

  async gaps(mapId) {
    let list;
    try {
      const response = await fetch(`/api/wowhead/gaps?map=${mapId}`);
      list = response.ok ? await response.json() : [];
    } catch {
      list = [];
    }
    if (list.length === 0) {
      this.report([info('No gaps: every NPC here with a Wowhead path walks a path (or none has been pasted).')]);
      return;
    }
    this.report([info(`${list.length} NPC${list.length === 1 ? '' : 's'} with a Wowhead path that walk${list.length === 1
      ? 's' : ''} none here (click one to go there):`),
    ...list.map((gap) => ({ ...info(`  ${gap.name || `entry ${gap.entry}`} (spawn ${gap.spawn}): Wowhead ${gap.points} `
      + `points, ${gap.from_path} yd away; ${gap.movement_type === 1 ? 'wanders' : 'stands still'}`
      + `${gap.unused_path ? ` (has an unused ${gap.unused_path} path)` : ''}`),
    action: () => this.goTo(gap) }))]);
  }

  goTo(gap) {
    const key = `c${gap.spawn}`;
    this.selection.select({ kind: 'c', id: gap.spawn, key });
    this.inspector.loaded(key).then(() => this.report(this.focus.go()));
  }

  // --- drawing -----------------------------------------------------------------------------------------------

  near(mapId, eye, reach) {
    return this.mapList(mapId).filter((doc) => [...doc.points, ...doc.paths.flat()]
      .some(([x, y]) => Math.hypot(x - eye.x, y - eye.y) <= reach));
  }

  draw3d() {
    const view = this.view;
    if (view.map === undefined || view.scene === undefined) return;
    const on = this.on;
    const eye = view.camera.world;
    const mapId = view.map.ids[0];
    const last = this.drawn;
    if (last !== null && last.on === on && last.version === this.version && last.map === mapId
      && last.wmos === view.wmos.version && Math.hypot(eye.x - last.x, eye.y - last.y) < REDRAW_MOVE) return;
    this.drawn = { on, version: this.version, map: mapId, wmos: view.wmos.version, x: eye.x, y: eye.y };
    this.clear3d();
    if (!on) return;
    const group = new Group();
    group.renderOrder = 9990;
    const dashed = new LineDashedMaterial({ color: COLOR, dashSize: 2, gapSize: 1.2, transparent: true, opacity: 0.9,
      depthTest: false });
    const dots = new PointsMaterial({ color: COLOR, size: 7, sizeAttenuation: false, transparent: true, opacity: 0.7,
      depthTest: false });
    for (const doc of this.near(mapId, eye, NEAR_YARDS)) {
      const place = ([x, y]) => {
        const z = this.floorAt(x, y, this.heightFor(doc, x, y));
        return worldToThree(x, y, z + 0.4, new Vector3());
      };
      const points = doc.points.map(place);
      if (points.length > 0) group.add(object(Points, points, dots));
      for (const path of doc.paths) {
        const placed = path.map(place);
        const segments = placed.flatMap((p, i) => [p, placed[(i + 1) % placed.length]]);
        const line = object(LineSegments, segments, dashed);
        line.computeLineDistances();
        group.add(line);
      }
      const first = doc.paths[0]?.[0] ?? doc.points[0];
      if (first !== undefined) group.add(label(`${LABEL} · ${doc.name || doc.entry}`, place(first)));
    }
    this.group = group;
    view.scene.add(group);
  }

  clear3d() {
    if (this.group === null) return;
    this.view.scene.remove(this.group);
    this.group.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material && child.material.map) child.material.map.dispose();
    });
    this.group = null;
  }

  drawMap(frame) {
    const mapId = this.view.map.ids[0];
    const context = frame.context;
    context.save();
    context.globalAlpha = 0.75;
    context.strokeStyle = '#b8c4d6';
    context.fillStyle = '#b8c4d6';
    context.lineWidth = 1.5;
    context.setLineDash([5, 4]);
    for (const doc of this.mapList(mapId)) {
      let labelled = false;
      for (const path of doc.paths) {
        context.beginPath();
        path.forEach(([x, y], i) => {
          const [sx, sy] = frame.toScreen(x, y);
          if (i === 0) context.moveTo(sx, sy); else context.lineTo(sx, sy);
        });
        context.closePath();
        context.stroke();
      }
      for (const [x, y] of doc.points) {
        if (!frame.inView(x, y)) continue;
        const [sx, sy] = frame.toScreen(x, y);
        context.beginPath();
        context.arc(sx, sy, 3.5, 0, Math.PI * 2);
        context.stroke();
        if (!labelled) {
          frame.label(`${LABEL}: ${doc.name || doc.entry}`, sx + 6, sy, { color: '#b8c4d6', priority: 0 });
          labelled = true;
        }
      }
    }
    context.restore();
  }
}

function nearest(points, here) {
  let best = null;
  for (const point of points) {
    const distance = Math.hypot(point[0] - here.x, point[1] - here.y);
    if (best === null || distance < best.distance) best = { point, distance };
  }
  return best;
}

function length(path) {
  let total = 0;
  for (let i = 0; i < path.length; i += 1) {
    const [a, b] = [path[i], path[(i + 1) % path.length]];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

function object(Kind, list, material) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(list.flatMap((p) => [p.x, p.y, p.z])), 3));
  const made = new Kind(geometry, material);
  made.frustumCulled = false;
  made.renderOrder = 9990;
  return made;
}

function label(text, at) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  context.font = 'italic 28px sans-serif';
  canvas.width = Math.ceil(context.measureText(text).width) + 16;
  canvas.height = 40;
  context.font = 'italic 28px sans-serif';
  context.fillStyle = 'rgba(20, 24, 32, .55)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#c8d2e2';
  context.fillText(text, 8, 29);
  const sprite = new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), depthTest: false, transparent: true,
    opacity: 0.85, sizeAttenuation: false }));
  sprite.scale.set(canvas.width / canvas.height * 0.035, 0.035, 1);
  sprite.position.copy(at).add(new Vector3(0, 1.2, 0));
  sprite.renderOrder = 9991;
  return sprite;
}
