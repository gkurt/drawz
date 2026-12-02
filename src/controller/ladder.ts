// Rung and ladder arithmetic for the attachment ladder: pure, stateless.
import type { FrameRect } from "../model/frames.ts";
import type { Bounds, Point } from "../model/shapes.ts";
import { type ToolId, shapeTypeFor } from "../tools/tools.ts";
import type { AttachChoice } from "./state.ts";
import type { AttachRung } from "./types.ts";

/**
 * The tools that aim at a control rather than a region, and so start on the deepest rung
 * instead of the window ({@link defaultRungIndex}). A highlighter, arrow or counter is
 * about the one thing under it, and so is a comment; a pen, rectangle, text or mosaic covers an area, where
 * the window is the honest answer. Only where the guess starts; a chosen rung outlives
 * the tool ({@link AttachChoice}).
 */
const DEPTH_FIRST_TOOLS: ReadonlySet<ToolId> = new Set<ToolId>([
  "highlighter",
  "arrow",
  "line",
  "counter",
  "comment",
]);

/**
 * The gate on letting the mark choose a rung ({@link fitAttachToMark}). A
 * constant, not an experiment id: it changes what a guess is and adds no capability.
 * Surfaces override it per instance ({@link ControllerHooks.markFits}) so both branches
 * stay tested whichever way this is set.
 */
export const MARK_FITS = true;

/**
 * How much of a rung a mark must share before it is about it ({@link overlapFit}). The fit
 * only adds an answer where confident; a scribble resembling nothing keeps the default.
 */
const MARK_FIT_MIN = 0.15;

/** How many times longer than thick a mark must be to read as a line rather than a region
 *  ({@link markAxis}). High enough that a diagonal slash does not qualify. */
const MARK_LINE_RATIO = 6;

/** How far to the side of a thing a line-like mark may sit and still be about it (logical
 *  units). An underline goes below the text it underlines. */
const MARK_ASIDE_SLOP = 24;

/**
 * How long after a freehand stroke another still counts as the same mark
 * ({@link StrokeRun}). Generous: crossing a `t` or printing letter by letter on a tablet
 * takes longer than it feels, and a word arriving with its first letters dropped read as
 * its tail. {@link RUN_REACH}, not the clock, keeps it from over-reaching.
 */
export const RUN_GAP_MS = 1800;

/** How far from a run's ink a stroke may start and still join it (logical units). About a
 *  finger-width, nowhere near the next thing worth annotating separately. */
export const RUN_REACH = 48;

/**
 * How far above or below a line of writing a stroke may sit and still be part of the
 * word, as a fraction of the taller box's height, which is what lets a dot join its `i`.
 * Clears a dot, an accent and a `t`-crossing; stops short of the next line.
 */
export const LINE_SLACK = 0.35;

/** The smallest box holding both. */
export function spanBoth(a: Bounds, b: Bounds): Bounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

/**
 * How far under a group of writing its underline is drawn, and so where the group's floor
 * is: ink wholly below the line is a mark of its own. One number, because what is drawn
 * and what joins have to be the same thing or the line is telling the user a story.
 */
export const UNDERLINE_DROP = 8;

/** How far past the underline ink may still reach in. Small on purpose — under the line is
 *  where something else starts — but not nothing, or the line is a one-pixel cliff. */
const UNDERLINE_SLOP = 4;

/**
 * The room a group of writing has to grow. Writing runs along a line and to the right, so
 * ink joins a group by reaching past its right edge within {@link RUN_REACH}; on the other
 * three sides only the line's own give counts ({@link LINE_SLACK}), because a mark below a
 * word is a second mark and not the rest of the word.
 *
 * `tall` is how tall the ink STANDS, not how tall its box is (`inkTallness`): a box is set
 * by the one furthest speck, so a single long stroke, an ascender or a descender bought the
 * whole group a deeper band. Nothing the candidate is widens the band either — how far off
 * the line still counts is a fact about the line.
 *
 * ⚠️ Down is the strict side, and is not the same give as up: writing hangs its ascenders
 * and dots above the body, but under a line of writing is where the NEXT thing goes. So
 * the floor is the underline ({@link UNDERLINE_DROP}) and a little past it, never more.
 *
 * ⚠️ Capped at {@link RUN_REACH}: nothing further off than a word's gap is on this line,
 * however tall the ink is. Uncapped, each stroke that joined from below made the group
 * taller and the band deeper again — a group that walked down the screen.
 */
