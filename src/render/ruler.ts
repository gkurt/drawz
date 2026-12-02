/**
 * What a ruler is, geometrically: the frame its scale runs in, how big its markings are for
 * the depth it has been given, the ticks that scale wants, where their numbers can actually
 * go, and the tag that names its unit. Pure, so the renderer only paints what is worked
 * out here and the controller hit-tests the same tag that was drawn.
 *
 * Nothing about a reading is stored. A ruler's length is measured off its page-space edge
 * every frame, so scaling one re-marks it instead of stretching a stale scale — the same
 * reason a box shape's outline is stroked in page space.
 */
import { LOGICAL_WIDTH, RULER_DEPTH, RULER_UNITS, RULER_UNIT_LABEL } from "#src/model/shapes.ts";
import type { Point, RulerUnit, Shape } from "#src/model/shapes.ts";
import { obbCorners } from "./geometry.ts";

/**
 * How a surface's own pixels relate to the logical page: `perUnit` is how many of the
 * source's device pixels one logical unit is worth, `scale` how many of those go to one
 * logical point. Answered by the surface ({@link ControllerHooks.sourcePixels}), since the
 * logical page deliberately carries no source dimensions ({@link LOGICAL_WIDTH}).
 */
export interface SourcePixels {
  perUnit: number;
  /** 1 on an ordinary display, 2 on a Retina one. Where it is 1 a ruler offers no `pt`. */
  scale: number;
}

/** The frame a ruler's markings are laid out in: its measuring edge as an origin, a
 *  direction and a length, plus how deep the body runs off it. */
export interface RulerFrame {
  /** Where the scale reads zero: the measuring edge's start, in page space. Also where a
   *  ruler turns about, nobody having said otherwise ({@link localPivot}). */
  at: Point;
  /** Unit vector along the measuring edge (page space). */
  along: Point;
  /** Unit vector from the edge into the body (page space). */
  down: Point;
  /** The edge's page-space length, which is the length being measured (logical units). */
  len: number;
  /** How far the body runs off the edge (logical units, always positive). */
  depth: number;
  /** The edge's heading, for markings laid along it. */
  angle: number;
  /** Whether the body lies clockwise of the edge (`1`) or counter-clockwise (`-1`), which
   *  is the only thing a mirrored transform changes. The renderer multiplies its own `y`
   *  by this instead of mirroring the canvas, which would mirror the numbers too. */
  side: 1 | -1;
}

/** A ruler's frame, or `null` for one with no length to measure. */
export function rulerFrame(shape: Shape): RulerFrame | null {
  const [tl, tr, , bl] = obbCorners(shape);
  const ex = tr.x - tl.x;
  const ey = tr.y - tl.y;
  const len = Math.hypot(ex, ey);
  const dx = bl.x - tl.x;
  const dy = bl.y - tl.y;
  const depth = Math.hypot(dx, dy);
  if (!(len > 0) || !(depth > 0)) return null;
  const along = { x: ex / len, y: ey / len };
  const down = { x: dx / depth, y: dy / depth };
  return {
    at: tl,
    along,
    down,
    len,
    depth,
    angle: Math.atan2(along.y, along.x),
    side: along.x * down.y - along.y * down.x >= 0 ? 1 : -1,
  };
}

/** A point of a ruler's frame, from coordinates along the edge and into the body. */
export function rulerPoint(f: RulerFrame, along: number, into: number): Point {
  return {
    x: f.at.x + f.along.x * along + f.down.x * into,
    y: f.at.y + f.along.y * along + f.down.y * into,
  };
}

// -- how big the markings are ------------------------------------------------------------

/**
 * How far each rank of tick reaches into the body, as a fraction of the depth the markings
 * are sized for. Thickness is the one dimension that says how much room the markings have,
 * so a ruler pulled thin gets finer markings instead of markings that no longer fit.
 */
const TICK_REACH = [0.16, 0.25, 0.36] as const;

/** The same, on a ruler too thin for numbers: nothing else is competing for the body, so
 *  the scale takes almost all of it and a tick you can barely see becomes one you can. The
 *  longest still stops short of the far edge — a tick that runs into it stops reading as a
 *  tick. Measured off the ruler's true depth rather than the stepped one, since taking the
 *  room it actually has is the whole point. */
const BARE_REACH = [0.4, 0.6, 0.82] as const;

/** Tick widths, as a fraction of the sizing depth, with {@link HAIRLINE} as the floor: a
 *  marking thinner than the pen can draw is not a marking. */
