// Human units, shown and typed (the edit UI pass, docs/EDIT_UI_PROPOSAL.md 3.2): time, facing and money as people
// say them, for every panel. Pure functions, no elements. A parse answers {value} or {error: a plain sentence}.
//
//   formatDuration(seconds) -> "45 s", "5 min", "6 min 15 s", "1 h 30 min"
//   parseDuration(text) -> {value: seconds}   "90", "90 s", "5 min", "5m", "1 h 30 min", "1h30m", "1:30", "1:02:03"
//   formatRespawn(min, max) -> "5 min", "5–6 min", "45 s – 2 min" (a negative time: not spawned at start)
//   parseRespawn(text) -> {value: [min, max]}   one time, or two with "-", "–" or "to" ("5-6 min": the unit of
//                                               the second applies to a bare first)
//   facingDegrees(radians) -> 0..359.9          the stored orientation in degrees (anticlockwise from north,
//                                               as alpha-core and the .tel line have it)
//   compassWord(radians) -> 'north' … 'north-east'   the nearest of eight; north is +x (up on the map), west +y
//   formatFacing(radians) -> "263° (towards the east)"
//   parseFacing(text) -> {value: radians}       degrees ("263", "263°") or a compass word ("east", "ne")
//   formatMoney(copper) -> "1g 5s 20c", "50c", "0"
//   parseMoney(text) -> {value: copper}         "1g 5s", "2 gold 50 silver", "75c"; a bare number is copper
//   formatMoneyRange(min, max), parseMoneyRange(text) -> {value: [min, max]}

const UNITS = [
  [/^(h|hr|hrs|hour|hours)$/, 3600],
  [/^(m|min|mins|minute|minutes)$/, 60],
  [/^(s|sec|secs|second|seconds)$/, 1],
];

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  if (seconds < 0) return `-${formatDuration(-seconds)}`;
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  const parts = [];
  if (hours > 0) parts.push(`${hours} h`);
  if (minutes > 0) parts.push(`${minutes} min`);
  if (rest > 0) parts.push(`${rest} s`);
  return parts.join(' ');
}

export function parseDuration(text) {
  const raw = String(text).trim().toLowerCase();
  if (raw === '') return { error: 'Type a time, such as 90 s, 5 min or 1:30.' };
  const negative = raw.startsWith('-');
  const body = negative ? raw.slice(1).trim() : raw;
  let seconds = null;
  if (/^\d+(\.\d+)?$/.test(body)) {
    seconds = Number(body);
  } else if (/^\d+(:\d{1,2}){1,2}$/.test(body)) {   // m:ss or h:mm:ss
    const parts = body.split(':').map(Number);
    if (parts.slice(1).some((part) => part >= 60)) return { error: `"${text}" is not a time: minutes and seconds go up to 59.` };
    seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
  } else {
    const pieces = [...body.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)];
    const consumed = pieces.map((piece) => piece[0]).join('');
    if (pieces.length === 0 || consumed.replace(/\s+/g, '') !== body.replace(/\s+/g, '')) {
      return { error: `"${text}" is not a time. Type it as 90 s, 5 min, 1 h 30 min or 1:30.` };
    }
    seconds = 0;
    for (const [, number, unit] of pieces) {
      const found = UNITS.find(([pattern]) => pattern.test(unit));
      if (found === undefined) return { error: `"${unit}" is not a unit of time: use h, min or s.` };
      seconds += Number(number) * found[1];
    }
  }
  return { value: Math.round(negative ? -seconds : seconds) };
}

export function formatRespawn(min, max) {
  if (min < 0 || max < 0) {
    return `not spawned at start (${formatDuration(Math.abs(min))}${min === max ? '' : ` – ${formatDuration(Math.abs(max))}`})`;
  }
  if (min === max) return formatDuration(min);
  const a = formatDuration(min);
  const b = formatDuration(max);
  const unit = (s) => s.match(/^(\d+) (s|min|h)$/);
  const [ua, ub] = [unit(a), unit(b)];
  if (ua !== null && ub !== null && ua[2] === ub[2]) return `${ua[1]}–${ub[1]} ${ua[2]}`;
  return `${a} – ${b}`;
}

