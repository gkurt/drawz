/**
 * Getting a luma plane out of whatever the browser has already decoded. Downscaling here keeps
 * detection cheap on a 4K/5K source.
 */

/** Downscaled width for the gradient pass. */
export const DETECT_WIDTH = 320;

export interface LumaSample {
  luma: Float32Array;
  width: number;
  height: number;
  /** Coarse content hash, for skipping a re-detect on an unchanged frame. */
  hash: number;
}

/**
 * Draw `source` into `canvas` at `targetWidth` and read back its luma plane. `null` when the
 * source has no dimensions yet, the draw fails, or the canvas is tainted; a caller should then
 * treat detection as unavailable rather than broken.
 */
export function sampleLuma(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvas: HTMLCanvasElement,
  targetWidth: number = DETECT_WIDTH,
): LumaSample | null {
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) return null;
  const width = Math.max(3, Math.min(targetWidth, Math.round(sourceWidth)));
  const height = Math.max(3, Math.round((width * sourceHeight) / sourceWidth));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  let pixels: Uint8ClampedArray;
  try {
    ctx.drawImage(source, 0, 0, width, height);
    pixels = ctx.getImageData(0, 0, width, height).data;
  } catch {
    return null;
  }

  return lumaOf(pixels, width, height);
}

/** The luma plane of RGBA pixels already read back, `width` by `height`. */
export function lumaOf(pixels: Uint8ClampedArray, width: number, height: number): LumaSample {
  const luma = new Float32Array(width * height);
  let hash = 0;
  for (let i = 0; i < luma.length; i++) {
    const o = i * 4;
    luma[i] = 0.299 * pixels[o]! + 0.587 * pixels[o + 1]! + 0.114 * pixels[o + 2]!;
  }
  for (let i = 0; i < luma.length; i += 97) hash = (hash + luma[i]!) | 0;
  return { luma, width, height, hash };
}
