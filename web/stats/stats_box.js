// The stats box (setting render.stats_box): FPS, frame time, GPU time,
// draw calls, triangles, GPU memory and the load queues. Owns its element; reads the
// numbers from the renderer, GpuMemory and the streamer. The text refreshes
// twice a second; the latest numbers are also kept in `snapshot` (and on
// window.alphaMapsStats) for the headless screenshots.

const REFRESH_MS = 500;
const MB = 1024 * 1024;

export class StatsBox {
  constructor(element, renderer, memory, loader, gpuTimer) {
    this.element = element;
    this.renderer = renderer;
    this.gpuTimer = gpuTimer;
    this.memory = memory;
    this.loader = loader;
    this.streamer = null;
    this.frames = 0;
    this.frameTime = 0;         // ms between frames, summed over the refresh period
    this.cpuTime = 0;           // ms spent inside frame(), summed
    this.periodStart = performance.now();
    this.snapshot = {};
  }

  setStreamer(streamer) {
    this.streamer = streamer;
  }

  setVisible(visible) {
    this.element.hidden = !visible;
  }

  // After each rendered frame: interval since the last frame and the frame's own CPU time.
  frame(intervalMs, cpuMs) {
    this.frames += 1;
    this.frameTime += intervalMs;
    this.cpuTime += cpuMs;
    const now = performance.now();
    if (now - this.periodStart < REFRESH_MS) return;
    this.refresh(now - this.periodStart);
    this.periodStart = now;
    this.frames = 0;
    this.frameTime = 0;
    this.cpuTime = 0;
  }

  refresh(periodMs) {
    const render = this.renderer.info.render;
    const streaming = this.streamer === null ? null : this.streamer.stats();
    this.snapshot = {
      fps: (this.frames * 1000) / periodMs,
      frameMs: this.frames ? this.frameTime / this.frames : 0,
      cpuMs: this.frames ? this.cpuTime / this.frames : 0,
      gpuMs: this.gpuTimer.take(),   // null without EXT_disjoint_timer_query_webgl2
      drawCalls: render.calls,
      triangles: render.triangles,
      gpuMemoryMb: this.memory.total / MB,
      gpuByCategory: Object.fromEntries([...this.memory.categories].map(([name, bytes]) => [name, bytes / MB])),
      workers: this.loader.size,
      workerJobs: this.loader.inFlight,
      streaming,
    };
    window.alphaMapsStats = this.snapshot;
    if (!this.element.hidden) this.element.textContent = this.format(this.snapshot);
  }

  format(s) {
    const lines = [
      `FPS        ${s.fps.toFixed(0)}`,
      `Frametid   ${s.frameMs.toFixed(1)} ms (CPU ${s.cpuMs.toFixed(1)} ms)`,
      `GPU-tid    ${s.gpuMs === null ? (this.gpuTimer.available ? '…' : 'saknas') : `${s.gpuMs.toFixed(2)} ms`}`,
      `Ritanrop   ${s.drawCalls}`,
      `Trianglar  ${s.triangles.toLocaleString('sv-SE')}`,
      `GPU-minne  ${s.gpuMemoryMb.toFixed(0)} MB`,
    ];
    for (const [name, mb] of Object.entries(s.gpuByCategory)) lines.push(`  ${name.padEnd(17)}${mb.toFixed(1)} MB`);
    if (s.streaming !== null) {
      const t = s.streaming;
      lines.push(
        `Laddkö     fin ${t.fineQueued}+${t.fineActive} · WDL ${t.farQueued}+${t.farActive}`
          + ` · tex ${t.texturesQueued}+${t.texturesActive} · GPU ${t.attachWaiting}`,
        `Tiles      fin ${t.fineAttached} · WDL ${t.farAttached} · texturlager ${t.textureLayers}`,
        `Workers    ${s.workers} (${s.workerJobs} jobb)${t.failed ? ` · fel ${t.failed}` : ''}`,
      );
    }
    return lines.join('\n');
  }
}
