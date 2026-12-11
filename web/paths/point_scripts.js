// What a path point does besides stopping (step 4, path nodes): the emote it plays on arrival. alpha-core runs a
// point's script_id when the NPC gets there (creature_movement_scripts, app/spawns/creatures/waypoint_scripts.py);
// a one-row EMOTE script plays its emote and pauses the walk PAUSE seconds. Other scripts are shown, never changed.
//
//   const scripts = new PointScripts({ storeOf })    storeOf() -> the current map's movement tiles (movement/
//                                                     movement_store.js), whose documents carry {"scripts": {id:
//                                                     {emote, commands}}}
//   scripts.ready -> Promise                          the emote names (GET /api/emotes)
//   scripts.emoteOf(script) -> emote id | null        script: a point's 8th value, a script id or {emote} (a choice
//                                                     in the draft, written as the editor's emote script on save)
//   scripts.summary(script) -> {emote, commands} | null   null: not known yet (asked for; version grows when known)
//   scripts.name(emote) -> "Wave"                     the plain name (Emotes.dbc's animation, app/spawns/creatures/
//                                                     emotes.py)
//   scripts.animation(emote) -> "EmoteWave" | null    the model sequence the preview plays
//   scripts.oneOff -> [[id, name]]                    the emote dropdown's choices, by name
//   scripts.pauseSeconds                              how long alpha-core pauses the walk for an emote
//   scripts.version                                   grows when something new is known (views rebuild on it)

export class PointScripts {
  constructor({ storeOf }) {
    this.storeOf = storeOf;
    this.known = new Map();      // script id -> {emote, commands}
    this.asked = new Set();
    this.version = 0;
    this.oneOff = [];
    this.names = new Map();
    this.animations = {};
    this.pauseSeconds = 6;
    this.ready = fetch('/api/emotes').then((response) => response.json()).then((body) => {
      this.oneOff = body.one_off;
      for (const [id, name] of [...body.one_off, ...body.states]) this.names.set(id, name);
      this.animations = body.animations;
      this.pauseSeconds = body.pause_seconds;
      this.version += 1;
    }).catch(() => {});
    this.waiting = null;
  }

  emoteOf(script) {
    if (script !== null && typeof script === 'object') return script.emote;
    const found = this.summary(script);
    return found === null ? null : found.emote;
  }

  summary(script) {
    if (script !== null && typeof script === 'object') return { emote: script.emote, commands: 1 };
    if (!script) return { emote: null, commands: 0 };
    const id = Number(script);
    if (this.known.has(id)) return this.known.get(id);
    for (const tile of this.storeOf().tiles.values()) {
      const found = tile.document?.scripts?.[String(id)];
      if (found !== undefined) {
        this.known.set(id, found);
        return found;
      }
    }
    this.ask(id);
    return null;
  }

  name(emote) {
    return this.names.get(emote) ?? `emote ${emote}`;
  }

  animation(emote) {
    return this.animations[String(emote)] ?? null;
  }

  // Script ids not in a loaded tile (a path saved just now): asked for together, once.
  ask(id) {
    if (this.asked.has(id)) return;
    this.asked.add(id);
    if (this.waiting !== null) { this.waiting.add(id); return; }
    this.waiting = new Set([id]);
    setTimeout(() => {
      const ids = [...this.waiting];
      this.waiting = null;
      fetch(`/api/waypoint-scripts?ids=${ids.join(',')}`).then((response) => response.json()).then((body) => {
        for (const [key, value] of Object.entries(body.scripts || {})) this.known.set(Number(key), value);
        this.version += 1;
      }).catch(() => {});
    }, 50);
  }
}
