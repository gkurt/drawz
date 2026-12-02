/**
 * The frame a text recognizer is shown when the user holds a run of ink still: the
 * strokes alone, dark on light, at a size worth reading. Shared because any end may ask —
 * the app with the recognizer reads it directly, and a remote surface sends the same PNG to
 * whichever peer has a recognizer.
 */
import { bounds, scaleTranslate, type Bounds, type Shape } from "#src/index.ts";
import { drawScene, loadInk } from "./index.ts";

/**
 * How tall the ink is drawn for the recognizer, in pixels. A word may be 30 logical units
 * tall on a scaled display, where a recognizer reads aliasing rather than letters. Scaling up is free: the strokes are vectors.
 */
const READ_AT_PX = 320;

/** Room around the ink, in multiples of {@link READ_AT_PX}: a word flush to the frame's edge reads the edge as part of the word. */
const MARGIN = 0.25;

/** As large as one word's frame may get. A word that would rasterize larger was already large enough to read. */
const MAX_PX = 4096;

/**
 * How wide the ink is drawn for the recognizer, as a fraction of {@link READ_AT_PX},
 * whatever pen it was written with. A stroke's own width survives the scale-up: a fat
 * highlighter arrives as a blot with the counters filled in, a hairline as a wire, and
 * neither is what the reader was trained on. So every reading is of the same pen, the same argument the colour is thrown away under.
 */
const INK_WEIGHT = 0.05;

/** The union of the shapes' page-space boxes, or `null` for nothing to draw. */
function span(ink: Shape[]): Bounds | null {
  let box: Bounds | null = null;
  for (const shape of ink) {
    const one = bounds(shape);
    box = box
      ? {
          minX: Math.min(box.minX, one.minX),
          minY: Math.min(box.minY, one.minY),
          maxX: Math.max(box.maxX, one.maxX),
          maxY: Math.max(box.maxY, one.maxY),
        }
      : one;
  }
  return box;
}

/**
 * The ink alone, as base64 PNG, dark on light whatever colour it was drawn in. The palette
 * has white ink as readily as black, and a white word on a white frame is a blank page. So
 * the strokes are painted onto a transparent frame and the coverage is read out, which is
 * the same picture for every palette and keeps the anti-aliasing.
 *
 * Nothing but the strokes goes into the frame: not the screen behind the surface, not the
 * other ink, not the picture under it.
 */
export async function inkFrame(ink: Shape[]): Promise<string | null> {
  const box = span(ink);
  if (!box) return null;
  const wide = box.maxX - box.minX;
  const tall = box.maxY - box.minY;
  if (!(wide > 0) || !(tall > 0)) return null;
  const scale = Math.min(READ_AT_PX / tall, MAX_PX / (wide * (1 + 2 * MARGIN)));
  if (!(scale > 0)) return null;
  const pad = READ_AT_PX * MARGIN;
  const width = Math.ceil(wide * scale + 2 * pad);
  const height = Math.ceil(tall * scale + 2 * pad);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  // Painted at once below, and read straight back: the renderer must be there first.
  await loadInk();
  // One pen for every reading (see INK_WEIGHT). The width is in logical units, so it is divided back out through the scale.
  const written = ink.map((shape) => ({
    ...shape,
    style: { ...shape.style, size: (READ_AT_PX * INK_WEIGHT) / scale },
  }));
  drawScene(ctx, scaleTranslate(scale, pad - box.minX * scale, pad - box.minY * scale), written);
  const pixels = ctx.getImageData(0, 0, width, height);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const shade = 255 - data[i + 3]!;
    data[i] = shade;
    data[i + 1] = shade;
    data[i + 2] = shade;
    data[i + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}