export function writingZone(box: Bounds, tall: number): Bounds {
  const slack = Math.min(tall * LINE_SLACK, RUN_REACH);
  return {
    minX: box.minX - slack,
    minY: box.minY - slack,
    maxX: box.maxX + RUN_REACH,
    maxY: box.maxY + Math.min(slack, UNDERLINE_DROP + UNDERLINE_SLOP),
  };
}

/**
 * Whether the user may walk the ladder with this tool in hand. Every tool but the
 * Highlighter: a band belongs to the writing it was laid on, which the reader names at the
 * pen-down and which {@link aimAtTheWriting} takes whether guessing is on or not, so a
 * chosen rung could only disagree with the words under the ink. The wheel and the panel's
 * prev/next both come through {@link stepAttachRung}, and the panel only appears for a rung
 * the user asked for, so this is the one place it has to be said.
 */
export function choosesRung(tool: ToolId): boolean {
  return tool !== "highlighter";
}

/** Whether a point is close enough to a box to be continuing the mark in it. */
export function within(mark: Bounds, pt: Point, reach: number): boolean {
  const dx = Math.max(mark.minX - pt.x, 0, pt.x - mark.maxX);
  const dy = Math.max(mark.minY - pt.y, 0, pt.y - mark.maxY);
  return dx <= reach && dy <= reach;
}

/** The axis a mark runs along, or `null` where it is a region and {@link overlapFit}
 *  is the right question. */
function markAxis(mark: Bounds): "x" | "y" | null {
  const w = mark.maxX - mark.minX;
  const h = mark.maxY - mark.minY;
  if (w >= h * MARK_LINE_RATIO) return "x";
  if (h >= w * MARK_LINE_RATIO) return "y";
  return null;
}

/** Two spans' overlap over their union, 0..1. */
function spanFit(a0: number, a1: number, b0: number, b1: number): number {
  const over = Math.min(a1, b1) - Math.max(a0, b0);
  if (over <= 0) return 0;
  const union = Math.max(a1, b1) - Math.min(a0, b0);
  return union > 0 ? over / union : 0;
}

/** How far apart two spans are, 0 where they touch or overlap. */
function spanGap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
}

/**
 * How well a mark fits a rung, 0..1: intersection over union. Symmetric on purpose: a
 * tick inside a window is not about the window, and a box round the toolbar is not about
 * one button in it, which a containment test cannot tell.
 */
function overlapFit(rect: FrameRect, mark: Bounds): number {
  const w = Math.min(rect.x + rect.w, mark.maxX) - Math.max(rect.x, mark.minX);
  const h = Math.min(rect.y + rect.h, mark.maxY) - Math.max(rect.y, mark.minY);
  if (w <= 0 || h <= 0) return 0;
  const over = w * h;
  const union = rect.w * rect.h + (mark.maxX - mark.minX) * (mark.maxY - mark.minY) - over;
  return union > 0 ? over / union : 0;
}

/**
 * How well a line-like mark fits a rung: {@link spanFit} along the mark's own axis, and
 * nothing for a rung it does not run beside ({@link MARK_ASIDE_SLOP}). An underline's
 * height is a pen width, so by area it fits nothing; along its length it says what it
 * marks, and across its thickness the question is nearness.
 */
