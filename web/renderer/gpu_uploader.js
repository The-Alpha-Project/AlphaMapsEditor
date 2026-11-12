// Owner of getting new meshes onto the GPU before they are shown, a slice
// per frame, so a large building does not stall one frame. Each queued mesh
// is drawn once, alone, into a 1 x 1 render target: three.js then uploads its
// buffers and textures and compiles its program. The time per frame is the
// live setting streaming.attach_budget_ms; at least one mesh goes each frame.
// Shader programs are not compiled here: every variant is compiled and used
// once at start-up (warmUp), since a driver finishes linking a program only
// at its first use (39 ms for one WMO variant, measured), and three.js's
// compileAsync without KHR_parallel_shader_compile walks every material at
// once (27 ms for Stormwind).
//
//   uploader.warmUp(root)                             draw everything under root once, now (start-up)
//   const done = uploader.upload([meshes])            -> Promise resolved when all are on the GPU

import { WebGLRenderTarget } from 'three';

export class GpuUploader {
  constructor(renderer, settings) {
    this.renderer = renderer;
    this.settings = settings;
    this.target = new WebGLRenderTarget(1, 1, { depthBuffer: true });
    this.jobs = [];          // {meshes, next, resolve}
    this.pendingMeshes = 0;
    this.camera = null;      // the view's camera, from update()
  }

  get queued() {
    return this.pendingMeshes;
  }

  async upload(meshes) {
    if (meshes.length === 0) return;
    this.pendingMeshes += meshes.length;
    await new Promise((resolve) => this.jobs.push({ meshes, next: 0, resolve }));
  }

  // At start-up, before the first frame: every mesh under root drawn once, so its program is
  // compiled, linked and checked now rather than during a flight.
  warmUp(root, camera) {
    const previousTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.target);
    root.traverse((object) => { if (object.isMesh) this.draw(object, camera); });
    this.renderer.setRenderTarget(previousTarget);
  }

  // Once per frame, before the scene is rendered.
  update(camera) {
    this.camera = camera;
    if (this.jobs.length === 0) return;
    const budget = this.settings.value('streaming.attach_budget_ms');
    const started = performance.now();
    const previousTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.target);
    let done = 0;
    while (this.jobs.length > 0 && (done === 0 || performance.now() - started < budget)) {
      const job = this.jobs[0];
      this.draw(job.meshes[job.next], camera);
      job.next += 1;
      done += 1;
      this.pendingMeshes -= 1;
      if (job.next === job.meshes.length) {
        this.jobs.shift();
        job.resolve();
      }
    }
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
