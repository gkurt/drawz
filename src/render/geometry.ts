import { apply, invert, scaleOf } from '#src/model/matrix.ts';
/** Pure geometry: place a shape's local geometry on the page via its transform, compute bounds, and hit-test a point against a shape. */
import type {
  Bounds,
  BoxGeometry,
  CounterGeometry,
  ImageGeometry,
  Point,
  SegmentCurve,
  SegmentGeometry,
  Shape,
  StrokeGeometry,
  Transform,
} from '#src/model/shapes.ts';
import {
  cropOf,
  fromStrokePoints,
  isElbow,
  lensCorner,
  lensHalf,
  lensShapeOf,
  type MagnifierGeometry,
  type NoteGeometry,
  notePin,
  zoomOf,
} from '#src/model/shapes.ts';

/** Map a shape-local point onto the page through its 2x3 transform. Identity for a fresh shape, so `(e, f)` alone is a pure move. */
export function applyTransform(t: Transform, x: number, y: number): Point {
  return apply(t, x, y);
}

/** Inverse of {@link applyTransform}. */
export function toLocal(t: Transform, x: number, y: number): Point {
  return apply(invert(t), x, y);
}

/** Whether a segment's curve bends it (a zero cross-offset is the chord, whatever `t` says). */
export function isCurved(curve: SegmentCurve | null | undefined): curve is SegmentCurve {
  return !!curve && curve.u !== 0;
}

/** Where a curved segment passes through at its middle: `a + t*d + u*perp(d)`, in whichever
 *  space `a` and `b` are given in. The point the curvature handle sits on. */
export function curveVia(a: Point, b: Point, curve: SegmentCurve): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return {
    x: a.x + curve.t * dx - curve.u * dy,
    y: a.y + curve.t * dy + curve.u * dx,
  };
}

/** The inverse of {@link curveVia}: the `(t, u)` that puts the curve's middle on `via`. Null for a zero-length segment. */
export function curveOf(a: Point, b: Point, via: Point): SegmentCurve | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return null;
  const px = via.x - a.x;
  const py = via.y - a.y;
  return { t: (px * dx + py * dy) / len2, u: (px * -dy + py * dx) / len2 };
}

/** The quadratic Bezier control point that makes `a -> b` pass through `via` at its
 *  midpoint: `Q(0.5) = (a + 2C + b) / 4`, solved for `C`. Curvature is authored as a point on the curve, so consumers convert here. */
export function curveControl(a: Point, b: Point, via: Point): Point {
  return { x: 2 * via.x - (a.x + b.x) / 2, y: 2 * via.y - (a.y + b.y) / 2 };
}

/** How many line segments a curved segment flattens into for hit-testing and bounds. */
const CURVE_STEPS = 24;

/** Shorter than this (page units) and a segment is a tap, not an arrow: it points nowhere,
 *  so it places nothing and wears no markers — a head with no direction aims east. */
export const MIN_SEGMENT = 2;

/** The same question asked of a hand that wanders: a pen's tip skates and a fingertip
 *  rolls, so a tap by either travels further than a mouse's, which lands where it is put.
 *  Under this a placing gesture is still a tap ({@link placeSlop}). */
export const HAND_MIN_SEGMENT = 9;

/** Whether a segment is too short to have a direction ({@link MIN_SEGMENT}). */
export function segmentIsDegenerate(a: Point, b: Point): boolean {
  return Math.hypot(b.x - a.x, b.y - a.y) < MIN_SEGMENT;
}

/**
 * Where a segment run in right angles turns, in the space its ends are given in: out along
 * the axis the ends are further apart on, across at the middle, and in along it again, so
 * each end is met head on. Two corners, which coincide with the ends' axis when the two
 * line up.
 */
export function elbowBends(a: Point, b: Point): [Point, Point] {
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
    const mx = (a.x + b.x) / 2;
    return [
      { x: mx, y: a.y },
      { x: mx, y: b.y },
    ];
  }
  const my = (a.y + b.y) / 2;
  return [
    { x: a.x, y: my },
    { x: b.x, y: my },
  ];
}

/** A segment as a polyline: its corners when it runs in right angles, the two ends when
 *  straight, else the flattened quadratic. */
