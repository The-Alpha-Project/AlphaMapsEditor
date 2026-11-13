// One MDX particle emitter (PRE2) simulated as the 0.5.3 client does
// (Engine/Source/Services/ParticleSystem2.cpp, ParticleEmitters.cpp,
// ParticleMisc.cpp; Model/MdlParticleEmitter2.cpp, ModelAnim.cpp), in the
// model's own axes (x forward, y left, z up) with the model standing still.
// The emitter (GLB scene extras, extractor/models/mdx.py) gives its values
// at the still pose.
//
//   const simulation = new ParticleSimulation(emitter, seed)
//   simulation.run(seconds)          steps of at most 1/30 s (the client's steps are at most 0.1 s)
//   simulation.snapshot()            -> particles as drawn now (see below)
//
// The client's rules, as followed here:
//   emitter space   the node's pivot, turned a quarter turn about z (UpdateEmitters)
//   emission        rate per second (particleDensity 1.0), at most life x rate x 1.15 alive; what could
//                   not be emitted while that many are alive is emitted as soon as one dies
//   plane (1)       born on a width x length rectangle; moving at speed (+- variation) within latitude
//                   of straight up, turned by up to longitude about it, or away from (0, 0, z source)
//   sphere (2)      born at width .. length from the centre within latitude / longitude, moving outward,
//                   away from (0, 0, z source), or straight up (flag 0x800000)
//   motion          wind while younger than the wind time, gravity pulls down along z, drag slows
//   keys            two segments, start -> middle (0 .. middle time) and middle -> end: colour, alpha,
//                   scale and the texture cell (cells advance repeat times over a segment)
//   twinkle         a fixed table of 128 random values, indexed by the particle and its age x fps,
//                   hides it (above on/off) or scales it (min .. max)
// Not done: spline emitters (left out by the extractor), the kill flag past the centre (it compares
// world positions in the client), following and inheriting the model's movement (the models stand still).

const MAX_STEP = 1 / 30;
const MIN_TAIL_SPEED = 0.00077160494;   // the client's squared 2D view speed below which a tail is a quad
export const FLAG = {
  UNLIT: 0x8000,
  SORT: 0x10000,
  UNFOGGED: 0x40000,
  MODEL_SPACE: 0x80000,
  INHERIT_SCALE: 0x100000,
  Z_VELOCITY_ONLY: 0x800000,
  TUMBLE_BOTH_WAYS: 0x1000000,
  TAIL_GROWS: 0x2000000,
  XY_QUADS: 0x8000000,
};
export const STYLE = { head: 0, tail: 1, both: 2 };
export { MIN_TAIL_SPEED };

export class ParticleSimulation {
  constructor(emitter, seed) {
    this.emitter = emitter;
    this.random = new Random(seed);
    this.table = Array.from({ length: 128 }, () => this.random.real());
    this.capacity = Math.max(1, Math.floor(emitter.life * emitter.rate * 1.15));
    this.alive = [];   // {slot, position: [x, y, z], velocity: [x, y, z], age}
    this.free = Array.from({ length: this.capacity }, (_, index) => this.capacity - 1 - index);
    this.pending = 0;
    this.keys = particleKeys(emitter);
  }

  run(seconds) {
    let left = seconds;
    while (left > 1e-6) {
      const step = Math.min(MAX_STEP, left);
      this.step(step);
      left -= step;
    }
  }

  // StepUpdate: emit, then age and move everything alive (the newborn too).
  step(elapsed) {
    const emitter = this.emitter;
    this.pending += emitter.rate * elapsed;
    let emitted = 0;
    for (let count = Math.floor(this.pending); count > 0 && this.free.length > 0; count -= 1) {
      this.alive.push(this.create(elapsed));
      emitted += 1;
    }
    this.pending -= emitted;
    const kept = [];
    for (const particle of this.alive) {
      particle.age += elapsed;
      if (particle.age < emitter.life) {
        this.move(particle, elapsed);
        kept.push(particle);
      } else {
        this.free.push(particle.slot);
      }
    }
    this.alive = kept;
  }

  create(elapsed) {
    const e = this.emitter;
    const r = this.random;
    const age = r.real() * elapsed;
    const speed = (r.reals() * e.variation + 1) * e.speed;
    let position;
    let velocity;
    if (e.type === 2) {   // sphere
      const radius = r.real() * (e.length - e.width) + e.width;
      const theta = r.reals() * e.latitude;
      const rho = r.reals() * e.longitude;
      const planar = Math.cos(theta);
      const direction = [Math.cos(rho) * planar, Math.sin(rho) * planar, Math.sin(theta)];
      position = direction.map((value) => value * radius);
      let toward = direction;
      if (e.zsource !== 0) toward = normalized([position[0], position[1], position[2] - e.zsource]);
      else if (e.flags & FLAG.Z_VELOCITY_ONLY) toward = [0, 0, 1];
      velocity = toward.map((value) => value * speed);
    } else {              // plane
      position = [r.reals() * e.width * 0.5, r.reals() * e.length * 0.5, 0];
      if (e.zsource === 0) {
        const latitude = r.reals() * e.latitude;
        const turn = r.reals() * e.longitude;
        const radial = Math.sin(latitude) * speed;
        velocity = [Math.cos(turn) * radial, Math.sin(turn) * radial, Math.cos(latitude) * speed];
      } else {
        velocity = normalized([position[0], position[1], position[2] - e.zsource]).map((value) => value * speed);
      }
    }
    // Emitter space -> model space: a quarter turn about z, then the pivot.
    const [px, py, pz] = e.position;
    return {
      slot: this.free.pop(),
      age,
      position: [-position[1] + px, position[0] + py, position[2] + pz],
      velocity: [-velocity[1], velocity[0], velocity[2]],
    };
  }

