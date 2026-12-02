import type { NormRect } from '#src/index.ts';
/**
 * Rectangles closed by detected edges: what areas on this screen are boxed in by lines?
 *
 * Snapping only needs to know a column is an edge somewhere; a rectangle needs all four
 * sides drawn along the segment it spans ({@link segmentSupport}). Pair the strongest
 * edges, keep pairs whose sides are drawn, score how much each looks like a thing
 * ({@link Region.confidence}), and drop ones that repeat a neighbour outright
 * ({@link sameArea}) or as the same box with a strip of chrome on or off
 * ({@link restatesArea}).
 */
import { type Edge, type EdgeField, segmentSupport } from './field.ts';

/** A side of a candidate rectangle: a detected edge, or one of the raster's bounds. Bounds
 *  must count: a sidebar is closed on its left by the edge of the screen, not a drawn line. */
interface Side {
  index: number;
  pos: number;
  edge: Edge | null;
}

/** Shortest side, as a fraction of the raster, worth reporting. Below this it is a button. */
const MIN_SIDE = 0.1;
/** How much of each side must be a drawn line: high enough that three sides and a
 *  coincidence fail, low enough to survive a rounded corner or a scrollbar. */
const MIN_SUPPORT = 0.7;
/** Edges per axis considered as sides, strongest first. Pairs grow quadratically. */
const MAX_SIDE_EDGES = 14;
/** Intersection-over-union above which two rectangles are the same area. Near-identity on
 *  purpose: "how much of the smaller is inside the bigger" would swallow every pane into
 *  the window containing it. */
const SAME_AREA = 0.9;
/** How closely three sides must line up for two candidates to be the same box with a strip
 *  on or off, in raster pixels, converted per axis since a raster is not square. Two and a
 *  half cells: a downscaled boundary is 2-3 pixels wide ({@link PLATEAU}). */
const CROWD_SLOP = 2.5;
/** How much the fourth side may then differ, as a fraction of the smaller extent, before
 *  the two are different crops. Set to the size of chrome (title bar, toolbar, gutter) and
 *  must stay that small: a sidebar or content pane also shares three sides with its window
 *  and must stay on offer. */
const CROWD_STRIP = 0.12;
/** Largest share of the raster a region may cover. Bigger is "the screen", which every
 *  caller offers by other means, and it would suppress every pane inside it. */
const MAX_AREA = 0.9;
/** How many regions to report. */
const MAX_REGIONS = 5;
/** What a bound is worth as evidence. Bounds close a rectangle for free, so the half-value
 *  lets a pane outlined on three sides outrank a slab of screen with one line across it. */
const BOUND_CREDIT = 0.5;
/** How well a line must be drawn across a candidate to count as dividing it. Near-total:
 *  a line that peters out is content, not a seam. */
const CUT_SUPPORT = 0.9;
/** How convincing that line must be (support x {@link Edge.confidence}) to mean two areas
 *  rather than one with rules inside it. A bar, not a scale: every pane has rules drawn
 *  inside it. */
const CUT_STRENGTH = 0.55;
/** How much of a candidate's confidence a full division takes away. Not all: the window
 *  containing two panes is still a real crop, just never the first answer. */
const CUT_PENALTY = 0.8;
/** Fraction of a side's length, at each end, that decides whether the corner is there.
 *  Never less than two pixels, since a raster pixel is 6-12 real ones. */
const CORNER_SPAN = 0.12;
/** Confidence below which a rectangle is not worth offering. Panes with three drawn sides
 *  score 0.5-0.7; what a wallpaper closes by accident lands under this. */
const MIN_CONFIDENCE = 0.3;

export interface RegionOptions {
  minSide?: number;
  minSupport?: number;
  maxSideEdges?: number;
  /** IoU above which a region duplicates one already kept. See {@link SAME_AREA}. */
  sameArea?: number;
  /** How much the odd side may differ before two rectangles are different crops. See
   *  {@link CROWD_STRIP}. `0` turns the strip rule off. */
  crowdStrip?: number;
  maxArea?: number;
  max?: number;
  /** Drop regions scoring below this. See {@link MIN_CONFIDENCE}. */
  minConfidence?: number;
}

