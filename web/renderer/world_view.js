// Owner of the 3D view: the WebGL renderer, the scene and the frame loop.
// Builds the parts top-down and hands each frame to them in order:
//
//   camera -> minimap -> light at the camera -> shared uniforms -> terrain, placement, WMO, doodad and spawn
//   streaming -> model textures -> memory budget -> sky -> render -> stats
//
// Colour: the client lights and blends in its own (gamma) colour space, and
// lights.lit colours are meant for that, so three.js colour management is
// off and nothing is converted on output.

import { streamingBudget } from '../streaming/streaming_budget.js';
import { StartPreload, cappedSettings } from './start_preload.js';
import { ColorManagement, LinearSRGBColorSpace, Scene, Vector2, WebGLRenderer } from 'three';
import { FlyCamera } from '../camera/fly_camera.js';
import { DayLight } from '../lights/day_light.js';
import { Sky } from '../lights/sky.js';
import { LineOfSight } from './line_of_sight.js';
import { LiquidMaterials } from '../liquid/liquid_material.js';
import { ModelTextures } from '../models/model_textures.js';
import { MinimapView } from '../minimap/minimap_view.js';
import { MinimapLayers } from '../minimap/minimap_layers.js';
import { GpuMemory } from '../stats/gpu_memory.js';
import { GpuTimer } from '../stats/gpu_timer.js';
import { StatsBox } from '../stats/stats_box.js';
import { LoadQueue } from '../streaming/load_queue.js';
import { Residency } from '../streaming/residency.js';
import { TerrainStreamer, createTerrainShared } from '../streaming/terrain_streamer.js';
import { WmoStreamer } from '../streaming/wmo_streamer.js';
import { DoodadStreamer } from '../streaming/doodad_streamer.js';
import { PlacementStore } from '../streaming/placement_store.js';
import { SpawnStore } from '../streaming/spawn_store.js';
import { MovementStore } from '../movement/movement_store.js';
import { NpcWalkers } from '../movement/npc_walkers.js';
import { PathView } from '../paths/path_view.js';
import { SpawnStreamer } from '../streaming/spawn_streamer.js';
import { markerProgramVariants } from '../spawns/spawn_markers.js';
import { mdxProgramVariants } from '../mdx/mdx_material.js';
import { ParticleMaterials } from '../particles/particle_material.js';
import { PortalView, SKY_LAYER, TERRAIN_LAYER } from '../wmo/wmo_portals.js';
import { CAMERA_LIQUID, CameraLiquid } from '../liquid/camera_liquid.js';
import { PlayClock } from '../animation/play_clock.js';
import { WmoLightUniforms, wmoProgramVariants } from '../wmo/wmo_material.js';
import { LoaderPool } from '../workers/loader_pool.js';
import { TILE_SIZE } from './coordinates.js';
import { FirstDrawBudget } from './first_draw_budget.js';
import { GpuUploader } from './gpu_uploader.js';
import { CLAMP, REPEAT, TexturePool } from './texture_pool.js';
import { MapCatalog } from './map_catalog.js';
import { dataIssues } from '../issues/data_issues.js';
import { isFirefox } from './browser.js';
import { SceneUniforms } from './scene_uniforms.js';
import { GroundTeleport } from '../camera/ground_teleport.js';

ColorManagement.enabled = false;

const SKELETON_BUDGET_MS = 2;   // ms per frame for posing skeletons while playing (mdx/mdx_model.js)
const MAX_FRAME_SECONDS = 0.25;     // a long pause (tab hidden) does not throw the camera far
const FAR_PLANE_MARGIN = TILE_SIZE * Math.SQRT2;   // a tile within the WDL distance may reach this much further

export class WorldView {
  // elements: {canvas, stats, minimap}; start: optional camera start overriding the settings (from the URL).
  static async create(elements, settings, start) {
    const workerUrl = new URL('../workers/loader_worker.js', import.meta.url);
    const loader = new LoaderPool(workerUrl, settings.value('streaming.decode_workers'),
      settings.value('streaming.ram_budget_mb'));
    const catalog = await MapCatalog.load(loader);
    const mapId = start.map === undefined ? settings.value('world.start_map') : start.map;
    const map = await catalog.map(mapId);
    if (map === null) throw new Error(`map ${mapId} is not in the cache`);
    const view = new WorldView(elements, settings, loader, catalog, map, start);
    await view.streamer.start();
    view.run();
    return view;
  }

