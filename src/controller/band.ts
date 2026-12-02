/**
 * The highlighter over writing. A highlighter that finds a line of text under it stops
 * leaving a freehand trail and lays a band on the line instead: along the writing, inside
 * its box, ending where the line ends.
 *
 * One sweep marks what selecting text between the same two places would take
 * ({@link sweepBands}): the line it started on out to its end, every line between whole,
 * and the line under the pen up to the pen. The set is derived from the two ends on every
 * sample, never accumulated — so a flick across three lines marks three, a sweep back up
 * takes them off again, and no line can be skipped because none was ever noticed one at a
 * time. Nothing is written until the lift ({@link bandUp}).
 *
 * Where the writing is comes from the surface ({@link ControllerHooks.readTextRun}) and is
 * asked for, never assumed — once, at the pen-down, lines and all. The gesture asks nothing
 * more: an answer that lands after the pen has moved on cannot be acted on, and acting on
 * it anyway is what made a sweep need swinging back and forth to change line. Off text, on
 * writing the surface can only place as a region rather than a line, or on a surface that
 * cannot read at all, none of this happens and the highlighter is the freehand tool it has
 * always been.
 *
 * The drawing's own writing is the other place a band goes: a text node under the pen is
 * placed by the engine, which laid it out, so it is known at once and on every surface,
 * and it outranks the picture under it. Its band covers whole characters
 * ({@link nodeBandShape}), is turned and scaled with the node, and is grouped with it
 * ({@link landOnNode}), so the node and its highlights move, turn, scale and go as one.
 */
import { GROUP_INHERITANCE, targetFramePose } from "../model/frames.ts";
import type { FrameRect } from "../model/frames.ts";
import {
  type SweepBand,
  type TextRun,
  bandFor,
  bandsMeet,
  lineAt,
  lineIndexOf,
  linesOf,
  sweepBands,
  unionBand,
} from "../model/highlight.ts";
import { apply, multiply, translation } from "../model/matrix.ts";
import {
  type HighlightGeometry,
  type Point,
  type Shape,
  isRedaction,
} from "../model/shapes.ts";
import { bounds, obbCorners, toLocal } from "../render/geometry.ts";
import {
  type TextRows,
  boxOn,
  caretAt,
  onRows,
  rangeBox,
  textIn,
  textRows,
} from "../render/text-range.ts";
import { styleFor } from "../tools/tools.ts";
import { beginAttachSession, openHoverSession } from "./attach.ts";
import { commit, commitAdd, deletePut, nextId, nextZ, putOf } from "./commit.ts";
import { correctAnchor, homeOps, newGroup } from "./frames.ts";
import { record } from "./history.ts";
import { bestFitRungIndex, deepestThingIndex, rungForBox } from "./ladder.ts";
import type { BandAim, BandMark, BandNode, Banding, ControllerState } from "./state.ts";

/** Whether this gesture could become a band: the Highlighter. Writing in the picture also
 *  needs a surface that can say where it is; the drawing's own needs nothing. */
export function bandable(ctl: ControllerState): boolean {
  return ctl.tool === "highlighter";
}

/** A text node under `at`, as writing a band can be laid on, with `at` in its layout units. */
interface NodeHit {
  node: BandNode;
  run: TextRun;
  at: Point;
}

/**
 * The topmost text node in the drawing whose writing is under `at`, or within the marker's
 * reach of it: the same fat-nib allowance the picture's writing gets ({@link askNear}).
 * The one being typed into is not writing yet.
 */
function nodeAt(ctl: ControllerState, at: Point): NodeHit | null {
  const reach = styleFor("highlighter", ctl.palette).size / 2;
  const shapes = ctl.scene.resolvedShapes();
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i]!;
    if (shape.type !== "text" || shape.id === ctl.textEditing) continue;
    // Measuring glyphs is the costly part, and this runs on every hover position.
    const box = bounds(shape);
    if (at.x < box.minX - reach || at.x > box.maxX + reach) continue;
    if (at.y < box.minY - reach || at.y > box.maxY + reach) continue;
    const text = textRows(shape);
    const local = toLocal(text.pose, at.x, at.y);
    if (!onRows(text, local, reach / text.scale)) continue;
    const line = lineAt(text.rows, "x", local) ?? (local.y < 0 ? 0 : text.rows.length - 1);
    return { node: { id: shape.id, text }, run: nodeRun(text, line), at: local };
  }
  return null;
}

