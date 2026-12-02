/**
 * The mosaic: a rectangle that pixelates what is under it in the paint order, the picture and
 * the ink before it. The picture comes from the surface it sits on, handed over as a
 * {@link Backdrop}. Painted by `crates/draw` (`mosaic.rs`), in a page through
 * `drawzee/web`, which asks the page for the backdrop by hook.
 *
 * The one rule: a mosaic never shows what it hides. A backdrop that is missing, undecoded,
 * mid-seek or tainted is a flat {@link NEUTRAL} ground. A failure must never degrade to
 * readable.
 */
import type { Shape } from "#src/model/shapes.ts";

/** A surface's offer of the pixels behind the ink. `paint` gets a context whose transform
 *  matches the ink context's. `false` (or a throw) means no pixels; the caller uses {@link NEUTRAL}. */
export interface Backdrop {
  paint(ctx: CanvasRenderingContext2D): boolean;
}

/** Leave every mosaic region and magnifier lens transparent, for a picture too small for
 *  either to show anything: a map of the drawing. */
export const PUNCH = "punch" as const;

/** What a render target does about mosaics. `undefined` is the neutral fill. */
export type MosaicSource = Backdrop | typeof PUNCH | undefined;

/** The fallback block. A mid grey: it must read as withheld on any content and never as
 *  something the user chose. */
export const NEUTRAL = "#8A8A8A";

/** Whether a scene needs a mosaic pass at all, so a surface never pays for a grab it has no use for. */
export function hasMosaic(shapes: Iterable<Shape>): boolean {
  // A magnifier shows the same pixels a mosaic hides, so it asks for the same backdrop.
  for (const shape of shapes) if (shape.type === "mosaic" || shape.type === "magnifier") return true;
  return false;
}
