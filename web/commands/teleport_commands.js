// .tel: the camera to a named place, or to coordinates. The behaviour of
// PyPandariaEmu's .tel (its command, not its code); the places are alpha-core's
// worldports, matched by the app's LocationOwner (app/locations/owner.py):
//
//   .tel <name>                          exact name, else the alphabetically first name starting with it,
//                                        else the closest name (fuzzy); case-insensitive, the whole text
//   .tel search <text>                   every name containing the text
//   .tel coords <map> <x> <y> <z> [o]    a position on any map
//   .tel jump <f|s|z> <delta> [...]      forward / sideways (relative to the facing) / up, in yards
//   .tel add, .tel del                   not available: the editor never changes alpha-core's worldports
//
// A place on another map switches maps (WorldView.teleport). The camera goes
// camera.teleport_height yards above the place's ground position. The page
// address is updated after every teleport.

import { writeAddress } from '../camera/address.js';
import { error, info } from './commands.js';

const USAGE = 'Usage: .tel <location> | .tel coords <map> <x> <y> <z> [orientation] | '
  + '.tel search <text> | .tel jump <f|s|z> <delta> [<f|s|z> <delta> ...]';
const JUMP_USAGE = 'Usage: .tel jump <f|s|z> <delta> [<f|s|z> <delta> ...]';
const SEARCH_SHOWN = 40;

export function registerTeleportCommands(commands, { view, settings }) {
  const go = async (target) => {
    const map = await view.teleport(target);
    writeAddress(target.map, view.camera);
    return map;
  };
  const height = () => settings.value('camera.teleport_height');

  commands.register('tel', {
    usage: '.tel <location>',
    help: 'teleport to a named place; .tel search, .tel coords and .tel jump too',
    run: async (args, raw) => {
      if (args.length === 0) return [info(USAGE)];
      const sub = args[0].toLowerCase();
      if (sub === 'search') return search(raw.slice(args[0].length).trim());
      if (sub === 'coords') return coords(args.slice(1));
      if (sub === 'jump') return jump(args.slice(1));
      if (sub === 'add' || sub === 'del') {
        return [error(`.tel ${sub} is not available: the editor never changes alpha-core's worldports.`)];
      }
      return named(raw.trim());
    },
  });

  async function named(name) {
    const { match } = await getJson(`/api/locations/find?name=${encodeURIComponent(name)}`);
    if (match === null) return [error(`No teleport location named '${name}'.`)];
    let map;
    try {
      map = await go({ map: match.map, x: match.x, y: match.y, z: match.z + height(), facing: match.orientation });
    } catch (failure) {
      return [error(`'${match.name}' is on map ${match.map}, which ${failure.message.replace(/^map \d+ /, '')}.`)];
    }
    const how = match.tier === 'exact' ? '' : `, ${match.tier} match`;
    return [info(`Teleported to '${match.name}' (${map.name}${how}).`)];
  }

  async function search(text) {
    const { locations } = await getJson(`/api/locations/search?text=${encodeURIComponent(text)}`);
    if (locations.length === 0) return [error(`No teleport locations match '${text}'.`)];
    const names = locations.slice(0, SEARCH_SHOWN).map((location) => `${location.name} [${location.map}]`);
    const more = locations.length > SEARCH_SHOWN ? ` ... and ${locations.length - SEARCH_SHOWN} more` : '';
    return [info(`Found ${locations.length}: ${names.join(', ')}${more}`)];
  }

  async function coords(args) {
    if (args.length < 4) return [info('Usage: .tel coords <map> <x> <y> <z> [orientation]')];
    const [mapId, x, y, z] = args.slice(0, 4).map(Number);
    const facing = args.length > 4 ? Number(args[4]) : view.camera.facing;
    if (![mapId, x, y, z, facing].every(Number.isFinite) || !Number.isInteger(mapId)) {
      return [error('Invalid teleport coordinates.')];
    }
    try {
      await go({ map: mapId, x, y, z, facing });
    } catch (failure) {
      return [error(`Cannot teleport: ${failure.message}.`)];
    }
    return [info(`Teleported to map ${mapId} (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}).`)];
  }

  async function jump(args) {
    if (args.length === 0 || args.length % 2) return [info(JUMP_USAGE)];
    const deltas = { f: 0, s: 0, z: 0 };
    const specified = [];
    for (let index = 0; index < args.length; index += 2) {
      const axis = args[index].toLowerCase();
      if (!(axis in deltas)) return [error(`Unknown jump axis '${axis}'. Use f, s, or z.`)];
      if (specified.includes(axis)) return [error(`Jump axis '${axis}' was specified more than once.`)];
      const value = Number(args[index + 1]);
      if (!Number.isFinite(value) || args[index + 1].trim() === '') {
        return [error(`Invalid jump delta for ${axis}: '${args[index + 1]}'.`)];
      }
      deltas[axis] = value;
      specified.push(axis);
    }
    // Forward is the facing itself; side is 90 degrees counter-clockwise from it (PyPandariaEmu's rotation).
    const facing = view.camera.facing;
    const world = view.camera.world;
    const x = world.x + deltas.f * Math.cos(facing) - deltas.s * Math.sin(facing);
    const y = world.y + deltas.f * Math.sin(facing) + deltas.s * Math.cos(facing);
    const z = world.z + deltas.z;
    const pitch = view.camera.pitch;
    await go({ map: view.map.id, x, y, z, facing });
    view.camera.pitch = pitch;
    view.camera.place();
    writeAddress(view.map.id, view.camera);
    const changes = specified.map((axis) => `${deltas[axis] >= 0 ? '+' : ''}${deltas[axis]} ${axis.toUpperCase()}`).join(', ');
    return [info(`Teleported ${changes} to (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}).`)];
  }
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}
