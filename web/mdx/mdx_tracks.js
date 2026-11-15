// MDX animation tracks evaluated as the 0.5.3 client does (Engine/Source/Anim/Interp.cpp,
// Interp.h: SetSequenceIndices, ISetAnimTime, ISetAnimTimeConstSeq, Interpolate; Tempest:
// C4Quaternion Slerp, Squad; Anim/Transform.cpp: SetGlobalSequenceTime). One owner for every
// animated value: texture animations now, bones in 3.7b.
//
//   evaluateTrack(track, clock, fallback) -> value (array)
//     track   {interpolation, global_sequence, width, stride, offset, count, keys} (extractor/models/mdx.py
//             _Tracks): its keys are `count` rows of `stride` floats from `offset` in `keys`, a Float32Array
//             of all the model's tracks (bound by the loader worker, bindTracks): [time, value...,
//             in tangent..., out tangent...], in time order
//     clock   {sequence: {start, end}, time (absolute, inside the sequence), globalLengths, globalTime}
//
// The client's rules:
//   keys      a track on a global sequence uses all its keys at (elapsed mod length), 0 when the length is
//             0 (it never moves); otherwise only the keys inside the sequence's [start, end]: none there
//             gives the fallback, one holds
//   pair      the last key at or before the time and the next one, wrapping from the last to the first;
//             before the first key the pair is (last, first) and the time past is still counted from the
//             first key, as the client does
//   between   a key gap of 0 holds the key; none holds, linear lerps (slerp for rotations, the shorter
//             way), hermite and bezier blend with the keys' tangents (squad for hermite rotations)
//
//   textureMatrix(animation, clock) -> [a, b, c, d, e, f]: u' = a u + b v + c, v' = d u + e v + f

const HERMITE = [[2, -3, 0, 1], [1, -2, 1, 0], [1, -1, 0, 0], [-2, 3, 0, 0]];
const BEZIER = [[-1, 3, -3, 1], [3, -6, 3, 0], [-3, 3, 0, 0], [1, 0, 0, 0]];
const NONE = 0;
const LINEAR = 1;
const SPLINE_HERMITE = 2;

export function evaluateTrack(track, clock, fallback) {
  const { keys, offset, stride, width } = track;
  let first = 0;
  let last = track.count;   // the keys used: [first, last)
  let time;
  let endTime;
  if (track.global_sequence >= 0) {
    const length = clock.globalLengths[track.global_sequence] || 0;
    time = length ? clock.globalTime % length : 0;
    endTime = length;
  } else {
    // Only the keys inside the sequence's [start, end]; keys are in time order, so a range found by bisection.
    first = firstAtOrAfter(keys, offset, stride, track.count, clock.sequence.start);
    last = firstAfter(keys, offset, stride, track.count, clock.sequence.end);
    time = clock.time;
    endTime = clock.sequence.end;
  }
  const count = last - first;
  if (count <= 0) return fallback;
  const at = (index) => offset + (first + index) * stride;   // a used key's first float
  if (count === 1) return valueOf(keys, at(0), width, 0);
  // The last key at or before the time; before the first key the pair is (last key at or before the end, first).
  let current = firstAfter(keys, offset + first * stride, stride, count, time) - 1;
  let past;
  if (current === -1) {
    past = time - keys[at(0)];
    current = firstAfter(keys, offset + first * stride, stride, count, endTime) - 1;
    if (current === -1) current = count - 1;
  } else {
    past = time - keys[at(current)];
  }
  const next = current === count - 1 ? 0 : current + 1;
  const a = at(current);
  const b = at(next);
  let gap = keys[b] - keys[a];
  if (gap < 0) gap += endTime;
  if (gap === 0 || track.interpolation === NONE) return valueOf(keys, a, width, 0);
  const t = past / gap;
  if (width === 4) {
    if (track.interpolation === LINEAR) return slerp(t, valueOf(keys, a, 4, 0), valueOf(keys, b, 4, 0));
    // Hermite: squad over the keys and their tangents (the client asserts bezier never occurs for rotations).
    return squad(t, valueOf(keys, a, 4, 0), valueOf(keys, a, 4, 2), valueOf(keys, b, 4, 1), valueOf(keys, b, 4, 0));
  }
  const out = new Array(width);
  if (track.interpolation === LINEAR) {
    for (let i = 0; i < width; i += 1) out[i] = keys[a + 1 + i] * (1 - t) + keys[b + 1 + i] * t;
    return out;
  }
  const rows = track.interpolation === SPLINE_HERMITE ? HERMITE : BEZIER;
  const c = rows.map(([c0, c1, c2, c3]) => ((c0 * t + c1) * t + c2) * t + c3);
  for (let i = 0; i < width; i += 1) {
    out[i] = keys[a + 1 + i] * c[0] + keys[a + 1 + 2 * width + i] * c[1] + keys[b + 1 + width + i] * c[2]
      + keys[b + 1 + i] * c[3];
  }
  return out;
}

