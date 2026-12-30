/**
 * The drawing as a picture to keep: the ink at the size asked, over the picture it was drawn
 * on when there is one, with the ground's colour and none of its guides. Painted once, after
 * every placed picture and the text face have arrived, so nothing is missing from the result.
 */
import {
  type Backdrop,
  type BlobPictures,
  type Controller,
  ImageCache,
  type ImageGeometry,
  loadTextFont,
  LOGICAL_WIDTH,
  type PictureDecoder,
  scaleTranslate,
  type Shape,
} from '#src/index.ts';
import { drawScene, loadInk } from './index.ts';

/** A part of the page, in page units. */
export interface PictureRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PictureOptions {
  /**
   * The pixel size of the picture the drawing is over. The page's width spans it, as it
   * does on a surface with no camera, and the result is this size.
   */
  size?: { width: number; height: number };
  /** The part of the page to keep. By default the sheet, else the marks with `margin` round them. */
  region?: PictureRegion;
  /** Room round the marks when there is no sheet, in page units. 16 by default. */
  margin?: number;
  /** Pixels a page unit, where `size` does not set it. 1 by default; 2 for a dense screen. */
  scale?: number;
  /** The picture under the ink, painted into the whole result and read by mosaics and lenses. */
  backdrop?: Backdrop;
  /** Where blob pictures are, as the surface's `pictures`: without it they keep their preview. */
  pictures?: BlobPictures;
  decode?: PictureDecoder;
  /**
   * The most pixels the result may have; past it the scale is lowered. iOS Safari refuses a
   * canvas larger than 4096², so that is the default.
   */
  maxPixels?: number;
}

const MARGIN = 16;
const MAX_PIXELS = 4096 * 4096;

/** The drawing painted into a new canvas, or `null` when there is nothing to paint or the
 *  browser will not make the canvas. */
export async function renderPicture(controller: Controller, options: PictureOptions = {}): Promise<HTMLCanvasElement | null> {
  const frame = pictureFrame(controller, options);
  if (!frame) return null;
  const { region, scale } = frame;
  const width = Math.max(1, Math.round(region.w * scale));
  const height = Math.max(1, Math.round(region.h * scale));

  // A picture made to keep is never written without its ink, so a renderer that will not load fails the export.
  await loadInk();
  await loadTextFont().catch(() => {});
  const shapes = controller.scene.resolvedShapes();
  const images = await decoded(shapes, options);

  const out = canvas(width, height);
  const ctx = out?.getContext('2d');
  if (!out || !ctx) return null;
  const { backdrop } = options;
  // `drawScene` clears what it paints on, so ink over a picture gets a raster of its own.
  const ink = backdrop ? canvas(width, height) : out;
  const inkCtx = ink?.getContext('2d');
  if (!inkCtx || !ink) return null;
  drawScene(
    inkCtx,
    scaleTranslate(scale, -region.x * scale, -region.y * scale),
    shapes,
    images,
    backdrop,
    (shape) => controller.clipOf(shape),
    controller.ground(),
    false,
  );
  if (backdrop && ink !== out) {
    try {
      backdrop.paint(ctx, null);
    } catch {
      // A picture that cannot be painted leaves the ink on its own rather than no export.
    }
    ctx.drawImage(ink, 0, 0);
  }
  return out;
}

/** {@link renderPicture} encoded as a file: PNG by default, `quality` for JPEG and WebP. */
export async function exportPicture(
  controller: Controller,
  options: PictureOptions & { type?: string; quality?: number } = {},
): Promise<Blob | null> {
  const out = await renderPicture(controller, options);
  if (!out) return null;
  return new Promise((settle) => {
    out.toBlob(settle, options.type ?? 'image/png', options.quality);
  });
}

/** What {@link renderPicture} would keep, and at what scale: so a page can say the size before painting. */
export function pictureFrame(
  controller: Pick<Controller, 'extent' | 'ground'>,
  options: PictureOptions = {},
): { region: PictureRegion; scale: number } | null {
  const { size } = options;
  let region = options.region ?? null;
  let scale = options.scale ?? 1;
  if (size && size.width > 0 && size.height > 0) {
    scale = size.width / LOGICAL_WIDTH;
    region ??= { x: 0, y: 0, w: LOGICAL_WIDTH, h: size.height / scale };
  }
  if (!region) {
    const extent = controller.extent();
    if (!extent) return null;
    const room = controller.ground().sheet ? 0 : (options.margin ?? MARGIN);
    region = { x: extent.x - room, y: extent.y - room, w: extent.w + room * 2, h: extent.h + room * 2 };
  }
  if (!(region.w > 0) || !(region.h > 0) || !(scale > 0)) return null;
  const most = options.maxPixels ?? MAX_PIXELS;
  const pixels = region.w * scale * region.h * scale;
  if (pixels > most) scale *= Math.sqrt(most / pixels);
  return { region, scale };
}

/**
 * Every placed picture decoded whole and pinned, one at a time: the cache's budget would drop
 * an earlier one while a later one decodes, and a surface's cache holds them at painted size.
 */
export async function decoded(shapes: Shape[], options: Pick<PictureOptions, 'pictures' | 'decode'>): Promise<ImageCache> {
  let wake = () => {};
  const images = new ImageCache(() => wake(), undefined, options.decode);
  const settled = async (src: string) => {
    images.get(src);
    while (images.busy) await new Promise<void>((resolve) => (wake = resolve));
    return images.get(src);
  };
  for (const shape of shapes) {
    if (shape.type !== 'image') continue;
    const g = shape.geometry as ImageGeometry;
    const url = g.blob ? options.pictures?.(g.blob.hash) : null;
    if (g.blob && url) {
      const whole = await settled(url);
      if (whole) {
        images.holdBlob(g.blob.hash, whole);
        continue;
      }
    }
    if (!g.src) continue;
    const preview = await settled(g.src);
    if (preview) images.hold(g.src, preview);
  }
  return images;
}

export function canvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  return el;
}
