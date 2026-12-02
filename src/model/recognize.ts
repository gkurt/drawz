/**
 * Reading a freehand stroke as the shape somebody meant to draw.
 *
 * Nothing here decides whether to read a stroke (the controller's hold-still gesture) or
 * builds a shape. It answers: if this is a drawing of something, what is it a drawing of?
 *
 * Only what the document can say: a line, an arrow, a rectangle, an ellipse. No polygons,
 * since `ShapeType` has none and a snapped bounding box would be a worse drawing. A
 * segment may bow ({@link SegmentGeometry.curve}), and a closed figure carries an angle.
 * An arrow is a shaft (read by the segment reader) plus a cap: ink that stays near the tip
 * and turns back. A stroke this cannot name is left as drawn.
 *
 * Every threshold is a fraction of the stroke's own length or box, never logical units:
 * a circle round a button and one round a window are the same drawing.
 */
import { snapAngle } from "./matrix.ts";
import type { Point } from "./shapes.ts";

/**
 * What a stroke turned out to be. The two points are the shape's diagonal (`rect`,
 * `ellipse`) or its ends (`line`, `arrow`): the pair the drag tools are given.
 */
export interface Recognized {
  type: "line" | "arrow" | "rect" | "ellipse";
  a: Point;
  b: Point;
  /** Segments only: where the ink passes halfway along, when it bows. Absent for straight, as `SegmentGeometry.curve` says it. */
  via?: Point;
  /** Closed figures only: how far the box `a`-`b` is turned about its own centre, in radians. */
  angle?: number;
}

/** A segment as this reads one: its two ends, and where it bows through. */
interface Segment {
  a: Point;
  b: Point;
  via?: Point;
}

/** Fewer samples than this is a flick. */
const MIN_POINTS = 6;
/** A stroke whose box is smaller than this fraction of its path length is a scribble in one spot. */
const MIN_SPREAD = 0.15;

/** How far apart a stroke's ends may be, as a fraction of the box's diagonal, to count as closed. Generous: hand-drawn circles rarely meet. */
const CLOSED_GAP = 0.34;

/** How far a straight stroke may bow off its chord, as a fraction of the chord. */
const LINE_BOW = 0.09;
/** How much longer than the chord a line's path may be. Doubling back is not a line. */
const LINE_WANDER = 1.22;

/**
 * The mean error a closed stroke may carry against the figure it is read as, as a
 * fraction of the box's half-diagonal. Sits just under a diamond (0.114), which the
 * inscribed ellipse passes through all four points of; everything this can name scores
 * under 0.1 with a hand's wobble. Corner angles were tried and do not discriminate.
 */
const CLOSED_ERROR = 0.11;
/**
 * How much of an ellipse's corner clearance a figure must leave to be read as round
 * ({@link roundness}). Comparing the two fit errors does not work: they near-tie the wrong
 * way round under shake. Corner clearance is a property of the shape, not the hand:
 * everything square measures 0.00-0.39, everything round 0.91-1.37, and this sits in the gap.
 */
const ROUND_CORNER = 0.65;

/** How finely the ideal ellipse is walked in {@link roundness}. A quarter turn: one corner answers for four. */
const ROUND_STEPS = 64;

/**
 * A turned frame must fit this much better than upright to be worth having. A box meant
 * square is never quite square, and a circle fits every angle equally, so without a margin
 * its angle would be noise that sometimes tips it into a rectangle.
 */
const TILT_EDGE = 1.3;
/**
 * And how much better as a difference, in {@link CLOSED_ERROR}'s units. A rectangle sampled
 * only at its corners scores 0.0019 upright, where a ratio compares two kinds of nothing and
 * the sweep turned it 45 degrees into an ellipse. Real tilts gain 0.083 to 0.157.
 */
const TILT_GAIN = 0.02;
/** The coarse and fine steps of the sweep, in radians. */
const TILT_STEP = (3 * Math.PI) / 180;
const TILT_FINE = (0.5 * Math.PI) / 180;