/** A rectangle the field closes: how well its weakest side is drawn (`support`) and how
 *  much it looks like an area someone would point at (`confidence`, what ranking uses). */
export interface Region extends NormRect {
  support: number;
  confidence: number;
}

/**
 * The rectangles in `field` that look most like areas someone would point at, best first.
 *
 * Three questions, multiplied: outline (each side's support over the span it closes,
 * times {@link Edge.confidence}; a bound scores {@link BOUND_CREDIT}), corners (are the
 * sides drawn in the short stretch that meets each corner, {@link CORNER_SPAN}), and leaf
 * (a line running the full way across means two areas; the container stays on offer
 * behind them, {@link CUT_PENALTY}). Ranking by size alone put a slab of screen with one
 * line across it above an application's panes.
 */
export function findRegions(field: EdgeField, options: RegionOptions = {}): Region[] {
  const minSide = options.minSide ?? MIN_SIDE;
  const minSupport = options.minSupport ?? MIN_SUPPORT;
  const maxSideEdges = options.maxSideEdges ?? MAX_SIDE_EDGES;
  const sameAreaAt = options.sameArea ?? SAME_AREA;
  const crowdStrip = options.crowdStrip ?? CROWD_STRIP;
  const maxArea = options.maxArea ?? MAX_AREA;
  const max = options.max ?? MAX_REGIONS;
  const minConfidence = options.minConfidence ?? MIN_CONFIDENCE;
  const { width, height } = field;
  if (width < 3 || height < 3) return [];

  const verticals = sides(field.verticals, maxSideEdges, width);
  const horizontals = sides(field.horizontals, maxSideEdges, height);
  const found: Region[] = [];

  for (let a = 0; a < verticals.length; a++) {
    for (let b = a + 1; b < verticals.length; b++) {
      const left = verticals[a]!;
      const right = verticals[b]!;
      if ((right.index - left.index) / (width - 1) < minSide) continue;
      for (let c = 0; c < horizontals.length; c++) {
        for (let d = c + 1; d < horizontals.length; d++) {
          const top = horizontals[c]!;
          const bottom = horizontals[d]!;
          if ((bottom.index - top.index) / (height - 1) < minSide) continue;
          // Each side is judged only over the span it closes.
          const spans: Array<[Side, number, number]> = [
            [left, top.index, bottom.index],
            [right, top.index, bottom.index],
            [top, left.index, right.index],
            [bottom, left.index, right.index],
          ];
          const support = Math.min(...spans.map(([side, from, to]) => sideSupport(side, from, to)));
          if (support < minSupport) continue;
          const region = {
            x: left.pos,
            y: top.pos,
            width: right.pos - left.pos,
            height: bottom.pos - top.pos,
            support,
            confidence: 0,
          };
          if (area(region) > maxArea) continue;
          const outline = mean(spans.map(([side, from, to]) => sideScore(side, from, to)));
          const corners = cornerScore(left, right, top, bottom);
          const rows: [number, number] = [top.index, bottom.index];
          const columns: [number, number] = [left.index, right.index];
          const cut = Math.max(
            crossing(field.verticals, columns, rows, minSide, width),
            crossing(field.horizontals, rows, columns, minSide, height),
          );
          region.confidence = outline * corners * (1 - CUT_PENALTY * cut);
          if (region.confidence < minConfidence) continue;
          found.push(region);
        }
      }
    }
  }

  // Most convincing first, biggest among equals, and a slot only for a region that is not a
  // restatement of one taken; a pane nested inside a kept region is a different crop.
  // Confidence is banded so a hair more cannot outrank a much larger area.
  found.sort((p, q) => (band(q.confidence) !== band(p.confidence) ? band(q.confidence) - band(p.confidence) : area(q) - area(p)));
  const kept: Region[] = [];
  for (const region of found) {
    if (kept.length >= max) break;
    if (kept.some((prev) => sameArea(prev, region, sameAreaAt) || restatesArea(prev, region, field, crowdStrip))) continue;

    kept.push(region);
  }
  return kept;
}

