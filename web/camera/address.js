// Owner of the camera position in the page address (the part after #):
//   /#map=0&x=-9464.1&y=72.72&z=76.47&facing=0&pitch=-0.2
// read once at start-up (all keys optional), written after a teleport, so the
// address always opens the place the camera was sent to.
//
//   const start = readStart()           {map?, x?, y?, z?, facing?, pitch?}
//   writeAddress(mapId, camera)         replaces the address without a reload or a history entry

const KEYS = ['map', 'x', 'y', 'z', 'facing', 'pitch'];

export function readStart() {
  const parameters = new URLSearchParams(window.location.hash.slice(1));
  const start = {};
  for (const key of KEYS) {
    const text = parameters.get(key);
    if (text !== null && text !== '' && Number.isFinite(Number(text))) start[key] = Number(text);
  }
  return start;
}

export function writeAddress(mapId, camera) {
  const { x, y, z } = camera.world;
  const facing = ((camera.facing % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const hash = `#map=${mapId}&x=${x.toFixed(1)}&y=${y.toFixed(1)}&z=${z.toFixed(1)}`
    + `&facing=${facing.toFixed(2)}&pitch=${camera.pitch.toFixed(2)}`;
  window.history.replaceState(null, '', hash);
}