function lineFit(rect: FrameRect, mark: Bounds, axis: "x" | "y"): number {
  if (axis === "x") {
    if (spanGap(mark.minY, mark.maxY, rect.y, rect.y + rect.h) > MARK_ASIDE_SLOP) return 0;
    return spanFit(mark.minX, mark.maxX, rect.x, rect.x + rect.w);
  }
  if (spanGap(mark.minX, mark.maxX, rect.x, rect.x + rect.w) > MARK_ASIDE_SLOP) return 0;
  return spanFit(mark.minY, mark.maxY, rect.y, rect.y + rect.h);
}

/**
 * The source rung: the picture itself, rung 0 on every ladder ({@link AttachRung.target}
 * is `null`), which makes depths comparable. It costs no frame, never dangles and is never
 * a wrong guess, so it is where nothing-guessed lands ({@link setAttachAuto}).
 */
export const SOURCE_RUNG = 0;

/** The rung a mark fits best, or `fallback` below {@link MARK_FIT_MIN}. A line is measured
 *  along its axis ({@link lineFit}), a region by area ({@link overlapFit}). */
export function bestFitRungIndex(rungs: AttachRung[], mark: Bounds, fallback: number): number {
  const axis = markAxis(mark);
  let best = -1;
  let score = MARK_FIT_MIN;
  for (let i = 0; i < rungs.length; i++) {
    // Ink fits things, not other ink.
    if (rungs[i]!.kind === "mark") continue;
    const rect = rungs[i]!.rect;
    const fit = axis ? lineFit(rect, mark, axis) : overlapFit(rect, mark);
    if (fit > score) {
      score = fit;
      best = i;
    }
  }
  return best >= 0 ? best : fallback;
}

/** How far two sides may differ and still be one element's, in logical units: a layout
 *  rounds to the pixel, and a scroll moves a thing without resizing it. */
const SAME_SIZE_TOLERANCE = 1.5;

/**
 * The element rung whose thing is `box`, or -1. Matched by size, not position: `box` is
 * where a surface just measured the element to be, and the ladder's rects are where the
 * last walk found things, which a scroll or a switched tab has since moved. Among rungs of
 * one size the nearest wins — a list of same-height rows is the ordinary case, and the
 * one that has moved least is the one the pen is on.
 */
export function rungForBox(rungs: AttachRung[], box: FrameRect): number {
  let best = -1;
  let nearest = Infinity;
  for (let i = 0; i < rungs.length; i++) {
    const rung = rungs[i]!;
    if (rung.kind !== "element") continue;
    const { rect } = rung;
    if (Math.abs(rect.w - box.w) > SAME_SIZE_TOLERANCE || Math.abs(rect.h - box.h) > SAME_SIZE_TOLERANCE) {
      continue;
    }
    const away = Math.hypot(rect.x - box.x, rect.y - box.y);
    if (away < nearest) {
      nearest = away;
      best = i;
    }
  }
  return best;
}

/**
 * The rung a shape gets when nobody says otherwise: the innermost window, or for a
 * {@link DEPTH_FIRST_TOOLS} tool the deepest rung. Ink is nearly always about the app it
 * was drawn over, while the deepest thing under a stroke is often a container nobody aimed at.
 */
export function defaultRungIndex(rungs: AttachRung[], tool: ToolId): number {
  // A stroke beside the mark in progress continues it unasked.
  const open = rungs.findIndex((r) => r.mark?.open);
  if (open >= 0) return open;
  if (DEPTH_FIRST_TOOLS.has(tool)) return Math.max(0, deepestThingIndex(rungs));
  return windowRungIndex(rungs);
}

/** The deepest rung that is a thing rather than ink; mark rungs hang below every thing. */
export function deepestThingIndex(rungs: AttachRung[]): number {
  for (let i = rungs.length - 1; i >= 0; i--) {
    if (rungs[i]!.kind !== "mark") return i;
  }
  return -1;
}

/**
 * The innermost window rung, the one that says nothing worth putting on screen.
 * {@link attachWorthShowing} measures against this rather than the tool's
 * default: "the ink belongs to that button" is a claim the user must be able to check.
 */