/** A text node's line as a run of writing, in its layout units. */
function nodeRun(text: TextRows, line: number): TextRun {
  return {
    rect: text.rows[line]!,
    axis: "x",
    line: true,
    lines: text.rows,
    lineIndex: line,
    text: null,
  };
}

/** `pt` in the space the sweep is measured in: the node's layout units on a text node. */
function sweepPoint(b: Banding, pt: Point): Point {
  return b.node ? toLocal(b.node.text.pose, pt.x, pt.y) : pt;
}

/**
 * Ask what is under the pen at the start of a highlighter gesture, and turn the stroke
 * into a band if the answer is a line of writing. The stroke keeps its id, so the trail
 * already previewed to peers is superseded by the band rather than joined by it.
 *
 * Answers late by nature. One that arrives after the pen is up leaves the gesture as the
 * ink it already was: correcting a committed stroke into a band would move a mark the
 * user has finished making.
 */
export function askBandAt(ctl: ControllerState, at: Point): void {
  if (!bandable(ctl)) return;
  const id = ctl.strokeId;
  if (!id) return;
  const hit = nodeAt(ctl, at);
  if (hit) {
    startBand(ctl, hit.run, hit.at, id, hit.node);
    return;
  }
  if (!ctl.hooks.readTextRun) return;
  // A hovering pen has already asked ({@link aimBandAt}), and the offer it was shown is
  // what this press must land on: the band appears with the press rather than a round trip
  // after it, and the outline the user was looking at is the one that gets the mark.
  const aimed = onTheAim(ctl, at);
  if (aimed) {
    startBand(ctl, aimed, at, id);
    return;
  }
  void askNear(ctl, at).then(
    (run) => {
      if (!run?.line || ctl.strokeId !== id || ctl.band) return;
      startBand(ctl, run, at, id);
    },
    () => {},
  );
}

/** Begin the sweep on `run` under the id the gesture is already previewing as. `at` is in
 *  the sweep's space ({@link sweepPoint}). */
function startBand(
  ctl: ControllerState,
  run: TextRun,
  at: Point,
  id: string,
  node: BandNode | null = null,
): void {
  // A node's every line keeps its place, an empty one included: the index is the line's.
  const lines = node ? node.text.rows : linesOf(run);
  const end = { line: lineAt(lines, run.axis, at) ?? lineIndexOf(run), at };
  ctl.band = {
    run,
    node,
    lines,
    anchor: end,
    head: end,
    marks: new Map([[end.line, { id, z: ctl.draft?.id === id ? ctl.draft.z : nextZ(ctl) }]]),
  };
  // A band on a node lands on the node's frame ({@link landOnNode}), so no rung of the
  // ladder is the answer and none is outlined as if it were.
  if (node) ctl.attach = null;
  // The trail is withdrawn from every peer; the band arrives under the same id.
  ctl.hooks.emitProvisional?.({
    id,
    author: ctl.hooks.author,
    points: [],
    color: ctl.palette.color,
    size: ctl.palette.size,
    done: true,
  });
  showBands(ctl);
}

/**
 * How long the writing under a hovering pointer stands for before it is asked about again,
 * and how far the pointer may travel first. A hover reports many positions a second and
 * every ask is another app's main thread; a scroll under a still pointer is what the time
 * is for.
 */
const AIM_AGAIN_MS = 400;
const AIM_AGAIN_PX = 6;

/**
 * Ask what writing a hovering pointer is over, so the ladder picks the element a band would
 * land on ({@link unchosenRung}) before anything is drawn: that is what puts the ordinary
 * attachment border round the paragraph, guessing on or off, with no panel beside it.
 *
 * One ask at the point, not the nib's worth of probes a press makes: this runs on hover,
 * over an empty screen most of the time, and the press is where being generous is worth
 * three round trips.
 *
 * Called with every position the surface reports. Nothing is asked during a gesture: what
 * the sweep is on was settled at the pen-down.
 */
