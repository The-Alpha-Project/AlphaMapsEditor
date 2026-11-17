// The stats box: FPS, frame time, GPU time, draw calls, triangles, GPU
// memory, the load queues and the camera position. render.stats_box says
// whether it shows at page load and whenever that setting changes;
// render.stats_toggle_key (I) shows and hides it on this page only. Owns its element; reads the
// numbers from the renderer, GpuMemory and the streamer. The text refreshes
// twice a second; the latest numbers are also kept in `snapshot` (and on
// window.alphaMapsStats) for the headless screenshots. Its text can be selected and copied (Ctrl+C): it is not
// written again while the pointer is over it or a selection is inside it (the numbers keep being measured).

import { loadFailures } from '../streaming/load_failures.js';

const REFRESH_MS = 500;
const MB = 1024 * 1024;

export class StatsBox {
  constructor(element, renderer, memory, loader, gpuTimer) {
    this.element = element;
    this.renderer = renderer;
    this.gpuTimer = gpuTimer;
    this.memory = memory;
    this.loader = loader;
    this.sources = null;   // {terrain, wmo, residency, textures, pool}
    this.frames = 0;
    this.frameTime = 0;         // ms between frames, summed over the refresh period
    this.cpuTime = 0;           // ms spent inside frame(), summed
    this.renderTime = 0;        // of which in renderer.render (three.js: culling, sorting, draw calls)
    this.worstFrame = 0;        // longest interval in the period
    this.periodStart = performance.now();
    this.snapshot = {};
    this.settingVisible = undefined;
    this.camera = null;
  }

  setSources(sources) {
    this.sources = sources;
  }

  // The setting's value: applied when it changes (other settings changing leave the key's choice alone).
  applySetting(visible) {
    if (visible === this.settingVisible) return;
    this.settingVisible = visible;
    this.element.hidden = !visible;
  }

