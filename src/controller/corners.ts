// Where a selected box's corners round, as its frame shows them: the rounded line, the
// corner knobs on it, and the knobs either side of one corner that set its radius. Rounded
// all the way a box is an ellipse, which wears the same knobs to be pulled back square.
import { translation } from '#src/model/matrix.ts';
import {
  type BoxGeometry,
  cornerRadius,
  lensHalf,
  lensShapeOf,
  type Point,
  type Shape,
  spotOf,
  type Transform,
} from '#src/model/shapes.ts';
import { applyTransform, pagePoints, scaleFree } from '#src/render/geometry.ts';
import type { RoundHandle } from '#src/render/live.ts';

/** How far each rounding knob stands from its corner's knob, along the line (logical). */
export const ROUND_RUN = 18;
/** The shortest side a box can have and still offer its corners' rounding (logical): room
 *  for the knobs between its corners and its side pills. Smaller ones round from the bar. */
export const ROUND_MIN_SIDE = 64;
/** Straight pieces a corner's arc is drawn in. Even, so the corner's knob is a vertex. */
const ROUND_STEPS = 10;

/** A box whose corners round, as the frame sees it: a box at its page size, its corner
 *  radius already held to half its shorter side or the box an ellipse, and the transform
 *  onto the page, which carries no scale. */
export interface RoundBox {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  oval: boolean;
  t: Transform;
}

/** How a box's corners are drawn: rounded by `radius`, or round all the way into an
 *  ellipse. */
export interface Rounding {
  radius: number;
  oval: boolean;
}

/** How a shape's corners are drawn now. */
export function roundingOf(shape: Shape): Rounding {
  return { radius: cornerRadius(shape.style), oval: isOval(shape) };
}

/** Whether a shape is an ellipse where it could be a box: an ellipse, or an elliptical
 *  spotlight or lens. */
function isOval(shape: Shape): boolean {
  if (shape.type === 'ellipse') return true;
  if (shape.type === 'spotlight') return spotOf(shape.style) === 'ellipse';
  if (shape.type === 'magnifier') return lensShapeOf(shape.style) === 'ellipse';
  return false;
}

/** Whether rounding a shape all the way makes it an ellipse: every box that has an
 *  elliptical form. A picture's and a mosaic's corners stop at a pill. */
export function roundsToOval(shape: Shape): boolean {
  return shape.type === 'rect' || shape.type === 'ellipse' || shape.type === 'spotlight' || shape.type === 'magnifier';
}

/** How far a magnifier's lens is drawn enlarged from its own units: the transform's x
 *  scale, both ways, about its upright page point. */
export function lensScale(shape: Shape): number {
  const k = Math.hypot(shape.transform[0], shape.transform[1]);
  return k > 0 ? k : 1;
}

/** Page units to one unit of a shape's corner radius: a lens's are its own, every other
 *  box's the page's. */
export function roundUnit(shape: Shape): number {
  return shape.type === 'magnifier' ? lensScale(shape) : 1;
}

/** The box a shape's corners round on, or null where it has none to round: a rectangle or
 *  an ellipse, a picture, a mosaic, a spotlight or a lens. `rounding` stands in for the shape's own,
 *  for a drag trying roundings out. */
export function roundBox(shape: Shape, rounding = roundingOf(shape)): RoundBox | null {
  switch (shape.type) {
    case 'rect':
    case 'ellipse':
    case 'spotlight':
    case 'mosaic':
    case 'image': {
      // Corners are page units, so the box is laid out at its page size.
      const g = shape.geometry as BoxGeometry;
      const { pose, sx, sy } = scaleFree(shape.transform);
      const w = g.w * sx;
      const h = g.h * sy;
      const oval = rounding.oval && shape.type !== 'image';
      return { x: 0, y: 0, w, h, r: held(rounding.radius, w, h), oval, t: pose };
    }
    case 'magnifier': {
      const [, b] = pagePoints(shape);
      if (!b) return null;
      const k = lensScale(shape);
      const { rx, ry } = lensHalf(shape);
      const w = rx * 2 * k;
      const h = ry * 2 * k;
      const r = held(rounding.radius * roundUnit(shape), w, h);
      return { x: b.x - w / 2, y: b.y - h / 2, w, h, r, oval: rounding.oval, t: translation(0, 0) };
    }
    case 'stroke':
    case 'highlight':
    case 'arrow':
    case 'text':
    case 'counter':
    case 'stamp':
    case 'note':
    case 'ruler':
    default:
      return null;
  }
}

/** Whether a box draws a line of its own rather than its square frame. */
export function isCurved(b: RoundBox): boolean {
  return b.oval || b.r > 0;
}

function held(r: number, w: number, h: number): number {
  return Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
}

/** Whether a box is long enough on both sides for its rounding knobs. */
export function fitsRound(b: RoundBox, grow: number): boolean {
  const across = Math.hypot(b.t[0] * b.w, b.t[1] * b.w);
  const down = Math.hypot(b.t[2] * b.h, b.t[3] * b.h);
  return Math.min(across, down) >= ROUND_MIN_SIDE * grow;
}