  constructor(elements, settings, loader, catalog, map, start) {
    // The settings as every part of the view reads them: while the start-up preload runs its radius caps the
    // streaming radii (renderer/start_preload.js cappedSettings).
    this.settings = cappedSettings(settings, () => this.preload);
    this.loader = loader;
    this.map = map;
    this.canvas = elements.canvas;
    // The canvas has an alpha channel whatever is asked (three.js r186); styles.css puts black behind it.
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.scene = new Scene();
    this.mapListeners = [];
    this.playListeners = [];   // (playing) => void: play started or stopped (main.js locks editing while playing)
    this.groundTeleport = new GroundTeleport({ view: this, settings });
    // What the minimap draws over its tiles, for every map (minimap/minimap_layers.js); layers register there.
    this.minimapLayers = new MinimapLayers({ world: this });
    this.spawnDraft = null;   // (id, spawn) -> the game object spawn as the draft has it (edits/draft_view.js)
    this.creatureDraft = null;   // (id, spawn) -> the NPC spawn as the draft has it (edits/draft_view.js)
    // NPC paths and movement as the draft has them (paths/path_draft.js, edits/npc_draft.js; set by main.js),
    // for the path view, the minimap and the walkers of every map
    this.pathsOf = (document) => document.paths;
    this.pathsVersion = () => 0;
    // what a path point's script plays (paths/point_scripts.js; set by main.js): {animation, pause} | null, and
    // the label beside the point ("Wave") or null
    this.pointEmote = () => null;
    this.pointLabel = () => null;
    this.spawnEditsOf = () => ({});
    // No per-frame matrix walk: three.js 0.186's updateMatrixWorld always recurses into every
    // child (matrixWorldAutoUpdate only stops an object's own update), which cost 10-34 ms per
    // frame with Stormwind and its doodads in the scene. Everything placed computes its world
    // matrix once when it is made (tiles, WMO instances, instanced doodads at identity); the one
    // object that moves, the sky, updates its own (lights/sky.js).
    this.scene.matrixAutoUpdate = false;
    this.scene.matrixWorldAutoUpdate = false;
    this.memory = new GpuMemory();
    this.shared = new SceneUniforms();
    this.dayLight = new DayLight();
    this.dayLight.setMap(map.lights);
    this.camera = new FlyCamera(this.canvas, settings, start);
    // The sky (lights/sky.js, step 3.9): dome, stars, sun, moons and clouds before the world, glare after it.
    this.sky = new Sky({ shared: this.shared.uniforms, loader, catalog, settings });
    const skyObjects = this.sky.objects();
    for (const object of skyObjects.before) {
      object.traverse((child) => child.layers.set(SKY_LAYER));
      this.scene.add(object);
    }
    for (const object of skyObjects.after) this.scene.add(object);
    this.portalView = new PortalView();
    this.cameraLiquid = new CameraLiquid();
    this.playClock = new PlayClock(settings);   // all motion waits for the play key (animation/play_clock.js)
    this.renderSize = new Vector2();
    this.insideGroup = null;   // the interior WMO group the camera is in, or null
    this.terrainRects = null;  // where the terrain is drawn while inside (null: everywhere)
    this.residency = new Residency(this.memory, settings);
    this.uploader = new GpuUploader(this.renderer);
    this.pool = new TexturePool(this.renderer, this.memory);
    // Pages for what a city like Stormwind needs, cleared at start-up (speed before memory), from the classes
    // Goldshire and Stormwind use (measured with the KTX2 textures): terrain atlases, WDL minimaps, then
    // model textures by format, size and wrap. [format, width, height, mipmaps, wrapS, wrapT, pages]
    this.poolReserveMs = this.pool.reserve([
      ['RGBA8', 1056, 1056, false, CLAMP, CLAMP, 3], ['RGBA8', 256, 256, true, CLAMP, CLAMP, 6],
      ['BC1', 256, 256, true, REPEAT, REPEAT, 3], ['BC1', 256, 256, true, CLAMP, CLAMP, 2],
      ['BC1', 128, 128, true, REPEAT, REPEAT, 1], ['BC2', 256, 256, true, CLAMP, CLAMP, 1],
      ['BC1', 64, 64, true, CLAMP, CLAMP, 1], ['BC1', 128, 128, true, CLAMP, CLAMP, 1],
      ['BC1', 128, 64, true, CLAMP, CLAMP, 1], ['RGBA8', 64, 128, true, CLAMP, CLAMP, 1],
      ['BC1', 64, 64, true, REPEAT, REPEAT, 1], ['BC1', 64, 128, true, REPEAT, REPEAT, 1],
      ['RGBA8', 256, 256, true, REPEAT, REPEAT, 1],
    ]);
    this.wmoLight = new WmoLightUniforms();
    this.catalog = catalog;
    this.elements = elements;
    dataIssues.loadFound(loader, catalog).catch((error) => console.warn('data issues:', error));
    dataIssues.ready = dataIssues.ready.catch(() => {});   // the WMOs wait for it (wmo/wmo_model.js), never fail on it
    this.terrainShared = createTerrainShared({ loader, catalog, memory: this.memory, renderer: this.renderer });
    this.modelTextures = new ModelTextures({
      loader, queue: new LoadQueue('model textures', 1), memory: this.memory, residency: this.residency,
      pool: this.pool, gpuUrl: gpuTextureUrl(catalog),
    });
    this.liquidMaterials = new LiquidMaterials(this.shared.uniforms, this.modelTextures, catalog.base('textures'));
    this.timeOverride = null;   // hours set with .time (commands/time_commands.js), or null: render.time_of_day
    this.particleMaterials = new ParticleMaterials(this.shared.uniforms, this.wmoLight, this.modelTextures);
    this.firstDraws = new FirstDrawBudget(settings);
    this.gpuTimer = new GpuTimer(this.renderer.getContext());
    this.stats = new StatsBox(elements.stats, this.renderer, this.memory, loader, this.gpuTimer);
    this.stats.listen(settings);
    this.stats.setCamera(this.camera);
    this.buildMap(map);
    this.lastFrame = null;
    this.applySettings();
    // Every program the view can need, used once now (see renderer/gpu_uploader.js).
    this.warmPrograms = [wmoProgramVariants(this.shared.uniforms, this.wmoLight),
      mdxProgramVariants(this.shared.uniforms, this.wmoLight), this.liquidMaterials.programVariants(),
      markerProgramVariants(this.shared.uniforms), this.particleMaterials.programVariants()];
    for (const variants of this.warmPrograms) this.uploader.warmUp(variants.group, this.camera.camera);
    this.pool.warmUp();
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.resize();
  }