const TICK_WIDTH = [0.02, 0.027, 0.036] as const;
const HAIRLINE = 0.5;

/** Where the numbers sit, and how big they are, as fractions of the sizing depth. */
const LABEL_AT = 0.57;
const LABEL_SIZE = 0.3;

/** How thin a ruler goes before its numbers come off (logical units): under this the
 *  writing is a third of almost nothing, and a band of illegible marks reads worse than a
 *  bare edge. The ticks stay — a scale you can count is still a scale ({@link BARE_REACH}). */
const MIN_LABEL_DEPTH = 12;

/**
 * The unit's writing and its chevrons, as multiples of the label size. The unit is one of
 * the ruler's numbers — the one saying what the rest are counted in — so it is written like
 * them: same size, same ink, no box and no padding. Only the chevrons say it can be
 * pressed.
 *
 * `UNIT_TEXT` is the writing's width taken as given rather than measured: every unit's
 * label is at most two characters ({@link RULER_UNIT_LABEL}), and a tag that resized as it
 * was pressed would be a control that moves out from under the press.
 */
const UNIT_TEXT = 1.25;
const UNIT_CHEVRON = 1.2;
const UNIT_GAP = 0.26;

/**
 * Phosphor's `CaretUpDown`, regular weight, measured off its own 256 grid: the pair spans
 * 96 across and 84.69 either side of the middle, each chevron 42.35 deep from its arms to
 * its point, stroked 8 wide. Fractions of the glyph's size, so what a ruler wears is that
 * icon at every thickness — the same one every other select control in the app wears.
 */
const CARET = { w: 96 / 256, arm: 42.35 / 256, apex: 84.69 / 256, stroke: 8 / 256 } as const;

/** How tall the tag is, as a multiple of the label size: the writing's line box, nothing
 *  around it. */
const UNIT_LINE = 1;

/** Where the tag starts along the edge, as a multiple of the label size: clear of the zero
 *  tick, which it would otherwise be written across. */
const UNIT_FROM_ZERO = 0.3;

/** How big the tag's press target is, at least (logical units): the same tolerance a
 *  transform handle carries, since a pen or a finger has to land on this too. The writing
 *  stays its own size — the target grows around it, and only ever into the ruler's own
 *  body, so it takes no ground from anything else. */
const UNIT_PRESS = 28;

/** How much clear space two numbers keep between them, as a multiple of the writing's size. */
const LABEL_GAP = 0.6;

/** Every size a ruler's markings are drawn at, worked out from the depth it has been given.
 *  One computation, so what is measured for the layout is what is painted. */
export interface RulerMetrics {
  /** The depth the markings are sized for: the ruler's own, rounded to a step
   *  ({@link sizingDepth}). */
  depth: number;
  /** How far each rank of tick reaches in (logical units), indexed by {@link RulerTick.rank}. */
  reach: [number, number, number];
  /** Each rank's stroke width. */
  width: [number, number, number];
  /** How far in the numbers' middles sit. */
  labelAt: number;
  /** The writing's size. */
  labelSize: number;
  /** Whether there is room to number the scale at all. */
  labels: boolean;
  /** The unit tag's box, and how far along the edge it starts. */
  tag: { w: number; h: number; from: number };
}

/**
 * The depth a ruler's markings are sized for: its own, rounded to the nearest
 * {@link RULER_DEPTH_STEP}.
 *
 * Sizing straight off the depth means every pixel of a resize restyles the whole scale, and
 * writing that grows by a third of a point per frame is writing that never looks settled.
 * Rounding to the same step a Shift-resize snaps to gives a ruler a handful of sizes and
 * makes the sizes it snaps between exactly the ones where its markings change.
 */
export function sizingDepth(depth: number): number {
  const d = Math.max(0, depth);
  return Math.max(RULER_DEPTH_STEP, Math.round(d / RULER_DEPTH_STEP) * RULER_DEPTH_STEP);
}

