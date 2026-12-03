import { mergeTargets, type NormRect, rectTargets, type SnapTargets } from '#src/index.ts';
import type { EdgeField } from './field.ts';

/**
 * A field's edges as lines to snap onto in another space: `x` and `y` take a fraction of the
 * raster's width or height there (a page's logical units, a crop's source pixels). Both must
 * grow the way the raster does, or the side each line faces turns over. Edges less sure than
 * `minConfidence` ({@link Edge.confidence}) are left out.
 */
export function fieldLines(
  field: EdgeField,
  x: (fraction: number) => number,
  y: (fraction: number) => number,
  minConfidence = 0,
): SnapTargets {
  const sure = (edge: { confidence: number }) => edge.confidence >= minConfidence;
  return {
    verticals: field.verticals.filter(sure).map((e) => ({ pos: x(e.pos), sign: e.sign })),
    horizontals: field.horizontals.filter(sure).map((e) => ({ pos: y(e.pos), sign: e.sign })),
  };
}

/**
 * What a crop or an area being dragged over the picture snaps to: the field's lines, then the
 * edges of every area on offer, in the field's own fractions. Someone pulling an edge toward
 * an area's is aiming at that area.
 */
export function areaTargets(field: EdgeField, areas: readonly NormRect[]): SnapTargets {
  return mergeTargets(field, ...areas.map(rectTargets));
}