  // Everything that belongs to one map: its streamers, stores, minimap and light. The renderer, the
  // texture pool, the loaders (and their RAM tier), the model and terrain textures and the warmed
  // programs stay across maps, so a map visited again comes back fast.
  buildMap(map) {
    this.map = map;
    this.dayLight.setMap(map.lights);
    const loader = this.loader;
    const catalog = this.catalog;
    const parts = { scene: this.scene, loader, catalog, map, settings: this.settings, shared: this.shared,
      memory: this.memory, residency: this.residency, liquidMaterials: this.liquidMaterials, pool: this.pool,
      terrainShared: this.terrainShared };
    this.streamer = new TerrainStreamer(parts);
    this.placements = new PlacementStore({ loader, catalog, map });
    const models = { ...parts, wmoLight: this.wmoLight, textures: this.modelTextures, placements: this.placements,
      particles: this.particleMaterials, firstDraws: this.firstDraws };
    this.doodads = new DoodadStreamer(models);
    this.wmos = new WmoStreamer({ ...models, doodads: this.doodads });
    this.wmos.groupShown = (uniqueId, group) => this.portalView.groupShown(uniqueId, group);
    this.lineOfSight = new LineOfSight({ terrain: this.streamer, wmos: this.wmos, doodads: this.doodads,
      tiles: map.fineTiles });
    this.spawnStore = new SpawnStore({ loader, map });
    this.spawns = new SpawnStreamer({ ...models, spawns: this.spawnStore,
      draft: (id, spawn) => (this.spawnDraft === null ? spawn : this.spawnDraft(id, spawn)),
      creatureDraft: (id, spawn) => (this.creatureDraft === null ? spawn : this.creatureDraft(id, spawn)) });
    // NPC movement (movement/movement_store.js): the paths view (paths/path_view.js, on or off as it was on the
    // previous map) and the walkers (movement/npc_walkers.js).
    this.movementStore = new MovementStore({ loader, map });
    const pathsShown = this.paths !== undefined && this.paths.shown;
    this.paths = new PathView({ scene: this.scene, settings: this.settings, store: this.movementStore,
      spawns: this.spawns, terrain: this.streamer, pathsOf: (document) => this.pathsOf(document),
      version: () => this.pathsVersion(), flyCamera: this.camera, scriptLabel: (script) => this.pointLabel(script) });
    this.walkers = new NpcWalkers({ settings: this.settings, store: this.movementStore, spawns: this.spawns,
      pathsOf: (document) => this.pathsOf(document), draftOf: (id) => this.spawnEditsOf(id),
      emoteAt: (script) => this.pointEmote(script),
      floorAt: (position, reach) => this.portalView.floorAt(position, this.wmos.instances.values(), this.streamer,
        reach),
      liquidOver: (position, reach) => this.cameraLiquid.surfaceOver(position, this.streamer, this.wmos, reach),
      buildings: () => this.wmos.version });
    if (pathsShown) { this.paths.shown = true; this.paths.group.visible = true; }
    this.stats.setSources({ terrain: this.streamer, wmo: this.wmos, doodads: this.doodads, spawns: this.spawns,
      residency: this.residency, textures: this.modelTextures, pool: this.pool });
    const hidden = this.minimap === undefined ? false : this.minimap.userHidden;
    this.minimap = new MinimapView(this.elements.minimap, this.settings, loader, {
      baseUrl: catalog.base('minimap'), index: catalog.minimap, mapKey: map.key, tiles: map.minimapTiles, hidden,
      layers: this.minimapLayers, continent: map.ids.includes(0) || map.ids.includes(1),
    });
  }

