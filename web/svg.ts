/**
 * The drawing as an SVG to keep: the same marks a picture shows ({@link renderPicture}), as
 * paths and text that stay sharp at any size and open in any editor of vector art, with the
 * drawing itself kept inside, so drawzee opens the file again whole (`parseDocument`).
 * What only pixels show (a mosaic, a lens, a finish's cast) is laid in as pictures.
 */
import { type ActorEntry, type AssetEntry, type Controller, embedDocument, loadTextFont, scaleTranslate } from '#src/index.ts';
import { drawSceneSvg, loadInk } from './index.ts';
import { decoded, pictureFrame, type PictureOptions } from './picture.ts';

export interface SvgOptions extends Omit<PictureOptions, 'size'> {
  /**
   * File units a page unit. 1 by default: a file as many units across as the drawing. A
   * reader scales it freely; this sets the size it opens at.
   */
  scale?: number;
  /** Canvas pixels a file unit for what is laid in as pictures. 2 by default. */
  rasterScale?: number;
  /**
   * The drawing kept inside, as `controller.toDocument` takes its options, so the file opens
   * again whole; `false` for a picture alone.
   */
  scene?: false | { savedAt?: string; actors?: ActorEntry[]; assets?: Record<string, AssetEntry> };
}

/** The drawing written as an SVG document, or `null` when there is nothing to write or the
 *  renderer cannot load here. */
export async function renderSvg(controller: Controller, options: SvgOptions = {}): Promise<string | null> {
  // Its frame alone: the pixel cap is the raster's, settled below.
  const frame = pictureFrame(controller, { ...options, maxPixels: Number.POSITIVE_INFINITY });
  if (!frame) return null;
  const { region, scale } = frame;
  const width = region.w * scale;
  const height = region.h * scale;
  let rasterScale = options.rasterScale ?? 2;
  const pixels = width * rasterScale * height * rasterScale;
  const most = options.maxPixels ?? 4096 * 4096;
  if (pixels > most) rasterScale *= Math.sqrt(most / pixels);

  // A file made to keep is never written without its ink, so a renderer that will not load fails the export.
  await loadInk();
  await loadTextFont().catch(() => {});
  const shapes = controller.scene.resolvedShapes();
  const images = await decoded(shapes, options);
  const under = options.backdrop ? backdropPicture(options.backdrop, width * rasterScale, height * rasterScale) : null;
  const svg = drawSceneSvg(scaleTranslate(scale, -region.x * scale, -region.y * scale), shapes, {
    width,
    height,
    rasterScale,
    images,
    mosaic: options.backdrop,
    clipOf: (shape) => controller.clipOf(shape),
    under,
    paper: controller.ground().color,
  });
  if (svg === null || options.scene === false) return svg;
  return embedDocument(svg, controller.toDocument(options.scene ?? {}));
}

/** {@link renderSvg} as a file to save. */
export async function exportSvg(controller: Controller, options: SvgOptions = {}): Promise<Blob | null> {
  const svg = await renderSvg(controller, options);
  return svg === null ? null : new Blob([svg], { type: 'image/svg+xml' });
}

/** The backdrop painted once into a canvas of the file's raster size, to lay under the drawing. */
function backdropPicture(backdrop: NonNullable<PictureOptions['backdrop']>, width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(width));
  out.height = Math.max(1, Math.round(height));
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  try {
    backdrop.paint(ctx, null);
  } catch {
    // A picture that cannot be painted leaves the drawing on its own rather than no export.
    return null;
  }
  return out;
}
