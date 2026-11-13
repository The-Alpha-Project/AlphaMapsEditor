// Which browser engine runs the page, for the few defaults that differ by engine
// (measured: docs/ARKITEKTUR.md, Supported browsers).
//
//   isFirefox()   Firefox and Firefox-based browsers (Waterfox)

export function isFirefox() {
  return /Firefox\//.test(navigator.userAgent);
}