  // Releases everything buildMap made: tiles, buildings, doodads, spawns and markers leave the scene and the GPU.
  disposeMap() {
    this.doodads.dispose();   // first, so the buildings do not remove their doodads one by one
    this.wmos.dispose();
    this.spawns.dispose();
    this.paths.dispose();
    this.streamer.dispose();
    this.minimap.dispose();
  }

  // The camera to a world position, on this map or another (then the old map's data is released and the
  // new one loaded). target: {map, x, y, z, facing}. Answers the map it ended on, or throws if the map is
  // not in the cache.
  async teleport({ map: mapId, x, y, z, facing }) {
    let map = this.map;
    if (!this.map.ids.includes(mapId)) {
      const next = await this.catalog.map(mapId);
      if (next === null) throw new Error(`map ${mapId} is not in the cache`);
      this.switching = true;
      try {
        this.disposeMap();
        this.buildMap(next);
        for (const listener of this.mapListeners) listener(next);
        await this.streamer.start();
        this.applySettings();
      } finally {
        this.switching = false;
      }
      map = next;
    }
    Object.assign(this.camera.world, { x, y, z });
    if (facing !== undefined) this.camera.facing = facing;
    this.camera.pitch = 0;
    this.camera.place();
    this.map.id = mapId;
    return map;
  }

  // listener(map) after a switch to another map, once its parts are built (the GO inspector drops its selection).
  onMapChange(listener) {
    this.mapListeners.push(listener);
  }

  onPlayChange(listener) {
    this.playListeners.push(listener);
  }

  // Play stopped: everything back to the data. The clock to 0, walkers on their spawn points (as the draft has
  // them), every model's skeleton at its frozen pose, texture animations and liquids at their first frame.
  resetMotion() {
    this.playClock.seconds = 0;
    this.liquidMaterials.animate(null);
    this.walkers.reset();
    this.spawns.models.resetPoses();
    this.doodads.models.resetPoses();
  }

  // Every setting is live: called with the changed keys whenever the settings change.
  applySettings() {
    const value = (key) => this.settings.value(key);
    this.camera.applySettings();
    this.minimap.applySettings();
    this.streamer.applySettings();
    this.wmos.applySettings();
    this.doodads.applySettings();
    this.spawns.applySettings();
    this.wmoLight.apply(this.settings);
    this.particleMaterials.setEnabled(value('render.particles'));
    this.loader.resize(value('streaming.decode_workers'));
    this.loader.setRamBudget(value('streaming.ram_budget_mb'));
    this.stats.applySetting(value('render.stats_box') === true);
  }

