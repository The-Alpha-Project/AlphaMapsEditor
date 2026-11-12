// Light, fog and sky at the camera for a time of day, from the map's
// lights.lit document (cache/lights/v<n>/<map>.json). A port of the 0.5.3
// client (Common/DayNight.cpp, Common/LightsAndFog.cpp); libs/lit/lit.py has
// the same interpolation in Python:
//
//   1. the global light's tracks at the time (CalcLightColors);
//   2. each area light within its dropoff, farthest first, blended over the
//      result: fully inside its radius, fading out linearly to its dropoff
//      (DoAreaLights, ScaleOutputs);
//   3. the light direction from the time (SetDirection), and the terrain
//      shadow colour from the ambient colour (SetLightColors).
//
// Colours stay 0..255 integers here, as in the client; the renderer divides.

const DAY = 2880;                 // half minutes
const BAND = {
  direct: 0, ambient: 1, sky0: 2, shadow: 8, water0: 14,
};
const SKY_BANDS = 6;              // sky0..sky5: zenith to horizon; sky5 is also the fog colour
const WATER_BANDS = 4;            // river near, river far, ocean near, ocean far
const WHITE = [255, 255, 255];

// SetDirection: the direct light's angle from straight up over the day.
const PHI_TABLE = [[0.0, Math.PI * 0.70555556], [0.25, Math.PI * 0.6111111],
  [0.5, Math.PI * 0.70555556], [0.75, Math.PI * 0.6111111]];
const THETA = Math.PI * 1.25;

export class DayLight {
  constructor() {
    this.document = null;   // the map's lights JSON, or null: white light and no fog
  }

  setMap(document) {
    this.document = document;
  }

  // world: {x, y, z} of the camera; hours: 0..24. Returns a LightState.
  evaluate(world, hours) {
    const progression = ((hours / 24) % 1 + 1) % 1;
    const time = Math.trunc(progression * DAY);
    const state = this.document === null ? whiteLight() : this.lightAt(world, time);
    state.direction = sunDirection(progression);
    state.shadowColor = state.ambient.map((value) => (85 * value + 255) >> 8);
    state.shadowOpacity = state.shadowBand[0] / 255;
    return state;
  }

  lightAt(world, time) {
    const lights = this.document.lights;
    const state = trackValues(lights[0].variants.normal, time);
    const near = [];
    for (let index = 1; index < lights.length; index += 1) {
      const light = lights[index];
      const [x, y, z] = light.position;
      const distance = Math.hypot(world.x - x, world.y - y, world.z - z);
      if (distance < light.dropoff) near.push({ light, distance });
    }
    near.sort((a, b) => b.distance - a.distance);   // farthest first; the nearest wins
    for (const { light, distance } of near) {
      let alpha = 1.0;
      if (distance > light.radius) {
        alpha = 1.0 - (distance - light.radius) / (light.dropoff - light.radius);
      }
      blendInto(state, trackValues(light.variants.normal, time), alpha);
    }
    state.lit = true;
    return state;
  }
}

function trackValues(variant, time) {
  const bands = variant.bands;
  const fogTimes = variant.fog.map((marker) => marker[0]);
  return {
    lit: true,
    direct: colorAt(bands[BAND.direct], time),
    ambient: colorAt(bands[BAND.ambient], time),
    sky: range(SKY_BANDS).map((index) => colorAt(bands[BAND.sky0 + index], time)),
    shadowBand: colorAt(bands[BAND.shadow], time),
    water: range(WATER_BANDS).map((index) => colorAt(bands[BAND.water0 + index], time)),
    fogEnd: valueAt(fogTimes, variant.fog.map((marker) => marker[1]), time),
    fogStartScalar: valueAt(fogTimes, variant.fog.map((marker) => marker[2]), time),
  };
}

function whiteLight() {
  return {
    lit: false,
    direct: WHITE, ambient: WHITE, shadowBand: WHITE,
    sky: range(SKY_BANDS).map(() => WHITE),
    water: range(WATER_BANDS).map(() => WHITE),
    fogEnd: Infinity, fogStartScalar: 0.5,
  };
}

// ScaleOutputs: colours truncated to integers, fog as floats.
function blendInto(state, area, alpha) {
  const mix = (a, b) => a.map((value, index) => Math.trunc(value + (b[index] - value) * alpha));
  state.direct = mix(state.direct, area.direct);
  state.ambient = mix(state.ambient, area.ambient);
  state.shadowBand = mix(state.shadowBand, area.shadowBand);
  state.sky = state.sky.map((color, index) => mix(color, area.sky[index]));
  state.water = state.water.map((color, index) => mix(color, area.water[index]));
  state.fogEnd += (area.fogEnd - state.fogEnd) * alpha;
  state.fogStartScalar += (area.fogStartScalar - state.fogStartScalar) * alpha;
}

// CalcIndividualLightColor: markers [[time, r, g, b]], integer steps, wrapping at midnight.
export function colorAt(markers, time) {
  let color = WHITE;
  for (let index = 0; index < markers.length; index += 1) {
    const [start, ...first] = markers[index];
    const [following, ...second] = markers[(index + 1) % markers.length];
    let end = following;
    let moment = time;
    if (end <= start) {
      if (start > moment && moment > end) continue;
      end += DAY;
      if (moment < start) moment += DAY;
    } else if (moment < start || moment > end) {
      continue;
    }
    const width = end - start;
    if (width === 0) return first;
    const step = moment - start;
    color = first.map((value, channel) => Math.trunc(value + (step * (second[channel] - value)) / width));
  }
  return color;
}

// The same interpolation for fog values (times are the fog band's markers).
export function valueAt(times, values, time) {
  let result = values.length ? values[0] : 0.0;
  for (let index = 0; index < times.length; index += 1) {
    const following = (index + 1) % times.length;
    const start = times[index];
    let end = times[following];
    let moment = time;
    if (end <= start) {
      if (start > moment && moment > end) continue;
      end += DAY;
      if (moment < start) moment += DAY;
    } else if (moment < start || moment > end) {
      continue;
    }
    const width = end - start;
    result = width === 0
      ? values[index]
      : values[index] + ((values[following] - values[index]) * (moment - start)) / width;
  }
  return result;
}

// The direction the direct light travels, in world axes (x north, y west, z up).
function sunDirection(progression) {
  const phi = interpolateTable(PHI_TABLE, progression);
  return { x: Math.cos(THETA) * Math.sin(phi), y: Math.sin(THETA) * Math.sin(phi), z: Math.cos(phi) };
}

// InterpTable: piecewise linear over [key, value] pairs, wrapping at 1.
function interpolateTable(table, key) {
  let next = table.findIndex(([x]) => key <= x);
  let previous;
  if (next === -1) {
    next = 0;
    previous = table.length - 1;
  } else {
    previous = next === 0 ? table.length - 1 : next - 1;
  }
  let span = table[next][0] - table[previous][0];
  if (span < 0) span += 1;
  let position = key - table[previous][0];
  if (position < 0) position += 1;
  const fraction = span === 0 ? 0 : position / span;
  return table[previous][1] + (table[next][1] - table[previous][1]) * fraction;
}

function range(count) {
  return Array.from({ length: count }, (_, index) => index);
}