// The index of the first of `count` keys (rows of `stride` from `offset`) whose time is >= `time` (count: none).
function firstAtOrAfter(keys, offset, stride, count, time) {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (keys[offset + mid * stride] < time) low = mid + 1; else high = mid;
  }
  return low;
}

// The index of the first key whose time is > `time` (count: none).
function firstAfter(keys, offset, stride, count, time) {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (keys[offset + mid * stride] <= time) low = mid + 1; else high = mid;
  }
  return low;
}

// A key's part (0: the value, 1: the in tangent, 2: the out tangent) from its first float `at`.
function valueOf(keys, at, width, part) {
  const start = at + 1 + part * width;
  const value = new Array(width);
  for (let i = 0; i < width; i += 1) value[i] = keys[start + i];
  return value;
}

// Every track of a model (scene extras nodes and texture animations, glTF node extras' geoset tracks) bound to
// `keys`, the model's packed track floats (the scene extras' "tracks" accessor). In place.
export function bindTracks(json, keys) {
  const sceneExtras = (json.scenes[json.scene || 0] || {}).extras || {};
  const bind = (owner, names) => {
    for (const name of names) if (owner[name]) owner[name].keys = keys;
  };
  for (const node of sceneExtras.nodes || []) bind(node, ['translation', 'rotation', 'scale']);
  for (const animation of sceneExtras.texture_animations || []) bind(animation, ['translation', 'rotation', 'scale']);
  for (const node of json.nodes || []) if (node.extras) bind(node.extras, ['alpha_track', 'color_track']);
}

// A copy of one track with its own keys (offset 0), for sending a few tracks without the model's whole array.
export function ownTrack(track) {
  const length = track.count * track.stride;
  return { ...track, keys: track.keys.slice(track.offset, track.offset + length), offset: 0 };
}

function slerp(t, p, q) {
  let c = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3];
  let sign = 1;
  if (c < 0) { sign = -1; c = -c; }
  const s = Math.sqrt(Math.abs(1 - c * c));
  if (Math.abs(s) < 0.00000047683716) return p.slice();
  const angle = Math.atan2(s, c);
  const k0 = Math.sin((1 - t) * angle) / s;
  const k1 = (Math.sin(t * angle) / s) * sign;
  return p.map((v, i) => k1 * q[i] + k0 * v);
}

function squad(t, p, a, b, q) {
  return slerp(2 * t * (1 - t), slerp(t, p, q), slerp(t, a, b));
}

// Anim.cpp AnimateTextureMap: u, v moved by the translation, scaled about (0.5, 0.5), then turned about it.
export function textureMatrix(animation, clock) {
  const [tx, ty] = animation.translation ? evaluateTrack(animation.translation, clock, [0, 0, 0]) : [0, 0];
  const [sx, sy] = animation.scale ? evaluateTrack(animation.scale, clock, [1, 1, 1]) : [1, 1];
  const [x, y, z, w] = animation.rotation ? evaluateTrack(animation.rotation, clock, [0, 0, 0, 1])
    : [0, 0, 0, 1];
  // The rotation's 2 x 2 part in the uv plane (a row vector times the client's matrix is the usual rotation).
  const r00 = 1 - 2 * (y * y + z * z);
  const r01 = 2 * (x * y - z * w);
  const r10 = 2 * (x * y + z * w);
  const r11 = 1 - 2 * (x * x + z * z);
  // uv -> uv + t -> scaled about c -> turned about c.
  const ax = sx; const ay = sy;
  const bx = (tx - 0.5) * sx; const by = (ty - 0.5) * sy;   // S_c(uv + t) - c = S (uv + t - c)
  return [r00 * ax, r01 * ay, r00 * bx + r01 * by + 0.5,
    r10 * ax, r11 * ay, r10 * bx + r11 * by + 0.5];
}

// The still clock: the start of the first Stand sequence (else the first), global sequences at 0. rule: a game
// object's sequence (goSequence) at its start, or at its end when it is held there.
export function stillClock(meta, rule = null) {
  const list = meta.sequences || [];
  let chosen = list.find(([name]) => name.toLowerCase().startsWith('stand')) || list[0];
  let atEnd = false;
  if (rule !== null) {
    const go = goSequence(meta, rule);
    if (go.sequence !== null) { chosen = go.sequence; atEnd = go.mode === 'end'; }
  }
  const sequence = chosen ? { start: chosen[1], end: chosen[2] } : { start: 0, end: 0 };
  return { sequence, time: atEnd ? sequence.end : sequence.start, globalLengths: meta.globalSequences || [],
    globalTime: 0 };
}

