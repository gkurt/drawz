/**
 * drawzee's own pointers at rest, for what places one like a sprite (a picker's swatch, a
 * frozen picture) and keeps room around it: the TypeScript twin of `crates/pointer`'s sizes,
 * which paint them. `rest.test.ts` holds the two together.
 */
import type { BuiltinPointer } from './styles.ts';

/** The glyph height a sprite's box is measured in, in logical points: a system arrow's. */
export const NOMINAL_GLYPH_PT = 20;
/** How far a gesture's mark keeps from a plain arrow's hotspot, and the floor for every
 *  pointer: a ripple any tighter opens underneath the pointer, hiding what it shows. */
export const ARROW_CLEARANCE_PT = 13;

const AIM_RADIUS_PT = 7;
const LASER_RADIUS_PT = 5;
/** The dart, tip to wing tips. */
const ARROWHEAD_LENGTH_PT = 22;
/** Half the span across its wings, at rest: the widest it is, since wings only fold in. */
const ARROWHEAD_HALF_PT = 8.5;
/** Where the tail notch sits along its length, 0 at the tip. */
const NOTCH = 0.62;
/** Leaning so its body falls to the lower right, like every system arrow. */
const ARROWHEAD_REST_RAD = (-18 * Math.PI) / 180;
/** Room around the outline for its rim. */
const RIM_PAD_PT = 2;

/** A pointer at rest: `box` in {@link NOMINAL_GLYPH_PT} units, `hotspot` a fraction of it, and
 *  `clearance` how far a mark keeps from the hotspot, in logical points. */
export interface PointerAtRest {
  box: [number, number];
  hotspot: [number, number];
  clearance: number;
}

/** The clearance of a pointer whose bulk reaches `reachPt` from its hotspot, as an arrow's
 *  is measured: twice the size wants marks twice as far out. */
export function clearanceFor(reachPt: number): number {
  return ARROW_CLEARANCE_PT * Math.max(1, reachPt / NOMINAL_GLYPH_PT);
}

function dot(radiusPt: number): PointerAtRest {
  const across = (radiusPt * 2) / NOMINAL_GLYPH_PT;
  return { box: [across, across], hotspot: [0.5, 0.5], clearance: clearanceFor(radiusPt * 2) };
}

/** The resting dart's box, from its leaned outline (tip, right wing, notch, left wing), so a
 *  change to the lean cannot clip a wing. */
function dart(): PointerAtRest {
  const len = ARROWHEAD_LENGTH_PT;
  const half = ARROWHEAD_HALF_PT;
  const cos = Math.cos(ARROWHEAD_REST_RAD);
  const sin = Math.sin(ARROWHEAD_REST_RAD);
  const points = [
    { x: 0, y: 0 },
    { x: half, y: len },
    { x: 0, y: len * NOTCH },
    { x: -half, y: len },
  ].map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs) - RIM_PAD_PT;
  const top = Math.min(...ys) - RIM_PAD_PT;
  const width = Math.max(...xs) + RIM_PAD_PT - left;
  const height = Math.max(...ys) + RIM_PAD_PT - top;
  return {
    box: [width / NOMINAL_GLYPH_PT, height / NOMINAL_GLYPH_PT],
    // The tip is the outline's origin.
    hotspot: [-left / width, -top / height],
    clearance: clearanceFor(ARROWHEAD_LENGTH_PT),
  };
}

const AT_REST: Record<BuiltinPointer, PointerAtRest | null> = {
  // The system's own arrow, which the surface places and sizes.
  os: null,
  aim: dot(AIM_RADIUS_PT),
  laser: dot(LASER_RADIUS_PT),
  arrowhead: dart(),
};

/** One of drawzee's pointers at rest; `null` for `os`, whose sprite is the system's. A fresh
 *  copy, so a caller can keep it. */
export function builtinPointerAtRest(kind: BuiltinPointer): PointerAtRest | null {
  const rest = AT_REST[kind];
  return rest && { box: [...rest.box], hotspot: [...rest.hotspot], clearance: rest.clearance };
}
