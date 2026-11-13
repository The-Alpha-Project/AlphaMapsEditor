// .time: the time of day of this view. The behaviour of PyPandariaEmu's
// time command (".set time HH:MM | noon | midnight | sunrise | sunset"; its
// command, not its code), as a chat command of its own here, plus a way back
// to the default, which PPE has no command for (its override only ends when
// the server restarts):
//
//   .time                                 the current time of day and where it comes from
//   .time HH:MM | .time H                 e.g. .time 20:30, .time 6 (hours 0-23, minutes 00-59)
//   .time noon | midnight | sunrise | sunset    12:00, 00:00, 06:00, 18:00 (PPE's presets)
//   .time reset | .time default           back to render.time_of_day
//
// It changes this page's view only (WorldView.timeOverride); render.time_of_day
// stays the default on every page load. Light, fog, sky and water colours follow
// at once (they are evaluated every frame). Unlike PPE's server clock, the time
// does not then run on: all motion waits for the play key.

import { error, info } from './commands.js';

const USAGE = 'Usage: .time HH:MM | .time <hour> | .time <noon|midnight|sunrise|sunset> | .time reset';
const PRESETS = { noon: 12, midnight: 0, sunrise: 6, sunset: 18 };
const PATTERN = /^(\d{1,2})(?::(\d{2}))?$/;

export function registerTimeCommands(commands, { view, settings }) {
  commands.register('time', {
    usage: '.time <HH:MM>',
    help: 'set the time of day of this view (.time 20:30, .time sunset); .time reset for the default',
    run: async (args) => {
      if (args.length === 0) return [now(view, settings)];
      if (args.length !== 1) return [error(USAGE)];
      const word = args[0].toLowerCase();
      if (word === 'reset' || word === 'default') {
        view.timeOverride = null;
        return [info(`Time of day back to the default, ${clock(settings.value('render.time_of_day'))}.`)];
      }
      let hours = PRESETS[word];
      if (hours === undefined) {
        const match = PATTERN.exec(word);
        if (match === null) return [error(USAGE)];
        const hour = Number(match[1]);
        const minute = match[2] === undefined ? 0 : Number(match[2]);
        if (hour > 23 || minute > 59) return [error(USAGE)];
        hours = hour + minute / 60;
      }
      view.timeOverride = hours;
      return [info(`Time of day set to ${clock(hours)} (this view only; .time reset for the default).`)];
    },
  });
}

function now(view, settings) {
  if (view.timeOverride !== null) return info(`Time of day ${clock(view.timeOverride)}, set with .time.`);
  return info(`Time of day ${clock(settings.value('render.time_of_day'))}, the default (render.time_of_day).`);
}

function clock(hours) {
  const minutes = Math.round(hours * 60) % (24 * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
