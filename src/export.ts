/**
 * Annotation export: the scene as a flat list of annotations to keep beside the picture it
 * was drawn on, in logical space; the app maps them to physical pixels.
 * Annotation `type` is tool-declared, never recognized: a hand-drawn arrow exports as
 * `freehand`. Ids follow creation order over every shape that ever existed, so a deleted
 * shape leaves a gap, never a renumbering.
 */
import type { Scene } from "./model/scene.ts";
import type {
  CounterGeometry,
  ImageGeometry,
  Marker,
  MosaicEffect,
  MosaicGeometry,
  Point,
  SegmentGeometry,
  Shape,
  TextGeometry,
} from "./model/shapes.ts";
import {
  type StampGlyph,
  defaultTail,
  plateOf,
  spotOf,
  stampOf,
  zoomOf,
  lensHalf,
  lensShapeOf,
  backgroundOf,
  badgeOf,
  cornerRadius,
  counterLabel,
  cropOf,
  DEFAULT_MARKERS,
  isWholePicture,
  markedText,
  markersOf,
  mosaicAmount,
  mosaicOf,
  mosaicScrim,
} from "./model/shapes.ts";
import { decompose } from "./model/matrix.ts";
import { type ErasedTrail, erasedOf } from "./model/erased.ts";
import { applyTransform, bounds, curveVia, isCurved, obbCorners, pagePoints, scaleFree } from "./render/geometry.ts";
import { fontSizeOf } from "./render/measure.ts";

/** `[x, y, w, h]` in logical space. */
export type CaptureBox = [number, number, number, number];

/** How a `bbox`-carrying annotation is tilted, degrees clockwise. `bbox` stays the
 *  axis-aligned cover; `angle` says how the content inside is rotated. Absent means upright. */
export type CaptureAngle = number;

/**
 * One exported annotation in logical space. An `image` carries its source as a data URL; an
 * app writing the export to disk may store the picture beside it and point there instead.
 * Every `color` may carry an alpha (`#rrggbbaa`): transparency is part of the colour.
 */
export type CaptureAnnotation =
  | {
      id: string;
      order: number;
      type: "freehand";
      bbox: CaptureBox;
      enclosedBbox: CaptureBox | null;
      color: string;
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "arrow";
      from: [number, number];
      to: [number, number];
      color: string;
      /** A curved arrow bows through this point, halfway along. Absent when straight. */
      via?: [number, number];
      /** What is drawn at the tail, head and middle. Each absent for the default (nothing,
       *  arrowhead, nothing), so `head: "none"` alone describes a line. */
      tail?: Marker;
      head?: Marker;
      mid?: Marker;
    }
  | {
      id: string;
      order: number;
      type: "text";
      bbox: CaptureBox;
      content: string;
      /** Where a callout's tail points: what the words are said about. Absent on plain text. */
      tail?: [number, number];
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "spotlight";
      /** The region left lit; everything else was dimmed to point at it. */
      shape: "rect" | "ellipse";
      bbox: CaptureBox;
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "magnifier";
      /** The detail shown enlarged, and the middle of the lens it is shown in. */
      from: [number, number];
      to: [number, number];
      /** The lens's half-width. */
      radius: number;
      /** The lens's half-height; absent where it is the half-width. */
      radiusY?: number;
      /** `rect` for a rectangular lens; absent for an elliptical one. */
      shape?: "rect";
      /** How many times the detail is enlarged. */
      zoom: number;
    }
  | {
      id: string;
      order: number;
      type: "stamp";
      glyph: StampGlyph;
      bbox: CaptureBox;
      color: string;
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "shape";
      shape: "rect" | "ellipse";
      bbox: CaptureBox;
      color: string;
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "highlight";
      /** The band, which is the line of writing it was laid on, not the path of the hand. */
      bbox: CaptureBox;
      /** The translucent ink, alpha included. */
      color: string;
      /** What the writing under the band said when it was drawn. Absent where nothing
       *  could read it, which is not the same as blank. */
      marked?: string;
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "image";
      bbox: CaptureBox;
      src: string;
      /** The full picture's blob hash.
       *  Whoever stores the export keeps the blob at full resolution and falls back to
       *  `src`, the preview. */
      blob?: string;
      /** The part of the picture `bbox` shows, `[x, y, w, h]` in fractions of its width and
       *  height. Absent for the whole of it. */
      crop?: [number, number, number, number];
      angle?: CaptureAngle;
    }
  | {
      id: string;
      order: number;
      type: "mosaic";
      bbox: CaptureBox;
      /** How much detail the redaction destroys, in logical units: block edge for `mosaic`,
       *  blur radius for `blur`. What an app needs to reproduce it on the picture's pixels. */
      cell: number;
      /** Which way the region was destroyed. Absent means `mosaic`. */
      effect?: MosaicEffect;
      /** How much of `color` was washed over the region, 0..1. Absent means none. Hiding on
       *  top of `cell`, never a way to see through it. */
      scrim?: number;
      /** The scrim's colour, present only with a `scrim`. */
      color?: string;
      angle?: CaptureAngle;
    };

