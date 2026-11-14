// The 0.5.3 client's day and night tables (WoW/Common/DayNight.cpp), for the sky (step 3.9). Pure functions of
// the day's progression (0..1 from midnight; renderer: .time or render.time_of_day) and, for the second moon,
// the day number (render.sky_day). Keys are fractions of a day; InterpTable wraps at midnight
// (lights/day_light.js interpolateTable).
//
//   bodies(progression, day) -> {sun, moon, moon2: {direction (world, unit), scale}}
//   starsAlpha(p), skyDarkness(p, highlightSky), cloudSunScaler(p), sunGlareFade(p), moonGlareFade(p)
//   cloudsLitBySun(p): whether the clouds take their light from the sun (else the moon)
//
// Sun and moons stand at fixed bearings and only rise and sink: the sun and the moon at 45 degrees (north-west,
// world axes x north, y west), the second moon from 135 to 165 degrees (south-west). Elevation 90 degrees - phi.

import { interpolateTable } from './day_light.js';

export const SUNRISE = 0.22916667;   // 05:30
export const NOON = 0.5;
export const SUNSET = 0.89583331;    // 21:30
export const MOONRISE = 0.91666669;  // 22:00
export const MIDNIGHT = 0.0;
export const MOONSET = 0.16666667;   // 04:00
const PI = Math.PI;
const BUMP_FADE = 0.027777778;

const SUN_PHI = [[SUNRISE, PI * 0.55555558], [NOON - 0.0034722222, PI * 0.027777778], [NOON, PI * 0.027777778],
  [NOON + 0.0034722222, PI * 0.027777778], [SUNSET, PI * 0.55555558]];
const SUN_THETA = [[SUNRISE, PI * 0.25], [NOON, PI * 0.25], [SUNSET, PI * 0.25]];
const MOON_PHI = [[MIDNIGHT, PI * 0.19444445], [MIDNIGHT + 0.0034722222, PI * 0.19444445],
  [MOONSET, PI * 0.55555558], [MOONRISE, PI * 0.55555558], [0.99652779, PI * 0.19444445]];
const MOON_THETA = [[MIDNIGHT, PI * 0.25], [MOONSET, PI * 0.25], [MOONRISE, PI * 0.25]];
const MOON2_THETA = [[MIDNIGHT, PI * 0.75], [MOONSET, PI * 0.83333331], [MOONRISE, PI * 0.91666669]];
const SUN_SCALE = [[SUNRISE + 0.020833334, 2.0], [SUNRISE + 0.052083332, 1.0], [SUNSET - 0.052083332, 1.0],
  [SUNSET - 0.020833334, 2.0]];
const MOON_SCALE = [[MOONSET - 0.125, 1.0], [MOONSET, 1.5], [MOONRISE, 1.5], [MOONRISE + 0.082638889, 1.0]];
const STARS = [[SUNRISE - 0.104166664, 1.0], [SUNRISE - 0.041666668, 0.0], [SUNSET + 0.041666668, 0.0],
  [SUNSET + 0.104166664, 1.0]];
const DARK = [[SUNRISE - 0.104166664, 0.0], [SUNRISE + 0.041666668, 1.0], [SUNRISE + 0.0625, 0.0],
  [SUNSET - 0.041666668, 0.0], [SUNSET, 1.0], [SUNSET + 0.103472225, 0.0]];
const BUMP = [[MOONSET, 1.0], [MOONSET + BUMP_FADE, 0.0], [SUNRISE - BUMP_FADE, 0.0], [SUNRISE, 1.0],
  [SUNSET, 1.0], [SUNSET + BUMP_FADE, 0.0], [MOONRISE - BUMP_FADE, 0.0], [MOONRISE, 1.0]];
const SUN_GLARE = [[SUNRISE + 0.041666668, 0.0], [SUNRISE + 0.083333336, 1.0], [SUNSET - 0.083333336, 1.0],
  [SUNSET - 0.020833334, 0.0]];
const MOON_GLARE = [[MOONSET - 0.083333336, 1.0], [MOONSET - 0.03125, 0.0], [MOONRISE + 0.03125, 0.0],
  [MOONRISE + 0.082638889, 1.0]];
const MOON2_PERIOD = 1.70000005;   // days

// SetPlanets: the three bodies' directions and scale factors (times their base scale: sun 1, moon 1.75,
// second moon 1). The second moon's cycle counts from day 0; `day` is the client's game day.
export function bodies(progression, day = 0) {
  const total = day + progression;
  const moon2t = (total - MOON2_PERIOD * Math.floor(total / MOON2_PERIOD)) / MOON2_PERIOD;
  return {
    sun: { direction: spherical(table(SUN_PHI, progression), table(SUN_THETA, progression)),
      scale: table(SUN_SCALE, progression) * 1.0 },
    moon: { direction: spherical(table(MOON_PHI, progression), table(MOON_THETA, progression)),
      scale: table(MOON_SCALE, progression) * 1.75 },
    moon2: { direction: spherical(table(MOON_PHI, moon2t), table(MOON2_THETA, moon2t)),
      scale: table(MOON_SCALE, moon2t) * 1.0 },
  };
}

export const starsAlpha = (p) => table(STARS, p);
export const skyDarkness = (p, highlightSky) => table(DARK, p) * highlightSky;
export const cloudSunScaler = (p) => table(BUMP, p);
export const sunGlareFade = (p) => table(SUN_GLARE, p);
export const moonGlareFade = (p) => table(MOON_GLARE, p);
export const cloudsLitBySun = (p) => p >= SUNRISE - BUMP_FADE && p <= SUNSET + BUMP_FADE;

function table(entries, key) {
  return interpolateTable(entries, key);
}

function spherical(phi, theta) {
  return { x: Math.cos(theta) * Math.sin(phi), y: Math.sin(theta) * Math.sin(phi), z: Math.cos(phi) };
}