  // As the client: with fog nothing is drawn beyond the fog's end (its far clip is never
  // nearer); without fog (work mode) far terrain is drawn out to render.wdl_distance.
  farPlane() {
    const fog = this.shared.fog;
    if (fog.enabled) return fog.far;
    const value = (key) => this.settings.value(key);
    return Math.max(value('render.view_distance'), value('render.wdl_distance')) + FAR_PLANE_MARGIN;
  }

  resize() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.camera.setAspect(width / height);
  }

  run() {
    this.preload = new StartPreload({ view: this, settings: this.settings });
    this.preload.start();
    const loop = (now) => {
      requestAnimationFrame(loop);
      this.frame(now);
    };
    requestAnimationFrame(loop);
  }

  // As the client: outside a building one pass; inside an interior WMO group the terrain is drawn only
  // through the portals into outdoor groups (wmo/wmo_portals.js): the sky, then the terrain cut to those
  // rectangles, then everything else.
  render() {
    const camera = this.camera.camera;
    this.renderer.info.autoReset = false;   // a frame may be several passes; the stats count them all
    this.renderer.info.reset();
    camera.layers.enableAll();
    camera.updateMatrixWorld();
    const rects = this.terrainRects;
    if (rects === null) {
      this.renderer.render(this.scene, camera);
      return;
    }
    const renderer = this.renderer;
    renderer.autoClear = false;
    renderer.clear();
    camera.layers.set(SKY_LAYER);
    renderer.render(this.scene, camera);
    camera.layers.set(TERRAIN_LAYER);
    const size = renderer.getSize(this.renderSize);
    renderer.setScissorTest(true);
    for (const rect of rects) {
      const x = Math.floor((rect.l + 1) / 2 * size.x);
      const y = Math.floor((rect.t + 1) / 2 * size.y);
      renderer.setScissor(x, y, Math.ceil((rect.r + 1) / 2 * size.x) - x, Math.ceil((rect.b + 1) / 2 * size.y) - y);
      renderer.render(this.scene, camera);
    }
    renderer.setScissorTest(false);
    camera.layers.set(0);
    renderer.render(this.scene, camera);
    camera.layers.enableAll();
    renderer.autoClear = true;
  }

  // The play key: liquids show their frame of the clock while playing, models within render.play_radius move only
  // while playing. Editing requires play to be off: starting play builds the walkers from the draft (unsaved
  // moves, movement types and wander distances are what plays); stopping it puts everything back (resetMotion).
  animate(frameSeconds) {
    const clock = this.playClock;
    clock.update(frameSeconds);
    if (clock.changed) {
      if (clock.playing) this.walkers.rebuild();
      else this.resetMotion();
      for (const listener of this.playListeners) listener(clock.playing);
    }
    const only = clock.only;   // playing one NPC only (path tools): nothing else moves, liquids and clouds included
    if (clock.seconds > 0 && only === null) this.liquidMaterials.animate(clock.seconds);
    // Walking NPCs (movement/npc_walkers.js) stand where the clock's seconds put them, playing or not, so an
    // instance that streams in while stopped is placed too; their worn items follow.
    this.walkers.update(clock, this.camera.world);
    this.spawns.models.poseStates(clock.seconds);   // NPCs that sit, sleep, kneel or hold an emote, frozen too
    this.spawns.followWorn();
    if (!clock.playing) return;
    const radius = this.settings.value('render.play_radius');
    const budget = { left: SKELETON_BUDGET_MS };   // posing skeletons, shared by spawns and doodads, nearest kind first
    if (only !== null) {
      const instance = this.spawns.models.instances.get(only);
      if (instance !== undefined) this.spawns.models.animate(clock.seconds, frameSeconds, radius, budget,
        new Set([instance.variant.key]));
      this.spawns.followWorn();
      return;
    }
    this.spawns.models.animate(clock.seconds, frameSeconds, radius, budget);
    this.doodads.models.animate(clock.seconds, frameSeconds, radius, budget);
    this.spawns.followWorn();   // again: the skeletons posed this frame
  }

  frame(now) {
    const cap = this.settings.value('render.fps_cap');
    if (this.lastFrame !== null && cap > 0 && now - this.lastFrame < 1000 / cap - 1) return;
    const interval = this.lastFrame === null ? 0 : now - this.lastFrame;
    this.lastFrame = now;
    const started = performance.now();

    // The start-up preload (renderer/start_preload.js) holds the camera while it loads the area behind its bar.
    const preloading = this.preload.update();
    if (!preloading) this.camera.update(Math.min(interval / 1000, MAX_FRAME_SECONDS));
    if (this.switching) return;
    const world = this.camera.world;
    this.minimap.follow(world, this.camera.facing);
    // The camera's liquid (liquid/camera_liquid.js): the light's water variant, the river's colour by distance,
    // no sky (the screen clears to the fog colour), as the client does under water.
    this.camera.camera.updateMatrixWorld();
    const liquid = this.cameraLiquid.update(this.camera.camera, this.streamer, this.wmos);
    const light = this.dayLight.evaluate(world, this.timeOverride ?? this.settings.value('render.time_of_day'), liquid);
    this.shared.apply(light, this.settings);
    this.shared.uniforms.uRiverByDistance.value = liquid === CAMERA_LIQUID.river ? 1 : 0;
    this.light = light;
    this.liquid = liquid;
    this.camera.setFar(this.farPlane());
    this.renderer.setClearColor(this.shared.fog.color);
    const eye = { x: world.x, y: world.y, z: world.z, forward: this.camera.forward() };
    const fogFar = this.shared.fog.enabled ? this.shared.fog.far : Infinity;
    this.firstDraws.startFrame(preloading);
    streamingBudget.startFrame(this.settings, preloading);
    this.pool.startFrame();
    this.streamer.update(eye);
    // The portal walk (wmo/wmo_portals.js) before the buildings and doodads use it.
    this.camera.camera.updateMatrixWorld();
    this.terrainRects = this.portalView.update(this.camera.camera, this.wmos.instances.values(), this.streamer);
    this.insideGroup = this.portalView.viewer;
    this.placements.request(eye, Math.max(this.settings.value('lod.wmo_preload_radius'),
      this.settings.value('lod.doodad_preload_radius')));
    this.placements.update();
    this.wmos.update(eye, this.camera.camera, fogFar);
    this.doodads.update(eye, fogFar);
    this.animate(interval / 1000);
    this.doodads.cull((position) => this.portalView.locateAt(position, this.wmos.instances.values(), this.streamer),
      (cull, position, radius) => this.portalView.doodadShown(cull, position, radius), this.wmos.version);
    this.spawnStore.request(eye, Math.max(this.settings.value('lod.marker_radius'),
      this.settings.value('lod.model_preload_radius')));
    this.spawnStore.update();
    this.spawns.update(eye, fogFar);
    this.spawns.cull((position) => this.portalView.locateAt(position, this.wmos.instances.values(), this.streamer),
      (cull, position, radius) => this.portalView.doodadShown(cull, position, radius), this.wmos.version);
    this.movementStore.update();
    this.paths.update(eye);   // after the spawns' culling: an NPC's path follows its creature
    this.modelTextures.update(this.settings);
    this.residency.enforce();
    // Firefox runs WebGL in another process and each paint waits for it: a smaller budget there.
    const uploadMb = this.settings.value(isFirefox() ? 'streaming.texture_upload_mb_firefox' : 'streaming.texture_upload_mb');
    this.pool.uploadSome(uploadMb * 1024 * 1024);
    this.pool.flush();
    this.sky.update({ camera: this.camera.camera, light: this.light,
      clock: this.playClock.only === null ? this.playClock : { playing: false, seconds: 0 },
      frameSeconds: Math.min(interval / 1000, MAX_FRAME_SECONDS), underWater: this.liquid !== CAMERA_LIQUID.none,
      lineOfSight: this.lineOfSight });
    const rendering = performance.now();
    this.gpuTimer.begin();
    this.render();
    this.gpuTimer.end();
    this.gpuTimer.poll();

    const ended = performance.now();
    this.stats.frame(interval, ended - started, ended - rendering);
  }
}

// The KTX2 URL (gpu_textures step) of a texture PNG URL (textures step), or null when the cache has no
// gpu_textures step or the URL is not a texture of the textures step.
function gpuTextureUrl(catalog) {
  if (catalog.manifest.steps.gpu_textures === undefined) return () => null;
  const png = `${catalog.base('textures')}/`;
  const ktx = `${catalog.base('gpu_textures')}/`;
  return (url) => {
    const at = url.indexOf(png);
    if (at < 0 || !url.endsWith('.png')) return null;
    return `${url.slice(0, at)}${ktx}${url.slice(at + png.length, -'.png'.length)}.ktx2`;
  };
}