/**
 * How far a bowed stroke may sit off the arc read into it, as a fraction of the arc's
 * length. The arc is the quadratic through the ends and the halfway point, exactly what the
 * document stores.
 */
const ARC_ERROR = 0.04;
/** How much longer than the arc the path may be; see {@link LINE_WANDER}. */
const ARC_WANDER = 1.15;
/** The deepest bow still read as one arc, as a fraction of the chord. Past this the ink is a spiral or a hook. */
const ARC_BOW_MAX = 0.75;

/**
 * The cap that makes a shaft an arrow, as fractions of the shaft: at most {@link HEAD_MAX}
 * of the ink, at least {@link HEAD_MIN}, never further than {@link HEAD_SPAN} from the tip.
 * Nothing says how the head is drawn (two barbs, a loop, a triangle); only that the ink
 * stopped travelling.
 */
const HEAD_MAX = 0.75;
const HEAD_MIN = 0.05;
const HEAD_SPAN = 0.3;
/** How far out of the tip the head must reach before it is a head rather than the pen shivering. */
const HEAD_REACH = 0.035;
/**
 * How far past the tip the head may carry on: hardly at all, since the tip is where the
 * shaft got to. This keeps the split off the middle of a retraced stroke, which looks like
 * a cap from any sample later passed again; nothing after the real tip goes further forward.
 */
const TIP_SLACK = 0.03;
/** How far off the shaft's direction the head must turn. A tail carrying on is more line. */
const HEAD_TURN = Math.PI / 2;
/**
 * How far out to the side of the shaft the head must reach, as a fraction of its length.
 * Separates a head from a correction retraced down the line: a retrace turns back as hard
 * as a barb but has no width beyond the hand's shake. Indifferent to how the head was drawn.
 */
const HEAD_SIDE = 0.025;
/** Where along the shaft its heading at the tip is read from. The chord will not do for a bowed shaft. */
const HEAD_TANGENT = 0.85;

/**
 * What `points` is a drawing of, or `null` for one that is only itself. `null` is the
 * common and correct answer: a wrong reading replaces the user's mark.
 */
export function recognize(points: Point[]): Recognized | null {
  if (points.length < MIN_POINTS) return null;
  const box = bounds(points);
  const diagonal = Math.hypot(box.w, box.h);
  const path = pathLength(points);
  if (!(diagonal > 0) || !(path > 0)) return null;
  if (diagonal / path < MIN_SPREAD) return null;

  const first = points[0]!;
  const last = points[points.length - 1]!;
  const closed = dist(first, last) / diagonal <= CLOSED_GAP;
  return closed ? asClosed(points) : asOpen(points);
}


/** How well one frame's box fits, both ways: the two mean errors and the box itself. */
interface Fit {
  angle: number;
  box: Box;
  /** The box's centre in page space; the frame is turned about the stroke's centre, which differs. */
  center: Point;
  ellipse: number;
  rect: number;
  /** Whichever of the two is better: what the frames are compared on. */
  error: number;
}

/**
 * A closed stroke: the rectangle or ellipse it draws at the angle it draws it, or nothing.
 * Upright is kept unless a turned frame beats it by {@link TILT_EDGE} and {@link TILT_GAIN}.
 */
function asClosed(points: Point[]): Recognized | null {
  const upright = fitClosed(points, 0);
  if (!upright) return null;
  const tilted = bestTilt(points);
  const better =
    !!tilted &&
    tilted.error * TILT_EDGE < upright.error &&
    upright.error - tilted.error > TILT_GAIN;
  const pick = better && tilted ? tilted : upright;
  if (pick.error > CLOSED_ERROR) return null;
  const round = roundness(points, pick) >= ROUND_CORNER;
  // Only now to the grid: everything above was asked of the frame that fits. Fitting at
  // grid angles instead leaves the box up to half a step misaligned, which `roundness`
  // reads as clearance and which inflates the box.
  const angle = snapAngle(pick.angle);
  const half = { x: pick.box.w / 2, y: pick.box.h / 2 };
  return {
    type: round ? "ellipse" : "rect",
    a: { x: pick.center.x - half.x, y: pick.center.y - half.y },
    b: { x: pick.center.x + half.x, y: pick.center.y + half.y },
    ...(angle === 0 ? {} : { angle }),
  };
}

