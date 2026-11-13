// Owner of the 3D view: the WebGL renderer, the scene and the frame loop.
// Builds the parts top-down and hands each frame to them in order:
//
//   camera -> minimap -> light at the camera -> shared uniforms -> terrain and WMO streaming
//   -> model textures -> memory budget -> sky -> render -> stats
//
// Colour: the client lights and blends in its own (gamma) colour space, and
// lights.lit colours are meant for that, so three.js colour management is
// off and nothing is converted on output.

import { ColorManagement, LinearSRGBColorSpace, Scene, WebGLRenderer } from 'three';
import { FlyCamera } from '../camera/fly_camera.js';
import { DayLight } from '../lights/day_light.js';
import { SkyDome } from '../lights/sky_dome.js';
import { createLiquidMaterials } from '../liquid/liquid_material.js';
import { ModelTextures } from '../models/model_textures.js';
import { MinimapView } from '../minimap/minimap_view.js';
import { GpuMemory } from '../stats/gpu_memory.js';
import { GpuTimer } from '../stats/gpu_timer.js';
import { StatsBox } from '../stats/stats_box.js';
import { LoadQueue } from '../streaming/load_queue.js';
import { Residency } from '../streaming/residency.js';
import { TerrainStreamer } from '../streaming/terrain_streamer.js';
import { WmoStreamer } from '../streaming/wmo_streamer.js';
import { WmoLightUniforms, wmoProgramVariants } from '../wmo/wmo_material.js';
import { LoaderPool } from '../workers/loader_pool.js';
import { TILE_SIZE } from './coordinates.js';
import { GpuUploader } from './gpu_uploader.js';
import { CLAMP, REPEAT, TexturePool } from './texture_pool.js';
import { MapCatalog } from './map_catalog.js';
import { SceneUniforms } from './scene_uniforms.js';

ColorManagement.enabled = false;

const MAX_FRAME_SECONDS = 0.25;     // a long pause (tab hidden) does not throw the camera far
const FAR_PLANE_MARGIN = TILE_SIZE * Math.SQRT2;   // a tile within the WDL distance may reach this much further

export class WorldView {
  // elements: {canvas, stats, minimap}; start: optional camera start overriding the settings (from the URL).
  static async create(elements, settings, start) {
    const workerUrl = new URL('../workers/loader_worker.js', import.meta.url);
    const loader = new LoaderPool(workerUrl, settings.value('streaming.decode_workers'));
    const catalog = await MapCatalog.load(loader);
    const mapId = start.map === undefined ? settings.value('world.start_map') : start.map;
    const map = await catalog.map(mapId);
    if (map === null) throw new Error(`map ${mapId} has no terrain in the cache`);
    const view = new WorldView(elements, settings, loader, catalog, map, start);
    await view.streamer.start();
    view.run();
    return view;
  }

