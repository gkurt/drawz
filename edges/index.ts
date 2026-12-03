/**
 * `drawzee/edges`: where the lines in a picture are, and what can be built on them.
 *
 * Detection ({@link analyze}) is pure: a luma plane in, axis-aligned edges out, each with how
 * sure it is and where along its length it is drawn. {@link sampleLuma} is the browser step
 * that reads one off anything a canvas can draw. On those edges: lines a dragged mark or crop
 * snaps onto ({@link fieldLines}, and with the areas on offer {@link areaTargets}; a surface does this for its backdrop by itself, see the
 * surface's `edges` option), and the rectangles they close, offered as areas someone might
 * mean ({@link findRegions}).
 *
 * An app that knows its picture's areas some exact way (the windows a desktop reports) offers
 * those first and these after; {@link offerAreas} and {@link freshAreas} merge the two.
 */
export { analyze, emptyField, segmentSupport, type Edge, type EdgeField, type EdgeOptions, type EdgeSupport } from './field.ts';
export { areaTargets, fieldLines } from './lines.ts';
export {
  findRegions,
  freshAreas,
  offerAreas,
  restatesArea,
  sameArea,
  unionRect,
  type FreshAreas,
  type Region,
  type RegionOptions,
} from './regions.ts';
export { DETECT_WIDTH, lumaOf, sampleLuma, type LumaSample } from './sample.ts';