/**
 * Where a mosaic actually is, for the consumer that destroys pixels. Separate from the
 * annotation because `bbox` plus `angle` cannot express a sheared box; the redaction must
 * not be lossy, so it travels as the four drawn corners.
 */
export interface CaptureMosaic {
  /** The `aN` id of the annotation this is the geometry of. */
  id: string;
  /** Corners in logical space, TL, TR, BR, BL: exact under rotation, scale and shear. */
  quad: [number, number][];
  /** How much detail to destroy, in logical units. */
  cell: number;
  /** Which way to destroy it. Absent means `mosaic`. */
  effect?: MosaicEffect;
  /** A wash of `color` over the region, 0..1. Absent means none, and then `color` is absent too. */
  scrim?: number;
  /** The scrim's colour. */
  color?: string;
  /** How far its corners are rounded, in logical units along its own sides, already held to
   *  half its shorter side. Absent means square. */
  radius?: number;
  /** Where the eraser opened the region, in fractions of the quad: TL is `[0, 0]`, TR
   *  `[1, 0]`, BL `[0, 1]`. Absent means none; a consumer that ignores it hides more. */
  erased?: ErasedTrail[];
}

export interface CaptureExport {
  annotations: CaptureAnnotation[];
  /** Every mosaic's exact placement, in draw order. When non-empty the consumer must apply
   *  it: unbaked mosaics show what the user hid. */
  mosaics: CaptureMosaic[];
  /** The next free annotation index, counting tombstones, so the app can append
   *  annotations of its own without colliding with a drawn id. */
  next: number;
}

/** Export the live shapes as annotations in creation order. Geometry is resolved
 *  to page space, so an attached shape exports where it is drawn; reference frames are not
 *  drawable and never consume an id. */
export function exportAnnotations(scene: Scene): CaptureExport {
  const records = scene.creationOrder();
  const annotations: CaptureAnnotation[] = [];
  const mosaics: CaptureMosaic[] = [];
  let order = 0;
  records.forEach((record, index) => {
    if (!record.shape) return; // tombstone: consumes its id, ships nothing
    order += 1;
    const shape = scene.resolvedShape(record.id) ?? record.shape;
    const id = `a${index + 1}`;
    const annotation = toAnnotation(shape, id, order);
    if (annotation) annotations.push(annotation);
    const redaction = mosaicRegionOf(shape, id);
    if (redaction) mosaics.push(redaction);
  });
  return { annotations, mosaics, next: records.length + 1 };
}

/**
 * One shape's redaction geometry, or `null` when it isn't a mosaic. Split out because a
 * video export's burn-in asks this of the shapes showing at each instant, and asking the same
 * function is the point: two exporters placing a mosaic is a redaction that can leak.
 */
export function mosaicRegionOf(shape: Shape, id: string): CaptureMosaic | null {
  if (shape.type !== "mosaic") return null;
  return {
    id,
    quad: obbCorners(shape).map((c) => [c.x, c.y] as [number, number]),
    cell: mosaicAmount(shape.style),
    ...effectOf(shape),
    ...scrimOf(shape),
    ...roundOf(shape),
    ...holesOf(shape),
  };
}

