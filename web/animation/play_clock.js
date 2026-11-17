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
//
// Settings: render.play_key (the key), render.play_mode ('loop': the key starts and stops; 'timed': it plays
// for render.play_seconds, then stops, which resets too), render.play_clocks (phase clocks per model).

export class PlayClock {
  constructor(settings) {
    this.settings = settings;
    this.playing = false;
    this.seconds = 0;
    this.left = Infinity;   // timed mode: seconds of play left
    this.changed = false;
    this.pressed = false;
    window.addEventListener('keydown', (event) => this.onKey(event));
  }

  onKey(event) {
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key !== this.settings.value('render.play_key')) return;
    this.pressed = true;
  }

  update(frameSeconds) {
    this.changed = false;
    if (this.pressed) {
      this.pressed = false;
      const timed = this.settings.value('render.play_mode') === 'timed';
      if (this.playing && !timed) {
        this.playing = false;
      } else {
        this.playing = true;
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
      this.changed = true;
    }
  }

  // The share of a loop the index-th of `count` clocks runs ahead (index 0 runs on time).
  phase(index, count) {
    return count <= 1 ? 0 : index / count;
  }
}
