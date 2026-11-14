// MDX animation tracks evaluated as the 0.5.3 client does (Engine/Source/Anim/Interp.cpp,
// Interp.h: SetSequenceIndices, ISetAnimTime, ISetAnimTimeConstSeq, Interpolate; Tempest:
// C4Quaternion Slerp, Squad; Anim/Transform.cpp: SetGlobalSequenceTime). One owner for every
// animated value: texture animations now, bones in 3.7b.
//
//   evaluateTrack(track, clock, fallback) -> value (array)
//     track   {interpolation, global_sequence, keys: [[time, value..., in tangent..., out tangent...]]}
//             (extractor/models/mdx.py), with `width` (1, 3 or 4) set by the caller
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
  const width = track.width;
  let keys;
  let time;
  let endTime;
  if (track.global_sequence >= 0) {
    const length = clock.globalLengths[track.global_sequence] || 0;
    keys = track.keys;
    time = length ? clock.globalTime % length : 0;
    endTime = length;
  } else {
    // The sequence's keys, cached on the track per sequence (bones evaluate every frame while playing).
    const cacheKey = clock.sequence.start * 100003 + clock.sequence.end;
    if (track.cachedFor !== cacheKey) {
      track.cachedFor = cacheKey;
      track.cachedKeys = track.keys.filter((key) => key[0] >= clock.sequence.start && key[0] <= clock.sequence.end);
    }
    keys = track.cachedKeys;
    time = clock.time;
    endTime = clock.sequence.end;
  }
  if (keys.length === 0) return fallback;
  if (keys.length === 1) return valueOf(keys[0], width, 0);
  let current = -1;
  for (let i = 0; i < keys.length; i += 1) if (keys[i][0] <= time) current = i;
  let past;
  if (current === -1) {
    past = time - keys[0][0];
    current = keys.length - 1;
    for (let i = 0; i < keys.length; i += 1) if (keys[i][0] <= endTime) current = i;
  } else {
    past = time - keys[current][0];
  }
  const next = current === keys.length - 1 ? 0 : current + 1;
  let gap = keys[next][0] - keys[current][0];
  if (gap < 0) gap += endTime;
  if (gap === 0 || track.interpolation === NONE) return valueOf(keys[current], width, 0);
  const t = past / gap;
  const a = keys[current];
  const b = keys[next];
  if (width === 4) {
    if (track.interpolation === LINEAR) return slerp(t, valueOf(a, 4, 0), valueOf(b, 4, 0));
    // Hermite: squad over the keys and their tangents (the client asserts bezier never occurs for rotations).
    return squad(t, valueOf(a, 4, 0), valueOf(a, 4, 2), valueOf(b, 4, 1), valueOf(b, 4, 0));
  }
  if (track.interpolation === LINEAR) return valueOf(a, width, 0).map((v, i) => v * (1 - t) + valueOf(b, width, 0)[i] * t);
  const rows = track.interpolation === SPLINE_HERMITE ? HERMITE : BEZIER;
  const c = rows.map(([c0, c1, c2, c3]) => ((c0 * t + c1) * t + c2) * t + c3);
  const p0 = valueOf(a, width, 0);
  const out = valueOf(a, width, 2);
  const into = valueOf(b, width, 1);
  const p1 = valueOf(b, width, 0);
  return p0.map((v, i) => v * c[0] + out[i] * c[1] + into[i] * c[2] + p1[i] * c[3]);
}

// part 0: the value, 1: the in tangent, 2: the out tangent.
function valueOf(key, width, part) {
  const start = 1 + part * width;
  return key.slice(start, start + width);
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
  const [tx, ty] = animation.translation ? evaluateTrack(withWidth(animation.translation, 3), clock, [0, 0, 0]) : [0, 0];
  const [sx, sy] = animation.scale ? evaluateTrack(withWidth(animation.scale, 3), clock, [1, 1, 1]) : [1, 1];
  const [x, y, z, w] = animation.rotation ? evaluateTrack(withWidth(animation.rotation, 4), clock, [0, 0, 0, 1])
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

function withWidth(track, width) {
  if (track.width === undefined) track.width = width;
  return track;
}

export function hasStand(meta) {
  return (meta.sequences || []).some(([name]) => name.toLowerCase().startsWith('stand'));
}

// The still clock: the start of the first Stand sequence (else the first), global sequences at 0.
export function stillClock(meta) {
  const list = meta.sequences || [];
  const stand = list.find(([name]) => name.toLowerCase().startsWith('stand')) || list[0];
  const sequence = stand ? { start: stand[1], end: stand[2] } : { start: 0, end: 0 };
  return { sequence, time: sequence.start, globalLengths: meta.globalSequences || [], globalTime: 0 };
}

// The clock while playing: the still sequence (Stand, else the first) looping from its start, `phase` (0..1) of a
// loop ahead, global sequences at the elapsed time (they loop by their own lengths). standOnly (game objects):
// only a Stand sequence loops; without one the sequence stays at its still time and only global sequences run.
export function playClock(meta, seconds, phase = 0, standOnly = false) {
  const still = stillClock(meta);
  const loops = !standOnly || hasStand(meta);
  const length = loops ? still.sequence.end - still.sequence.start : 0;
  const ms = seconds * 1000 + phase * Math.max(length, 0);
  const time = length > 0 ? still.sequence.start + (ms % length) : still.sequence.start;
  return { sequence: still.sequence, time, globalLengths: still.globalLengths, globalTime: ms };
}
