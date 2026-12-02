/**
 * Where an eraser has been through a shape that is a rule for an outline rather than a
 * list of points: a rectangle, an ellipse, a segment. Such a shape cannot be split into
 * pieces without stopping being what it is, so the erased spans are stored on it instead,
 * as intervals of the outline's own parameter, 0..1 once round (or along). A cut in
 * parameter space survives a move, resize and rotate untouched, the way a segment's bow
 * does ({@link SegmentCurve}), and a peer from before cuts existed draws the whole outline.
 *
 * Where the parameter runs is each kind's business ({@link paramOutline}); this module only
 * does interval arithmetic.
 */

/** One erased span of an outline: `[from, to]` in the outline's parameter, `from < to`. */
export type OutlineCut = [number, number];

/** A geometry's cuts, with the no-field case resolved to none. */
export function cutsOf(geometry: { cuts?: OutlineCut[] | null }): OutlineCut[] {
  return geometry.cuts ?? [];
}

/** How close two spans have to come to be one: a cut ending where the next begins is one cut. */
const TOUCH = 1e-6;

/** Spans sorted, clamped to 0..1, empty ones dropped, and overlapping or touching ones merged. */
export function mergeCuts(cuts: readonly OutlineCut[]): OutlineCut[] {
  const sorted = cuts
    .map(([a, b]): OutlineCut => [Math.max(0, Math.min(a, b)), Math.min(1, Math.max(a, b))])
    .filter(([a, b]) => b - a > TOUCH)
    .sort((p, q) => p[0] - q[0]);
  const out: OutlineCut[] = [];
  for (const span of sorted) {
    const last = out[out.length - 1];
    if (last && span[0] <= last[1] + TOUCH) last[1] = Math.max(last[1], span[1]);
    else out.push([span[0], span[1]]);
  }
  return out;
}

/** What is left of the outline: the complement of `cuts` within 0..1, in order. */
export function keptSpans(cuts: readonly OutlineCut[]): OutlineCut[] {
  const out: OutlineCut[] = [];
  let at = 0;
  for (const [a, b] of mergeCuts(cuts)) {
    if (a - at > TOUCH) out.push([at, a]);
    at = b;
  }
  if (1 - at > TOUCH) out.push([at, 1]);
  return out;
}

/** Whether nothing of the outline is left. */
export function cutsCoverAll(cuts: readonly OutlineCut[]): boolean {
  return keptSpans(cuts).length === 0;
}
