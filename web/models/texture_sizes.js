// The square size class an image goes into in the texture pool (renderer/texture_pool.js):
// its larger side, within 32..512. Shared by the loader worker (which scales the image to it)
// and the main thread.

export const SMALLEST = 32;
export const LARGEST = 512;

export function sizeClass(width, height) {
  const side = Math.max(width, height);
  let size = SMALLEST;
  while (size < side && size < LARGEST) size *= 2;
  return size;
}
