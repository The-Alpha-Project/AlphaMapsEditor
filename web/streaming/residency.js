// Owner of when loaded things leave the GPU (docs/ARKITEKTUR.md: speed
// before memory). Streamers register what they have loaded and keep each
// entry's `wanted` flag current; nothing is released while GPU memory is
// within streaming.memory_budget_mb. Past it, entries that are not wanted go,
// the farthest first and, at equal distance, the least recently used.
//
//   residency.add(key, {wanted, distance, lastUsed, release})
//   residency.update(key, {wanted, distance, lastUsed})
//   residency.remove(key)          the owner released it itself
//   residency.enforce()            once per plan; returns how many were released

const MB = 1024 * 1024;

export class Residency {
  constructor(memory, settings) {
    this.memory = memory;
    this.settings = settings;
    this.entries = new Map();   // key -> {wanted, distance, lastUsed, release}
    this.released = 0;
  }

  get budgetBytes() {
    return this.settings.value('streaming.memory_budget_mb') * MB;
  }

  add(key, entry) {
    console.assert(!this.entries.has(key), 'resident twice', key);
    this.entries.set(key, { ...entry });
  }

  update(key, fields) {
    const entry = this.entries.get(key);
    if (entry !== undefined) Object.assign(entry, fields);
  }

  remove(key) {
    this.entries.delete(key);
  }

  enforce() {
    if (this.memory.total <= this.budgetBytes) return 0;
    const candidates = [...this.entries].filter(([, entry]) => !entry.wanted);
    candidates.sort(([, a], [, b]) => (b.distance - a.distance) || (a.lastUsed - b.lastUsed));
    let released = 0;
    for (const [key, entry] of candidates) {
      if (this.memory.total <= this.budgetBytes) break;
      this.entries.delete(key);
      entry.release();
      released += 1;
    }
    this.released += released;
    return released;
  }
}