// The clock while playing: the still sequence (Stand, else the first) looping from its start, `phase` (0..1) of a
// loop ahead, global sequences at the elapsed time (they loop by their own lengths). rule: a game object's
// (goSequence); a held sequence stays at its still time while global sequences run.
export function playClock(meta, seconds, phase = 0, rule = null) {
  const still = stillClock(meta, rule);
  const loops = rule === null || goSequence(meta, rule).mode === 'loop';
  const length = loops ? still.sequence.end - still.sequence.start : 0;
  const ms = seconds * 1000 + phase * Math.max(length, 0);
  const time = length > 0 ? still.sequence.start + (ms % length) : still.time;
  return { sequence: still.sequence, time, globalLengths: still.globalLengths, globalTime: ms };
}

// The clock of a walking or running unit: its Walk (else Run, else Stand) sequence looping at `rate` (speed / (the
// sequence's move speed x the model's scale), as the client's DetermineWalkRunTimeScale), `phase` of a loop
// ahead; global sequences at the elapsed time. The client falls back from a missing sequence the same way
// (Unit_C.cpp ChooseAnimation).
// Swimming (Unit_C.cpp: ANIM_STATE_SWIM -> ANIM_SWIM moving, ANIM_STATE_SWIM_IDLE -> ANIM_SWIMIDLE waiting): Swim,
// else Walk, else Run; SwimIdle at rate 1, else the Stand clock.
export function moveClock(meta, seconds, phase, motion, rate) {
  const chosen = moveSequence(meta, motion);
  if (chosen === null) return playClock(meta, seconds, phase);
  const length = chosen[2] - chosen[1];
  const ms = seconds * 1000;
  const time = length > 0 ? chosen[1] + ((ms * rate + phase * length) % length) : chosen[1];
  return { sequence: { start: chosen[1], end: chosen[2] }, time, globalLengths: meta.globalSequences || [],
    globalTime: ms };
}

// The move speed of the sequence moveClock plays (yards a second at scale 1), or 0.
export function moveSpeed(meta, motion) {
  const chosen = motion === 'swimidle' ? null : moveSequence(meta, motion);
  return chosen ? Math.abs(chosen[4] || 0) : 0;
}

// The sequence a moving unit plays for `motion` ('walk', 'run', 'swim', 'swimidle'), by name with the fallbacks
// above: [name, start, end, flags, move speed] or null.
function moveSequence(meta, motion) {
  const list = meta.sequences || [];
  const named = (word) => list.find(([full]) => full.trim().split(/\s+/)[0].toLowerCase() === word);
  if (motion === 'swimidle') return named('swimidle') || null;
  if (motion === 'swim') return named('swim') || named('walk') || named('run') || null;
  return (motion === 'run' ? named('run') || named('walk') : named('walk') || named('run')) || null;
}

// A game object's sequence as the 0.5.3 client picks it (WoW Object_C.cpp: every object starts on "Stand";
// GameObject_C.cpp CGGameObject_C_TypeAnimated: SetSequence, UpdateState, HandleAnimFinished, s_stateAnimInfo).
// Sequences are found by name (the first word: Stand, Closed, Open, Opened, ...). rule:
//   'stand'   types the client never switches (generic, binder, chair, camera, map objects): Stand, looping, or
//             played once and held at its end when it is NonLooping
//   'closed'  a state-driven type in the ready state (1): Closed, restarted whenever it ends; without it the
//             client plays Open backwards once and holds its start; without both, Stand restarted
//   'opened'  a state-driven type in the active state (0): Opened, restarted; else Open held at its end; else Stand
// -> {sequence: [name, start, end, flags] | null, mode: 'loop' | 'start' | 'end'}; no sequence: the still pose
// stays (stillClock's default) and only global sequences run.
export function goSequence(meta, rule) {
  const list = meta.sequences || [];
  const named = (name) => list.find(([full]) => full.trim().split(/\s+/)[0].toLowerCase() === name) || null;
  const stand = named('stand');
  if (rule === 'stand') return { sequence: stand, mode: stand && (stand[3] || 0) & 1 ? 'end' : 'loop' };
  const own = named(rule === 'opened' ? 'opened' : 'closed');
  if (own !== null) return { sequence: own, mode: 'loop' };
  const open = named('open');
  if (open !== null) return { sequence: open, mode: rule === 'opened' ? 'end' : 'start' };
  return { sequence: stand, mode: 'loop' };
}

// --- Animations by name, Stand variations and stand or emote states (step 3.8d) ---------------------------------
//
// The client groups a model's sequences by their name's first word, case aside ("Stand", "Stand - Var1",
// "Stand - Var 2": one animation, Stand); the shortest name is the primary, the earlier on a tie, the rest are its
// variations (Engine/Source/Anim/Interface.cpp: the sequence order). animationGroup(meta, word) ->
// {primary, variations} (sequence rows [name, start, end, flags, move speed, frequency, replay low, replay high])
// or null.
export function animationGroup(meta, word) {
  const wanted = word.toLowerCase();
  const members = (meta.sequences || []).filter(([name]) => firstWord(name) === wanted);
  if (members.length === 0) return null;
  let primary = members[0];
  for (const member of members) if (member[0].length < primary[0].length) primary = member;
  return { primary, variations: members.filter((member) => member !== primary) };
}