  constructor(elements, settings, loader, catalog, map, start) {
    this.settings = settings;
    this.loader = loader;
    this.map = map;
    this.canvas = elements.canvas;
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.scene = new Scene();
    // The scene itself never moves. With matrixAutoUpdate on it marks itself changed every frame and
    // forces the matrix walk into every object, even the placed ones that opt out
    // (matrixWorldAutoUpdate = false): 10-14 ms per frame once Stormwind was in the scene.
    this.scene.matrixAutoUpdate = false;
    this.scene.updateMatrix();
    this.memory = new GpuMemory();
    this.shared = new SceneUniforms();
    this.dayLight = new DayLight();
    this.dayLight.setMap(map.lights);
    this.camera = new FlyCamera(this.canvas, settings, start);
    this.sky = new SkyDome(this.shared.uniforms);
    this.scene.add(this.sky.mesh);
    this.residency = new Residency(this.memory, settings);
    this.uploader = new GpuUploader(this.renderer);
    this.pool = new TexturePool(this.renderer, this.memory);
    // Pages for what a city like Stormwind needs, cleared at start-up (speed before memory):
    // terrain atlases, WDL minimaps and light maps (256 clamped), model textures by size and wrap.
    this.poolReserveMs = this.pool.reserve([
      [1056, CLAMP, CLAMP, false, 3], [256, CLAMP, CLAMP, true, 8], [256, REPEAT, REPEAT, true, 4],
      [128, REPEAT, REPEAT, true, 2], [64, REPEAT, REPEAT, true, 1], [32, REPEAT, REPEAT, true, 1],
      [128, CLAMP, CLAMP, true, 1], [64, CLAMP, CLAMP, true, 1], [32, CLAMP, CLAMP, true, 1],
      [64, REPEAT, CLAMP, true, 1], [128, REPEAT, CLAMP, true, 1], [256, REPEAT, CLAMP, true, 1],
      [512, REPEAT, REPEAT, true, 1],
    ]);
    this.wmoLight = new WmoLightUniforms();
    const liquidMaterials = createLiquidMaterials(this.shared.uniforms);
    const parts = { scene: this.scene, renderer: this.renderer, loader, catalog, map, settings, shared: this.shared, memory: this.memory,
      residency: this.residency, liquidMaterials, pool: this.pool };
    this.streamer = new TerrainStreamer(parts);
    this.modelTextures = new ModelTextures({
      loader, queue: new LoadQueue('model textures', 1), memory: this.memory, residency: this.residency,
      pool: this.pool,
    });
    this.wmos = new WmoStreamer({ ...parts, wmoLight: this.wmoLight, textures: this.modelTextures });
    this.gpuTimer = new GpuTimer(this.renderer.getContext());
    this.stats = new StatsBox(elements.stats, this.renderer, this.memory, loader, this.gpuTimer);
    this.stats.setSources({ terrain: this.streamer, wmo: this.wmos, residency: this.residency,
      textures: this.modelTextures, pool: this.pool });
    this.minimap = new MinimapView(elements.minimap, settings, loader, {
      baseUrl: catalog.base('minimap'), index: catalog.minimap, mapKey: map.key, tiles: map.minimapTiles,
    });
    this.lastFrame = null;
    this.applySettings();
    this.warmPrograms = wmoProgramVariants(this.shared.uniforms, this.wmoLight);
    this.uploader.warmUp(this.warmPrograms.group, this.camera.camera);
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.resize();
  }

  // Every setting is live: called with the changed keys whenever the settings change.
  applySettings() {
    const value = (key) => this.settings.value(key);
    this.camera.applySettings();
    this.minimap.applySettings();
    this.streamer.applySettings();
    this.wmos.applySettings();
    this.wmoLight.apply(this.settings);
    this.loader.resize(value('streaming.decode_workers'));
    this.stats.setVisible(value('render.stats_box') === true);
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
    const loop = (now) => {
      requestAnimationFrame(loop);
      this.frame(now);
    };
    requestAnimationFrame(loop);
  }

  frame(now) {
    const cap = this.settings.value('render.fps_cap');
    if (this.lastFrame !== null && cap > 0 && now - this.lastFrame < 1000 / cap - 1) return;
    const interval = this.lastFrame === null ? 0 : now - this.lastFrame;
    this.lastFrame = now;
    const started = performance.now();

    this.camera.update(Math.min(interval / 1000, MAX_FRAME_SECONDS));
    const world = this.camera.world;
    this.minimap.follow(world, this.camera.facing);
    const light = this.dayLight.evaluate(world, this.settings.value('render.time_of_day'));
    this.shared.apply(light, this.settings);
    this.camera.setFar(this.farPlane());
    this.renderer.setClearColor(this.shared.fog.color);
    const eye = { x: world.x, y: world.y, z: world.z, forward: this.camera.forward() };
    this.streamer.update(eye);
    this.wmos.update(eye, this.camera.camera, this.shared.fog.enabled ? this.shared.fog.far : Infinity);
    this.modelTextures.update(this.settings);
    this.residency.enforce();
    this.sky.follow(this.camera.camera);
    const rendering = performance.now();
    this.gpuTimer.begin();
    this.renderer.render(this.scene, this.camera.camera);
    this.gpuTimer.end();
    this.gpuTimer.poll();

    const ended = performance.now();
    this.stats.frame(interval, ended - started, ended - rendering);
  }
}