function toAnnotation(shape: Shape, id: string, order: number): CaptureAnnotation | null {
  switch (shape.type) {
    // Unreachable: `creationOrder` leaves an aid out ({@link isTransientType}). Stated so
    // adding another transient kind cannot make one appear in the export.
    case "ruler":
      return null;
    // A note is no mark on the picture: its thread is saved with the threads, not here.
    case "note":
      return null;
    case "stroke":
      return {
        id,
        order,
        type: "freehand",
        // Point bounds padded by half the stroke width.
        bbox: boxOf(shape, shape.style.size / 2),
        enclosedBbox: enclosedBbox(shape),
        color: shape.style.color,
        ...angleOf(shape),
      };
    case "arrow": {
      const [a, b] = pagePoints(shape);
      const from: [number, number] = [a?.x ?? 0, a?.y ?? 0];
      const to: [number, number] = [b?.x ?? 0, b?.y ?? 0];
      const curve = (shape.geometry as SegmentGeometry).curve;
      const via = a && b && isCurved(curve) ? curveVia(a, b, curve) : null;
      // A line is an arrow with bare ends: `from`/`to`/`via` keep it exact where a `bbox`
      // would throw its bow away.
      const markers = markersOf(shape.style);
      return {
        id,
        order,
        type: "arrow",
        from,
        to,
        color: shape.style.color,
        ...(via ? { via: [via.x, via.y] as [number, number] } : {}),
        ...(markers.a === DEFAULT_MARKERS.a ? {} : { tail: markers.a }),
        ...(markers.b === DEFAULT_MARKERS.b ? {} : { head: markers.b }),
        ...(markers.mid === DEFAULT_MARKERS.mid ? {} : { mid: markers.mid }),
      };
    }
    case "rect":
    case "ellipse":
      return {
        id,
        order,
        type: "shape",
        shape: shape.type,
        bbox: boxOf(shape),
        color: shape.style.color,
        ...angleOf(shape),
      };
    case "highlight": {
      const marked = markedText(shape);
      return {
        id,
        order,
        type: "highlight",
        bbox: boxOf(shape),
        color: shape.style.color,
        ...(marked ? { marked } : {}),
        ...angleOf(shape),
      };
    }
    case "text": {
      const g = shape.geometry as TextGeometry;
      const tail = plateOf(shape.style) === "bubble" ? (g.tail ?? defaultTail(fontSizeOf(shape), g.h)) : null;
      const at = tail ? applyTransform(shape.transform, tail.x, tail.y) : null;
      return {
        id,
        order,
        type: "text",
        bbox: boxOf(shape),
        content: g.text,
        ...(at ? { tail: [at.x, at.y] as [number, number] } : {}),
        ...angleOf(shape),
      };
    }
    case "spotlight":
      return { id, order, type: "spotlight", shape: spotOf(shape.style), bbox: boxOf(shape), ...angleOf(shape) };
    case "magnifier": {
      const [a, b] = pagePoints(shape);
      const { rx, ry } = lensHalf(shape);
      // Drawn at the transform's x scale both ways, as the renderer draws it.
      const { scaleX } = decompose(shape.transform);
      return {
        id,
        order,
        type: "magnifier",
        from: [a?.x ?? 0, a?.y ?? 0],
        to: [b?.x ?? 0, b?.y ?? 0],
        radius: rx * scaleX,
        ...(ry !== rx ? { radiusY: ry * scaleX } : {}),
        ...(lensShapeOf(shape.style) === "rect" ? { shape: "rect" as const } : {}),
        zoom: zoomOf(shape.style),
      };
    }
    case "stamp":
      return {
        id,
        order,
        type: "stamp",
        glyph: stampOf(shape.style),
        bbox: boxOf(shape),
        color: shape.style.color,
        ...angleOf(shape),
      };
    case "image": {
      const g = shape.geometry as ImageGeometry;
      return {
        id,
        order,
        type: "image",
        bbox: boxOf(shape),
        src: g.src,
        ...(g.blob ? { blob: g.blob.hash } : {}),
        ...cropOfImage(g),
        ...angleOf(shape),
      };
    }
    case "mosaic":
      // The one annotation the app must act on: it says which pixels to destroy before
      // encoding, so it ships `cell` as well as its box.
      return {
        id,
        order,
        type: "mosaic",
        bbox: boxOf(shape),
        cell: mosaicAmount(shape.style),
        ...effectOf(shape),
        ...scrimOf(shape),
        ...angleOf(shape),
      };
    case "counter":
      // A numbered badge exports as a text annotation carrying its digit; no new annotation type.
      return {
        id,
        order,
        type: "text",
        bbox: boxOf(shape),
        content: counterLabel((shape.geometry as CounterGeometry).n, badgeOf(shape.style).count),
        ...angleOf(shape),
      };
  }
}

