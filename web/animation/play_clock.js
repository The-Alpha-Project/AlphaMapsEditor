// The one clock for all motion (step 3.7 part 4). Everything stands still until the play key:
// liquids, texture animations, particles and the models' animations read this clock, and while it is
// stopped they show their still pose (the start of Stand, liquid frame 1, particles as simulated on load).
//
//   const clock = new PlayClock(settings)
//   clock.update(frameSeconds)      once per frame: advances while playing, stops a timed play
//   clock.playing, clock.seconds    seconds of motion since play started (renderer/world_view.js resetMotion puts
//                                   it back to 0 when play stops: stopping resets everything to the data)
//   clock.changed                   true in a frame where playing started or stopped
//   clock.phase(index, count)       0..1: the share of a loop the index-th of `count` phase clocks runs ahead
//   clock.playOnly(key)             play only one NPC ('c<spawn id>'; path tools, keys.play_one): it walks, stops
//                                   and plays its emotes, the rest of the world stands still; again (or P): stop
//   clock.only                      that NPC's key while playing only it, else null
//
// Settings: render.play_key (the key, through the keymap: input/keymap.js), render.play_mode ('loop': the key starts and stops; 'timed': it plays
// for render.play_seconds, then stops, which resets too), render.play_clocks (phase clocks per model).

import { keymap } from '../input/keymap.js';

export class PlayClock {
  constructor(settings) {
    this.settings = settings;
    this.playing = false;
    this.seconds = 0;
    this.left = Infinity;   // timed mode: seconds of play left
    this.changed = false;
    this.pressed = false;
    this.only = null;
    this.nextOnly = null;
    keymap.on('view.play', () => { this.nextOnly = null; this.pressed = true; return true; });   // render.play_key (input/keymap.js)
  }

  update(frameSeconds) {
    this.changed = false;
    if (this.pressed) {
      this.pressed = false;
      const timed = this.settings.value('render.play_mode') === 'timed';
      if (this.playing && !timed) {
        this.playing = false;
        this.only = null;
      } else {
        this.playing = true;
        this.only = this.nextOnly;
        this.left = timed ? this.settings.value('render.play_seconds') : Infinity;
      }
      this.changed = true;
    }
    if (!this.playing) return;
    const step = Math.min(frameSeconds, 0.25);   // a stalled frame does not jump the world ahead
    this.seconds += step;
    this.left -= step;
    if (this.left <= 0) {
      this.playing = false;
      this.only = null;
      this.changed = true;
    }
  }

  playOnly(key) {
    this.nextOnly = this.playing ? null : key;
    this.pressed = true;
  }

  // The share of a loop the index-th of `count` clocks runs ahead (index 0 runs on time).
  phase(index, count) {
    return count <= 1 ? 0 : index / count;
  }
}
