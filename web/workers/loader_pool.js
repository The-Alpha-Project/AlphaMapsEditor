// Owner of the loader Web Workers (loader_worker.js). request() hands a job
// to the worker with the fewest jobs in flight and resolves with its result.
// A worker runs many jobs at once (fetches wait on the network), so a few
// workers are enough; how many is the live setting streaming.decode_workers.

const MAX_WORKERS = 8;

export class LoaderPool {
  constructor(workerUrl, size) {
    this.workerUrl = workerUrl;
    this.workers = [];          // {worker, inFlight}
    this.retiring = new Set();  // workers removed by resize, closed when idle
    this.pending = new Map();   // job id -> {resolve, reject, entry}
    this.nextId = 1;
    this.slowestMessageMs = 0;  // longest time to receive one result on the main thread (unpacking event.data)
    this.slowestJob = '';
    this.resize(size);
  }

  get inFlight() {
    return this.pending.size;
  }

  get size() {
    return this.workers.length;
  }

  resize(size) {
    const wanted = Math.min(Math.max(1, Math.trunc(size)), MAX_WORKERS);
    while (this.workers.length < wanted) {
      const entry = { worker: new Worker(this.workerUrl, { type: 'module' }), inFlight: 0 };
      entry.worker.addEventListener('message', (event) => this.receive(entry, event));
      entry.worker.addEventListener('error', (event) => console.error('loader worker:', event.message));
      this.workers.push(entry);
    }
    while (this.workers.length > wanted) {
      const entry = this.workers.pop();
      this.retiring.add(entry);
      this.closeIfIdle(entry);
    }
  }

  request(job, args) {
    console.assert(this.workers.length > 0, 'loader pool has no workers');
    const entry = this.workers.reduce((best, candidate) => (candidate.inFlight < best.inFlight ? candidate : best));
    const id = this.nextId;
    this.nextId += 1;
    entry.inFlight += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, entry, job });
      entry.worker.postMessage({ id, job, args });
    });
  }

  // The browser unpacks a message when event.data is first read: that time is spent here.
  receive(entry, event) {
    const started = performance.now();
    const message = event.data;
    const spent = performance.now() - started;
    if (spent > this.slowestMessageMs) {
      this.slowestMessageMs = spent;
      this.slowestJob = this.pending.has(message.id) ? this.pending.get(message.id).job : '';
    }
    this.settle(entry, message);
  }

  settle(entry, message) {
    const job = this.pending.get(message.id);
    console.assert(job !== undefined, 'answer for an unknown job', message.id);
    this.pending.delete(message.id);
    entry.inFlight -= 1;
    if (message.error !== undefined) job.reject(new Error(message.error));
    else job.resolve(message.result);
    this.closeIfIdle(entry);
  }

  closeIfIdle(entry) {
    if (this.retiring.has(entry) && entry.inFlight === 0) {
      entry.worker.terminate();
      this.retiring.delete(entry);
    }
  }
}