export function aimBandAt(ctl: ControllerState, at: Point): void {
  if (!bandable(ctl)) {
    ctl.bandAim = null;
    return;
  }
  // A gesture is not a hover: what the sweep is on was settled at the pen-down, and the
  // border goes on saying which element the band will belong to.
  if (ctl.band || ctl.strokePoints) return;
  // The drawing's own writing needs no asking, and nothing in the picture under it is what
  // a press here would mark.
  const hit = nodeAt(ctl, at);
  if (hit) {
    const was = aimShown(ctl.bandAim);
    ctl.bandAim = { run: hit.run, at, asked: performance.now(), node: hit.node };
    if (was !== aimShown(ctl.bandAim)) reofferBand(ctl);
    return;
  }
  // Off the writing it found: the offer is over, whatever the next answer says.
  if (ctl.bandAim && !onTheAim(ctl, at)) {
    ctl.bandAim = null;
    reofferBand(ctl);
  }
  const ask = ctl.hooks.readTextRun;
  if (!ask || ctl.bandAiming) return;
  const now = performance.now();
  const standing = ctl.bandAim;
  if (
    standing &&
    now - standing.asked < AIM_AGAIN_MS &&
    Math.hypot(at.x - standing.at.x, at.y - standing.at.y) < AIM_AGAIN_PX
  ) {
    return;
  }
  ctl.bandAiming = true;
  void ask(at, at).then(
    (run) => {
      ctl.bandAiming = false;
      // Asked before the pointer reached a node, whose writing is on top of this answer.
      if (ctl.bandAim?.node) return;
      const was = aimShown(ctl.bandAim);
      ctl.bandAim = run?.line ? { run, at, asked: performance.now() } : null;
      // Only a changed offer is worth a frame: this answers many times a second.
      if (was !== aimShown(ctl.bandAim)) reofferBand(ctl);
    },
    () => {
      ctl.bandAiming = false;
    },
  );
}

/** What a standing aim puts on screen, as one comparable string. The element where the
 *  surface named one, since that is the box the ladder outlines; the line itself where it
 *  did not, which is what a surface with no ladder draws ({@link Controller.bandAim}). */
function aimShown(aim: BandAim | null): string {
  if (!aim) return "";
  if (aim.node) return `${aim.node.id}:${aim.run.lineIndex}`;
  const box = aim.run.ownerRect ?? aim.run.rect;
  return `${box.x},${box.y},${box.w},${box.h}`;
}

/** Forget the writing a hover was offered, the pointer having left the surface: an offer is
 *  about where the pointer is, and there is nowhere. */
export function clearBandAim(ctl: ControllerState): void {
  if (!ctl.bandAim) return;
  ctl.bandAim = null;
  reofferBand(ctl);
}

/**
 * The offer changed, so the ladder's answer must be worked out again: whether writing is
 * under the pointer is what decides the rung ({@link unchosenRung}), and the reader answers
 * after the ladder was resolved. Only a hovering session, which is the only one this can
 * reach — a gesture settled its rung at the pen-down.
 */
export function reofferBand(ctl: ControllerState): void {
  if (!ctl.band && !ctl.strokePoints && ctl.attach?.hovering) openHoverSession(ctl);
  ctl.hooks.onChange();
}

/** The writing in the picture a hovering pointer was offered, when `at` is still on one of
 *  its lines. A node's offer is found again at the press ({@link nodeAt}), never stood on. */
function onTheAim(ctl: ControllerState, at: Point): TextRun | null {
  const aim = ctl.bandAim;
  if (!aim || aim.node || !bandable(ctl)) return null;
  return lineAt(linesOf(aim.run), aim.run.axis, at) === null ? null : aim.run;
}

/**
 * The line of a text node a press would band, as a page-space outline, or `null`. Drawn on
 * the live layer, so every surface shows it: the drawing's own writing has no element for
 * a ladder to outline and no picture for an editor to draw over.
 */