  move(particle, elapsed) {
    const e = this.emitter;
    const v = particle.velocity;
    if (particle.age < e.wind[3]) {
      v[0] += elapsed * e.wind[0];
      v[1] += elapsed * e.wind[1];
      v[2] += elapsed * e.wind[2];
    }
    const p = particle.position;
    p[0] += elapsed * v[0];
    p[1] += elapsed * v[1];
    p[2] += elapsed * v[2] - elapsed * e.gravity * elapsed * 0.5;
    v[2] -= elapsed * e.gravity;
    if (e.drag !== 0) {
      const drag = Math.min(elapsed * e.drag, 1);
      v[0] -= drag * v[0];
      v[1] -= drag * v[1];
      v[2] -= drag * v[2];
    }
  }

  // The particles as drawn now: [{position, velocity (model axes), color [r, g, b, a] 0..1, scale,
  // head [u, v] and tail [u, v] (the cell's corner), cell size [u, v], spin angle, tail length}],
  // twinkled-out ones left out.
  snapshot() {
    const e = this.emitter;
    const [fps, onOff, scaleMin, scaleMax] = e.twinkle;
    const columns = Math.max(1, e.columns);
    const rows = Math.max(1, e.rows);
    const columnBits = Math.log2(columns);
    const cellCorner = (cell) => [(cell & (columns - 1)) / columns, (cell >> columnBits) / rows];
    const drawn = [];
    for (const particle of this.alive) {
      let index = 0;
      if (onOff < 1 || scaleMax !== scaleMin) index = (particle.slot + Math.floor(fps * particle.age)) & 127;
      if (onOff < 1 && this.table[index] > onOff) continue;
      const key = this.keys[particle.age > this.keys[0].endTime ? 1 : 0];
      const { color, head, tail, scale } = interpolate(key, particle.age);
      let size = scale;
      if (scaleMax !== scaleMin) size *= this.table[index] * (scaleMax - scaleMin) + scaleMin;
      let spin = particle.age * e.spin;
      if ((e.flags & FLAG.TUMBLE_BOTH_WAYS) && (particle.slot & 1)) spin = -spin;
      let tailLength = e.tail_length;
      if ((e.flags & FLAG.TAIL_GROWS) && tailLength > particle.age) tailLength = particle.age;
      drawn.push({ position: particle.position, velocity: particle.velocity, color, scale: size,
        head: cellCorner(head), tail: cellCorner(tail), cellSize: [1 / columns, 1 / rows], spin, tailLength });
    }
    return drawn;
  }
}

// CParticleKey per segment (SetParticleKeys, SetSegment, SetLifeSpan, SetColors, SetHeadCells, SetScales).
function particleKeys(e) {
  const colors = e.colors.map((rgb, index) => [...rgb.map((value) => Math.min(Math.max(Math.trunc(value * 255), 0), 255)),
    e.alphas[index]]);
  const middle = Math.min(Math.max(e.middle_time, 1e-4), 1 - 1e-4);
  const segment = (from, to, start, end, cells, tailCells, repeat) => {
    const startTime = e.life * from;
    const endTime = e.life * to;
    return { startTime, endTime, perSecond: 1 / (endTime - startTime), startColor: colors[start],
      endColor: colors[end], startScale: e.scales[start], endScale: e.scales[end], repeat: Math.max(1, repeat),
      head: cellRange(cells[0], cells[1]), tail: cellRange(tailCells[0], tailCells[1]) };
  };
  const c = e.cells;
  return [
    segment(0, middle, 0, 1, [c[0], c[1]], [c[6], c[7]], c[2]),
    segment(middle, 1, 1, 2, [c[3], c[4]], [c[9], c[10]], c[5]),
  ];
}

function cellRange(start, end) {
  return end >= start ? { initial: start, delta: end - start + 1 } : { initial: start + 1, delta: end - start - 1 };
}

// CParticleKey::Interpolate.
function interpolate(key, age) {
  const t = (age - key.startTime) * key.perSecond * 0.99 + 0.005;
  const color = [0, 1, 2, 3].map((channel) => byte(
    (key.endColor[channel] - key.startColor[channel]) * t + key.startColor[channel]) / 255);
  const scale = t * (key.endScale - key.startScale) + key.startScale;
  const along = key.repeat === 1 ? t : (t * key.repeat) % 1;
  return { color, scale, head: byte(key.head.delta * along + key.head.initial),
    tail: byte(key.tail.delta * along + key.tail.initial) };
}

function byte(value) {
  return Math.min(Math.max(Math.trunc(value), 0), 255);
}

function normalized(v) {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

// A small seeded generator (xorshift32): the same emitter looks the same on every load.
class Random {
  constructor(seed) {
    this.state = (seed >>> 0) || 0x9e3779b9;
  }

  next() {
    let x = this.state;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    this.state = x;
    return x;
  }

  real() {   // [0, 1)
    return this.next() / 4294967296;
  }

  reals() {  // [-1, 1)
    return this.real() * 2 - 1;
  }
}

// A stable 32-bit seed for a text (the model's path and the emitter's id).
export function seedOf(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