export function rulerMetrics(depth: number): RulerMetrics {
  const d = sizingDepth(depth);
  const labelSize = d * LABEL_SIZE;
  const labels = d >= MIN_LABEL_DEPTH;
  // The bare ticks are the exception to the stepped sizing: they are measured against the
  // room they actually have, since taking nearly all of it is the whole point.
  const bare = Math.max(0, depth);
  return {
    depth: d,
    reach: labels
      ? [d * TICK_REACH[0], d * TICK_REACH[1], d * TICK_REACH[2]]
      : [bare * BARE_REACH[0], bare * BARE_REACH[1], bare * BARE_REACH[2]],
    width: [
      Math.max(HAIRLINE, d * TICK_WIDTH[0]),
      Math.max(HAIRLINE, d * TICK_WIDTH[1]),
      Math.max(HAIRLINE, d * TICK_WIDTH[2]),
    ],
    labelAt: d * LABEL_AT,
    labelSize,
    labels,
    tag: {
      w: labelSize * (UNIT_TEXT + UNIT_GAP + UNIT_CHEVRON * CARET.w),
      h: labelSize * UNIT_LINE,
      from: labelSize * UNIT_FROM_ZERO,
    },
  };
}

/**
 * The tag naming the unit: the unit written in the numbers' lane at the zero end, the
 * chevrons that say it answers a press, and the ground that press may land on.
 *
 * It is written like a number because it is one — the one that says what the rest are
 * counted in — so it is plain text at the label's own size, with no box and no padding, and
 * a ruler carries no furniture. Beside the zero it reads as the unit that zero counts in.
 * `null` on a ruler too thin to number: there is nothing to name a unit for, and a control
 * nobody can see is worse than one nobody has.
 *
 * The numbers keep clear of the writing ({@link rulerLabels}), which usually costs the `0`
 * the tag stands beside. They do not keep clear of {@link RulerUnitTag.corners}, which is
 * the press target and is deliberately bigger than what is drawn.
 */
export function rulerUnitTag(
  f: RulerFrame,
  m: RulerMetrics = rulerMetrics(f.depth),
): RulerUnitTag | null {
  if (!m.labels) return null;
  const w = Math.min(m.tag.w, f.len);
  const h = Math.min(m.tag.h, f.depth);
  const x = Math.max(0, Math.min(m.tag.from, f.len - w));
  // In the numbers' own lane, nudged back inside on a ruler too thin to hold it there.
  const y = Math.min(Math.max(0, m.labelAt - h / 2), f.depth - h);
  const glyph = m.labelSize * UNIT_CHEVRON;
  const textW = w - UNIT_GAP * m.labelSize - glyph * CARET.w;
  // The press target: the writing grown to something a finger can land on, kept inside the
  // body so it takes ground from the ruler alone.
  const grow = (span: number, limit: number) => Math.max(0, Math.min(UNIT_PRESS, limit) - span) / 2;
  const gx = grow(w, f.len);
  const gy = grow(h, f.depth);
  const px0 = Math.max(0, Math.min(x - gx, f.len - w - 2 * gx));
  const py0 = Math.max(0, Math.min(y - gy, f.depth - h - 2 * gy));
  const pw = w + 2 * gx;
  const ph = h + 2 * gy;
  return {
    x,
    y,
    w,
    h,
    textDx: (textW - w) / 2,
    caret: {
      dx: (w - glyph * CARET.w) / 2,
      halfW: (glyph * CARET.w) / 2,
      arm: glyph * CARET.arm,
      apex: glyph * CARET.apex,
      stroke: glyph * CARET.stroke,
    },
    corners: [
      rulerPoint(f, px0, py0),
      rulerPoint(f, px0 + pw, py0),
      rulerPoint(f, px0 + pw, py0 + ph),
      rulerPoint(f, px0, py0 + ph),
    ],
  };
}

/** The unit tag in both spaces at once: the writing the renderer paints in the ruler's
 *  frame, and the page-space quad a press is tested against. One computation, so what is
 *  pressable is where the unit is written. */
export interface RulerUnitTag {
  /** The writing's box, in the ruler's own frame: along the edge, then into the body. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where the unit itself is centred, along the edge from the writing's middle. An offset
   *  rather than a position, so the renderer turns the unit and its caret as one group on a
   *  leftward ruler and the caret stays on the same side of the unit. */
  textDx: number;
  /** The `CaretUpDown` beside it ({@link CARET}), in the same frame: `dx` from the writing's
   *  middle, then the glyph's own measurements about its centre. */
  caret: { dx: number; halfW: number; arm: number; apex: number; stroke: number };
  /** The press target: the writing's ground, grown to what a pen or a finger can hit. */
  corners: [Point, Point, Point, Point];
}

// -- the scale ---------------------------------------------------------------------------

/** One marking on the scale. `at` is where along the edge it stands (logical units), `value`
 *  what it reads in the ruler's unit; `rank` is 2 for a numbered tick, 1 for the halfway
 *  one, 0 for the rest. */