export function nodeAim(ctl: ControllerState): [Point, Point, Point, Point] | null {
  const aim = ctl.bandAim;
  if (!aim?.node || ctl.band || ctl.tool !== "highlighter") return null;
  const { x, y, w, h } = aim.run.rect;
  if (w <= 0) return null;
  const t = aim.node.text.pose;
  return [apply(t, x, y), apply(t, x + w, y), apply(t, x + w, y + h), apply(t, x, y + h)];
}

/**
 * The writing under `at`, or failing that under the marker's own width across it: a
 * highlighter is a fat nib, and a pen-down that lands a little above or below the words is
 * on them as far as the user can see. Asked at the point first, then at the edges of
 * the nib across the line, one round trip at a time, stopping at the first line found. A
 * region answer is kept only when no probe finds a line.
 *
 * Nothing probes along the line: a reader that finds no writing at a point looks beside it
 * on the same row itself, which is a better answer for less — one ask instead of two, and
 * it reaches the whole line rather than half a nib.
 */
async function askNear(ctl: ControllerState, at: Point): Promise<TextRun | null> {
  const ask = ctl.hooks.readTextRun;
  if (!ask) return null;
  const reach = styleFor("highlighter", ctl.palette).size / 2;
  const probes: Point[] = [
    at,
    { x: at.x, y: at.y - reach },
    { x: at.x, y: at.y + reach },
  ];
  let region: TextRun | null = null;
  for (const probe of probes) {
    const found = await ask(probe, probe);
    if (found?.line) return found;
    region ??= found;
  }
  return region;
}

/**
 * Carry the sweep to `pt`. Returns whether the band owns this move — false while the
 * gesture is still ordinary ink, which is every move before the first answer arrives.
 *
 * Which line the tip is on is geometry over the lines the surface already gave
 * ({@link lineAt}), so it is answered on the sample that asked. A tip off the writing
 * altogether keeps the line it was on: a sweep that has left the writing has left it, and
 * starting a band on whatever is below is a mark the user did not ask for.
 */
export function bandTo(ctl: ControllerState, pt: Point): boolean {
  const b = ctl.band;
  if (!b) return false;
  const at = sweepPoint(b, pt);
  const line = lineAt(b.lines, b.run.axis, at) ?? b.head.line;
  const wrapped = line !== b.head.line;
  b.head = { line, at };
  if (wrapped) {
    // The ink drawn on the way to this line belongs to no band.
    ctl.strokePoints = [{ x: pt.x, y: pt.y, p: 0.5 }];
    ctl.strokeSent = 0;
    ctl.strokeTimes = [Math.round(performance.now() - ctl.strokeStart)];
    ctl.strokeStill = null;
  }
  showBands(ctl);
  return true;
}

/** The lift: every line the sweep covers, each committed as its own mark. Returns whether
 *  the band owned it. */
export function bandUp(ctl: ControllerState, pt: Point): boolean {
  const b = ctl.band;
  if (!b) return false;
  const at = sweepPoint(b, pt);
  b.head = { line: lineAt(b.lines, b.run.axis, at) ?? b.head.line, at };
  const drawn = drawnBands(ctl, b);
  ctl.draft = null;
  for (const band of drawn) landBand(ctl, b, band);
  ctl.band = null;
  // The sweep set the ladder aside ({@link startBand}); the next shape is a fresh offer.
  if (b.node) openHoverSession(ctl);
  return true;
}

/** The gesture was abandoned; nothing is written, every band it had taken over comes back
 *  untouched, and every peer holding a preview of a line is told to drop it. */
export function clearBand(ctl: ControllerState): void {
  const b = ctl.band;
  if (!b) return;
  for (const [line, mark] of b.marks) retract(ctl, b, line, mark);
  ctl.band = null;
}

/**
 * The lines the sweep covers other than the one under the pen, as shapes, for the frame
 * being painted ({@link withBandDrafts}). The one under the pen is the draft, drawn from
 * there. Empty for every gesture that is not a multi-line sweep.
 */
