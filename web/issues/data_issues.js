// The one log of data problems the renderer meets on this page (collected now for the data issues report in
// step 4: a list, later a view). Kept in memory only, each case once, so noting is cheap.
//
//   import { dataIssues } from '../issues/data_issues.js'
//   dataIssues.note(kind, key, detail)    kind: a fixed name below; key: what it is about; detail: plain data
//   dataIssues.list()                     [{kind, key, detail, at}] (also window.alphaMapsIssues())
//
// Kinds noted so far:
//   route_without_floor   a walker's route point with no floor from 1.5 yards above to 6 below it
//                         (movement/npc_walkers.js; key 'c<spawn id>', first spot only)
//   model_failed          a model that did not load (streaming/model_streamer.js; key its url)

const LIMIT = 5000;   // cases kept; more are counted only

class DataIssues {
  constructor() {
    this.cases = new Map();   // 'kind|key' -> case
    this.dropped = 0;
  }

  note(kind, key, detail = null) {
    const id = `${kind}|${key}`;
    if (this.cases.has(id)) return;
    if (this.cases.size >= LIMIT) { this.dropped += 1; return; }
    this.cases.set(id, { kind, key, detail, at: new Date().toISOString() });
  }

  list() {
    return [...this.cases.values()];
  }
}

export const dataIssues = new DataIssues();
if (typeof window !== 'undefined') window.alphaMapsIssues = () => dataIssues.list();
