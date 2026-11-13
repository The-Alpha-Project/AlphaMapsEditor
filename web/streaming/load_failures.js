// Owner of the record of failed loads on this page: every LoadQueue reports
// here, with the file (the worker names it in its error message). The stats
// box lists the latest ones, so a failure can be reported by its path; each is
// also written to the console.
//
//   loadFailures.record(queueName, key, message)
//   loadFailures.count, loadFailures.recent     -> [{queue, key, message, at}], newest last

const KEEP = 8;

class LoadFailures {
  constructor() {
    this.count = 0;
    this.recent = [];
  }

  record(queue, key, message) {
    this.count += 1;
    this.recent.push({ queue, key, message, at: new Date().toISOString() });
    if (this.recent.length > KEEP) this.recent.shift();
    console.warn(`load failed: ${queue} ${key}: ${message}`);
  }
}

export const loadFailures = new LoadFailures();
