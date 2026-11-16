// PROTOTYPE (step 4 assessment, not a finished layer): a live top-down minimap for instances without client
// images. Off by default ("Live top-down (prototype)" in the menu). A few times a second the page's own renderer
// draws the loaded WMO buildings from straight above (orthographic, SIZE_YARDS square around the camera) into
// an offscreen target, cut by the camera's depth range from CLIP_ABOVE yards over the camera's floor to
// CLIP_BELOW under it, so only the current floor shows (the WMO shaders ignore three's clipping planes); the
// pixels are read back and drawn on the minimap like a building map. Doodads, units and terrain are left out. Cost per refresh is kept in prototype.stats (render, read back) for the bench.
//
//   registerTopDownPrototype(layers) -> prototype

import { Color, OrthographicCamera, WebGLRenderTarget } from 'three';

const SIZE_PX = 512;
const SIZE_YARDS = 160;
const CLIP_ABOVE = 2.5;     // yards over the floor kept: the floor and the foot of its walls
const CLIP_BELOW = 6;       // yards under it kept (ramps, steps); lower floors are cut away
const LOOK_FROM = 60;       // yards above the floor the camera looks down from
const REFRESH_MS = 250;
const TOPDOWN_LAYER = 30;   // three.js layer the drawn meshes are put on for the render
const CONTINENTS = [0, 1];

export function registerTopDownPrototype(layers) {
  const prototype = new TopDown(layers);
  layers.register({ id: 'orientation.topdown', group: 'Orientation', label: 'Live top-down (prototype)',
    initial: false, order: -9, version: () => prototype.count, draw: (frame) => prototype.draw(frame) });
  return prototype;
}

class TopDown {
  constructor(owner) {
    this.owner = owner;
    this.count = 0;
    this.snapshot = null;   // {canvas, x, y} world centre
    this.stats = [];        // [{renderMs, readMs}]
    this.target = null;
    this.camera = new OrthographicCamera(-SIZE_YARDS / 2, SIZE_YARDS / 2, SIZE_YARDS / 2, -SIZE_YARDS / 2, 0.1, 400);
    this.camera.up.set(0, 0, -1);   // north (game +x = three -z) up
    this.camera.layers.set(TOPDOWN_LAYER);
    this.pixels = new Uint8Array(SIZE_PX * SIZE_PX * 4);
    this.canvas = document.createElement('canvas');
    this.canvas.width = SIZE_PX;
    this.canvas.height = SIZE_PX;
    setInterval(() => this.refresh(), REFRESH_MS);
  }

  refresh() {
    const owner = this.owner;
    const world = owner.world;
    if (owner.option('orientation.topdown') !== true || owner.view === null || world.switching) return;
    if (world.map.ids.some((id) => CONTINENTS.includes(id))) return;
    const renderer = world.renderer;
    if (this.target === null) this.target = new WebGLRenderTarget(SIZE_PX, SIZE_PX);
    const eye = world.camera.camera.position;
    const floor = world.portalView.floorAt(eye, world.wmos.instances.values(), world.streamer, 40);
    const floorY = floor === null ? eye.y - 1.5 : floor;
    this.camera.position.set(eye.x, floorY + LOOK_FROM, eye.z);
    this.camera.lookAt(eye.x, floorY, eye.z);
    this.camera.updateMatrixWorld();
    // Every mesh of the loaded buildings on the render's layer and shown (portal culling hides some).
    const restore = [];
    for (const instance of world.wmos.instances.values()) {
      if (!instance.group) continue;
      instance.group.traverse((object) => {
        restore.push([object, object.visible]);
        object.visible = true;
        object.layers.enable(TOPDOWN_LAYER);
      });
    }
    const started = performance.now();
    const clearColor = renderer.getClearColor(new Color());
    const clearAlpha = renderer.getClearAlpha();
    const fog = world.shared.uniforms.uFogEnabled;   // no fog from 60 yards up
    const fogWas = fog.value;
    fog.value = 0.0;
    // The cut is the camera's own depth range: the WMO shaders ignore three's clipping planes.
    this.camera.near = LOOK_FROM - CLIP_ABOVE;
    this.camera.far = LOOK_FROM + CLIP_BELOW;
    this.camera.updateProjectionMatrix();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x0c1620, 1);
    renderer.clear();
    renderer.render(world.scene, this.camera);
    const rendered = performance.now();
    renderer.readRenderTargetPixels(this.target, 0, 0, SIZE_PX, SIZE_PX, this.pixels);
    const read = performance.now();
    renderer.setRenderTarget(null);
    renderer.setClearColor(clearColor, clearAlpha);
    fog.value = fogWas;
    for (const [object, visible] of restore) {
      object.visible = visible;
      object.layers.disable(TOPDOWN_LAYER);
    }
    // Rows come bottom up.
    const image = new ImageData(SIZE_PX, SIZE_PX);
    const row = SIZE_PX * 4;
    for (let y = 0; y < SIZE_PX; y += 1) {
      image.data.set(this.pixels.subarray((SIZE_PX - 1 - y) * row, (SIZE_PX - y) * row), y * row);
    }
    this.canvas.getContext('2d').putImageData(image, 0, 0);
    const done = performance.now();
    this.snapshot = { x: -eye.z, y: -eye.x };
    this.stats.push({ renderMs: rendered - started, readMs: read - rendered, copyMs: done - read });
    this.count += 1;
    owner.redraw();
  }

  draw(frame) {
    if (this.snapshot === null) return;
    const half = SIZE_YARDS / 2;
    const { x, y } = this.snapshot;
    // The image's top left is north-west (game +x, +y), its right edge east (-y), its bottom south (-x).
    const [ox, oy] = frame.toScreen(x + half, y + half);
    const [rx, ry] = frame.toScreen(x + half, y - half);
    const [dx, dy] = frame.toScreen(x - half, y + half);
    const context = frame.context;
    context.transform((rx - ox) / SIZE_PX, (ry - oy) / SIZE_PX, (dx - ox) / SIZE_PX, (dy - oy) / SIZE_PX, ox, oy);
    context.drawImage(this.canvas, 0, 0);
  }
}