export function laidBandShapes(ctl: ControllerState): Shape[] {
  const b = ctl.band;
  if (!b) return [];
  const out: Shape[] = [];
  for (const band of drawnBands(ctl, b)) {
    if (band.line === b.head.line) continue;
    const shape = bandShape(ctl, b, band);
    if (shape) out.push(shape);
  }
  return out;
}

/** Every band the highlighter in hand has grown over, across all the lines it covers:
 *  hidden while the gesture lasts ({@link withoutAbsorbed}), taken over at the lift. */
export function absorbedByBand(ctl: ControllerState): string[] {
  const b = ctl.band;
  if (!b) return [];
  return [...b.marks.values()].flatMap((mark) => mark.absorbed ?? []);
}

/** One line of the sweep as it is drawn now: the span it covers and the mark it commits as. */
interface DrawnBand extends SweepBand {
  mark: BandMark;
}

/**
 * The bands the sweep covers right now, in reading order, minting a mark for each line as
 * the sweep first reaches it. A line the sweep has left behind gives its preview back
 * ({@link retract}) and its mark up, so coming to it again is a fresh mark rather than a
 * revived one.
 */
function drawnBands(ctl: ControllerState, b: Banding): DrawnBand[] {
  const spans = sweepBands(b.lines, b.run.axis, b.anchor, b.head);
  const covered = new Set(spans.map((span) => span.line));
  for (const [line, mark] of [...b.marks]) {
    if (!covered.has(line)) {
      retract(ctl, b, line, mark);
      b.marks.delete(line);
    }
  }
  return spans.map((span) => {
    let mark = b.marks.get(span.line);
    if (!mark) {
      mark = { id: nextId(ctl), z: nextZ(ctl) };
      b.marks.set(span.line, mark);
    }
    return { ...span, mark };
  });
}

/** Put the sweep under the pen and stream every line of it to peers. The line under the
 *  pen is the draft, and the id the gesture is drawing under. */
function showBands(ctl: ControllerState): void {
  const b = ctl.band;
  if (!b) return;
  ctl.draft = null;
  for (const band of drawnBands(ctl, b)) {
    const shape = bandShape(ctl, b, band);
    if (band.line === b.head.line) {
      ctl.strokeId = band.mark.id;
      ctl.draft = shape;
    }
    // Peers keep showing every line: not `done`, because nothing is written for them to
    // keep until the lift.
    if (shape) ctl.hooks.emitProvisional?.({ kind: "shape", author: ctl.hooks.author, shape });
    else retract(ctl, b, band.line, band.mark);
  }
  ctl.hooks.onChange();
}

/** Tell every peer to drop its preview of one line's band: a `done` frame of no extent. */
function retract(ctl: ControllerState, b: Banding, line: number, mark: BandMark): void {
  ctl.hooks.emitProvisional?.({
    kind: "shape",
    author: ctl.hooks.author,
    shape: emptyBand(ctl, b, line, mark),
    done: true,
  });
}

/**
 * Commit one line's band and go looking for the words it covered. The mark lands with the
 * geometry it was drawn with; the reading follows ({@link markBand}) because it is a
 * second round trip.
 *
 * Bands it grew into are taken over ({@link takeOver}) right after, as their own action:
 * one undo hands them back and keeps the new band, which is what unmerging means once the
 * pen is up.
 */
function landBand(ctl: ControllerState, b: Banding, band: DrawnBand): void {
  const shape = bandShape(ctl, b, band);
  if (!shape) {
    // Too short to be a highlight: retract the preview so no peer is left holding it.
    retract(ctl, b, band.line, band.mark);
    return;
  }
  if (b.node) {
    landOnNode(ctl, b.node, band, shape);
    return;
  }
  const run = runOn(b, band.line);
  // Opened here rather than left to {@link commitAdd}, which would open it after the aim
  // and hand the band the tool's default rung instead.
  if ((!ctl.attach || ctl.attach.hovering) && ctl.ladder) beginAttachSession(ctl);
  const named = aimAtTheWriting(ctl, shape, run);
  ctl.hooks.emitProvisional?.({ kind: "shape", author: ctl.hooks.author, shape, done: true });
  const taken = swallowed(ctl, band.mark);
  commitAdd(ctl, shape);
  if (named) homeTheWriting(ctl, shape.id, run);
  if (taken.length > 0) takeOver(ctl, taken);
  markBand(ctl, shape.id, band, taken);
}