  // The toggle key: settings.value(key) of render.stats_toggle_key, read when pressed.
  listen(settings) {
    window.addEventListener('keydown', (event) => {
      const tag = event.target && event.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.repeat) return;
      if (event.key.toLowerCase() !== String(settings.value('render.stats_toggle_key')).toLowerCase()) return;
      this.element.hidden = !this.element.hidden;
      if (!this.element.hidden && this.snapshot.fps !== undefined) this.element.textContent = this.format(this.snapshot);
    });
  }

  // Being read or copied: the pointer over it, or a selection inside it.
  held() {
    if (this.element.matches(':hover')) return true;
    const selection = window.getSelection();
    return selection !== null && !selection.isCollapsed && this.element.contains(selection.anchorNode);
  }

  // The camera, so a place can be reported and opened again (/#x=...&y=...&z=...&facing=...&pitch=...).
  setCamera(camera) {
    this.camera = camera;
  }

  // After each rendered frame: interval since the last frame and the frame's own CPU time.
  frame(intervalMs, cpuMs, renderMs) {
    this.frames += 1;
    this.frameTime += intervalMs;
    this.cpuTime += cpuMs;
    this.renderTime += renderMs;
    this.worstFrame = Math.max(this.worstFrame, intervalMs);
    const now = performance.now();
    if (now - this.periodStart < REFRESH_MS) return;
    this.refresh(now - this.periodStart);
    this.periodStart = now;
    this.frames = 0;
    this.frameTime = 0;
    this.cpuTime = 0;
    this.renderTime = 0;
    this.worstFrame = 0;
  }

  refresh(periodMs) {
    const render = this.renderer.info.render;
    const sources = this.sources;
    const streaming = sources === null ? null : sources.terrain.stats();
    const wmo = sources === null ? null : sources.wmo.stats();
    const doodads = sources === null ? null : sources.doodads.stats();
    const spawns = sources === null ? null : sources.spawns.stats();
    this.snapshot = {
      fps: (this.frames * 1000) / periodMs,
      frameMs: this.frames ? this.frameTime / this.frames : 0,
      cpuMs: this.frames ? this.cpuTime / this.frames : 0,
      renderCpuMs: this.frames ? this.renderTime / this.frames : 0,
      worstFrameMs: this.worstFrame,
      gpuMs: this.gpuTimer.take(),   // null without EXT_disjoint_timer_query_webgl2
      drawCalls: render.calls,
      triangles: render.triangles,
      gpuMemoryMb: this.memory.total / MB,
      gpuByCategory: Object.fromEntries([...this.memory.categories].map(([name, bytes]) => [name, bytes / MB])),
      workers: this.loader.size,
      workerJobs: this.loader.inFlight,
      streaming,
      wmo,
      doodads,
      spawns,
      released: sources === null ? 0 : sources.residency.released,
      modelTextures: sources === null ? 0 : sources.textures.count,
      budgetMb: sources === null ? 0 : sources.residency.budgetBytes / MB,
      poolMb: sources === null ? 0 : sources.pool.allocatedBytes / MB,
      poolPages: sources === null ? 0 : sources.pool.pageCount,
      ramMb: this.loader.ram.bytes / MB,
      ramBudgetMb: this.loader.ram.budget / MB,
      ramEntries: this.loader.ram.size,
      ramHits: this.loader.ram.hits,
      ramMisses: this.loader.ram.misses,
      failures: loadFailures.recent.map((failure) => `${failure.queue}: ${failure.message}`),
    };
    window.alphaMapsStats = this.snapshot;
    if (!this.element.hidden && !this.held()) this.element.textContent = this.format(this.snapshot);
  }

  format(s) {
    const lines = [
      `FPS         ${s.fps.toFixed(0)}`,
      `Frame time  ${s.frameMs.toFixed(1)} ms, longest ${s.worstFrameMs.toFixed(1)} ms`,
      `CPU         ${s.cpuMs.toFixed(2)} ms (rendering ${s.renderCpuMs.toFixed(2)} ms)`,
      `GPU time    ${s.gpuMs === null ? (this.gpuTimer.available ? '…' : 'not available') : `${s.gpuMs.toFixed(2)} ms`}`,
      `Draw calls  ${s.drawCalls}`,
      `Triangles   ${s.triangles.toLocaleString('en-US')}`,
      `GPU memory  ${s.gpuMemoryMb.toFixed(0)} of ${s.budgetMb.toFixed(0)} MB (released ${s.released})`,
    ];
    for (const [name, mb] of Object.entries(s.gpuByCategory)) lines.push(`  ${name.padEnd(18)}${mb.toFixed(1)} MB`);
    if (s.streaming !== null) {
      const t = s.streaming;
      const failed = t.failed + s.wmo.failed + s.doodads.failed + s.spawns.failed + s.spawns.failedTiles;
      lines.push(
        `Load queue  fine ${t.fineQueued}+${t.fineActive} · WDL ${t.farQueued}+${t.farActive}`
          + ` · tex ${t.texturesQueued}+${t.texturesActive} · GPU ${t.attachWaiting}`,
        `Tiles       fine ${t.fineAttached} · WDL ${t.farAttached} · texture layers ${t.textureLayers}`,
        `WMO         ${s.wmo.models} models · ${s.wmo.shown}/${s.wmo.placements} shown · queue ${s.wmo.queued}+${s.wmo.active}`
          + ` · building ${s.wmo.building}`,
        `Doodads     ${s.doodads.models} models · ${s.doodads.shown}/${s.doodads.instances} shown`
          + ` · queue ${s.doodads.queued}+${s.doodads.active} · building ${s.doodads.building}`,
        `Spawns      ${s.spawns.creatures} NPC · ${s.spawns.gameobjects} GO in ${s.spawns.tiles} tiles · `
          + `${s.spawns.models} models · ${s.spawns.shown} drawn · ${s.spawns.markers} markers`
          + ` · queue ${s.spawns.queued}+${s.spawns.active}`,
        `RAM tier    ${s.ramMb.toFixed(0)} of ${s.ramBudgetMb.toFixed(0)} MB · ${s.ramEntries} results`
          + ` · hits ${s.ramHits}, misses ${s.ramMisses}`,
        `Tex. pool   ${s.poolPages} pages, ${s.poolMb.toFixed(0)} MB allocated · model textures ${s.modelTextures}`,
        `Workers     ${s.workers} (${s.workerJobs} jobs)${failed ? ` · failed ${failed}` : ''}`,
      );
    }
    for (const failure of loadFailures.recent.slice(-3)) {
      lines.push(`Failed      ${failure.queue}: ${failure.message}`);
    }
    if (this.camera !== null) {
      const { x, y, z } = this.camera.world;
      const facing = ((this.camera.facing % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      lines.push(`Camera      #x=${x.toFixed(1)}&y=${y.toFixed(1)}&z=${z.toFixed(1)}`
        + `&facing=${facing.toFixed(2)}&pitch=${this.camera.pitch.toFixed(2)}`);
    }
    return lines.join('\n');
  }
}