/** Corner `i`'s rounding in the box's own space: the corner, the sides either side of it as
 *  unit directions away from it with their lengths, and the point `th` of the way round its
 *  arc (0 on the side before it, π/2 on the side after). An ellipse's arc is its quarter,
 *  from the middle of one side to the middle of the next. */
function cornerArc(b: RoundBox, i: number) {
  const cs: Point[] = [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
  ];
  const c = cs[i]!;
  const prev = cs[(i + 3) % 4]!;
  const next = cs[(i + 1) % 4]!;
  const toPrev = Math.hypot(prev.x - c.x, prev.y - c.y);
  const toNext = Math.hypot(next.x - c.x, next.y - c.y);
  const lin = toPrev > 0 ? toPrev : 1;
  const lout = toNext > 0 ? toNext : 1;
  const uin = { x: (prev.x - c.x) / lin, y: (prev.y - c.y) / lin };
  const uout = { x: (next.x - c.x) / lout, y: (next.y - c.y) / lout };
  const rin = b.oval ? lin / 2 : b.r;
  const rout = b.oval ? lout / 2 : b.r;
  const at = (th: number): Point => ({
    x: c.x + uin.x * rin + uout.x * rout - uout.x * rout * Math.cos(th) - uin.x * rin * Math.sin(th),
    y: c.y + uin.y * rin + uout.y * rout - uout.y * rout * Math.cos(th) - uin.y * rin * Math.sin(th),
  });
  return { c, uin, uout, lin, lout, at };
}

/** Corner `corner` on the page, and the unit way into the box from it, halfway between its
 *  sides: the way its rounding grows. */
export function cornerInward(b: RoundBox, corner: number): { at: Point; into: Point } {
  const { c, uin, uout } = cornerArc(b, corner);
  const t = b.t;
  const dx = uin.x + uout.x;
  const dy = uin.y + uout.y;
  const x = t[0] * dx + t[2] * dy;
  const y = t[1] * dx + t[3] * dy;
  const run = Math.hypot(x, y);
  const len = run > 0 ? run : 1;
  return { at: applyTransform(t, c.x, c.y), into: { x: x / len, y: y / len } };
}

/** A rounded box's line on the page, closed, round every corner. */
export function roundLine(b: RoundBox): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const arc = cornerArc(b, i);
    for (let s = 0; s <= ROUND_STEPS; s++) {
      const p = arc.at((s / ROUND_STEPS) * (Math.PI / 2));
      pts.push(applyTransform(b.t, p.x, p.y));
    }
  }
  return pts;
}

/** Where a rounded box's corner knobs sit: halfway round each corner, on its line. */
export function roundKnobs(b: RoundBox): [Point, Point, Point, Point] {
  const knob = (i: number) => {
    const p = cornerArc(b, i).at(Math.PI / 4);
    return applyTransform(b.t, p.x, p.y);
  };
  return [knob(0), knob(1), knob(2), knob(3)];
}

/** The knobs rounding corner `corner`: one either side of its corner knob, each `run` from
 *  it along the line, never past the middle of its side. */
export function roundHandle(b: RoundBox, corner: number, run: number, reveal: number): RoundHandle {
  const arc = cornerArc(b, corner);
  const page = (p: Point) => applyTransform(b.t, p.x, p.y);
  const pts: Point[] = [page({ x: arc.c.x + (arc.uin.x * arc.lin) / 2, y: arc.c.y + (arc.uin.y * arc.lin) / 2 })];
  for (let s = 0; s <= ROUND_STEPS; s++) pts.push(page(arc.at((s / ROUND_STEPS) * (Math.PI / 2))));
  pts.push(page({ x: arc.c.x + (arc.uout.x * arc.lout) / 2, y: arc.c.y + (arc.uout.y * arc.lout) / 2 }));
  const mid = 1 + ROUND_STEPS / 2;
  const knob = pts[mid]!;
  const before = walk(pts, mid, -1, run);
  const after = walk(pts, mid, 1, run);
  return {
    corner,
    knob,
    path: [...before.path.reverse(), knob, ...after.path],
    tips: [before.at, after.at],
    reveal,
  };
}

/** Where a walk of `dist` along a polyline from vertex `from` ends, going `dir`, with the
 *  points it passes on the way, ending on that one. */
function walk(pts: Point[], from: number, dir: 1 | -1, dist: number): { at: Point; path: Point[] } {
  const path: Point[] = [];
  let left = dist;
  let i = from;
  for (;;) {
    const j = i + dir;
    if (j < 0 || j >= pts.length) return { at: pts[i]!, path };
    const a = pts[i]!;
    const b = pts[j]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len >= left) {
      const t = len > 0 ? left / len : 0;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      path.push(p);
      return { at: p, path };
    }
    left -= len;
    path.push(b);
    i = j;
  }
}