function firstWord(name) {
  return name.trim().split(/\s+/)[0].toLowerCase();
}

// A unit's Stand variations while playing, as the client picks them (Anim/Interface.cpp SetSeqFrequencies,
// Anim/Transform.cpp PickRandomSequence, RandomInRange, SetSequence; WoW Unit_C.cpp OnPickNextStandHandler):
//   chances   each sequence's frequency x 32767, rounded; the ones without (0) share what is left of 32767
//             equally with the primary, which always gets that share, whatever its own frequency
//   pick      a draw of rand() (0..32767) against the primary's chance, then each variation's in turn (the
//             last variation when the draw passes them all)
//   replay    when a sequence starts it is played 1 + low + (rand() >> 2) % (high - low) times (low when
//             high = low), then the next pick
// The client also picks at the start. Draws come from a generator seeded with `seed` (the client's rand() is
// one shared stream; see Deviations in ARKITEKTUR), so the same seed always gives the same schedule.
//   const schedule = new StandSchedule(group, seed)
//   schedule.at(ms) -> {sequence: {start, end}, time}
export class StandSchedule {
  constructor(group, seed) {
    this.members = [group.primary, ...group.variations];
    const chances = this.members.map((member) => Math.round((member[5] || 0) * 32767));
    const given = chances.slice(1).reduce((sum, chance) => sum + chance, 0);
    const missing = 1 + chances.slice(1).filter((chance) => chance === 0).length;
    const share = given < 0x7fff ? Math.floor((0x7fff - given) / missing) : 0;
    this.chances = chances.map((chance, index) => (index === 0 || chance === 0 ? share : chance));
    this.random = seeded(seed);
    this.segments = [];   // {from, until, member}: drawn as far as asked
    this.until = 0;
  }

  at(ms) {
    while (this.until <= ms) this.drawSegment();
    let low = 0;
    let high = this.segments.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.segments[mid].from <= ms) low = mid; else high = mid - 1;
    }
    const { from, member } = this.segments[low];
    const length = member[2] - member[1];
    const time = length > 0 ? member[1] + ((ms - from) % length) : member[1];
    return { sequence: { start: member[1], end: member[2] }, time };
  }

  drawSegment() {
    const member = this.members[this.pick()];
    const [low, high] = [member[6] || 0, member[7] || 0];
    const replays = high - low > 0 ? low + ((this.rand() >> 2) % (high - low)) : low;
    const length = Math.max(member[2] - member[1], MIN_SEGMENT_MS);
    this.segments.push({ from: this.until, until: this.until + length * (1 + replays), member });
    this.until += length * (1 + replays);
  }

  pick() {
    if (this.members.length === 1) return 0;
    let draw = this.rand();
    for (let index = 0; index < this.members.length; index += 1) {
      if (draw < this.chances[index]) return index;
      draw -= this.chances[index];
    }
    return this.members.length - 1;
  }

  rand() {
    return Math.floor(this.random() * 32768);   // the client's rand(): 0..32767
  }
}

const MIN_SEGMENT_MS = 33;   // a sequence of length 0 still takes a frame, so a schedule always moves on

// The clock of a standing unit's Stand while playing: its schedule's sequence at the elapsed time.
export function standClock(meta, seconds, schedule) {
  const ms = seconds * 1000;
  const { sequence, time } = schedule.at(ms);
  return { sequence, time, globalLengths: meta.globalSequences || [], globalTime: ms };
}

// A unit's stand or emote state as a sequence (step 3.8d): state {name (an animation's first word), mode}:
//   'loop'   the animation's primary looping from its start, `phase` of a loop ahead (an emote state replays
//            whenever it ends, as the client's GenericAnimEndHandler plays it again)
//   'end'    held at its end (Death for a dead unit)
// frozen: the pose before anything played: a loop at its start. -> clock, or null when the model lacks it.
export function stateClock(meta, seconds, phase, state, frozen = false) {
  const group = animationGroup(meta, state.name);
  if (group === null) return null;
  const [, start, end] = group.primary;
  const length = end - start;
  const ms = frozen ? 0 : seconds * 1000;
  let time = start;
  if (state.mode === 'end') time = end;
  else if (length > 0 && !frozen) time = start + ((ms + phase * length) % length);
  return { sequence: { start, end }, time, globalLengths: meta.globalSequences || [], globalTime: ms };
}

// An integer seed -> a generator of floats in [0, 1) (mulberry32).
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
