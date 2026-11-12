// GPU time per frame with EXT_disjoint_timer_query_webgl2, when the browser
// offers it. begin()/end() wrap the frame's rendering; results arrive a few
// frames later and poll() collects them without waiting on the GPU. Frames
// the driver marks disjoint (timing unreliable) are left out.

const MAX_PENDING = 8;   // more queries in flight than this and new frames are not timed

export class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.pending = [];
    this.running = null;
    this.sumMs = 0;
    this.count = 0;
  }

  get available() {
    return this.ext !== null;
  }

  begin() {
    if (this.ext === null || this.running !== null || this.pending.length >= MAX_PENDING) return;
    this.running = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.running);
  }

  end() {
    if (this.running === null) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.running);
    this.running = null;
  }

  poll() {
    if (this.ext === null) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length > 0) {
      const query = this.pending[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT);
      if (!disjoint) {
        this.sumMs += nanoseconds / 1e6;
        this.count += 1;
      }
      gl.deleteQuery(query);
      this.pending.shift();
    }
  }

  // Mean GPU milliseconds since the last take(), or null when nothing was measured.
  take() {
    const mean = this.count === 0 ? null : this.sumMs / this.count;
    this.sumMs = 0;
    this.count = 0;
    return mean;
  }
}