export interface RulerTick {
  at: number;
  value: number;
  rank: 0 | 1 | 2;
}

/** A ruler's markings: what its edge reads end to end, and the ticks along it. */
export interface RulerScale {
  unit: RulerUnit;
  /** The whole edge's reading, in {@link unit}. */
  total: number;
  /** How much one numbered tick is worth. */
  step: number;
  /** Logical units per one of {@link unit}'s units: what turns a reading into a position. */
  per: number;
  ticks: RulerTick[];
  /** How many decimals the numbers need at this step. */
  decimals: number;
}

/** Tenths between one number and the next, the middle one drawn taller: what a
 *  straightedge looks like. */
const SUBDIVISION = 10;

/** How close together the unnumbered ticks may get (logical units). */
const MINOR_MIN = 5;

/**
 * How far apart numbered ticks are asked to be, at least (logical units). Ten minor ticks,
 * so choosing the step chooses the spacing: the tenths of a step can never crowd, and there
 * is no coarser subdivision to fall back to.
 */
const MAJOR_MIN = MINOR_MIN * SUBDIVISION;

/** A cap on the ticks one ruler draws, so a ruler dragged out over the whole page under a
 *  fine unit cannot cost a frame. */
const TICK_LIMIT = 400;

/** One percent of the source's width, in logical units: the logical page spans it exactly
 *  ({@link LOGICAL_WIDTH}), which is what makes percent readable with nothing plumbed in. */
const LOGICAL_PER_PERCENT = LOGICAL_WIDTH / 100;

/**
 * How many logical units one of `unit`'s units is worth, or `null` where this surface
 * cannot say. Percent needs nothing; the pixel units need the surface to have answered
 * {@link ControllerHooks.sourcePixels}.
 */
export function logicalPer(unit: RulerUnit, source: SourcePixels | null | undefined): number | null {
  if (unit === "pct") return LOGICAL_PER_PERCENT;
  if (!source || !(source.perUnit > 0) || !(source.scale > 0)) return null;
  // A point is `scale` device pixels, so it takes `scale` times as many logical units.
  return unit === "px" ? 1 / source.perUnit : source.scale / source.perUnit;
}

/**
 * Which units a ruler on this surface offers, in the order its tag walks them. Percent
 * always; the pixel units only where the surface can put a number to them, and `pt` only
 * where it differs from `px` — two units reading the same number is a control that does
 * nothing.
 */
export function offeredUnits(source: SourcePixels | null | undefined): RulerUnit[] {
  return RULER_UNITS.filter((unit) => {
    if (unit === "pt" && source && source.scale === 1) return false;
    return logicalPer(unit, source) !== null;
  });
}

/**
 * `raw` rounded up to the next 1, 2 or 5 times a power of ten: the steps a scale is
 * readable at. A step of 3 or 7 makes a reader do arithmetic to place a mark between two
 * numbers.
 */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const decade = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5]) {
    if (raw <= m * decade) return m * decade;
  }
  return 10 * decade;
}

/** The markings for an edge of page-space length `len` read at `per` logical units per unit
 *  ({@link logicalPer}). */
export function rulerScale(len: number, unit: RulerUnit, per: number): RulerScale {
  const total = len / per;
  const step = niceStep(MAJOR_MIN / per);
  const minor = step / SUBDIVISION;
  const ticks: RulerTick[] = [];
  const count = Math.min(TICK_LIMIT, Math.floor(total / minor));
  for (let i = 0; i <= count; i++) {
    const value = i * minor;
    const rank = i % SUBDIVISION === 0 ? 2 : i % SUBDIVISION === SUBDIVISION / 2 ? 1 : 0;
    ticks.push({ at: value * per, value, rank });
  }
  return { unit, total, step, per, ticks, decimals: decimalsFor(step) };
}

/** How many decimals a step needs to be written without two ticks reading alike. */
function decimalsFor(step: number): number {
  if (step >= 1) return 0;
  return Math.min(2, Math.ceil(-Math.log10(step)));
}

// -- where the numbers go ----------------------------------------------------------------

/** One number, placed: which tick it belongs to, and where its middle goes. */
export interface RulerLabel {
  /** The tick this reads, along the edge. */
  at: number;
  /** Where the writing's middle goes: `at`, moved in only as far as staying on the ruler
   *  needs. */
  x: number;
  /** How wide the writing is. */
  w: number;
  text: string;
}

