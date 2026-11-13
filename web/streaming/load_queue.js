// One load queue per kind of data (fine terrain, far terrain, textures).
// Owns which jobs wait and which run: at most `concurrency` run at once,
// the lowest priority value first. The streamer sets priorities and drops
// jobs that are no longer wanted; the queue never decides what is wanted.
// A failed job is counted here and recorded with its message in loadFailures.

import { loadFailures } from './load_failures.js';

export class LoadQueue {
  constructor(name, concurrency) {
    this.name = name;
    this.concurrency = concurrency;
    this.waiting = new Map();   // key -> {priority, start}
    this.running = new Set();   // keys
    this.failed = 0;
  }

  get queued() {
    return this.waiting.size;
  }

  get active() {
    return this.running.size;
  }

  setConcurrency(concurrency) {
    this.concurrency = Math.max(1, Math.trunc(concurrency));
    this.pump();
  }

  has(key) {
    return this.waiting.has(key) || this.running.has(key);
  }

  // start() returns a promise; it runs when a slot is free. A key already queued gets the new priority.
  enqueue(key, priority, start) {
    if (this.running.has(key)) return;
    this.waiting.set(key, { priority, start });
  }

  setPriority(key, priority) {
    const job = this.waiting.get(key);
    if (job !== undefined) job.priority = priority;
  }

  // Waiting jobs only; a running fetch finishes and its owner discards the result if unwanted.
  drop(key) {
    this.waiting.delete(key);
  }

  pump() {
    while (this.running.size < this.concurrency && this.waiting.size > 0) {
      let bestKey = null;
      let best = null;
      for (const [key, job] of this.waiting) {
        if (best === null || job.priority < best.priority) {
          bestKey = key;
          best = job;
        }
      }
      this.waiting.delete(bestKey);
      this.running.add(bestKey);
      best.start()
        .catch((error) => {
          this.failed += 1;
          loadFailures.record(this.name, bestKey, String(error.message || error));
        })
        .finally(() => {
          this.running.delete(bestKey);
          this.pump();
        });
    }
  }
}