/** An image's crop as the export writes it, omitted for the whole picture. */
function cropOfImage(g: ImageGeometry): { crop?: [number, number, number, number] } {
  const c = cropOf(g);
  if (isWholePicture(c)) return {};
  const round = (n: number) => Math.round(n * 1e4) / 1e4;
  return { crop: [round(c.x), round(c.y), round(c.w), round(c.h)] };
}

/** A mosaic's effect, omitted when it is the default, so a redaction by blocks writes the
 *  same annotation as one with no effect field. */
function effectOf(shape: Shape): { effect?: MosaicEffect } {
  const { effect } = mosaicOf(shape.style);
  return effect === "mosaic" ? {} : { effect };
}

/** A mosaic's scrim and its colour, `{}` when there is no scrim. The colour travels only
 *  with a scrim: without one it says nothing about the redaction. */
function scrimOf(shape: Shape): { scrim?: number; color?: string } {
  const scrim = mosaicScrim(shape.style);
  // The background colour, not the ink one: for a redaction, `color` is the wash over it.
  return scrim > 0 ? { scrim, color: backgroundOf(shape.style) } : {};
}

/** A mosaic's corner radius on the page, `{}` when its corners are square. Laid out where
 *  the canvas lays it, along the box's own sides with their scale taken out. */
function roundOf(shape: Shape): { radius?: number } {
  const { w, h } = shape.geometry as MosaicGeometry;
  const { sx, sy } = scaleFree(shape.transform);
  const radius = Math.min(cornerRadius(shape.style), Math.abs(w * sx) / 2, Math.abs(h * sy) / 2);
  return radius > 0 ? { radius } : {};
}

/** A mosaic's holes, `{}` when the eraser has not been through it. */
function holesOf(shape: Shape): { erased?: ErasedTrail[] } {
  const erased = erasedOf(shape.geometry as MosaicGeometry).filter((t) => t.points.length > 0);
  return erased.length > 0 ? { erased } : {};
}

/** The shape's tilt as a spreadable fragment, `{}` when axis-aligned so the property is
 *  absent and matches the emitted JSON. Read off the resolved transform, so an attached
 *  shape reports the tilt it is drawn at. A sheared shape reports its local x-axis. */
function angleOf(shape: Shape): { angle?: CaptureAngle } {
  const deg = (decompose(shape.transform).rotation * 180) / Math.PI;
  // Keeps float noise (a 90° rotate landing on 89.99999999) out of the export.
  const rounded = Math.round(deg * 1000) / 1000;
  return rounded === 0 ? {} : { angle: rounded };
}

function boxOf(shape: Shape, pad = 0): CaptureBox {
  const b = bounds(shape);
  return [b.minX - pad, b.minY - pad, b.maxX - b.minX + 2 * pad, b.maxY - b.minY + 2 * pad];
}

/** If a stroke closes on itself, the bbox of the region it encloses. Pure geometry: any
 *  nearly-closed path counts, an open one is `null`. */
function enclosedBbox(shape: Shape): CaptureBox | null {
  const pts = pagePoints(shape);
  if (pts.length < 8) return null;
  const first = pts[0] as Point;
  const last = pts[pts.length - 1] as Point;
  const b = bounds(shape);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  // Degenerate scribbles enclose nothing.
  if (w < 8 || h < 8) return null;
  const gap = Math.hypot(first.x - last.x, first.y - last.y);
  const tolerance = Math.max(16, 0.15 * Math.hypot(w, h));
  if (gap > tolerance) return null;
  return [b.minX, b.minY, w, h];
}