/**
 * Whether `next` is `kept` with a strip added or taken off: three sides in place
 * ({@link CROWD_SLOP}) and the fourth moved by less than {@link CROWD_STRIP}. The gap
 * {@link sameArea} leaves: a pane and the same pane minus its title bar score around 0.9.
 * A title bar is one side moved a little; a sidebar is one side moved most of the way.
 *
 * Exported for callers merging with a list of windows of their own. `raster` is the plane the
 * rectangles were found in, since the slop is a couple of its cells.
 */
export function restatesArea(
  kept: NormRect,
  next: NormRect,
  raster: { width: number; height: number },
  strip: number = CROWD_STRIP,
): boolean {
  if (strip <= 0) return false;
  const slop = {
    x: CROWD_SLOP / Math.max(1, raster.width - 1),
    y: CROWD_SLOP / Math.max(1, raster.height - 1),
  };
  const across = Math.min(kept.width, next.width);
  const down = Math.min(kept.height, next.height);
  const moved = [
    [Math.abs(next.x - kept.x), across, slop.x],
    [Math.abs(next.x + next.width - (kept.x + kept.width)), across, slop.x],
    [Math.abs(next.y - kept.y), down, slop.y],
    [Math.abs(next.y + next.height - (kept.y + kept.height)), down, slop.y],
  ].filter(([delta, , tolerance]) => delta! > tolerance!);
  if (moved.length === 0) return true;
  if (moved.length > 1) return false;
  const [delta, extent] = moved[0]!;
  return extent! > 0 && delta! < extent! * strip;
}

/** What one side contributes to the outline: support over its span, weighted by how much
 *  of a line it is anywhere. A bound is worth {@link BOUND_CREDIT}. */
function sideScore(side: Side, from: number, to: number): number {
  if (!side.edge) return BOUND_CREDIT;
  return segmentSupport(side.edge, from, to) * side.edge.confidence;
}

/** How well the four corners are marked: for each, the weaker of its two sides in the
 *  stretch that meets it. */
function cornerScore(left: Side, right: Side, top: Side, bottom: Side): number {
  const rows = Math.max(2, Math.round((bottom.index - top.index) * CORNER_SPAN));
  const cols = Math.max(2, Math.round((right.index - left.index) * CORNER_SPAN));
  // A vertical side is asked about rows, a horizontal one about columns.
  const atTop = (side: Side) => sideSupport(side, top.index, top.index + rows);
  const atBottom = (side: Side) => sideSupport(side, bottom.index - rows, bottom.index);
  const atLeft = (side: Side) => sideSupport(side, left.index, left.index + cols);
  const atRight = (side: Side) => sideSupport(side, right.index - cols, right.index);
  return mean([
    Math.min(atTop(left), atLeft(top)),
    Math.min(atTop(right), atRight(top)),
    Math.min(atBottom(left), atLeft(bottom)),
    Math.min(atBottom(right), atRight(bottom)),
  ]);
}

/** How strongly a line divides `span`: the best among `edges` inside it that stand at least
 *  `minSide` clear of both ends, are drawn right across `across`, and clear
 *  {@link CUT_STRENGTH}. */
function crossing(edges: readonly Edge[], span: [number, number], across: [number, number], minSide: number, extent: number): number {
  const margin = minSide * (extent - 1);
  let strongest = 0;
  for (const edge of edges) {
    if (edge.index <= span[0] + margin || edge.index >= span[1] - margin) continue;
    const support = segmentSupport(edge, across[0], across[1]);
    if (support < CUT_SUPPORT) continue;
    const seam = support * edge.confidence;
    if (seam < CUT_STRENGTH) continue;
    strongest = Math.max(strongest, seam);
  }
  return strongest;
}