/**
 * How round the figure is: how far the ink keeps from its box's corners, as a fraction of
 * how far the inscribed ellipse would. A ratio so an 8:1 ellipse reads the same as a
 * circle (raw clearance shrinks as a figure elongates). Measured in the fitted frame.
 */
function roundness(points: Point[], fit: Fit): number {
  const upright = bounds(points);
  const pivot = { x: upright.x + upright.w / 2, y: upright.y + upright.h / 2 };
  const turned =
    fit.angle === 0 ? points : points.map((p) => turnAbout(p, pivot, -fit.angle));
  const { box } = fit;
  const rx = box.w / 2;
  const ry = box.h / 2;
  // A quarter of the inscribed ellipse, walked for the point nearest a corner.
  let ideal = Infinity;
  for (let step = 0; step <= ROUND_STEPS; step += 1) {
    const t = (step / ROUND_STEPS) * (Math.PI / 2);
    ideal = Math.min(ideal, Math.hypot(rx - rx * Math.cos(t), ry - ry * Math.sin(t)));
  }
  if (!(ideal > 0)) return 0;
  const corners: Point[] = [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x, y: box.y + box.h },
    { x: box.x + box.w, y: box.y + box.h },
  ];
  let gap = 0;
  for (const corner of corners) {
    let nearest = Infinity;
    for (const p of turned) nearest = Math.min(nearest, dist(p, corner));
    gap += nearest;
  }
  return gap / corners.length / ideal;
}

/**
 * The best-fitting turned frame, or `null`. A sweep, not the minimum-area bounding box,
 * which is exact for a rectangle and driven by outliers for anything else: the error itself
 * is minimized, coarse then fine. Rounded to {@link ANGLE_GRID} afterwards, deliberately not before.
 */
function bestTilt(points: Point[]): Fit | null {
  const sweep = (angles: number[], best: Fit | null): Fit | null => {
    for (const angle of angles) {
      if (Math.abs(angle) > Math.PI / 4) continue;
      const fit = fitClosed(points, angle);
      if (fit && (!best || fit.error < best.error)) best = fit;
    }
    return best;
  };
  const coarse: number[] = [];
  for (let angle = -Math.PI / 4; angle < Math.PI / 4; angle += TILT_STEP) coarse.push(angle);
  const rough = sweep(coarse, null);
  if (!rough) return null;
  const fine: number[] = [];
  for (let step = -TILT_STEP; step <= TILT_STEP; step += TILT_FINE) fine.push(rough.angle + step);
  return sweep(fine, rough);
}

/**
 * How well the stroke fits the box it spans in the frame turned by `angle`. Turned about
 * the upright centre, a fixed pivot for every angle; the page-space centre is carried out.
 */
function fitClosed(points: Point[], angle: number): Fit | null {
  const upright = bounds(points);
  const pivot = { x: upright.x + upright.w / 2, y: upright.y + upright.h / 2 };
  const turned = angle === 0 ? points : points.map((p) => turnAbout(p, pivot, -angle));
  const box = angle === 0 ? upright : bounds(turned);
  const diagonal = Math.hypot(box.w, box.h);
  const half = diagonal / 2;
  if (!(half > 0)) return null;

  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const rx = box.w / 2;
  const ry = box.h / 2;
  let ellipse = 0;
  let rect = 0;
  for (const p of turned) {
    // The inscribed ellipse's outline, brought back into page units so the two errors compare.
    const u = rx > 0 ? (p.x - cx) / rx : 0;
    const v = ry > 0 ? (p.y - cy) / ry : 0;
    ellipse += Math.abs(Math.hypot(u, v) - 1) * Math.min(rx, ry);
    // The box's own outline: the nearer vertical or horizontal.
    rect += Math.min(
      Math.min(Math.abs(p.x - box.x), Math.abs(p.x - (box.x + box.w))),
      Math.min(Math.abs(p.y - box.y), Math.abs(p.y - (box.y + box.h))),
    );
  }
  ellipse /= turned.length * half;
  rect /= turned.length * half;
  return {
    angle,
    box,
    center: angle === 0 ? { x: cx, y: cy } : turnAbout({ x: cx, y: cy }, pivot, angle),
    ellipse,
    rect,
    error: Math.min(ellipse, rect),
  };
}