export function parseRespawn(text) {
  const raw = String(text).trim();
  const range = raw.match(/^(-?[^-–]+?)\s*(?:–|-|\bto\b)\s*(-?[^-–]+)$/i);
  if (range === null) {
    const one = parseDuration(raw);
    return one.error ? one : { value: [one.value, one.value] };
  }
  let [first, second] = [range[1].trim(), range[2].trim()];
  const unit = second.match(/[a-z]+\s*$/i);
  if (/^-?\d+(\.\d+)?$/.test(first) && unit !== null && !second.includes(':')) first = `${first} ${unit[0]}`;
  const low = parseDuration(first);
  if (low.error) return low;
  const high = parseDuration(second);
  if (high.error) return high;
  if (low.value > high.value) {
    return { error: `The shortest respawn (${formatDuration(low.value)}) is longer than the longest `
      + `(${formatDuration(high.value)}). Make them equal, or raise the longest.` };
  }
  return { value: [low.value, high.value] };
}

const COMPASS = ['north', 'north-west', 'west', 'south-west', 'south', 'south-east', 'east', 'north-east'];
const SHORT = { n: 'north', nw: 'north-west', w: 'west', sw: 'south-west', s: 'south', se: 'south-east', e: 'east',
  ne: 'north-east' };

export function facingDegrees(radians) {
  const degrees = (((radians * 180) / Math.PI) % 360 + 360) % 360;
  return Number(degrees.toFixed(1)) === 360 ? 0 : degrees;
}

export function compassWord(radians) {
  return COMPASS[Math.round(facingDegrees(radians) / 45) % 8];
}

export function formatFacing(radians) {
  return `${Math.round(facingDegrees(radians)) % 360}° (towards the ${compassWord(radians)})`;
}

export function parseFacing(text) {
  const raw = String(text).trim().toLowerCase().replace(/^(towards\s+)?(the\s+)?/, '');
  const word = SHORT[raw.replace(/[\s-]/g, '')] ?? COMPASS.find((name) => name.replace('-', '') === raw.replace(/[\s-]/g, ''));
  if (word !== undefined) return { value: (COMPASS.indexOf(word) * 45 * Math.PI) / 180 };
  const number = raw.replace(/\s*(°|deg|degrees?)$/, '');
  if (/^-?\d+(\.\d+)?$/.test(number)) {
    const degrees = ((Number(number) % 360) + 360) % 360;
    return { value: (degrees * Math.PI) / 180 };
  }
  return { error: `"${text}" is not a facing. Type degrees (0 is north, 90 west) or a direction such as east or ne.` };
}

export function formatMoney(copper) {
  if (!Number.isFinite(copper)) return '—';
  if (copper === 0) return '0';
  const gold = Math.floor(copper / 10000);
  const silver = Math.floor((copper % 10000) / 100);
  const rest = copper % 100;
  return [[gold, 'g'], [silver, 's'], [rest, 'c']].filter(([n]) => n > 0).map(([n, u]) => `${n}${u}`).join(' ');
}

export function parseMoney(text) {
  const raw = String(text).trim().toLowerCase();
  if (/^\d+$/.test(raw)) return { value: Number(raw) };
  const pieces = [...raw.matchAll(/(\d+)\s*(g|gold|s|silver|c|copper)\b/g)];
  const consumed = pieces.map((piece) => piece[0]).join('');
  if (raw === '' || pieces.length === 0 || consumed.replace(/\s+/g, '') !== raw.replace(/\s+/g, '')) {
    return { error: `"${text}" is not an amount. Type it as 1g 5s 20c (a bare number is copper).` };
  }
  const size = { g: 10000, gold: 10000, s: 100, silver: 100, c: 1, copper: 1 };
  return { value: pieces.reduce((sum, [, n, unit]) => sum + Number(n) * size[unit], 0) };
}

export function formatMoneyRange(min, max) {
  return min === max ? formatMoney(min) : `${formatMoney(min)} – ${formatMoney(max)}`;
}

export function parseMoneyRange(text) {
  const parts = String(text).split(/\s*(?:–|-|\bto\b)\s*/i);
  if (parts.length > 2) return { error: `"${text}" is not an amount or a range of two.` };
  const found = parts.map(parseMoney);
  const wrong = found.find((one) => one.error);
  if (wrong !== undefined) return wrong;
  const [low, high] = found.length === 1 ? [found[0].value, found[0].value] : found.map((one) => one.value);
  if (low > high) {
    return { error: `The smallest amount (${formatMoney(low)}) is larger than the largest (${formatMoney(high)}). `
      + 'Make them equal, or raise the largest.' };
  }
  return { value: [low, high] };
}
