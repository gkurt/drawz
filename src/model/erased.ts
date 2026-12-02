/**
 * Where an eraser has been through a mosaic. A mosaic is an area rather than an outline, so
 * what the eraser takes out of it is an area too: the paths its disc ran along, stored on the
 * mosaic as fractions of its box. A hole in fractions stretches, moves and turns with the
 * mosaic, the way an outline's cuts do ({@link OutlineCut}), and a peer from before holes
 * existed draws the whole mosaic, which hides more rather than less.
 *
 * A trail's disc is an ellipse in fractions, `rx` across and `ry` down: the eraser's round
 * disc as the box was sized when it ran. Distance is measured with each axis divided by its
 * radius, where the disc is the unit circle. Every painter of a mosaic, the canvas and
 * whatever redacts the picture under it, asks this one rule of a point (`model/erased.rs`).
 */

/** One run of the eraser through a mosaic: `points` in fractions of its box, `rx` and `ry`
 *  the disc's radii in the same fractions. */
export interface ErasedTrail {
  rx: number;
  ry: number;
  points: [number, number][];
}

/** A geometry's trails, with the no-field case resolved to none. */
export function erasedOf(geometry: { erased?: ErasedTrail[] | null }): ErasedTrail[] {
  return geometry.erased ?? [];
}

/** Whether a trail's radii can be measured against: a disc of no size takes nothing. */
function measurable(t: ErasedTrail): boolean {
  return t.rx > 0 && t.ry > 0 && Number.isFinite(t.rx) && Number.isFinite(t.ry);
}

/** The squared distance from a trail to `(u, v)`, in its own unit-disc space. */
function trailDistance2(t: ErasedTrail, u: number, v: number): number {
  const x = u / t.rx;
  const y = v / t.ry;
  let best = Infinity;
  const pts = t.points;
  // A lone point is a segment of no length, so a press that never moved still takes a disc.
  for (let i = 0; i < pts.length; i++) {
    const ax = pts[i]![0] / t.rx;
    const ay = pts[i]![1] / t.ry;
    const next = pts[Math.min(i + 1, pts.length - 1)]!;
    const dx = next[0] / t.rx - ax;
    const dy = next[1] / t.ry - ay;
    const len2 = dx * dx + dy * dy;
    const s = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const ex = ax + dx * s - x;
    const ey = ay + dy * s - y;
    best = Math.min(best, ex * ex + ey * ey);
  }
  return best;
}

/** Whether the eraser took the point `(u, v)` (fractions of the box) out of the mosaic. */
export function erasedAt(trails: readonly ErasedTrail[], u: number, v: number): boolean {
  return trails.some((t) => measurable(t) && trailDistance2(t, u, v) <= 1);
}

/** Whether a disc of radii `rx`, `ry` round `(u, v)` (fractions) reaches the box at all. */
export function discMeetsBox(u: number, v: number, rx: number, ry: number): boolean {
  if (!(rx > 0 && ry > 0)) return false;
  const du = (u - Math.max(0, Math.min(1, u))) / rx;
  const dv = (v - Math.max(0, Math.min(1, v))) / ry;
  return du * du + dv * dv <= 1;
}

/** Most samples a side of the box is checked at before {@link erasedCoversAll} gives up and
 *  answers no: a box that fine-grained is left standing rather than walked. */
const MAX_SAMPLES = 512;

/**
 * Whether the trails leave nothing of the box. Sampled on a grid half the smallest disc
 * apart, a sample counting only when the cell round it is wholly inside a disc too, so a
 * "yes" never throws away a sliver that is still hiding something. Errs toward no.
 */
export function erasedCoversAll(trails: readonly ErasedTrail[]): boolean {
  const usable = trails.filter((t) => measurable(t) && t.points.length > 0);
  if (usable.length === 0) return false;
  const su = Math.min(...usable.map((t) => t.rx)) / 2;
  const sv = Math.min(...usable.map((t) => t.ry)) / 2;
  const nu = Math.ceil(1 / su);
  const nv = Math.ceil(1 / sv);
  if (nu > MAX_SAMPLES || nv > MAX_SAMPLES) return false;
  // A cell's corner is half a step each way: in a disc's own space, at most `√½` of a half
  // step of its smallest radius, so a sample this far inside covers its cell.
  const reach = (1 - Math.SQRT1_2 / 2) ** 2;
  for (let j = 0; j <= nv; j++) {
    const v = Math.min(1, j * sv);
    for (let i = 0; i <= nu; i++) {
      const u = Math.min(1, i * su);
      if (!usable.some((t) => trailDistance2(t, u, v) <= reach)) return false;
    }
  }
  return true;
}
