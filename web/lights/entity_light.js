// Light of NPCs and game objects inside buildings (step 3, rest item 1), as the 0.5.3 client lights a unit
// or game object linked into the map (CMapEntity; WorldClient/MapEntity.cpp, MapDoodadDef.cpp, MapObjGroup.cpp):
//
//   linking   a ray from 1.5 yards above the unit straight down (CMap::LinkEntity, wmo/wmo_portals.js locateAt).
//             A WMO group hit before the terrain links the unit to it; a group with flag 0x08 or 0x40 lights it
//             as outside (the sun), any other group as inside (Flag_InteriorLit).
//   inside    the group's light map under the unit (CMapEntity::QueryLightmap: the floor triangle's light-map
//             coordinates, CMapObjGroup::QueryLightmap: the texel snapped to 1/256, blended with the next texel
//             right and down by the client's own weights in RGB 5:6:5, each channel at least 24), then
//             AdjustLightmap(colour, 168, 96): the direct colour is that colour brightened until its largest
//             channel is 168 (never darkened), the ambient colour that colour darkened until its largest
//             channel is 96 (never brightened). Lit as CMapStaticEntity::SelectLights: ambient + direct x N.L
//             from the fixed interior direction (interiorSunDir), no sun.
//   outside   the sun, as before (mdx/mdx_material.js).
//
//   const lights = new EntityLight(loader)
//   lights.light(probe, brightness, retry) -> [r, g, b, 2] (mdx/mdx_material.js INSTANCE_LIGHT_GLSL) or null
//       probe  {lightmap: url, u, v}: the light map and coordinates under the unit (wmo/wmo_portals.js)
//       retry  called once the light map has arrived, when this returned null because it was still loading
//
// Not done (see Deviations in ARKITEKTUR): the group's point lights (cacheLightList), the client's half-second
// easing of the ambient colour as a unit walks in or out, and the darker sun of units in terrain shadow (QueryShadow).

const SIDE = 256;          // light-map texels per side (libs/wmo/lightmaps.py LIGHTMAP_SIDE)
const MIN_CHANNEL = 24;    // CMapObjGroup::QueryLightmap's minval
const MIN_DIRECT = 168;    // CMapEntity::QueryLightmap: AdjustLightmap(..., minDir 168, ..., maxAmbient 96)
const MAX_AMBIENT = 96;
const KEPT_MAPS = 48;      // light maps kept in memory (256 x 256 RGBA each), least recently used dropped
export const ENTITY_INSIDE = 2;   // instanceLight.a of a unit lit inside: rgb = direct + 256 x ambient (0..255 each)

export class EntityLight {
  constructor(loader) {
    this.loader = loader;
    this.maps = new Map();   // url -> {pixels: Uint8Array RGBA or null while loading, waiting: [retry]}
  }

  light(probe, brightness, retry) {
    const pixels = this.pixels(probe.lightmap, retry);
    if (pixels === null) return null;
    const { direct, ambient } = adjust(sample(pixels, probe.u, probe.v));
    const packed = [0, 1, 2].map((c) => Math.round(direct[c] * brightness) + 256 * Math.round(ambient[c] * brightness));
    return [...packed, ENTITY_INSIDE];
  }

  pixels(url, retry) {
    let entry = this.maps.get(url);
    if (entry !== undefined) {
      this.maps.delete(url);   // most recently used last
      this.maps.set(url, entry);
      if (entry.pixels === null) entry.waiting.push(retry);
      return entry.pixels;
    }
    entry = { pixels: null, waiting: [retry] };
    this.maps.set(url, entry);
    this.loader.request('texture', { url, size: SIDE }).then(({ levels }) => {
      entry.pixels = levels[0];
    }, (error) => {
      console.warn('light map:', url, error);
      entry.pixels = new Uint8Array(SIDE * SIDE * 4).fill(255);   // as if fully lit, not retried
    }).finally(() => {
      for (const waiting of entry.waiting) waiting();
      entry.waiting = [];
    });
    while (this.maps.size > KEPT_MAPS) {
      const [oldest, kept] = this.maps.entries().next().value;
      if (kept.pixels === null) break;   // still loading: kept
      this.maps.delete(oldest);
    }
    return null;
  }
}

// CMapObjGroup::QueryLightmap's texel blend, in RGB 5:6:5 as the client decompresses DXT1. Its weights run
// from the next texel (fraction 0) to the snapped one (fraction 1), right and down; kept as it is.
export function sample(pixels, u, v) {
  const lx = u * SIDE;
  const ly = v * SIDE;
  const cx = Math.floor(lx);
  const cy = Math.floor(ly);
  const fx = Math.trunc((lx - cx) * 256);
  const fy = Math.trunc((ly - cy) * 256);
  const x = clampTexel(cx);
  const y = clampTexel(cy);
  const nx = Math.min(x + 1, SIDE - 1);
  const ny = Math.min(y + 1, SIDE - 1);
  const shifts = [3, 2, 3];   // 8 bits -> 5, 6, 5
  const color = [];
  for (let c = 0; c < 3; c += 1) {
    const at = (px, py) => pixels[(py * SIDE + px) * 4 + c] >> shifts[c];
    const topRight = at(nx, y);
    const topLeft = at(x, y);
    const bottomRight = at(nx, ny);
    const bottomLeft = at(x, ny);
    const top = topRight + Math.floor((fx * (topLeft - topRight)) / 256);
    const bottom = bottomRight + Math.floor((fx * (bottomLeft - bottomRight)) / 256);
    const value = (bottom + Math.floor((fy * (top - bottom)) / 256)) << shifts[c];   // MakeArgb: no low bits
    color.push(Math.max(value, MIN_CHANNEL));
  }
  return color;
}

// CMapStaticEntity::AdjustLightmap(colour, minDir 168, ambient, maxAmbient 96). The client brightens the direct
// colour through HSV by scaling its value, which scales every channel alike.
export function adjust(color) {
  const largest = Math.max(1, ...color);
  const direct = largest < MIN_DIRECT
    ? color.map((c) => Math.min(255, Math.trunc((c * MIN_DIRECT) / largest + 1e-4))) : [...color];
  let ambient = [...color];
  if (largest > MAX_AMBIENT) {
    const scale = Math.round((MAX_AMBIENT * 255) / largest);   // Scale255RGB
    ambient = color.map((c) => (scale * c + 255) >> 8);
  }
  return { direct, ambient };
}

function clampTexel(value) {
  return Math.min(Math.max(value, 0), SIDE - 1);
}
