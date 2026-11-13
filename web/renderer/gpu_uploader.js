// Owner of the GPU warm-up at start-up: every shader program variant is
// drawn once into a 1 x 1 render target before the first frame, so it is
// compiled, linked and checked then (a driver finishes linking a program only
// at its first use: 39 ms for one WMO variant mid-flight, measured).
//
// New meshes are deliberately NOT pre-drawn here. In step 3.4 (measured on
// ANGLE/Vulkan, the flight benchmark into Stormwind): pre-drawing every mesh
// of a model as it loaded touched all of Stormwind's 1 400+ meshes and their
// texture pages at once and stalled one frame by 40-120 ms in every flight,
// even with a byte cap, a scissored draw in the main framebuffer or flushing
// written texture pages each frame. Letting meshes upload on their first
// visible draw, a few groups at a time as culling reveals them, gave worst
// frames of 11-18 ms over six flights. Textures no longer need a first draw
// either: they are layers of the TexturePool, written ahead.
//
//   uploader.warmUp(root, camera)     draw everything under root once, now (start-up)

import { WebGLRenderTarget } from 'three';

export class GpuUploader {
  constructor(renderer) {
    this.renderer = renderer;
    this.target = new WebGLRenderTarget(1, 1, { depthBuffer: true });
  }

  warmUp(root, camera) {
    const previousTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.target);
    root.traverse((object) => { if (object.isMesh) this.draw(object, camera); });
    this.renderer.setRenderTarget(previousTarget);
  }

  draw(mesh, camera) {
    const { visible, frustumCulled } = mesh;
    const parentVisible = [];
    for (let parent = mesh.parent; parent !== null; parent = parent.parent) {
      parentVisible.push([parent, parent.visible]);
      parent.visible = true;
    }
    mesh.visible = true;
    mesh.frustumCulled = false;
    this.renderer.render(mesh, camera);
    mesh.visible = visible;
    mesh.frustumCulled = frustumCulled;
    for (const [parent, wasVisible] of parentVisible) parent.visible = wasVisible;
  }
}