export function segmentPolyline(a: Point, b: Point, curve?: SegmentCurve | null, bends?: readonly Point[] | null): Point[] {
  if (bends) return [a, ...bends, b];
  if (!isCurved(curve)) return [a, b];
  const c = curveControl(a, b, curveVia(a, b, curve));
  const pts: Point[] = [a];
  for (let i = 1; i < CURVE_STEPS; i++) {
    const t = i / CURVE_STEPS;
    const m = 1 - t;
    pts.push({
      x: m * m * a.x + 2 * m * t * c.x + t * t * b.x,
      y: m * m * a.y + 2 * m * t * c.y + t * t * b.y,
    });
  }
  pts.push(b);
  return pts;
}

/** The direction the ink leaves the segment at one end, as a unit vector pointing away
 *  from the rest of it: the chord when straight, the curve's tangent when bowed. Zero-length segments report `(0, 0)`. */
export function segmentOutward(
  a: Point,
  b: Point,
  curve: SegmentCurve | null | undefined,
  end: 'a' | 'b',
  bends?: readonly Point[] | null,
): Point {
  // The quadratic's tangent at an end aims at its control point; with no curve the far end
  // serves as one, and in right angles the corner nearest it does.
  const c = bends
    ? nearestApart(end === 'b' ? [...bends].reverse() : bends, end === 'b' ? b : a)
    : isCurved(curve)
      ? curveControl(a, b, curveVia(a, b, curve))
      : null;
  const [from, to] = end === 'b' ? [c ?? a, b] : [c ?? b, a];
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  return len === 0 ? { x: 0, y: 0 } : { x: dx / len, y: dy / len };
}

/** The first of `pts` that is not where `at` is: the corner an end leaves toward, past one
 *  that coincides with it. */
function nearestApart(pts: readonly Point[], at: Point): Point | null {
  return pts.find((p) => p.x !== at.x || p.y !== at.y) ?? null;
}

/** The direction a segment's middle runs. A quadratic's tangent at its midpoint is always
 *  parallel to the chord (`Q'(0.5) = b - a`), so a bow doesn't tilt what rides there; in
 *  right angles the middle is the leg across, run from the first corner to the second. */
export function segmentMidHeading(a: Point, b: Point, bends?: readonly Point[] | null): Point {
  const [from, to] = bends && (bends[0]!.x !== bends[1]!.x || bends[0]!.y !== bends[1]!.y) ? bends : [a, b];
  const dx = to!.x - from!.x;
  const dy = to!.y - from!.y;
  const len = Math.hypot(dx, dy);
  return len === 0 ? { x: 0, y: 0 } : { x: dx / len, y: dy / len };
}

/** Where a segment's middle is: the middle of the leg across in right angles, the point the
 *  bow passes through, or the chord's midpoint. */