/** An open stroke: an arrow if it caps off, else the segment it draws, else nothing. */
function asOpen(points: Point[]): Recognized | null {
  const arrow = asArrow(points);
  if (arrow) return arrow;
  const segment = asSegment(points);
  return segment ? { type: "line", ...segment } : null;
}

/**
 * The segment this run draws, straight or bowed, or `null`. The one reader for both: a
 * shaft asks it the same question a whole stroke does, which makes an arced arrow free.
 */
function asSegment(points: Point[]): Segment | null {
  const a = points[0]!;
  const b = points[points.length - 1]!;
  const chord = dist(a, b);
  if (!(chord > 0)) return null;
  const path = pathLength(points);
  if (straight(points, path)) return { a, b };
  return asArc(points, a, b, chord, path);
}

/**
 * The arc this run draws, as the quadratic through its ends and halfway point. `via` is
 * taken at half the path length, not half the samples: a hand slows into a curve, and it is
 * exactly the point the document stores.
 */
function asArc(points: Point[], a: Point, b: Point, chord: number, path: number): Segment | null {
  const via = alongPath(points, 0.5);
  if (!via) return null;
  // No floor on how shallow the bow may be: the fit judges it, and `curveFor` drops a bow too shallow to see.
  if (offChord(a, b, via) / chord > ARC_BOW_MAX) return null;
  const arc = quadPolyline(a, via, b);
  const arcLength = pathLength(arc);
  if (!(arcLength > 0)) return null;
  if (path / arcLength > ARC_WANDER) return null;
  let off = 0;
  for (const p of points) off += offPolyline(arc, p);
  if (off / points.length / arcLength > ARC_ERROR) return null;
  return { a, b, via };
}

/**
 * A shaft with a cap on its far end. Every split whose tail is a cap is a candidate, tried
 * tip-first: the tip furthest from the start wins. That keeps the search from cutting into
 * the head (splits inside it have nearer tips) and from eating the shaft, and a two-barb
 * head needs no rule of its own.
 */
function asArrow(points: Point[]): Recognized | null {
  const at = cumulative(points);
  const total = at[at.length - 1]!;
  if (!(total > 0)) return null;
  const first = points[0]!;
  const tips: number[] = [];
  for (let j = points.length - 3; j >= 2; j -= 1) {
    const shaftPath = at[j]!;
    if (!(shaftPath > 0)) break;
    // Walking backwards the cap only grows, so an over-long one ends the search.
    const share = (total - shaftPath) / shaftPath;
    if (share > HEAD_MAX) break;
    if (share < HEAD_MIN) continue;
    if (capped(points, j, shaftPath)) tips.push(j);
  }
  tips.sort((one, two) => dist(first, points[two]!) - dist(first, points[one]!));
  for (const j of tips) {
    const shaft = asSegment(points.slice(0, j + 1));
    if (shaft) return { type: "arrow", ...shaft };
  }
  return null;
}

/**
 * Whether the ink after `tip` is a head: it stays near the tip, reaches out of it, and
 * reaches out sideways rather than straight back (see {@link HEAD_TURN}). Nothing about shape.
 */
function capped(points: Point[], tip: number, shaftPath: number): boolean {
  const point = points[tip]!;
  const along = tangentAt(points, tip, shaftPath);
  if (along === null) return false;
  const cos = Math.cos(along);
  const sin = Math.sin(along);
  let reach = 0;
  let side = 0;
  for (let i = tip + 1; i < points.length; i += 1) {
    const p = points[i]!;
    const out = dist(point, p);
    // Ink that wandered off is a second stroke, and ink carrying on forward means this was never the tip (see {@link TIP_SLACK}).
    if (out > HEAD_SPAN * shaftPath) return false;
    const ahead = (p.x - point.x) * cos + (p.y - point.y) * sin;
    if (ahead > TIP_SLACK * shaftPath) return false;
    if (turn(along, heading(point, p)) >= HEAD_TURN) reach = Math.max(reach, out);
    side = Math.max(side, Math.abs(-(p.x - point.x) * sin + (p.y - point.y) * cos));
  }
  return reach >= HEAD_REACH * shaftPath && side >= HEAD_SIDE * shaftPath;
}