function mean(xs: readonly number[]): number {
  return xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** Confidence in 5% bands, for ranking. */
function band(confidence: number): number {
  return Math.round(confidence / 0.05);
}

/** The strongest `limit` edges on an axis plus its two bounds, ordered along the axis. */
function sides(edges: readonly Edge[], limit: number, extent: number): Side[] {
  const picked: Side[] = [...edges]
    .sort((a, b) => b.energy - a.energy)
    .slice(0, limit)
    .map((edge) => ({ index: edge.index, pos: edge.pos, edge }));
  picked.push({ index: 0, pos: 0, edge: null });
  picked.push({ index: extent - 1, pos: 1, edge: null });
  return picked.sort((a, b) => a.index - b.index);
}

/** How well a side is drawn over the span it closes. A bound is not drawn and need not be. */
function sideSupport(side: Side, from: number, to: number): number {
  return side.edge ? segmentSupport(side.edge, from, to) : 1;
}

function area(r: NormRect): number {
  return r.width * r.height;
}

/**
 * Whether two rectangles are the same area, by IoU (see {@link SAME_AREA}). Exported so
 * merging with a list of windows of the app's own uses the same test.
 */
export function sameArea(a: NormRect, b: NormRect, threshold = SAME_AREA): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return false;
  const intersection = w * h;
  const union = area(a) + area(b) - intersection;
  return union > 0 && intersection / union > threshold;
}

/**
 * Every area on offer, in the order worth trying, out of sources that answer at different
 * times and are worth less each (an app's own list of windows, then elements, then this
 * pixel pass): `named` is the ranking, taken as given, and later waves are filtered against
 * everything kept so far.
 *
 * Derived, never accumulated, so the answer depends only on what is known, not the order
 * it arrived. Append, never reorder: a pressed tag holds pointer capture. The duplicate
 * test is {@link sameArea}, never containment.
 */
export function offerAreas<T extends NormRect>(named: readonly T[], ...later: readonly (readonly T[])[]): T[] {
  const out: T[] = [...named];
  for (const wave of later) {
    for (const region of wave) {
      if (out.some((kept) => sameArea(kept, region))) continue;
      out.push(region);
    }
  }
  return out;
}

/** What a pixel pass kept, and how much of what it found was already named. */
export interface FreshAreas<T> {
  kept: T[];
  /** Areas dropped for restating `known`: "found twelve, kept none" differs from "found
   *  none", worth logging where there is nothing else to see the pass by. */
  duplicates: number;
}

/**
 * The most `max` of `found` that say something `known` does not. Two tests:
 * {@link sameArea} for the same rectangle, {@link restatesArea} for it with a strip of
 * chrome on or off. Containment is deliberately not a test: a maximized window contains
 * every pane. `frame` is the plane the rectangles were found in.
 */
export function freshAreas<T extends NormRect>(
  found: readonly T[],
  known: readonly NormRect[],
  frame: { width: number; height: number },
  max: number,
): FreshAreas<T> {
  const kept: T[] = [];
  let duplicates = 0;
  for (const region of found) {
    if (kept.length >= max) break;
    if (known.some((k) => sameArea(k, region) || restatesArea(k, region, frame))) {
      duplicates++;
      continue;
    }
    kept.push(region);
  }
  return { kept, duplicates };
}

/**
 * The bounding box of `rects`: what picking several areas means, since surfaces crop to a
 * rectangle. `null` for an empty list.
 */
export function unionRect(rects: readonly NormRect[]): NormRect | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    // Tolerate a negative extent (a box dragged right-to-left).
    left = Math.min(left, r.x, r.x + r.width);
    top = Math.min(top, r.y, r.y + r.height);
    right = Math.max(right, r.x, r.x + r.width);
    bottom = Math.max(bottom, r.y, r.y + r.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
