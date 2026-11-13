// Owner of the RAM tier between the GPU and the network: decoded worker
// results (terrain tiles, far tiles, model buffers, texture mip chains) kept
// in this tab's memory after their first use, so data the GPU memory budget
// released comes back without a fetch or a decode. Least recently used first
// goes when the tier passes streaming.ram_budget_mb (live).
//
// Measured practical per-tab limits (one tab allocating 256 MB ArrayBuffers
// until it failed): Chromium 157 about 16 GB (the renderer's limit), Waterfox
// 6.6 more than the 48 GB tried. The default budget is automatic
// (streaming.ram_budget_mb = 0): 32 GB in Firefox-based browsers, 8 GB (half
// of the limit) in Chromium, leaving room for everything else in the tab.
//
// Results are shared, not copied: whoever receives one must only read it
// (geometry views, texture levels); no consumer writes into them.
//
//   tier.get(key) -> result | undefined        tier.put(key, result)
//   tier.setBudget(bytes)                      tier.bytes, tier.hits, tier.misses, tier.size

export class RamTier {
  constructor(budgetBytes) {
    this.budget = budgetBytes;
    this.entries = new Map();   // key -> {result, bytes}, in least recently used order
    this.bytes = 0;
    this.hits = 0;
    this.misses = 0;
  }

  get size() {
    return this.entries.size;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    this.entries.delete(key);   // most recently used goes last
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.result;
  }

  put(key, result) {
    const bytes = resultBytes(result);
    if (bytes > this.budget) return;
    const old = this.entries.get(key);
    if (old !== undefined) this.bytes -= old.bytes;
    this.entries.delete(key);
    this.entries.set(key, { result, bytes });
    this.bytes += bytes;
    this.trim();
  }

  setBudget(bytes) {
    this.budget = bytes;
    this.trim();
  }

  trim() {
    for (const [key, entry] of this.entries) {
      if (this.bytes <= this.budget) break;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
    }
  }
}

// The bytes a result holds: its typed arrays and buffers, a few levels deep, and its strings.
function resultBytes(value, depth = 0) {
  if (value === null || value === undefined || depth > 4) return 0;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (typeof value === 'string') return value.length * 2;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + resultBytes(item, depth + 1), 0);
  if (typeof value === 'object') {
    let sum = 0;
    for (const item of Object.values(value)) sum += resultBytes(item, depth + 1);
    return sum;
  }
  return 0;
}