export function segmentMidpoint(a: Point, b: Point, curve?: SegmentCurve | null, bends?: readonly Point[] | null): Point {
  if (bends) return { x: (bends[0]!.x + bends[1]!.x) / 2, y: (bends[0]!.y + bends[1]!.y) / 2 };
  return isCurved(curve) ? curveVia(a, b, curve) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** {@link segmentOutward} at `b`: what an arrowhead is aimed down. */
export function segmentHeading(a: Point, b: Point, curve?: SegmentCurve | null): Point {
  return segmentOutward(a, b, curve, 'b');
}

/** A shape's bounds in local space. Box shapes span `0..w x 0..h` (a counter `0..2r`); point-based shapes use the AABB of their points. */
export function localBounds(shape: Shape): Bounds {
  switch (shape.type) {
    case 'stroke':
      return boundsOf(fromStrokePoints((shape.geometry as StrokeGeometry).points));
    case 'arrow': {
      const g = shape.geometry as SegmentGeometry;
      // A bow reaches outside the chord's box, so measure the flattened curve.
      return boundsOf(segmentPolyline(g.a, g.b, g.curve, isElbow(shape.style) ? elbowBends(g.a, g.b) : null));
    }
    case 'counter':
    case 'stamp': {
      const d = (shape.geometry as CounterGeometry).r * 2;
      return { minX: 0, minY: 0, maxX: d, maxY: d };
    }
    case 'note': {
      const g = shape.geometry as NoteGeometry;
      if (g.area) return { minX: 0, minY: 0, maxX: g.w, maxY: g.h };
      const { px, py } = pinLocal(shape);
      return { minX: 0, minY: -py, maxX: px, maxY: 0 };
    }
    case 'magnifier': {
      // The lens round its middle, and the detail round the point it shows.
      const g = shape.geometry as MagnifierGeometry;
      const { rx, ry } = lensHalf(shape);
      const z = zoomOf(shape.style);
      return boundsOf([
        { x: g.a.x - rx / z, y: g.a.y - ry / z },
        { x: g.a.x + rx / z, y: g.a.y + ry / z },
        { x: g.b.x - rx, y: g.b.y - ry },
        { x: g.b.x + rx, y: g.b.y + ry },
      ]);
    }
    case 'rect':
    case 'ellipse':
    case 'text':
    case 'highlight':
    case 'image':
    case 'mosaic':
    case 'ruler':
    case 'spotlight':
    default: {
      const g = shape.geometry as BoxGeometry;
      return { minX: 0, minY: 0, maxX: g.w, maxY: g.h };
    }
  }
}

/** Which of a magnifier's two parts is at `pt`: its lens (`b`), over the detail (`a`) where
 *  the two overlap, since the lens is drawn on top. Null anywhere else, and on anything else. */
export function magnifierPartAt(shape: Shape, pt: Point): 'a' | 'b' | null {
  if (shape.type !== 'magnifier') return null;
  const [a, b] = pagePoints(shape);
  if (!a || !b) return null;
  const scale = Math.hypot(shape.transform[0], shape.transform[1]);
  const k = scale > 0 ? scale : 1;
  const { rx, ry } = lensHalf(shape);
  const c = lensShapeOf(shape.style) === 'rect' ? lensCorner(shape) * k : null;
  const z = zoomOf(shape.style);
  const rim = shape.style.size / 2;
  const grow = (x: number | null, by: number) => (x === null ? null : x + by);
  if (insideLens(pt.x - b.x, pt.y - b.y, rx * k + rim, ry * k + rim, grow(c, rim))) return 'b';
  if (insideLens(pt.x - a.x, pt.y - a.y, (rx * k) / z + rim, (ry * k) / z + rim, grow(c === null ? null : c / z, rim))) return 'a';

  return null;
}

/** Whether an offset from a lens's middle is inside a lens of these half-extents: an
 *  ellipse where `corner` is null, a rectangle with corners of that radius otherwise. */
export function insideLens(dx: number, dy: number, rx: number, ry: number, corner: number | null): boolean {
  if (!(rx > 0) || !(ry > 0)) return false;
  if (corner === null) return (dx / rx) ** 2 + (dy / ry) ** 2 <= 1;
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (x > rx || y > ry) return false;
  const c = Math.min(Math.max(0, corner), rx, ry);
  const qx = x - (rx - c);
  const qy = y - (ry - c);
  return qx <= 0 || qy <= 0 || qx * qx + qy * qy <= c * c;
}

/** How far a lens's edge is from its middle along the unit direction `(ux, uy)`; `corner`
 *  as {@link insideLens} takes it. */
export function lensEdge(rx: number, ry: number, ux: number, uy: number, corner: number | null): number {
  if (corner === null) return 1 / Math.hypot(ux / rx, uy / ry);
  const x = Math.abs(ux);
  const y = Math.abs(uy);
  const t = Math.min(x === 0 ? Infinity : rx / x, y === 0 ? Infinity : ry / y);
  const c = Math.min(Math.max(0, corner), rx, ry);
  const cx = rx - c;
  const cy = ry - c;
  // Past where a rounded corner starts, the edge is that corner's circle.
  if (c <= 0 || x * t <= cx || y * t <= cy) return t;
  const along = x * cx + y * cy;
  return along + Math.sqrt(Math.max(0, along * along - (cx * cx + cy * cy - c * c)));
}

/** The four page-space corners of a shape's oriented box, in order TL, TR, BR, BL. */
export function obbCorners(shape: Shape): [Point, Point, Point, Point] {
  const lb = localBounds(shape);
  const t = shape.transform;
  return [
    applyTransform(t, lb.minX, lb.minY),
    applyTransform(t, lb.maxX, lb.minY),
    applyTransform(t, lb.maxX, lb.maxY),
    applyTransform(t, lb.minX, lb.maxY),
  ];
}

/** A frame whose short side is under this (logical) draws its transform handles smaller,
 *  and answers presses on them over the same smaller reach ({@link controlScale}). */
const SMALL_FRAME = 26;

/** How far down the handles ever shrink: past this they stop being pressable. */
const MIN_CONTROL_SCALE = 0.55;

/** How far down to scale a frame's transform handles, both as drawn and as hit-tested: a
 *  small shape would otherwise be buried under the controls for changing it. Logical
 *  rather than screen units, since the controller has no viewport and a handle that
 *  answers a press somewhere it was not drawn is worse than one sized off the zoom. */
export function controlScale(corners: readonly Point[]): number {
  const [tl, tr, , bl] = corners;
  if (!tl || !tr || !bl) return 1;
  const w = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const h = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const short = Math.min(w, h);
  if (!Number.isFinite(short) || short >= SMALL_FRAME) return 1;
  return Math.max(MIN_CONTROL_SCALE, short / SMALL_FRAME);
}

/**
 * What a shape turns and scales about, in its own space: what it was given, or the middle
 * of its box where nobody has said otherwise ({@link Shape.pivot}).
 *
 * A ruler's default is its zero instead. It is the one shape with a meaningful origin — the
 * end its scale is counted from — and a straightedge is aimed by swinging it about the point
 * it is measuring from, not about its middle. Dragging the dot still moves it anywhere.
 */
export function localPivot(shape: Shape): Point {
  const p = shape.pivot;
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y };
  if (shape.type === 'ruler') return { x: 0, y: 0 };
  const lb = localBounds(shape);
  return { x: (lb.minX + lb.maxX) / 2, y: (lb.minY + lb.maxY) / 2 };
}