/** The absorbed shapes that are still there to take over. */
function swallowed(ctl: ControllerState, mark: BandMark): Shape[] {
  const out: Shape[] = [];
  for (const id of mark.absorbed ?? []) {
    const shape = ctl.scene.get(id);
    if (shape && !shape.deleted) out.push(shape);
  }
  return out;
}

/**
 * Delete the bands the new one grew over, as its own undoable action. A separate entry
 * from the put rather than the same one: the put is already recorded by
 * {@link commitAdd}, and two entries mean the user can undo the join and keep the
 * band, which is what "unmerge" means once the pen is up.
 */
function takeOver(ctl: ControllerState, taken: Shape[]): void {
  commit(
    ctl,
    taken.map((shape) => deletePut(ctl, shape.id, true)),
  );
  record(
    ctl,
    taken.map((shape) => ({ id: shape.id, prev: { deleted: false }, next: { deleted: true } })),
  );
}

/**
 * Commit one line's band on a text node, grouped with the node so the two are one mark:
 * a press on either takes both, and moving, turning, scaling or deleting the node carries
 * its highlight ({@link Scene.groupOf}). A node already in a group brings the band into
 * it; a node on its own is grouped with it here, in the same undoable action, so one undo
 * takes the band away and leaves the node as it was.
 *
 * A node on a window or an element is grouped there: the group hangs off that frame on the
 * node's own link ({@link newGroup}), so the window carries the pair and a move of the node
 * within it carries the band. Either way the band goes with the node when the node is
 * deleted ({@link bandsOnText}).
 *
 * Its words were known when it was drawn ({@link nodeBandShape}), so nothing is asked.
 */
function landOnNode(ctl: ControllerState, node: BandNode, band: DrawnBand, shape: Shape): void {
  ctl.hooks.emitProvisional?.({ kind: "shape", author: ctl.hooks.author, shape, done: true });
  const taken = swallowed(ctl, band.mark);
  ctl.run = null;
  const text = ctl.scene.get(node.id);
  if (!text || text.deleted) {
    commit(ctl, [putOf(ctl, shape, false)]);
    record(ctl, [{ id: shape.id, prev: { deleted: true }, next: { deleted: false } }]);
  } else {
    const on = ctl.scene.bindingOf(text.id);
    const grouped = on !== null && !ctl.scene.getFrame(on.id)?.target;
    const resolved = ctl.scene.resolvedShape(text.id);
    const corners = [...(resolved ? obbCorners(resolved) : []), ...obbCorners(shape)];
    const group = grouped ? on.id : newGroup(ctl, corners, on);
    const home = grouped ? { ops: [], undo: [] } : homeOps(ctl, [text.id], group, GROUP_INHERITANCE);
    const inheritance = grouped ? on.inheritance : GROUP_INHERITANCE;
    const placed: Shape = {
      ...shape,
      transform: ctl.scene.toLocalIn(group, inheritance, shape.transform),
      parentId: group,
      transformInheritance: { ...inheritance },
    };
    commit(ctl, [...home.ops, putOf(ctl, placed, false)]);
    record(ctl, [...home.undo, { id: placed.id, prev: { deleted: true }, next: { deleted: false } }]);
  }
  if (taken.length > 0) takeOver(ctl, taken);
}

/**
 * Point the attachment at the thing the band was measured against. Not a guess, so not
 * gated on {@link setAttachAuto} the way the tool's default rung is: the band's ends came
 * from that element's writing, and ink placed by an element's geometry and then left on
 * the screen is drawn over whatever scrolls into its place. A rung the user chose
 * still wins.
 *
 * The surface said which box the writing is in, live ({@link TextRun.ownerRect}), and the
 * ladder only remembers where things were at the last walk. So the rung is found by that
 * box's size — a scroll moves an element without resizing it — and given the live box as
 * its rect, so the frame it mints is anchored where the element IS. Fitting the band to
 * the remembered rects is the fallback, and it is what put a band on the element that
 * used to be under the words. Returns whether the element was named by its box.
 */
