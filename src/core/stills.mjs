// Stills to Log (its own tab): ordinary pictures (JPEG, PNG, WebP, BMP in Rec.709 / sRGB) turned into
// Canon Log 2 copies through a 709-to-Log LUT, for graphics and photos that must match the cameras.
// The pictures are converted on the graphics card in the window (stills-worker.js); this decides
// which files are taken and where each copy goes. Nothing here touches video.
import { basename, dirname, extname, join } from 'node:path';

export const STILL_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'bmp'];
export const MAX_STILL_BYTES = 200e6;

export const isStill = (path) => STILL_TYPES.includes(extname(path).slice(1).toLowerCase());

// The copy keeps the original's kind where it can: a JPEG stays a JPEG, anything else becomes a PNG.
export function stillOutput(path) {
  const jpeg = /^\.jpe?g$/i.test(extname(path));
  return { ext: jpeg ? '.jpg' : '.png', type: jpeg ? 'image/jpeg' : 'image/png' };
}

// "name_CLog2.jpg" beside the original, or in the chosen folder; never over an existing file.
export function stillOutputPath(path, folder, exists) {
  const { ext } = stillOutput(path);
  const dir = folder || dirname(path);
  const stem = basename(path, extname(path));
  for (let n = 1; ; n++) {
    const out = join(dir, `${stem}_CLog2${n > 1 ? `-${n}` : ''}${ext}`);
    if (!exists(out)) return out;
  }
}
