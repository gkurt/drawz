/**
 * The Eraser on a picture: the pixels under the disc go transparent. The work is done on a
 * canvas the size of the picture, one per image shape touched, punched incrementally as the
 * hand moves; on release the canvas is baked to a PNG and the shape names the new picture,
 * so nothing downstream learns a mask. The geometry is in `erase.ts`; this file is the part
 * that needs a canvas, kept apart so the rest can be tested without one.
 */
import { cropOf, type ImageGeometry, type Point, type Shape } from '#src/model/shapes.ts';
import { asImageSource, type ScratchCanvas, scratchCanvas } from './canvas.ts';
import { pictureLayout, toLocal } from './geometry.ts';

/** Longest edge of the preview an image op carries when the picture itself is kept. */
export const PREVIEW_PX = 256;
/** Longest edge the op carries when nothing keeps the picture, and the op is the picture. */
export const EMBEDDED_PX = 1280;

/** Longest edge, in logical units, of a picture placed at its own proportions. */
export const PLACED_IMAGE_LOGICAL = 450;

/** The box a picture of natural size `nw`x`nh` is placed in when nobody drew one. */
export function placedImageSize(nw: number, nh: number): { w: number; h: number } {
  const aspect = (nh === 0 || Number.isNaN(nh) ? 1 : nh) / (nw === 0 || Number.isNaN(nw) ? 1 : nw);
  return nw >= nh
    ? { w: PLACED_IMAGE_LOGICAL, h: PLACED_IMAGE_LOGICAL * aspect }
    : { w: PLACED_IMAGE_LOGICAL / aspect, h: PLACED_IMAGE_LOGICAL };
}
/** Most pixels a picture may have and still be erased into: a canvas this size is four
 *  bytes a pixel, and the browser refuses far larger ones silently. Past it the picture is
 *  the Deleter's. */
export const MAX_RASTER_PX = 24_000_000;

/** A canvas holding one image shape's pixels, as the gesture has left them. */
export interface Raster {
  canvas: ScratchCanvas;
  ctx: CanvasRenderingContext2D;
  /** The picture's natural size, which the canvas is. */
  w: number;
  h: number;
}

/** A disc in a picture's own pixels. */
export interface PixelDisc {
  x: number;
  y: number;
  r: number;
}

/** The natural size of a decoded picture, or null for a source that has none to give. */
export function sourceSize(source: CanvasImageSource): { w: number; h: number } | null {
  const s = source as { naturalWidth?: number; naturalHeight?: number; width?: unknown; height?: unknown };
  if (typeof s.naturalWidth === 'number' && typeof s.naturalHeight === 'number')
    return s.naturalWidth > 0 && s.naturalHeight > 0 ? { w: s.naturalWidth, h: s.naturalHeight } : null;

  if (typeof s.width === 'number' && typeof s.height === 'number') return s.width > 0 && s.height > 0 ? { w: s.width, h: s.height } : null;

  return null;
}

/** A raster of `source`, or null where there is no document to make a canvas in or the picture is too big. */
export function openRaster(source: CanvasImageSource): Raster | null {
  const size = sourceSize(source);
  if (!size || size.w * size.h > MAX_RASTER_PX) return null;
  const canvas = scratchCanvas(size.w, size.h);
  const ctx = canvas?.getContext('2d');
  if (!canvas) return null;
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, size.w, size.h);
  return { canvas, ctx, w: size.w, h: size.h };
}

/**
 * The eraser's page-space discs in an image shape's pixels. The picture is painted over
 * {@link pictureLayout} — the whole box, or a centred fit inside a box the user drew,
 * in a frame with that box's own reshaping divided out — so a local point is measured in
 * that same frame and scaled by the raster over the box. The radius scales by the frame's
 * scale, uniform by construction, and by the fit, uniform too. The box shows only the part of
 * the raster a crop keeps, so that part is what it is scaled against and offset into.
 */
export function pixelDiscs(shape: Shape, raster: { w: number; h: number }, discs: readonly Point[], r: number): PixelDisc[] {
  const { pose, box } = pictureLayout(shape, raster);
  const crop = cropOf(shape.geometry as ImageGeometry);
  const sx = (raster.w * crop.w) / box.w;
  const sy = (raster.h * crop.h) / box.h;
  const det = Math.sqrt(Math.abs(pose[0] * pose[3] - pose[1] * pose[2]));
  const scale = det > 0 ? det : 1;
  const pr = (r / scale) * Math.sqrt(sx * sy);
  return discs.map((d) => {
    const l = toLocal(pose, d.x, d.y);
    return {
      x: crop.x * raster.w + (l.x - box.x) * sx,
      y: crop.y * raster.h + (l.y - box.y) * sy,
      r: pr,
    };
  });
}

/** Make the pixels under each disc transparent. */
export function punch(raster: Raster, discs: readonly PixelDisc[]): void {
  const { ctx } = raster;
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  for (const d of discs) {
    ctx.moveTo(d.x + d.r, d.y);
    ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();
}

/** The raster as a PNG, since only PNG keeps the holes. */
export function pngBytes(raster: Raster): Uint8Array {
  return bytesOf(raster.canvas.toDataURL('image/png'));
}

/** The raster re-encoded as a PNG `data:` URL with its longest edge at most `max`: what the op carries. */
export function pngDataUrl(raster: Raster, max: number): string {
  const scale = Math.min(1, max / Math.max(raster.w, raster.h));
  if (scale >= 1) return raster.canvas.toDataURL('image/png');
  const small = scratchCanvas(Math.max(1, Math.round(raster.w * scale)), Math.max(1, Math.round(raster.h * scale)));
  const ctx = small?.getContext('2d');
  if (!small || !ctx) return raster.canvas.toDataURL('image/png');
  ctx.drawImage(asImageSource(raster.canvas), 0, 0, small.width, small.height);
  return small.toDataURL('image/png');
}

function bytesOf(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const bin = atob(comma < 0 ? dataUrl : dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