/**
 * What a ruler offers to number: its numbered ticks.
 *
 * Unless it is too short to have two of them — then the only numbered tick is the zero, and
 * a lone `0` tells the reader nothing. Such a ruler is numbered with its own length instead,
 * written at the end it measures to. It is the one label not standing on a tick, and it is
 * standing on something better: the end of the edge.
 */
function labelCandidates(f: RulerFrame, scale: RulerScale): RulerTick[] {
  const numbered = scale.ticks.filter((t) => t.rank === 2);
  if (numbered.length >= 2) return numbered;
  return [{ at: f.len, value: scale.total, rank: 2 }];
}

/**
 * The numbers a ruler can actually show, in the order they were placed.
 *
 * Three rules, in this order. A number is never written off the ruler — one that would
 * overhang is pushed in, which for the two ends is what makes them sit flush with them.
 * A number that would touch one already placed is dropped rather than shifted, since
 * shifting it would put it beside the wrong tick. And the ends are placed first, the far
 * one before the zero: the reading is what a ruler is for, and on one too short for two
 * numbers a lone `0` says nothing at all.
 *
 * `measure` is the surface's text measurement at {@link RulerMetrics.labelSize}, so the
 * layout is decided against the writing that will actually be painted.
 */
export function rulerLabels(
  f: RulerFrame,
  scale: RulerScale,
  m: RulerMetrics,
  measure: (text: string) => number,
): RulerLabel[] {
  if (!m.labels) return [];
  const gap = m.labelSize * LABEL_GAP;
  const candidates = labelCandidates(f, scale).map((tick) => {
    const text = rulerLabel(tick.value, scale.decimals);
    const w = measure(text);
    // Pushed in off either end, so no number is ever written past the ruler.
    const half = w / 2;
    const x = Math.min(Math.max(tick.at, half), Math.max(half, f.len - half));
    return { at: tick.at, x, w, text };
  });
  const last = candidates.length - 1;
  const ends = last > 0 ? [last, 0] : [0];
  const middles = candidates.map((_, i) => i).filter((i) => i !== 0 && i !== last);
  // The unit tag is in the numbers' lane and cannot move, so it is what everything else is
  // placed around. Usually that costs the `0`, which the tag is standing beside anyway.
  const tag = rulerUnitTag(f, m);
  const taken: { x: number; w: number }[] = tag ? [{ x: tag.x + tag.w / 2, w: tag.w }] : [];
  const placed: RulerLabel[] = [];
  for (const i of [...ends, ...middles]) {
    const c = candidates[i]!;
    if (!taken.every((t) => Math.abs(t.x - c.x) >= (t.w + c.w) / 2 + gap)) continue;
    taken.push({ x: c.x, w: c.w });
    placed.push(c);
  }
  return placed;
}

/** A tick's number as the ruler writes it. */
export function rulerLabel(value: number, decimals: number): string {
  return value.toFixed(decimals);
}

/** What the tag says: the unit alone. The length is already written along the edge by the
 *  ticks. */
export function rulerUnitLabel(unit: RulerUnit): string {
  return RULER_UNIT_LABEL[unit];
}

/** Whether the measuring edge heads leftward, so the numbers along it have to be turned
 *  to read upright. A real straightedge lets its numbers go upside down; a screen ruler is
 *  read, not held. */
export function rulerFlipped(f: RulerFrame): boolean {
  return Math.cos(f.angle) < 0;
}

// -- what a snapped resize lands on ------------------------------------------------------

/** How far apart the lengths a Shift-resize lands on are: one minor tick, so a snapped ruler
 *  ends on a marking rather than between two of them. */
export function rulerLengthStep(scale: RulerScale): number {
  return (scale.step / SUBDIVISION) * scale.per;
}

/** How far apart the depths a Shift-resize lands on are (logical units): a quarter of a
 *  ruler's full depth, so a snapped ruler is some plain fraction or multiple of it. */
export const RULER_DEPTH_STEP = RULER_DEPTH / 4;

/** The depth a ruler is laid down at: the shallowest step whose markings are still numbered
 *  ({@link MIN_LABEL_DEPTH}). A straightedge is an aid laid over the work, so it takes the
 *  least of it that still reads as a scale; the deeper sizes are a drag away. */
export const RULER_PLACED_DEPTH =
  Math.ceil(MIN_LABEL_DEPTH / RULER_DEPTH_STEP) * RULER_DEPTH_STEP;