/** {@link localPivot} on the page. */
export function pagePivot(shape: Shape): Point {
  const p = localPivot(shape);
  return applyTransform(shape.transform, p.x, p.y);
}

/** A segment in page space: both ends transformed, its curve (relative to the ends), and
 *  where it turns when it runs in right angles. */
export interface PageSegment {
  a: Point;
  b: Point;
  curve?: SegmentCurve | null;
  /** The corners, in page space. Taken in the segment's own space and carried over, so a
   *  turned arrow keeps its right angles square to itself. Null unless it runs in them. */
  bends: [Point, Point] | null;
}

/** A segment (`arrow`) in page space. Null for other shapes. */
export function pageSegment(shape: Shape): PageSegment | null {
  if (shape.type !== 'arrow') return null;
  const [a, b] = pagePoints(shape);
  if (!a || !b) return null;
  const g = shape.geometry as SegmentGeometry;
  const bends = isElbow(shape.style)
    ? (elbowBends(g.a, g.b).map((p) => applyTransform(shape.transform, p.x, p.y)) as [Point, Point])
    : null;
  return { a, b, curve: g.curve, bends };
}

/** The shape's page-space points for stroke/segment types. For a segment these are its two ends (see {@link segmentPolyline}). */
export function pagePoints(shape: Shape): Point[] {
  if (shape.type === 'stroke') {
    return fromStrokePoints((shape.geometry as StrokeGeometry).points).map((pt) => {
      const p = applyTransform(shape.transform, pt.x, pt.y);
      return { x: p.x, y: p.y, p: pt.p };
    });
  }
  if (shape.type === 'arrow' || shape.type === 'magnifier') {
    const g = shape.geometry as SegmentGeometry;
    return [applyTransform(shape.transform, g.a.x, g.a.y), applyTransform(shape.transform, g.b.x, g.b.y)];
  }
  return [];
}

/** The page-space axis-aligned bounds over all four transformed corners, correct under rotation and scale. For the tight box use {@link obbCorners}. */
export function bounds(shape: Shape): Bounds {
  return boundsOf(obbCorners(shape));
}

