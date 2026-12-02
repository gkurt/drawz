/**
 * Where a highlighter's band goes when it runs over writing. A highlight is about a line
 * of text, not a region: it runs along the line, stops where the line stops and never
 * reaches past its box, so it reads as ink laid on the words rather than a scribble over
 * them.
 *
 * Pure. The surface says where the writing is ({@link TextRun}) — from the accessibility
 * tree on a live screen, from the lines recognized in a still picture — **including where its
 * other lines are** ({@link TextRun.lines}), and this says what one sweep marks: the lines
 * between the pen-down and the pen, the way a text selection runs ({@link sweepBands}).
 * The lines arrive once, at the pen-down, so a sweep never waits on an answer.
 */
import type { FrameRect } from "./frames.ts";
import type { Point } from "./shapes.ts";

/** Which way writing runs. Vertical is the CJK case; nothing reads it from a screen yet,
 *  but a band that assumed horizontal would be wrong rather than absent. */
export type TextAxis = "x" | "y";

/** A run of writing a surface found under the pen. */
export interface TextRun {
  /** Its box, in logical page coordinates, axis-aligned. */
  rect: FrameRect;
  axis: TextAxis;
  /**
   * Whether {@link rect} is one line of writing rather than the region holding it. Only a
   * line makes a band: a region says "there is text somewhere in here", which is not
   * enough to lay a mark on words, and a highlighter over one stays the freehand tool.
   */
  line: boolean;
  /**
   * Which thing the writing belongs to, opaque and comparable: two runs with the same
   * owner are lines of one paragraph, field or cell. Absent where the surface cannot say,
   * and a sweep never changes line without one — a highlight that wandered from one
   * control to the next would be a mark the user did not mean.
   */
  owner?: string | null;
  /**
   * The box the owner occupies right now, in the same coordinates as {@link rect}, where
   * the surface can say. Read live at the pen-down, which is what makes it worth more than
   * an attachment ladder's rung: the ladder remembers where a thing was at the last walk,
   * and a scrolled view moves things without one.
   */
  ownerRect?: FrameRect | null;
  /**
   * Every line of this writing the surface could place, in reading order, with the one
   * under the pen among them ({@link lineIndex}).
   *
   * This is what makes a sweep down a paragraph reliable. It used to ask the surface again
   * every time the tip strayed off the line, and act on the answer only if the tip was
   * still off the line when it landed — so a line changed when a slow answer happened to
   * arrive at the right moment, and a quick flick over three lines marked one of them.
   * Lines known before the pen moves make the whole gesture geometry.
   *
   * Absent, or a single line, where the surface can place only what is under the pen; a
   * sweep there stays on that line rather than guessing where the next one is.
   */
  lines?: FrameRect[] | null;
  /** Which of {@link lines} is {@link rect}. */
  lineIndex?: number | null;
  /** What it says, or `null` where the surface can place the writing but not read it. */
  text?: string | null;
}

/** The shortest band worth committing, in logical units: below this the gesture was a tap
 *  on a word, and a highlight one nib wide says nothing. */
export const MIN_BAND = 6;

/**
 * How far a band reaches past the line's box, per side: a share of the brush, capped at a
 * share of the line. A marker overshoots the writing a little — that is what makes it read
 * as a marker rather than a text selection — and the brush is how the user asks for
 * more of it. It is not the brush's own width, because a highlight's thickness is the
 * line's; and the cap is what keeps a fat brush off the line above and below.
 */
const PAD_OF_SIZE = 0.12;
const PAD_OF_LINE = 0.2;

/** How far apart two bands on one line may be and still be one mark. A gap this small is
 *  the space between two words, and the user meant to carry on highlighting. */
const MERGE_GAP = 2;

/** The coordinate along the run's axis. */
function along(axis: TextAxis, pt: Point): number {
  return axis === "x" ? pt.x : pt.y;
}

/** The coordinate across it. */
function across(axis: TextAxis, pt: Point): number {
  return axis === "x" ? pt.y : pt.x;
}

/** A rect's span along `axis`, as `[start, end]`. */
function rectAlong(rect: FrameRect, axis: TextAxis): [number, number] {
  const { x, y, w, h } = rect;
  return axis === "x" ? [x, x + w] : [y, y + h];
}

