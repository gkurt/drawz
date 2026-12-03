/**
 * A map of an edgeless page: the drawing small, and where on it the camera is. Zooming in
 * costs the bearings fitting gave for free, so a canvas keeps a map of itself while any of it
 * is out of view. What is mapped is the drawing's extent, the sheet else the marks with room
 * round them, as an export keeps it; the window may run past it where the view does.
 */
import { type Controller, MOSAIC_PUNCH, scaleTranslate } from '#src/index.ts';
import { drawScene, pictureFrame, type PictureRegion } from '#web/index.ts';
import type { View } from './camera.ts';
import type { Surface } from './surface.ts';

/** A rect as fractions of the mapped region: its top-left at 0,0, its far corner at 1,1. */
export interface MapRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Within this of an edge, the view is at it: a camera's numbers never land exactly. */
const AT = 1e-3;

/** What a map maps, in page units; `null` for a drawing with nothing in it. */
export function mapFrame(controller: Pick<Controller, 'extent' | 'ground'>, margin = 16): PictureRegion | null {
  return pictureFrame(controller, { margin })?.region ?? null;
}

/** The part of `frame` a container of `size` shows through `view`. */
export function mapWindow(view: View, size: { width: number; height: number }, frame: PictureRegion): MapRegion {
  return {
    x: (-view.x / view.zoom - frame.x) / frame.w,
    y: (-view.y / view.zoom - frame.y) / frame.h,
    width: size.width / view.zoom / frame.w,
    height: size.height / view.zoom / frame.h,
  };
}

/** `view` moved, at its zoom, so the point `at` of `frame` is in the middle of the container. */
export function mapCentredOn(
  view: View,
  size: { width: number; height: number },
  frame: PictureRegion,
  at: { x: number; y: number },
): View {
  return {
    zoom: view.zoom,
    x: size.width / 2 - (frame.x + at.x * frame.w) * view.zoom,
    y: size.height / 2 - (frame.y + at.y * frame.h) * view.zoom,
  };
}

/** Whether any of the frame is out of view: the only time a map tells anyone anything. */
export function mapCut(window: MapRegion): boolean {
  return window.x > AT || window.y > AT || window.x + window.width < 1 - AT || window.y + window.height < 1 - AT;
}

/**
 * The drawing into `ctx`, `frame` filling its canvas: the ground and the marks, through the
 * renderer the page paints with, so a mark on the map cannot disagree with the page. A drawing
 * over a picture has no ground, so the picture a map lays under it shows through. `images` is
 * a surface's, or any page's own cache. A mosaic this small is a hole either way.
 */
export function paintMap(
  ctx: CanvasRenderingContext2D,
  surface: Pick<Surface, 'images'>,
  controller: Pick<Controller, 'scene' | 'clipOf' | 'ground'>,
  frame: PictureRegion,
): void {
  const s = ctx.canvas.width / frame.w;
  drawScene(
    ctx,
    scaleTranslate(s, -frame.x * s, -frame.y * s),
    controller.scene.resolvedShapes(),
    surface.images,
    MOSAIC_PUNCH,
    (shape) => controller.clipOf(shape),
    controller.ground(),
    false,
  );
}