function boundsOf(pts: Point[]): Bounds {
  if (pts.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of pts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Whether `(x, y)` (page space) is on a note's pin: the whole of a point note, and the pin
 *  standing off an area's top-right corner, which keeps its size however the area is sized. */
export function pinHit(shape: Shape, x: number, y: number, tol: number): boolean {
  if (shape.type !== 'note') return false;
  const g = shape.geometry as NoteGeometry;
  const l = toLocal(shape.transform, x, y);
  const s = scaleOf(shape.transform);
  const tx = localTol(s.sx, tol);
  const ty = localTol(s.sy, tol);
  const within = (x0: number, y0: number, x1: number, y1: number) => l.x >= x0 - tx && l.x <= x1 + tx && l.y >= y0 - ty && l.y <= y1 + ty;
  const { px, py } = pinLocal(shape);
  const x0 = g.area ? g.w : 0;
  return within(x0, -py, x0 + px, 0);
}

/** A note's pin in its own units: the page size it has however its transform is scaled. */
function pinLocal(shape: Shape): { px: number; py: number } {
  const pin = notePin(shape.geometry as NoteGeometry);
  const s = scaleOf(shape.transform);
  return { px: pin / Math.max(1e-6, Math.abs(s.sx)), py: pin / Math.max(1e-6, Math.abs(s.sy)) };
}

/** Whether `(x, y)` (page space) hits the shape within `tol` logical units. */
export function hitTest(shape: Shape, x: number, y: number, tol: number): boolean {
  switch (shape.type) {
    // A note is taken by its pin, and an area's by its edge too: the inside of an area is
    // what the note is about, and what lies there must stay within reach.
    case 'note': {
      if (pinHit(shape, x, y, tol)) return true;
      const g = shape.geometry as NoteGeometry;
      if (!g.area) return false;
      const l = toLocal(shape.transform, x, y);
      const s = scaleOf(shape.transform);
      const tx = localTol(s.sx, tol);
      const ty = localTol(s.sy, tol);
      const inside = l.x >= -tx && l.x <= g.w + tx && l.y >= -ty && l.y <= g.h + ty;
      const deep = l.x > tx && l.x < g.w - tx && l.y > ty && l.y < g.h - ty;
      return inside && !deep;
    }
    case 'stroke': {
      const pts = pagePoints(shape);
      const reach = tol + shape.style.size / 2;
      for (let i = 1; i < pts.length; i++) if (distToSegment(x, y, pts[i - 1]!, pts[i]!) <= reach) return true;

      // A dot (single point) still needs to be erasable.
      return pts.length === 1 ? dist(x, y, pts[0]!.x, pts[0]!.y) <= reach : false;
    }
    case 'arrow': {
      const seg = pageSegment(shape);
      if (!seg) return false;
      const reach = tol + shape.style.size / 2;
      // Straight, this is the one chord; curved, the flattened bow.
      const pts = segmentPolyline(seg.a, seg.b, seg.curve, seg.bends);
      for (let i = 1; i < pts.length; i++) if (distToSegment(x, y, pts[i - 1]!, pts[i]!) <= reach) return true;

      return false;
    }
    case 'magnifier': {
      // The lens, the line back, and the ring round what it shows.
      const [a, b] = pagePoints(shape);
      if (!a || !b) return false;
      const { sx } = scaleOf(shape.transform);
      const k = Number.isFinite(sx) && sx > 0 ? sx : 1;
      const { rx, ry } = lensHalf(shape);
      const c = lensShapeOf(shape.style) === 'rect' ? lensCorner(shape) * k : null;
      const z = zoomOf(shape.style);
      const reach = tol + shape.style.size / 2;
      return (
        insideLens(x - b.x, y - b.y, rx * k + reach, ry * k + reach, c === null ? null : c + reach) ||
        insideLens(x - a.x, y - a.y, (rx * k) / z + reach, (ry * k) / z + reach, c === null ? null : c / z + reach) ||
        distToSegment(x, y, a, b) <= reach
      );
    }
    case 'ellipse': {
      // Test in the shape's own frame so rotation/scale are exact: unrotate the point, then check the unit ellipse of the local box.
      const lb = localBounds(shape);
      const l = toLocal(shape.transform, x, y);
      const s = scaleOf(shape.transform);
      const cx = (lb.minX + lb.maxX) / 2;
      const cy = (lb.minY + lb.maxY) / 2;
      const rx = (lb.maxX - lb.minX) / 2 + localTol(s.sx, tol);
      const ry = (lb.maxY - lb.minY) / 2 + localTol(s.sy, tol);
      if (rx <= 0 || ry <= 0) return false;
      const nx = (l.x - cx) / rx;
      const ny = (l.y - cy) / ry;
      return nx * nx + ny * ny <= 1;
    }
    case 'rect':
    case 'text':
    case 'highlight':
    case 'image':
    case 'counter':
    case 'stamp':
    case 'spotlight':
    case 'mosaic':
    // The whole straightedge, body and all: a ruler is picked up by being pressed on.
    case 'ruler': {
      const lb = localBounds(shape);
      const l = toLocal(shape.transform, x, y);
      const s = scaleOf(shape.transform);
      const tx = localTol(s.sx, tol);
      const ty = localTol(s.sy, tol);
      return l.x >= lb.minX - tx && l.x <= lb.maxX + tx && l.y >= lb.minY - ty && l.y <= lb.maxY + ty;
    }
  }
}

/** How many segments an ellipse's outline flattens into ({@link outline}). */
const ELLIPSE_STEPS = 32;

/**
 * A shape's page-space outline: the polyline a stroke or a segment is, the closed polygon
 * a box or an ellipse encloses. The one description of where a shape actually is, so a
 * region test can be as precise as {@link hitTest} — a counter is its box here, since that
 * is what the hit test uses.
 */
export function outline(shape: Shape): { pts: Point[]; closed: boolean } {
  switch (shape.type) {
    case 'stroke':
      return { pts: pagePoints(shape), closed: false };
    case 'arrow': {
      const seg = pageSegment(shape);
      return seg ? { pts: segmentPolyline(seg.a, seg.b, seg.curve, seg.bends), closed: false } : { pts: [], closed: false };
    }
    case 'ellipse': {
      const lb = localBounds(shape);
      const cx = (lb.minX + lb.maxX) / 2;
      const cy = (lb.minY + lb.maxY) / 2;
      const rx = (lb.maxX - lb.minX) / 2;
      const ry = (lb.maxY - lb.minY) / 2;
      const pts: Point[] = [];
      for (let i = 0; i < ELLIPSE_STEPS; i++) {
        const a = (i * Math.PI * 2) / ELLIPSE_STEPS;
        pts.push(applyTransform(shape.transform, cx + rx * Math.cos(a), cy + ry * Math.sin(a)));
      }
      return { pts, closed: true };
    }
    case 'rect':
    case 'text':
    case 'highlight':
    case 'image':
    case 'counter':
    case 'mosaic':
    case 'ruler':
    case 'spotlight':
    case 'magnifier':
    case 'note':
    case 'stamp':
    default:
      return { pts: obbCorners(shape), closed: true };
  }
}

/**
 * Whether a shape overlaps an axis-aligned page-space box, tested against its real
 * {@link outline} rather than its bounding box: what a marquee takes and what a hover
 * offers must be the same shape, and an arrow's box is mostly empty. `tol` widens the
 * shape the way {@link hitTest} does.
 */
export function intersectsBox(shape: Shape, box: Bounds, tol: number): boolean {
  const line = shape.type === 'stroke' || shape.type === 'arrow';
  const reach = line ? tol + shape.style.size / 2 : tol;
  const r: Bounds = {
    minX: box.minX - reach,
    minY: box.minY - reach,
    maxX: box.maxX + reach,
    maxY: box.maxY + reach,
  };
  const { pts, closed } = outline(shape);
  if (pts.length === 0) return false;
  if (pts.some((p) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY)) return true;
  const corners: Point[] = [
    { x: r.minX, y: r.minY },
    { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY },
    { x: r.minX, y: r.maxY },
  ];
  const edges = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < edges; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    for (let j = 0; j < 4; j++) if (segmentsCross(a, b, corners[j]!, corners[(j + 1) % 4]!)) return true;
  }
  // A box wholly inside a solid shape is over it, which is the answer the hit test gives.
  return closed && corners.some((c) => pointInPolygon(c, pts));
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Whether `p` is inside the convex quad `q` (page space). */
export function pointInQuad(p: Point, q: readonly Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross !== 0) {
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

/** Whether segments `a1a2` and `b1b2` cross, counting a touch. */
function segmentsCross(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const d1 = cross(a1, a2, b1);
  const d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1);
  const d4 = cross(b1, b2, a2);
  if (d1 === 0 && d2 === 0) {
    // Collinear: they meet if their projections overlap on both axes.
    return (
      Math.min(a1.x, a2.x) <= Math.max(b1.x, b2.x) &&
      Math.min(b1.x, b2.x) <= Math.max(a1.x, a2.x) &&
      Math.min(a1.y, a2.y) <= Math.max(b1.y, b2.y) &&
      Math.min(b1.y, b2.y) <= Math.max(a1.y, a2.y)
    );
  }
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

/** Ray casting, so a concave outline answers as well as a convex one. */
function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** A page-space tolerance in the shape's local space, so hit padding stays roughly constant in screen units. */
function localTol(scale: number, tol: number): number {
  return Math.abs(scale) > 1e-6 ? tol / Math.abs(scale) : tol;
}

function dist(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x1 - x2, y1 - y2);
}

function distToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist(px, py, a.x, a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return dist(px, py, a.x + t * dx, a.y + t * dy);
}

/** `value` on the nearest multiple of `step`, never rounded away to nothing. What a
 *  Shift-resize lands a size on, for the shapes whose sizes are stepped rather than
 *  free — a ruler's length and depth, a counter's radius. */
export function snapSize(value: number, step: number): number {
  if (!(step > 0) || !Number.isFinite(value)) return value;
  return Math.max(step, Math.round(value / step) * step);
}

/**
 * Where a picture goes inside its shape's box, in the shape's own local units. `natural` is
 * the picture's own size, or `null` where it is not decoded yet.
 *
 * A box taken from the picture is the picture: it fills it exactly, and a resize carries
 * both sides together. A box the user drew is an area to put the picture in
 * ({@link isConstrainedImage}), so the picture is the largest rectangle of its own
 * proportions that fits, centred — stretching it to a box someone dragged would be a change
 * to the picture that nobody made. A cropped picture is the part it keeps ({@link cropOf}).
 */
export function pictureBox(g: ImageGeometry, natural: { w: number; h: number } | null): { x: number; y: number; w: number; h: number } {
  const box = { x: 0, y: 0, w: g.w, h: g.h };
  if (!g.constrained || !natural || !(g.w > 0) || !(g.h > 0)) return box;
  const crop = cropOf(g);
  const nw = natural.w * crop.w;
  const nh = natural.h * crop.h;
  const scale = Math.min(g.w / nw, g.h / nh);
  const w = nw * scale;
  const h = nh * scale;
  return { x: (g.w - w) / 2, y: (g.h - h) / 2, w, h };
}

/**
 * Where a picture is painted and the frame to paint it in, for one image shape. The frame
 * is the shape's transform, and the box is {@link pictureBox} inside it — except for a box
 * the user drew, which is reshaped freely and so wears a scale of its own on each axis.
 * That scale would squash the picture with the box, so it is divided out of the frame and
 * folded into the box first, exactly as `textLayout` does for writing: what the user
 * reshapes is the area, and the picture only ever grows and shrinks whole.
 */
export function pictureLayout(
  shape: Shape,
  natural: { w: number; h: number } | null,
): { pose: Transform; box: { x: number; y: number; w: number; h: number } } {
  const g = shape.geometry as ImageGeometry;
  if (!g.constrained) return { pose: shape.transform, box: pictureBox(g, natural) };
  const { pose, sx, sy } = scaleFree(shape.transform);
  return { pose, box: pictureBox({ ...g, w: g.w * sx, h: g.h * sy }, natural) };
}

/** An image's picture for cropping: the frame it is painted in, the part shown in it (`kept`,
 *  {@link pictureLayout}'s box), and where the whole picture falls in that frame (`full`). */
export function pictureFrame(
  shape: Shape,
  natural: { w: number; h: number } | null,
): { pose: Transform; kept: PictureRect; full: PictureRect } {
  const { pose, box } = pictureLayout(shape, natural);
  const crop = cropOf(shape.geometry as ImageGeometry);
  const w = box.w / crop.w;
  const h = box.h / crop.h;
  return { pose, kept: box, full: { x: box.x - crop.x * w, y: box.y - crop.y * h, w, h } };
}

/** A rectangle in some frame's units. */
export interface PictureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A frame with its scale taken out, and the scale it had on each axis: `t` is `pose` after
 * scaling by `(sx, sy)`. A box carried into `pose` at its page size draws the same edges,
 * and a corner rounded there stays a circle however the box was stretched.
 */
export function scaleFree(t: Transform): { pose: Transform; sx: number; sy: number } {
  const s = scaleOf(t);
  const sx = Number.isFinite(s.sx) && s.sx > 0 ? s.sx : 1;
  const sy = Number.isFinite(s.sy) && s.sy > 0 ? s.sy : 1;
  return { pose: [t[0] / sx, t[1] / sx, t[2] / sy, t[3] / sy, t[4], t[5]], sx, sy };
}

export { boundsOf };