/** A rect's span across `axis`. */
function rectAcross(rect: FrameRect, axis: TextAxis): [number, number] {
  const { x, y, w, h } = rect;
  return axis === "x" ? [y, y + h] : [x, x + w];
}

/** The run's span along its own axis, as `[start, end]`. */
function alongSpan(run: TextRun): [number, number] {
  return rectAlong(run.rect, run.axis);
}

/** The run's span across its own axis: where the band sits and how thick the line is. */
function acrossSpan(run: TextRun): [number, number] {
  return rectAcross(run.rect, run.axis);
}

/** How far a band of brush width `size` reaches past a line `thickness` deep, per side. */
export function bandPad(size: number, thickness: number): number {
  return Math.max(0, Math.min(size * PAD_OF_SIZE, thickness * PAD_OF_LINE));
}

/**
 * The band a stroke from `from` to `to` lays on `run`, or `null` where the run is no line
 * of writing or the stroke covers nothing worth keeping ({@link MIN_BAND}).
 *
 * Along the axis it spans what the stroke actually crossed, clipped to the writing: a
 * highlight that ran past the end of the line stops at the last word. Across it, the line
 * hands the band its own thickness plus a little of the brush ({@link bandPad}) — covering
 * the line is what a highlight means, so the brush adjusts the overshoot rather than
 * deciding the depth.
 */
export function bandFor(run: TextRun, from: Point, to: Point, size: number): FrameRect | null {
  if (!run.line) return null;
  const [lo, hi] = alongSpan(run);
  const a = Math.max(lo, Math.min(hi, along(run.axis, from)));
  const b = Math.max(lo, Math.min(hi, along(run.axis, to)));
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  if (end - start < MIN_BAND) return null;

  const [near, far] = acrossSpan(run);
  const pad = bandPad(size, far - near);
  const top = near - pad;
  const depth = far - near + pad * 2;
  return run.axis === "x"
    ? { x: start, y: top, w: end - start, h: depth }
    : { x: top, y: start, w: depth, h: end - start };
}

/**
 * The lines of the writing `run` belongs to, in reading order, or `[]` for a region.
 * A surface that placed only the line under the pen is that one line.
 *
 * One row, one entry. The same row can arrive twice — a line and the tail of it, two
 * inline pieces of one sentence — and two entries are two bands on the same words, which
 * a see-through marker shows as an opaque one. Rows that are the same line
 * ({@link sameLine}) merge into the box covering both, which is also how a band comes to
 * cover a whole row rather than the piece of it under the pen.
 *
 * Merged in the order the surface gave, never sorted: writing does not always run down
 * the page.
 */
export function linesOf(run: TextRun): FrameRect[] {
  if (!run.line) return [];
  const lines = run.lines?.filter((rect) => rect.w > 0 && rect.h > 0) ?? [];
  const out: FrameRect[] = [];
  for (const rect of lines.length > 0 ? lines : [run.rect]) {
    const at = out.findIndex((row) => sameLine(row, rect, run.axis));
    if (at < 0) out.push(rect);
    else out[at] = unionBand(out[at]!, rect);
  }
  return out;
}

/** Which line of {@link linesOf} the pen went down on. Found by the box, since merging
 *  rows moves what an index names; the surface's own answer is the fallback, and a surface
 *  that said nothing usable meant the first, which is the only line there is then. */
export function lineIndexOf(run: TextRun): number {
  const lines = linesOf(run);
  const found = lines.findIndex((rect) => sameLine(rect, run.rect, run.axis));
  if (found >= 0) return found;
  const said = run.lineIndex ?? -1;
  return said >= 0 && said < lines.length ? said : 0;
}

/** Whether two boxes are the same line of writing: overlapping across the axis by more
 *  than half the thinner one. Two lines of a paragraph share their along span entirely. */
export function sameLine(a: FrameRect, b: FrameRect, axis: TextAxis): boolean {
  const [a0, a1] = rectAcross(a, axis);
  const [b0, b1] = rectAcross(b, axis);
  const over = Math.min(a1, b1) - Math.max(a0, b0);
  const thinner = Math.min(a1 - a0, b1 - b0);
  return thinner > 0 ? over / thinner > 0.5 : over > 0;
}

/**
 * How far outside a line, as a multiple of its own thickness, the tip may be and still be
 * on it. A hand tracing a line wanders over both its edges the whole way, and the leading
 * between two lines belongs to whichever is nearer.
 */