export function windowRungIndex(rungs: AttachRung[]): number {
  for (let i = rungs.length - 1; i >= 0; i--) {
    if (rungs[i]!.kind === "window") return i;
  }
  return 0;
}

/** Whether two rungs name the same thing, so a chosen rung survives a re-resolved ladder. */
export function sameRung(a: AttachRung, b: AttachRung): boolean {
  // Ink keeps arriving, so a mark is the same mark while it shares a shape.
  if (a.mark || b.mark) return !!a.mark && !!b.mark && a.mark.ids.some((id) => b.mark!.ids.includes(id));
  if (!a.target || !b.target) return a.target === b.target;
  return a.target.kind === b.target.kind && a.target.id === b.target.id;
}

/** Whether two ladders name the same rungs in the same order. */
export function sameLadders(a: AttachRung[], b: AttachRung[]): boolean {
  return a.length === b.length && a.every((rung, i) => sameRung(rung, b[i]!));
}

/**
 * The deepest rung the chosen one and a new ladder share: the floor a carried choice can
 * never fall below. Each step out of the chosen thing gives up at most one rung instead of
 * snapping back to the default. See {@link carriedRungIndex}.
 */
function commonAncestorIndex(prev: AttachRung[], prevIndex: number, next: AttachRung[]): number {
  // Rung 0 is the source on every ladder, so the walk starts from the first rung that could differ.
  const limit = Math.min(prevIndex, next.length - 1);
  let i = 0;
  while (i < limit && sameRung(prev[i + 1]!, next[i + 1]!)) i += 1;
  return i;
}

/**
 * Which rung a freshly resolved ladder lands on given the standing answer, or `unchosen`
 * ({@link unchosenRung}) without one. With one, the deepest of three claims:
 *
 * - the depth asked for ({@link AttachChoice.depth}), as far as this ladder reaches:
 *   someone who wheeled down to a button is labelling buttons;
 * - the rung itself when still on the ladder (deeper if a reshaped tree moved it);
 * - the common ancestor ({@link commonAncestorIndex}), the floor.
 *
 * The rung claim is a floor, never a ceiling: hovering a toolbar decays the answer to the
 * toolbar, and pinning there would trap the pointer moving back onto a button inside it.
 */
export function carriedRungIndex(
  prev: AttachChoice | null,
  next: AttachRung[],
  unchosen: number,
): number {
  if (!prev) return unchosen;
  const held = prev.rungs[prev.index];
  // -1 when gone, which `Math.max` ignores.
  const kept = held ? next.findIndex((r) => sameRung(r, held)) : -1;
  // A chosen mark says "group with that ink", not a depth: kept while it is here, and
  // otherwise the ink under the pointer now, or nothing chosen at all.
  if (held?.mark) {
    if (kept >= 0) return kept;
    const nearest = next.findIndex((r) => r.mark);
    return nearest >= 0 ? nearest : unchosen;
  }
  const floor = commonAncestorIndex(prev.rungs, prev.index, next);
  return Math.max(floor, Math.min(prev.depth, deepestThingIndex(next)), kept);
}

/** How far a point is from a box: 0 inside, the straight-line gap otherwise. */
export function distanceToRect(pt: Point, rect: FrameRect): number {
  const dx = Math.max(rect.x - pt.x, 0, pt.x - (rect.x + rect.w));
  const dy = Math.max(rect.y - pt.y, 0, pt.y - (rect.y + rect.h));
  return Math.hypot(dx, dy);
}

/** Whether this tool places something and so has an attachment to offer. The eraser,
 *  laser, Select and hand act on ink that already belongs somewhere. A comment is no shape,
 *  but its pin belongs to a thing as a counter does. */
export function placesShape(tool: ToolId): boolean {
  return shapeTypeFor(tool) !== undefined || tool === "comment";
}
