// Owner of the 3D view: the WebGL renderer, the scene and the frame loop.
// Builds the parts top-down and hands each frame to them in order:
//
//   camera -> minimap -> light at the camera -> shared uniforms -> terrain streaming -> sky -> render -> stats
//
// Colour: the client lights and blends in its own (gamma) colour space, and
// lights.lit colours are meant for that, so three.js colour management is
// off and nothing is converted on output.

import { ColorManagement, LinearSRGBColorSpace, Scene, WebGLRenderer } from 'three';
import { FlyCamera } from '../camera/fly_camera.js';
import { DayLight } from '../lights/day_light.js';
import { SkyDome } from '../lights/sky_dome.js';
import { MinimapView } from '../minimap/minimap_view.js';
import { GpuMemory } from '../stats/gpu_memory.js';
import { GpuTimer } from '../stats/gpu_timer.js';
import { StatsBox } from '../stats/stats_box.js';
import { TerrainStreamer } from '../streaming/terrain_streamer.js';
import { LoaderPool } from '../workers/loader_pool.js';
import { TILE_SIZE } from './coordinates.js';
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
    this.memory = new GpuMemory();
    this.shared = new SceneUniforms();
    this.dayLight = new DayLight();
    this.dayLight.setMap(map.lights);
    this.camera = new FlyCamera(this.canvas, settings, start);
    this.sky = new SkyDome(this.shared.uniforms);
    this.scene.add(this.sky.mesh);
    this.streamer = new TerrainStreamer({
      scene: this.scene, loader, catalog, map, settings, shared: this.shared, memory: this.memory,
    });
    this.gpuTimer = new GpuTimer(this.renderer.getContext());
    this.stats = new StatsBox(elements.stats, this.renderer, this.memory, loader, this.gpuTimer);
    this.stats.setStreamer(this.streamer);
    this.minimap = new MinimapView(elements.minimap, settings, loader, {
      baseUrl: catalog.base('minimap'), index: catalog.minimap, mapKey: map.key, tiles: map.minimapTiles,
    });
    this.lastFrame = null;
    this.applySettings();
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.resize();
  }

  // Every setting is live: called with the changed keys whenever the settings change.
  applySettings() {
    const value = (key) => this.settings.value(key);
    this.camera.applySettings();
    this.minimap.applySettings();
    this.streamer.applySettings();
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
    this.streamer.update({ x: world.x, y: world.y, z: world.z, forward: this.camera.forward() });
    this.sky.follow(this.camera.camera);
    this.gpuTimer.begin();
    this.renderer.render(this.scene, this.camera.camera);
    this.gpuTimer.end();
    this.gpuTimer.poll();

    this.stats.frame(interval, performance.now() - started);
  }
}