/** The shaft's heading at its tip, or `null` when too short. Read from a little way back, not the chord, for a bowed shaft. */
function tangentAt(points: Point[], tip: number, shaftPath: number): number | null {
  const from = alongPath(points.slice(0, tip + 1), HEAD_TANGENT);
  if (!from) return null;
  const point = points[tip]!;
  return dist(from, point) > shaftPath * 1e-3 ? heading(from, point) : null;
}

/** Whether a run is a straight line: neither bowing off its chord nor wandering. */
function straight(points: Point[], path: number): boolean {
  const a = points[0]!;
  const b = points[points.length - 1]!;
  const chord = dist(a, b);
  if (!(chord > 0)) return false;
  if (path / chord > LINE_WANDER) return false;
  let bow = 0;
  for (const p of points) bow = Math.max(bow, offChord(a, b, p));
  return bow / chord <= LINE_BOW;
}


interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function bounds(points: Point[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function pathLength(points: Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += dist(points[i - 1]!, points[i]!);
  return total;
}

/** Every sample's distance from the start along the ink, so a fraction of the path is a lookup. */
function cumulative(points: Point[]): number[] {
  const at = [0];
  for (let i = 1; i < points.length; i += 1) at.push(at[i - 1]! + dist(points[i - 1]!, points[i]!));
  return at;
}

/** The point `f` of the way along the ink by length. `null` for a path with no length. */
function alongPath(points: Point[], f: number): Point | null {
  const at = cumulative(points);
  const total = at[at.length - 1]!;
  if (!(total > 0)) return null;
  const want = total * f;
  for (let i = 1; i < points.length; i += 1) {
    if (at[i]! < want) continue;
    const span = at[i]! - at[i - 1]!;
    const t = span > 0 ? (want - at[i - 1]!) / span : 0;
    const a = points[i - 1]!;
    const b = points[i]!;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }
  return points[points.length - 1]!;
}

/** How many straight pieces an arc is measured as. Never drawn. */
const ARC_STEPS = 32;

/** The quadratic through `a` and `b` passing through `via` at its midpoint, flattened.
 *  The control point is `2*via - (a+b)/2`, the same conversion every consumer of a stored curve makes. */
function quadPolyline(a: Point, via: Point, b: Point): Point[] {
  const c = { x: 2 * via.x - (a.x + b.x) / 2, y: 2 * via.y - (a.y + b.y) / 2 };
  const out: Point[] = [a];
  for (let i = 1; i < ARC_STEPS; i += 1) {
    const t = i / ARC_STEPS;
    const m = 1 - t;
    out.push({
      x: m * m * a.x + 2 * m * t * c.x + t * t * b.x,
      y: m * m * a.y + 2 * m * t * c.y + t * t * b.y,
    });
  }
  out.push(b);
  return out;
}

const dist = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);
const heading = (a: Point, b: Point): number => Math.atan2(b.y - a.y, b.x - a.x);

/** `p` turned by `angle` about `pivot`. */
function turnAbout(p: Point, pivot: Point, angle: number): Point {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
}

/** How far `p` sits off the line through `a` and `b`. */
function offChord(a: Point, b: Point, p: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return dist(a, p);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

/** How far `p` sits off a polyline: the nearest point on any of its pieces. */
function offPolyline(poly: Point[], p: Point): number {
  let best = Infinity;
  for (let i = 1; i < poly.length; i += 1) {
    const a = poly[i - 1]!;
    const b = poly[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    const off = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    if (off < best) best = off;
  }
  return best;
}

/** The angle between two headings, 0..π. */
function turn(one: number, two: number): number {
  const d = Math.abs(one - two) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}
