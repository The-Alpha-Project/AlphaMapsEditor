// Owner of the loader Web Workers (loader_worker.js). request() hands a job
// to the worker with the fewest jobs in flight and resolves with its result.
// A worker runs many jobs at once (fetches wait on the network), so a few
// workers are enough; how many is the live setting streaming.decode_workers.
//
// The heavy jobs (CACHED_JOBS) go through the RAM tier (ram_tier.js): a result
// already decoded is answered from memory, and a request for a job already in
// flight shares its answer.

import { isFirefox } from '../renderer/browser.js';
import { RamTier } from './ram_tier.js';

const MAX_WORKERS = 8;
const CACHED_JOBS = new Set(['terrain', 'wdl', 'model', 'texture', 'texture2d', 'ktx2']);
const MB = 1024 * 1024;
// streaming.ram_budget_mb = 0 means automatic: what this browser holds per tab (measured, workers/ram_tier.js).
const AUTO_RAM_MB = { firefox: 32768, other: 8192 };

export function ramBudgetMb(setting) {
  if (setting > 0) return setting;
  return isFirefox() ? AUTO_RAM_MB.firefox : AUTO_RAM_MB.other;
}

export class LoaderPool {
  constructor(workerUrl, size, ramSetting = 0) {
    this.ram = new RamTier(ramBudgetMb(ramSetting) * MB);
    this.sharing = new Map();   // cache key -> promise of a job in flight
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

  // A heavy job's result from the RAM tier, or from a worker (and then kept); others always from a worker.
  request(job, args) {
    if (!CACHED_JOBS.has(job)) return this.dispatch(job, args);
    const key = `${job} ${JSON.stringify(args)}`;
    const cached = this.ram.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    let shared = this.sharing.get(key);
    if (shared === undefined) {
      shared = this.dispatch(job, args).then((result) => {
        this.ram.put(key, result);
        return result;
      }).finally(() => this.sharing.delete(key));
      this.sharing.set(key, shared);
    }
    return shared;
  }

  // setting: streaming.ram_budget_mb (0 = automatic for this browser).
  setRamBudget(setting) {
    this.ram.setBudget(ramBudgetMb(setting) * MB);
  }

  dispatch(job, args) {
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