function aimAtTheWriting(ctl: ControllerState, shape: Shape, run: TextRun): boolean {
  const session = ctl.attach;
  if (!session || ctl.attachChoice) return false;
  const deepest = deepestThingIndex(session.rungs);
  if (deepest < 0) return false;
  const owner = run.ownerRect;
  const named = owner ? rungForBox(session.rungs, owner) : -1;
  if (named >= 0 && owner) {
    session.rungs = session.rungs.map((rung, i) => (i === named ? { ...rung, rect: owner } : rung));
    session.index = named;
    return true;
  }
  session.index = bestFitRungIndex(session.rungs, bounds(shape), deepest);
  return false;
}

/**
 * A band landed on the frame of the element its writing was measured in
 * ({@link aimAtTheWriting}) re-anchors that frame to the element's live box
 * ({@link TextRun.ownerRect}) if the frame remembers another — a frame minted earlier,
 * before the view scrolled, or by a walk that has since gone stale. Through
 * {@link correctAnchor}, so every mark on the frame is rewritten to stay put — the same
 * treatment a freshly minted frame gets from the world's first pose, given here because
 * the surface already knows the truth and a reused frame gets no first word.
 */
function homeTheWriting(ctl: ControllerState, id: string, run: TextRun): void {
  const owner = run.ownerRect;
  const frameId = ctl.scene.get(id)?.parentId;
  if (!owner || !frameId) return;
  const frame = ctl.scene.getFrame(frameId);
  // Only a frame following a target: a group's pose is the user's, not an element's box.
  if (!frame?.target) return;
  ctl.provisionalFrames.add(frameId);
  correctAnchor(ctl, frameId, targetFramePose(frame.size, owner));
}

/**
 * Read what the committed band covers and write it into the mark. Fire-and-forget, like
 * handwriting: a miss leaves a band that says nothing about its words, which is what a
 * band on a surface that cannot read has anyway. Not undoable — it is what the mark
 * already was, arriving late — and dropped if the ink is gone by the time it lands.
 *
 * A redaction is never asked ({@link isRedaction}): an opaque band is there to cover the
 * words, and a copy of them filed on the mark is the one thing it must not carry. Words a
 * band inherits from one it grew over come first, in the order they were laid.
 */
function markBand(ctl: ControllerState, id: string, band: DrawnBand, taken: Shape[]): void {
  const ask = ctl.hooks.readTextRun;
  const shape = ctl.scene.get(id);
  if (!ask || !shape || isRedaction(shape)) return;
  const inherited = taken
    .map((s) => (s.geometry as HighlightGeometry).marked)
    .filter((t): t is string => !!t);
  void ask(band.from, band.to).then(
    (run) => {
      const words = [...inherited, run?.text?.trim() ?? ""].filter((t) => t.length > 0);
      const marked = words.join(" ");
      if (!marked) return;
      const now = ctl.scene.get(id);
      if (!now || now.deleted || now.type !== "highlight" || isRedaction(now)) return;
      const geometry: HighlightGeometry = { ...(now.geometry as HighlightGeometry), marked };
      commit(ctl, [{ id, stamp: ctl.clock.tick(), fields: { geometry } }]);
    },
    () => {},
  );
}

/** The writing as one of its own lines: what the geometry of a band on that line is
 *  measured against. */
function runOn(b: Banding, line: number): TextRun {
  const rect = b.lines[line];
  return rect ? { ...b.run, rect } : b.run;
}

/**
 * One line's band as a shape, or `null` where it covers too little to keep
 * ({@link MIN_BAND}). Re-decides on every sample which committed bands this one has run
 * into, so the mark grows to swallow a neighbour as the pen reaches it and lets go again
 * as the pen comes back — nothing is written either way until the lift.
 */
