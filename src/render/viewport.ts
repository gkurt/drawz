import { apply, invert, scaleTranslate } from '#src/model/matrix.ts';
/**
 * Maps the shared logical space onto a render target's device pixels. A viewport is a 2×3
 * affine {@link Transform}, so logical→view and shape-local→page compose with one
 * {@link multiply}. Every view (a surface over the screen, a remote view of it, a still picture's raster)
 * builds one with {@link viewportForSource}.
 *
 * A display maps logical space across the full view width. A window uses a fixed sheet
 * {@link WINDOW_CANVAS_WIDTH} wide anchored at its top-left, so ink stays put as the window
 * reflows rather than rescaling; each view scales it by `viewWidth / contentWidth`, the window's content width in logical points.
 */
import { LOGICAL_WIDTH, type Transform } from '#src/model/shapes.ts';

/** logical→view mapping: a 2×3 affine (uniform scale+translate for every view). */
export type Viewport = Transform;

/** Whether a source is a whole display or a single application window. */
export type SourceKind = 'display' | 'window';

/**
 * Fixed reference width (logical points) for a window source's drawing sheet. An app window
 * resizes freely while it is drawn on and its content reflows rather than scaling, so mapping the
 * sheet to the live width would misplace ink on every resize.
 */
export const WINDOW_CANVAS_WIDTH = 1280;

/** Fit `LOGICAL_WIDTH` across the given view rect. For a full-bleed surface pass `{left:0, top:0, width}`. */
export function viewportForRect(rect: { left: number; top: number; width: number }): Viewport {
  return scaleTranslate(rect.width / LOGICAL_WIDTH, rect.left, rect.top);
}

/**
 * The logical→view viewport for one source in one view. `left`/`top`/`viewWidth` place the
 * source's content in the view's pixels; `contentWidth` (logical points) is required for window
 * sources and ignored for displays. `logicalWidth` is the width the drawing was made across,
 * for one that declared its own ({@link LOGICAL_WIDTH} otherwise).
 */
export function viewportForSource(o: {
  kind: SourceKind;
  left: number;
  top: number;
  viewWidth: number;
  contentWidth?: number;
  logicalWidth?: number;
}): Viewport {
  const width = o.logicalWidth !== undefined && o.logicalWidth > 0 ? o.logicalWidth : LOGICAL_WIDTH;
  if (o.kind === 'window') {
    const ref = o.contentWidth !== undefined && o.contentWidth > 0 ? o.contentWidth : o.viewWidth;
    return scaleTranslate((WINDOW_CANVAS_WIDTH / width) * (o.viewWidth / ref), o.left, o.top);
  }
  return scaleTranslate(o.viewWidth / width, o.left, o.top);
}

/** Map a logical point to view (device) px. */
export function toScreen(v: Viewport, x: number, y: number) {
  return apply(v, x, y);
}

/** Map a view (device) px point back to logical space. */
export function toLogical(v: Viewport, x: number, y: number) {
  return apply(invert(v), x, y);
}

/** A logical length in view px. The viewport is a uniform scale, so its factor is `v[0]`. */
export function viewportScale(v: Viewport): number {
  return v[0];
}

/**
 * A rectangle of the surface (view px) as a rectangle of the logical page, for an
 * attachment target. Divide the size by the scale: mapping the far corner through
 * `toLogical` is only equivalent while the viewport has no translation, and the width came out short by the offset.
 */
export function toLogicalRect(v: Viewport, x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const origin = toLogical(v, x, y);
  const s = viewportScale(v);
  const scale = s === 0 || Number.isNaN(s) ? 1 : s;
  return { x: origin.x, y: origin.y, w: w / scale, h: h / scale };
}
