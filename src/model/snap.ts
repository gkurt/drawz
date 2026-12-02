/**
 * Direction-aware snapping of a rect onto lines: a mark onto other marks and whatever lines a
 * surface offers ({@link ControllerHooks.snapLines}). A heuristic: it only nudges an edge
 * within a low threshold of a line, so the rect stays freely draggable.
 */

/** A line across one axis, at `pos` (a fraction of the axis), facing the way luma or an area
 *  opens: `sign > 0` opens toward +axis. The bounds are bare marks. */
export interface EdgeMark {
  pos: number;
  sign: number;
}

/** Snap engages within this fraction of the source dimension (~0.4%). */
const SNAP_THRESHOLD = 0.004;

export interface NormRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The lines a rect can snap to, per axis. */
export interface SnapTargets {
  verticals: readonly EdgeMark[];
  horizontals: readonly EdgeMark[];
}

/** The edges of a rect as snap targets, facing both ways: a pane's left edge is where a crop of it starts and where a crop beside it ends. */
export function rectTargets(rect: NormRect): SnapTargets {
  const both = (pos: number): EdgeMark[] => [
    { pos, sign: 1 },
    { pos, sign: -1 },
  ];
  return {
    verticals: [...both(rect.x), ...both(rect.x + rect.width)],
    horizontals: [...both(rect.y), ...both(rect.y + rect.height)],
  };
}

/** One set of targets out of several, in the order given. */
export function mergeTargets(...targets: readonly SnapTargets[]): SnapTargets {
  return {
    verticals: targets.flatMap((t) => [...t.verticals]),
    horizontals: targets.flatMap((t) => [...t.horizontals]),
  };
}

/** Which edges of a rect are moving. Both ends of an axis is a translation; one end alone is a resize. */
export interface MovingEdges {
  left?: boolean;
  right?: boolean;
  top?: boolean;
  bottom?: boolean;
}

/** The snapped rect plus the guide-line positions where a snap engaged. Null = no snap on that axis. */
export interface SnapResult {
  rect: NormRect;
  guideX: number | null;
  guideY: number | null;
}

export interface SnapOptions {
  /** How close (fraction of the axis) an edge must land to be pulled in. */
  threshold?: number;
  /** Treat the raster's own bounds as boundaries, so an area can snap flush to the screen. On by default. */
  bounds?: boolean;
}

/** The screen bounds as snap targets: left/top open inward (+), right/bottom (−). */
const LOW_BOUND: EdgeMark = { pos: 0, sign: 1 };
const HIGH_BOUND: EdgeMark = { pos: 1, sign: -1 };

/**
 * Pull whichever of `rect`'s edges are moving toward the nearest matching edge. A resize
 * snaps the moving edge to a boundary that faces it; a move translates the whole rect by the smaller candidate correction, preserving size.
 */
export function snapRect(
  field: SnapTargets,
  rect: NormRect,
  moving: MovingEdges,
  options: SnapOptions = {},
): SnapResult {
  const threshold = options.threshold ?? SNAP_THRESHOLD;
  const withBounds = (edges: readonly EdgeMark[]) =>
    options.bounds === false ? [...edges] : [...edges, LOW_BOUND, HIGH_BOUND];
  const verticals = withBounds(field.verticals);
  const horizontals = withBounds(field.horizontals);

  let { x, y, width, height } = rect;
  const right = x + width;
  const bottom = y + height;
  let guideX: number | null = null;
  let guideY: number | null = null;

  if (moving.left && moving.right) {
    const t = bestTranslate(x, right, verticals, threshold);
    if (t !== null) {
      x += t.delta;
      guideX = t.pos;
    }
  } else if (moving.left) {
    // Snap to a left-boundary (sign > 0), keep right fixed.
    const p = nearest(x, verticals, +1, threshold);
    if (p !== null) {
      x = p;
      width = right - x;
      guideX = p;
    }
  } else if (moving.right) {
    const p = nearest(right, verticals, -1, threshold);
    if (p !== null) {
      width = p - x;
      guideX = p;
    }
  }

  if (moving.top && moving.bottom) {
    const t = bestTranslate(y, bottom, horizontals, threshold);
    if (t !== null) {
      y += t.delta;
      guideY = t.pos;
    }
  } else if (moving.top) {
    const p = nearest(y, horizontals, +1, threshold);
    if (p !== null) {
      y = p;
      height = bottom - y;
      guideY = p;
    }
  } else if (moving.bottom) {
    const p = nearest(bottom, horizontals, -1, threshold);
    if (p !== null) {
      height = p - y;
      guideY = p;
    }
  }

  return { rect: { x, y, width, height }, guideX, guideY };
}

/** Nearest edge to `value` within the threshold, matching `wantSign` (0 = either), or null. */
function nearest(
  value: number,
  edges: readonly EdgeMark[],
  wantSign: number,
  threshold: number,
): number | null {
  let best: number | null = null;
  let bestDist = threshold;
  for (const e of edges) {
    if (wantSign !== 0 && Math.sign(e.sign) !== wantSign) continue;
    const d = Math.abs(e.pos - value);
    if (d < bestDist) {
      bestDist = d;
      best = e.pos;
    }
  }
  return best;
}

/** For a move: the smallest translation that snaps either edge to a boundary facing it, with the guide position. Null if neither is within threshold. */
function bestTranslate(
  low: number,
  high: number,
  edges: readonly EdgeMark[],
  threshold: number,
): { delta: number; pos: number } | null {
  const lowSnap = nearest(low, edges, +1, threshold);
  const highSnap = nearest(high, edges, -1, threshold);
  const lo = lowSnap === null ? null : { delta: lowSnap - low, pos: lowSnap };
  const hi = highSnap === null ? null : { delta: highSnap - high, pos: highSnap };
  if (lo === null) return hi;
  if (hi === null) return lo;
  return Math.abs(lo.delta) <= Math.abs(hi.delta) ? lo : hi;
}