function bandShape(ctl: ControllerState, b: Banding, band: DrawnBand): Shape | null {
  if (b.node) return nodeBandShape(ctl, b.node, band);
  // The marker's own width, not the palette's number: that is what the size slider means
  // with the Highlighter in hand, and it is what decides how far the band overshoots.
  const style = styleFor("highlighter", ctl.palette);
  const drawn = bandFor(runOn(b, band.line), band.from, band.to, style.size);
  if (!drawn) {
    band.mark.absorbed = [];
    return null;
  }
  let rect = drawn;
  const absorbed: string[] = [];
  const ink = style.color;
  for (const other of ctl.scene.resolvedShapes()) {
    if (other.type !== "highlight" || other.id === band.mark.id) continue;
    // Only into its own colour: joining a marker to a redaction, or yellow to pink, would
    // throw away the difference the user drew.
    if (other.style.color !== ink) continue;
    // Only a band laid straight on the page: one laid through a turned or scaled node's
    // pose is measured on that node, and {@link bandRect} would misread it.
    const [sa, sb, sc, sd] = other.transform;
    if (sa !== 1 || sb !== 0 || sc !== 0 || sd !== 1) continue;
    if (!bandsMeet(drawn, bandRect(other), b.run.axis)) continue;
    absorbed.push(other.id);
    rect = unionBand(rect, bandRect(other));
  }
  band.mark.absorbed = absorbed;
  return {
    id: band.mark.id,
    type: "highlight",
    transform: translation(rect.x, rect.y),
    geometry: { w: rect.w, h: rect.h } satisfies HighlightGeometry,
    style,
    z: band.mark.z,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

/**
 * One line's band on a text node: exactly the characters between the sweep's two ends on
 * that line ({@link caretAt}), as deep as the line's row and no deeper. Rows tile down the
 * node, so the bands of a sweep over several lines meet without overlapping, where a band
 * on the picture's writing overshoots its line ({@link bandFor}) because those lines are
 * set apart. Measured in the node's layout units and placed through its pose, so a node
 * turned or scaled on the page gets a band turned and scaled with it.
 *
 * Joins the bands of its own colour already on the same line the way a band on the picture
 * does, and records the words it covers, which the engine can read off the node itself.
 */
function nodeBandShape(ctl: ControllerState, node: BandNode, band: DrawnBand): Shape | null {
  const { text } = node;
  const spans = text.glyphs[band.line] ?? [];
  const drawn = rangeBox(text, band.line, caretAt(spans, band.from.x), caretAt(spans, band.to.x));
  if (!drawn) {
    band.mark.absorbed = [];
    return null;
  }
  const style = styleFor("highlighter", ctl.palette);
  let rect = drawn;
  const absorbed: string[] = [];
  for (const other of ctl.scene.resolvedShapes()) {
    if (other.type !== "highlight" || other.id === band.mark.id) continue;
    if (other.style.color !== style.color) continue;
    const box = boxOn(text.pose, other);
    if (!box || !bandsMeet(drawn, box, "x")) continue;
    absorbed.push(other.id);
    rect = unionBand(rect, box);
  }
  band.mark.absorbed = absorbed;
  const shape: Shape = {
    id: band.mark.id,
    type: "highlight",
    transform: multiply(text.pose, translation(rect.x, rect.y)),
    geometry: { w: rect.w, h: rect.h } satisfies HighlightGeometry,
    style,
    z: band.mark.z,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  const marked = textIn(text, band.line, rect).trim();
  if (marked && !isRedaction(shape)) (shape.geometry as HighlightGeometry).marked = marked;
  return shape;
}

/** A resolved band's page-space box. */
function bandRect(shape: Shape): FrameRect {
  const g = shape.geometry as HighlightGeometry;
  return { x: shape.transform[4], y: shape.transform[5], w: g.w, h: g.h };
}

/** A band of no extent, for the `done` frame that retracts a preview of one. */
function emptyBand(ctl: ControllerState, b: Banding, line: number, mark: BandMark): Shape {
  const rect = b.lines[line] ?? b.run.rect;
  return {
    id: mark.id,
    type: "highlight",
    transform: b.node
      ? multiply(b.node.text.pose, translation(rect.x, rect.y))
      : translation(rect.x, rect.y),
    geometry: { w: 0, h: 0 } satisfies HighlightGeometry,
    style: styleFor("highlighter", ctl.palette),
    z: mark.z,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}