const ON_LINE_SLACK = 1;

/**
 * Which of `lines` the tip at `at` is on, or `null` for a tip off the writing altogether.
 * The line whose box holds it across the axis, else the nearest within
 * {@link ON_LINE_SLACK} of its own thickness.
 *
 * Along the axis nothing is required: past the end of a short line is still on that line,
 * which is what selecting text from the same place does, and is what lets a sweep run down
 * the ragged right edge of a paragraph.
 */
export function lineAt(lines: readonly FrameRect[], axis: TextAxis, at: Point): number | null {
  const c = across(axis, at);
  let best: number | null = null;
  let nearest = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const [near, far] = rectAcross(lines[i]!, axis);
    const gap = Math.max(near - c, 0, c - far);
    if (gap > (far - near) * ON_LINE_SLACK || gap >= nearest) continue;
    nearest = gap;
    best = i;
  }
  return best;
}

/** One end of a sweep: the line it is on, and where along it. */
export interface SweepEnd {
  line: number;
  at: Point;
}

/** One line a sweep marks, as the stroke that would have drawn it. */
export interface SweepBand {
  line: number;
  from: Point;
  to: Point;
}

/**
 * The lines a sweep from `a` to `b` marks, in reading order: exactly what selecting text
 * between the same two places takes. The line the sweep started on runs from there to its
 * own end, every line between is whole, and the line under the pen runs from its start to
 * the pen — mirrored when the sweep runs backwards, since the two ends are ordered by
 * where they are in the writing and not by which came first.
 *
 * Derived from the two ends on every sample rather than accumulated, which is what makes a
 * sweep able to change its mind: flick over three lines and all three are marked, come
 * back up and they come off again, and no line can be skipped because none of them was
 * ever noticed one at a time.
 */
export function sweepBands(
  lines: readonly FrameRect[],
  axis: TextAxis,
  a: SweepEnd,
  b: SweepEnd,
): SweepBand[] {
  if (lines.length === 0) return [];
  const clamp = (end: SweepEnd): SweepEnd => ({
    line: Math.max(0, Math.min(lines.length - 1, end.line)),
    at: end.at,
  });
  const [lo, hi] = ordered(clamp(a), clamp(b), axis);
  const out: SweepBand[] = [];
  for (let i = lo.line; i <= hi.line; i++) {
    const rect = lines[i]!;
    const [start, end] = rectAlong(rect, axis);
    out.push({
      line: i,
      from: i === lo.line ? lo.at : pointOn(rect, axis, start),
      to: i === hi.line ? hi.at : pointOn(rect, axis, end),
    });
  }
  return out;
}

/** The two ends of a sweep in reading order: by line, then along the line. */
function ordered(a: SweepEnd, b: SweepEnd, axis: TextAxis): [SweepEnd, SweepEnd] {
  if (a.line !== b.line) return a.line < b.line ? [a, b] : [b, a];
  return along(axis, a.at) <= along(axis, b.at) ? [a, b] : [b, a];
}

/** A point at `at` along a line's box, in the middle of it across. */
function pointOn(rect: FrameRect, axis: TextAxis, at: number): Point {
  const [near, far] = rectAcross(rect, axis);
  const mid = (near + far) / 2;
  return axis === "x" ? { x: at, y: mid } : { x: mid, y: at };
}

/**
 * Whether two bands are one: on the same line — overlapping across the axis by more than
 * half the thinner — and touching or nearly touching along it ({@link MERGE_GAP}).
 */
export function bandsMeet(a: FrameRect, b: FrameRect, axis: TextAxis): boolean {
  const [a0, a1] = rectAcross(a, axis);
  const [b0, b1] = rectAcross(b, axis);
  const over = Math.min(a1, b1) - Math.max(a0, b0);
  const thinner = Math.min(a1 - a0, b1 - b0);
  if (!(thinner > 0 ? over / thinner > 0.5 : over > 0)) return false;
  const [p0, p1] = rectAlong(a, axis);
  const [q0, q1] = rectAlong(b, axis);
  return Math.max(q0 - p1, p0 - q1) <= MERGE_GAP;
}

/** The one band two touching bands make. */
export function unionBand(a: FrameRect, b: FrameRect): FrameRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}
