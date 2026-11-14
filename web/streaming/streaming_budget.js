// The one budget for streaming work per frame (step 3.6): attaching terrain tiles, building and placing WMOs,
// planning, writing and building doodad and spawn models. Each streamer used to have streaming.attach_budget_ms
// of its own; entering Stormwind they added up (10-15 ms of the page's own work in a slow frame, measured).
// Now they share it: each takes what is left this frame and says what it spent; a streamer always gets at
// least MIN_MS, so none stands still while another is busy.
//
//   import { streamingBudget } from './streaming_budget.js'
//   streamingBudget.startFrame(settings, preloading)   once per frame, before the streamers (renderer/world_view.js)
//   const ms = streamingBudget.grant()      the time this streamer may spend now
//   streamingBudget.spend(ms)               what it spent
//   streamingBudget.spent                   this frame's total (stats)

const MIN_MS = 0.5;

class StreamingBudget {
  constructor() {
    this.left = 4;
    this.spent = 0;
  }

  // preloading: the start-up preload runs (renderer/start_preload.js): streaming.preload_budget_ms instead.
  startFrame(settings, preloading = false) {
    this.left = settings.value(preloading ? 'streaming.preload_budget_ms' : 'streaming.attach_budget_ms');
    this.spent = 0;
  }

  grant() {
    return Math.max(this.left, MIN_MS);
  }

  spend(ms) {
    this.left -= ms;
    this.spent += ms;
  }
}

export const streamingBudget = new StreamingBudget();
