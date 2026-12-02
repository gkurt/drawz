/**
 * Switching a text or image node between a box its content sizes (flexible: measured from
 * the writing, the picture's own) and a box its content is fitted into (fixed: the
 * user's). Either way round, what is on the page stays where it is.
 */
import type { Geometry, ImageGeometry, Shape, Style, TextGeometry, Transform } from '#src/model/shapes.ts';
import { textAlignOf, textFaceOf } from '#src/model/shapes.ts';
import { pictureLayout } from './geometry.ts';
import { alignIndent, fontSizeOf, textBox, textLayout } from './measure.ts';

export const SIZINGS = ['flexible', 'fixed'] as const;
export type Sizing = (typeof SIZINGS)[number];

export function sizingOf(shape: Shape): Sizing {
  return (shape.geometry as TextGeometry | ImageGeometry).constrained ? 'fixed' : 'flexible';
}

export interface Resized {
  transform?: Transform;
  geometry: Geometry;
  style?: Style;
}

export function resizedTo(shape: Shape, sizing: Sizing): Resized | null {
  if (sizingOf(shape) === sizing) return null;
  if (shape.type === 'text') return sizing === 'fixed' ? textToFixed(shape) : textToFlexible(shape);
  if (shape.type === 'image') return sizing === 'fixed' ? imageToFixed(shape) : imageToFlexible(shape);
  return null;
}

/** A fixed box's ceiling is in page units, so it takes the scale the flexible node wore:
 *  the writing then fits the box it already filled, at the size it was. */
function textToFixed(shape: Shape): Resized {
  const g = shape.geometry as TextGeometry;
  const sx = Math.hypot(shape.transform[0], shape.transform[1]);
  const scale = Number.isFinite(sx) && sx > 0 ? sx : 1;
  return {
    geometry: { ...g, constrained: true },
    style: { ...shape.style, fontSize: fontSizeOf(shape) * scale },
  };
}

/** The writing keeps the size the box fitted it to, and the box closes round it where its
 *  alignment set it: a centred line stays centred on the page. */
function textToFlexible(shape: Shape): Resized {
  const g = shape.geometry as TextGeometry;
  const layout = textLayout(shape);
  const box = textBox(g.text, layout.fontSize, undefined, textFaceOf(shape.style));
  const dx = alignIndent(layout.w - box.w, textAlignOf(shape.style));
  const [a, b, c, d, e, f] = layout.pose;
  const { constrained: _, ...rest } = g;
  const geometry: TextGeometry = { ...rest, w: box.w, h: box.h };
  if (g.tail) {
    const fx = g.w !== 0 ? layout.w / g.w : 1;
    const fy = g.h !== 0 ? layout.h / g.h : 1;
    geometry.tail = { x: g.tail.x * fx - dx, y: g.tail.y * fy };
  }
  return {
    transform: [a, b, c, d, e + a * dx, f + b * dx],
    geometry,
    style: { ...shape.style, fontSize: layout.fontSize },
  };
}

/** A fixed picture is fitted at its own proportions into the box it filled, which it
 *  already has, so only the box's owner changes. */
function imageToFixed(shape: Shape): Resized {
  return { geometry: { ...(shape.geometry as ImageGeometry), constrained: true } };
}

/** The box closes onto the picture where the fit put it. Without the picture's own size,
 *  which only a blob records, the box is taken to be it. */
function imageToFlexible(shape: Shape): Resized {
  const g = shape.geometry as ImageGeometry;
  const { constrained: _, ...rest } = g;
  const natural = g.blob ? { w: g.blob.w, h: g.blob.h } : null;
  if (!natural) return { geometry: rest };
  const { pose, box } = pictureLayout(shape, natural);
  const [a, b, c, d, e, f] = pose;
  return {
    transform: [a, b, c, d, e + a * box.x + c * box.y, f + b * box.x + d * box.y],
    geometry: { ...rest, w: box.w, h: box.h },
  };
}
