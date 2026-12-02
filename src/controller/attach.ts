import {
  ANCHOR_INHERITANCE,
  type EndpointAnchor,
  type FrameRect,
  type FrameSize,
  type FrameTarget,
  GROUP_INHERITANCE,
  type ReferenceFrame,
  TARGET_PIVOT,
  isEndpointAnchored,
  sameTarget,
  targetFramePose,
  toFrameLocal,
} from "../model/frames.ts";
import {
  type Bounds,
  IDENTITY_TRANSFORM,
  type Point,
  type SegmentGeometry,
  type Shape,
} from "../model/shapes.ts";
import { applyTransform, bounds } from "../render/geometry.ts";
import type { PutOp } from "../sync/ops.ts";
import { writes } from "../tools/tools.ts";
import { type Mark, marks } from "./cluster.ts";
import { commit } from "./commit.ts";
import { homeOps, normalizeAnchors, rehomeHeld } from "./frames.ts";
import {
  RUN_GAP_MS,
  RUN_REACH,
  SOURCE_RUNG,
  UNDERLINE_DROP,
  bestFitRungIndex,
  carriedRungIndex,
  choosesRung,
  defaultRungIndex,
  distanceToRect,
  placesShape,
  rungForBox,
  sameLadders,
  sameRung,
  spanBoth,
  windowRungIndex,
  within,
  writingZone,
} from "./ladder.ts";
import { selectedShapes } from "./select.ts";
import { copySpan } from "./span.ts";
import type { AttachSession, ControllerState, FieldPatch } from "./state.ts";
import type { AttachRung, AttachState, Instrument, MarkRung } from "./types.ts";

/** How many nearby marks the ladder offers at most: a wheel walks them one at a time. */
const MARKS_OFFERED = 3;

/**
 * How far outside the chosen rung the pointer may wander and still be about it (page px),
 * and how long a farther wander is forgiven (ms). An underline sits just below the text's
 * box, so without a margin the offer fell back to the paragraph. The time covers a flick,
 * not a deliberate move.
 */
const ATTACH_LEAVE_SLOP = 24;

const ATTACH_LEAVE_MS = 250;

/**
 * How long the ladder stays on screen after the user moves it (ms). Shown only for a
 * rung worth saying; left up for the default it became chrome following the pointer.
 */
export const ATTACH_LINGER_MS = 1200;

/**
 * How long a hovering pen keeps the ladder up after it was last seen (ms). A lifted stylus
 * stops reporting, so there is no "left the canvas" to listen for. Long enough to reach
 * for the panel with the other hand.
 */
export const ATTACH_HOVER_MS = 2500;

/**
 * Whether a rung nobody chose is guessed, or is simply the source. Choosing is unchanged
 * either way; this turns off the two rules that answer when the user has not: the
 * tool's default ({@link defaultRungIndex}) and the mark's fit ({@link fitAttachToMark}).
 * Both guess which of the things under a mark was meant, and a wrong guess quietly moves
 * ink somewhere nobody drew it. Off, the answer is the source ({@link SOURCE_RUNG}).
 * Also moves the rung that keeps quiet ({@link quietRung}).
 */
export function setAttachAuto(ctl: ControllerState, on: boolean): void {
  ctl.attachAuto = on;
}

/**
 * What the pointer is over now, outermost rung first, or `null`. The app sets it before
 * every `pointerDown` and `pointerMove`; what a live gesture does with it is decided here:
 * a shape belongs to where it started, so a live gesture keeps its origin's ladder, except
 * an arrow's second end, which is a second answer and follows the pointer.
 *
 * A chosen rung survives by identity, so a re-resolved ladder can't pull the answer back
 * to the default under a still pointer; off it, its depth survives ({@link carriedRungIndex}).
 *
 * Before any gesture this opens a hovering session (placing tools only), so the wheel and
 * the panel work before the first stroke and the press inherits the choice.
 *
 * `at` is the pointer's page position, for {@link ATTACH_LEAVE_SLOP}. `by` rides this call
 * because it opens the hovering session, and a hovering pen needs its offer on screen
 * before anything is pressed.
 */
export function setAttachLadder(
  ctl: ControllerState,
  rungs: AttachRung[] | null,
  at?: Point,
  opts?: { by?: Instrument },
): void {
  if (at) ctl.attachAt = { x: at.x, y: at.y };
  const next = rungs && rungs.length > 0 ? withMarks(ctl, rungs, ctl.attachAt) : null;
  if (opts) {
    ctl.instrument = opts.by ?? "mouse";
    // Every position a pen reports keeps its offer alive.
    if (ctl.instrument === "pen") ctl.penAt = performance.now();
  }
  // A read segment's far end is aimed where it points ({@link aimReadEnd}), not at the pointer.
  if (ctl.attach?.readEnd) return;
  // Just outside what was chosen: keep the ladder that has it. A roll is a new decision
  // and takes it (see {@link stepAttachRung}).
  if (next && holdsChoice(ctl, next)) {
    ctl.heldLadder = next;
    return;
  }
  ctl.heldLadder = null;
  ctl.ladder = next;
  // Re-opened, not patched: a fresh answer at the new position including which instrument
  // is asking. Patching only the rungs is how a hovering pen went unnoticed and every
  // mouse move repainted.
  if (!ctl.attach || ctl.attach.hovering) {
    const had = ctl.attach !== null;
    openHoverSession(ctl);
    // It can come to nothing, and a panel on screen has to hear about that.
    if (had && !ctl.attach) ctl.hooks.onChange();
    return;
  }
  const session = ctl.attach;
  if (!session.aiming) return;
  if (!ctl.ladder) {
    endAttachSession(ctl);
    return;
  }
  session.index = aimedRungIndex(ctl, session, ctl.ladder);
  session.rungs = ctl.ladder;
  ctl.hooks.onChange();
}

/**
 * Replace the ladder under a placement already begun: the surface found out, a moment after
 * the press, that the tree it resolved against was wrong about the window there (a raise it
 * had not been told of). A shape belongs where it started, so this is not a re-resolution
 * as the pointer moves; it is the same press answered correctly. Outside a placement it is
 * an ordinary {@link setAttachLadder}.
 */
export function correctAttachLadder(ctl: ControllerState, rungs: AttachRung[] | null, at?: Point): void {
  const session = ctl.attach;
  if (!session || session.hovering || session.selection) {
    setAttachLadder(ctl, rungs, at);
    return;
  }
  if (at) ctl.attachAt = { x: at.x, y: at.y };
  const next = rungs && rungs.length > 0 ? withMarks(ctl, rungs, ctl.attachAt) : null;
  ctl.heldLadder = null;
  ctl.ladder = next;
  if (!next) {
    endAttachSession(ctl);
    ctl.hooks.onChange();
    return;
  }
  session.rungs = next;
  session.index = session.aiming ? aimedRungIndex(ctl, session, next) : rungIndexFor(ctl, next);
  // The first end was pinned to the wrong ladder's rung; it is answered again the same way.
  if (session.aiming) session.startRung = next[session.index] ?? null;
  ctl.hooks.onChange();
}

/**
 * Re-aim a live placement's rung at the mark being drawn (gated by {@link MARK_FITS}).
 * The gesture's start point is routinely not on the thing the mark is about; the mark's
 * box says it better, and while it is drawn, so this runs on every move. On a tablet
 * there is no wheel and palm rejection hides the panel, so drawing a little bigger or
 * smaller is the only adjustment a pen can make.
 *
 * Left alone: a hover (no mark yet), a selection (ink already belonging somewhere), a
 * segment (its two ends are answered one at a time), and a rung the user chose.
 * Where the mark fits nothing well ({@link MARK_FIT_MIN}) the old answer stands.
 */
export function fitAttachToMark(ctl: ControllerState): void {
  const session = ctl.attach;
  if (!marksFit(ctl) || !session || !ctl.draft) return;
  if (session.hovering || session.selection || session.aiming || ctl.attachChoice) return;
  // Joining a mark: the whole mark is fitted at the commit ({@link landingRung}).
  if (session.rungs[session.index]?.mark) return;
  const mark = bounds(ctl.draft);
  session.index = bestFitRungIndex(
    session.rungs,
    markSoFar(ctl, mark),
    unchosenRung(ctl, session.rungs),
  );
}

/** Whether a mark's geometry gets to choose its rung: {@link MARK_FITS} and the
 *  user's {@link setAttachAuto}, since a fit is a guess. */
export function marksFit(ctl: ControllerState): boolean {
  return ctl.markFits && ctl.attachAuto;
}

/** The box the fit reads: this stroke's, widened to the whole run it continues. */
export function markSoFar(ctl: ControllerState, mark: Bounds): Bounds {
  return ctl.run ? spanBoth(ctl.run.bounds, mark) : mark;
}

/** Whether a freehand stroke at `pt` continues the open run: same tool, within
 *  {@link RUN_GAP_MS} and {@link RUN_REACH}. A rung the wheel chose does not end it: the
 *  run goes where the wheel says, as one mark ({@link runHomeOps}).
 *
 *  Not gated on {@link marksFit}: which strokes are one mark is a fact about the ink, not
 *  a guess about what it belongs to, and handwriting reads the run. Gated, a word written
 *  with the guess off was read a letter at a time, which reads as nothing. The callers
 *  whose business is the guess ask {@link marksFit} themselves. */
export function continuesRun(ctl: ControllerState, pt: Point): boolean {
  const run = ctl.run;
  if (!run) return false;
  if (run.tool !== ctl.tool) return false;
  if (performance.now() - run.at > RUN_GAP_MS) return false;
  return within(run.bounds, pt, RUN_REACH);
}

/**
 * Fold a freshly placed freehand stroke into the run, opening one if needed. `page` is
 * the shape as drawn, before {@link attachDraft} rewrote its transform into frame space.
 */
export function noteRun(ctl: ControllerState, page: Shape, frameId: string | null): void {
  const mark = bounds(page);
  ctl.run =
    ctl.run && ctl.run.tool === ctl.tool
      ? {
          ...ctl.run,
          ids: [...ctl.run.ids, page.id],
          bounds: spanBoth(ctl.run.bounds, mark),
          at: performance.now(),
          frameId,
        }
      : { tool: ctl.tool, ids: [page.id], bounds: mark, at: performance.now(), frameId };
}

/**
 * Ops moving the run's earlier strokes onto `frameId`, so a mark drawn in several lifts
 * never ends up half on a control and half on the window. Empty unless the new stroke
 * landed somewhere else. Ink does not move; transforms are converted like
 * {@link attachToReferenceFrame}. The one place ink is re-homed after commit, and not an
 * exception to {@link commitAdd}'s rule: a run is the span before the user moves on.
 */
export function runHomeOps(
  ctl: ControllerState,
  frameId: string | null,
): { ops: PutOp[]; undo: FieldPatch[] } {
  const run = ctl.run;
  if (!run || run.frameId === frameId) return { ops: [], undo: [] };
  // Undo and the eraser reach back into a run's strokes; a run holds ids so this can notice.
  const ids = run.ids.filter((id) => ctl.scene.get(id) && !ctl.scene.get(id)!.deleted);
  if (ids.length === 0) return { ops: [], undo: [] };
  return homeOps(ctl, ids, frameId, ANCHOR_INHERITANCE);
}

/** Where an aiming session lands on a fresh ladder: the standing answer, floored at the
 *  depth the first end settled at ({@link AttachSession.carryDepth}), clamped to the ladder. */
export function aimedRungIndex(
  ctl: ControllerState,
  session: AttachSession,
  rungs: AttachRung[],
): number {
  const index = rungIndexFor(ctl, rungs);
  if (session.carryDepth === null) return index;
  return Math.max(index, Math.min(session.carryDepth, rungs.length - 1));
}

/**
 * The ladder a deliberate change of rung should act on, or `null` where the session's
 * own is right. Two sessions let their ladder lag the pointer and must be caught up first,
 * or the panel names one thing and the release does another: the leave grace
 * ({@link ATTACH_LEAVE_SLOP}), and a selection, whose ladder never follows the pointer.
 * Never mid-stroke: a shape belongs to where it started.
 */
export function ladderToAdopt(ctl: ControllerState, session: AttachSession): AttachRung[] | null {
  if (session.selection) return ctl.heldLadder ?? ctl.ladder;
  return session.aiming ? ctl.heldLadder : null;
}

/**
 * Walk the ladder: `delta` positive inward, negative outward. Clamped at both ends
 * rather than wrapping. During a placement this only chooses; the attachment happens on
 * commit and the session ends there ({@link AttachPhase}). For a selection the release
 * applies it as one undoable action.
 */
export function stepAttachRung(ctl: ControllerState, delta: number): void {
  const session = ctl.attach;
  if (!session || delta === 0 || !choosesRung(ctl.tool)) return;
  // A roll acts on where the pointer is now, never a ladder it has left ({@link ladderToAdopt}).
  const fresh = ladderToAdopt(ctl, session);
  // What the panel says right now, which a release has to honour if it changes.
  const was = session.rungs[session.index] ?? null;
  let adopted = false;
  if (fresh) {
    ctl.ladder = fresh;
    ctl.heldLadder = null;
    ctl.attachLeftAt = null;
    const at = aimedRungIndex(ctl, session, fresh);
    adopted = at !== session.index || !sameLadders(fresh, session.rungs);
    session.index = at;
    session.rungs = fresh;
  }
  const next = Math.min(session.rungs.length - 1, Math.max(0, session.index + delta));
  const walked = next !== session.index;
  session.index = next;
  const now = session.rungs[next] ?? null;
  // Anything that changed what the panel names is a step, and a selection's release
  // applies exactly that. Adopting the ladder can be the whole change on its own.
  if (was !== now && (!was || !now || !sameRung(was, now))) session.stepped = true;
  declineRun(ctl, was, now);
  // A roll that had nowhere to go must still look like one, or the wheel reads as not
  // wired up rather than a ladder with an end.
  if (!walked && !adopted) {
    keepAttachLadder(ctl);
    return;
  }
  if (walked) {
    // The wheel and the panel are the only things that say which rung, and the only
    // place a depth is named. Adoption is not that: it landed because of a depth already
    // asked for, and re-recording would let a shallow ladder forget it.
    ctl.attachChoice = { rungs: session.rungs, index: next, depth: next };
    // A far end aimed by hand no longer follows its first end; the standing choice
    // carries it from here.
    session.carryDepth = null;
  }
  // Worth showing for a moment even on the default.
  ctl.attachStepAt = performance.now();
  ctl.hooks.onChange();
}

/**
 * Walking off the open mark is "not that ink": the run it offered ends here, so the stroke
 * stands on its own and the ink already down is left where it is. Decided at the step,
 * since a carried choice re-records itself on every ladder and would otherwise read as a
 * walk-off on every stroke after it. Walking back onto a mark joins it again
 * ({@link landingRung}).
 */
function declineRun(ctl: ControllerState, was: AttachRung | null, now: AttachRung | null): void {
  const run = ctl.run;
  if (!run || !was?.mark?.open || (now && sameRung(was, now))) return;
  if (was.mark.ids.some((id) => run.ids.includes(id))) ctl.run = null;
}

/**
 * Take back the standing answer and let the guessing have the ladder again: the wheel's
 * undo. A chosen rung is deliberately hard to shake off ({@link attachChoice}), so this
 * is the only way short of picking a tool that places nothing. Applied to the session in
 * hand too, since the ladder on screen is the one the user means; for held ink that
 * re-homes on release if the rung moved.
 */
export function resetAttachRung(ctl: ControllerState): void {
  ctl.attachChoice = null;
  const session = ctl.attach;
  if (session) {
    const was = session.rungs[session.index] ?? null;
    // No choice left to protect, so the ladder under the pointer is the honest one again.
    const fresh = ladderToAdopt(ctl, session);
    if (fresh) {
      ctl.ladder = fresh;
      ctl.heldLadder = null;
      ctl.attachLeftAt = null;
      session.rungs = fresh;
    }
    session.index = session.aiming
      ? aimedRungIndex(ctl, session, session.rungs)
      : rungIndexFor(ctl, session.rungs);
    // Straight away: the point is watching the guess take over.
    fitAttachToMark(ctl);
    const now = session.rungs[session.index] ?? null;
    if (was !== now && (!was || !now || !sameRung(was, now))) session.stepped = true;
  }
  // Worth a look even when nothing changed, like a clamped roll.
  ctl.attachStepAt = performance.now();
  ctl.hooks.onChange();
}

/** What the outline and the rung panel draw, or `null`. Live even while
 *  {@link AttachState.shown} is false: that flag is about the chrome, and the wheel must
 *  still be able to bring it back. */
export function attachState(ctl: ControllerState): AttachState | null {
  const session = ctl.attach;
  if (!session) return null;
  return {
    rungs: session.rungs,
    index: session.index,
    phase: session.selection ? "selection" : session.hovering ? "hover" : "drawing",
    shown: attachWorthShowing(ctl, session),
    startRung: session.startRung,
    mark: runMark(ctl, session),
    writing: writingGroup(ctl, session),
    panel: panelWorthShowing(ctl),
  };
}

/**
 * Whether the Highlighter is over writing in the picture it can band. The reader is asked
 * on hover ({@link aimBandAt}), so this is known before anything is drawn. A band always
 * belongs to the element whose writing it is laid on, so the tool guesses its rung whether
 * or not {@link setAttachAuto} is on ({@link unchosenRung}). A text node in the drawing is
 * no element: its band lands on the node's own frame.
 */
function overWriting(ctl: ControllerState): boolean {
  return ctl.tool === "highlighter" && ctl.bandAim !== null && !ctl.bandAim.node;
}

/**
 * Whether the RUNG PANEL is part of what the ladder is saying, where
 * {@link attachWorthShowing} says whether the outline is ({@link AttachState.panel}).
 *
 * ⚠️ Only a rung the USER asked for is named: one they chose ({@link attachChoice}), or
 * one the linger is still confirming after a step or a reset. Everything else is a guess —
 * the tool's default ({@link unchosenRung}), a mark's own fit ({@link fitAttachToMark}), the
 * element a Highlighter's reader found ({@link overWriting}) — and a guess is drawn, never
 * named: its outline already says which thing it is, and a panel spelling it out is chrome
 * that follows the pointer. Measuring against the default alone was not enough: the fit
 * re-aims a live gesture at whatever it best fits, so an ellipse drawn round a button put
 * the panel up mid-drag for a rung nobody had picked.
 */
function panelWorthShowing(ctl: ControllerState): boolean {
  if (ctl.attachChoice) return true;
  return ctl.attachStepAt !== null && performance.now() - ctl.attachStepAt <= ATTACH_LINGER_MS;
}

/**
 * The mark the shape is joining as a box to outline, or `null`: the mark rung in effect,
 * widened to the ink in hand while one is drawn. Writing joined by a freehand tool is not
 * boxed — it wears an underline instead ({@link writingGroup}), because growing a word is
 * a different act from hanging a shape off ink. Held ink joins nothing.
 */
export function runMark(ctl: ControllerState, session: AttachSession): Bounds | null {
  if (session.selection) return null;
  const rung = session.rungs[session.index];
  if (!rung?.mark || (rung.mark.writing && writes(ctl.tool))) return null;
  const box = rectBounds(rung.rect);
  return !session.hovering && ctl.draft ? spanBoth(box, bounds(ctl.draft)) : box;
}

/**
 * The group of writing a freehand stroke here joins, as the underline that says so: from
 * the ink's left edge to {@link RUN_REACH} past its right, at {@link UNDERLINE_DROP} under
 * it. `maxY` is the line itself, not the ink's bottom, because the line IS the group's
 * floor ({@link writingZone}) — a surface that padded it by its own number would draw a
 * promise the grouping does not keep.
 */
export function writingGroup(ctl: ControllerState, session: AttachSession): Bounds | null {
  if (session.selection || !writes(ctl.tool)) return null;
  const group = groupJoined(session);
  if (!group) return null;
  const draft = !session.hovering && ctl.draft?.type === "stroke" ? bounds(ctl.draft) : null;
  const box = draft ? spanBoth(group, draft) : group;
  return { ...box, maxX: box.maxX + RUN_REACH, maxY: box.maxY + UNDERLINE_DROP };
}

/**
 * The writing a stroke here becomes part of: the mark rung the wheel is on, or failing
 * that the nearest one on the ladder. Not {@link ControllerState.run}, which is near in
 * every direction and so can hold two lines at once; a group is the ink beside the pen,
 * and the marks were clustered by the rule the underline draws.
 *
 * Whatever rung is chosen: which strokes are one mark is a fact about the ink, not a guess
 * about what it belongs to, so a pen over a word is told it can write there either way.
 */
function groupJoined(session: AttachSession): Bounds | null {
  const rung = session.rungs[session.index];
  if (rung?.mark?.writing) return rectBounds(rung.rect);
  // Nearest last ({@link nearbyMarks}).
  const under = session.rungs.filter((r) => r.mark?.writing);
  return under.length > 0 ? rectBounds(under[under.length - 1]!.rect) : null;
}

function containsBounds(rect: FrameRect, b: Bounds): boolean {
  const slack = 2;
  return (
    b.minX >= rect.x - slack &&
    b.minY >= rect.y - slack &&
    b.maxX <= rect.x + rect.w + slack &&
    b.maxY <= rect.y + rect.h + slack
  );
}

function rectBounds(rect: FrameRect): Bounds {
  return { minX: rect.x, minY: rect.y, maxX: rect.x + rect.w, maxY: rect.y + rect.h };
}

function boundsRect(b: Bounds): FrameRect {
  return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
}

/**
 * The surface's ladder with the ink near `at` hung below it, nearest last: a mark is the
 * deepest thing a shape can belong to, and the wheel reaches it the way it reaches a
 * button. The run in progress, when a stroke here would continue it, is the one rung
 * marked `open`, which is where the default lands ({@link defaultRungIndex}).
 */
export function withMarks(ctl: ControllerState, rungs: AttachRung[], at: Point | null): AttachRung[] {
  if (!at || !placesShape(ctl.tool)) return rungs;
  const marks = nearbyMarks(ctl, at);
  if (marks.length === 0) return rungs;
  const run = ctl.run;
  const continuing =
    !!run && marksFit(ctl) && run.tool === ctl.tool && performance.now() - run.at <= RUN_GAP_MS && within(run.bounds, at, RUN_REACH);
  return [
    ...rungs,
    ...marks.map(({ ids, box, writing }) => {
      const open = continuing && ids.some((id) => run!.ids.includes(id));
      const first = ctl.scene.get(ids[0]!);
      const mark: MarkRung = { ids, frameId: first?.parentId ?? null, open, writing };
      return {
        target: null,
        kind: "mark" as const,
        name: ids.length === 1 ? "Drawing, 1 mark" : `Drawing, ${ids.length} marks`,
        role: null,
        rect: boundsRect(box),
        mark,
      };
    }),
  ];
}

/**
 * The ink a gesture has hold of. It is what the wheel would be re-homing, so it is no rung
 * to re-home onto: a mark offered while it moves would attach the selection to itself.
 */
export function heldIds(ctl: ControllerState): readonly string[] {
  if (ctl.attach?.selection) return ctl.attach.selection;
  if (ctl.xform) return ctl.xform.ids;
  return ctl.spanDrag ? [ctl.spanDrag.id] : [];
}

/**
 * The marks within reach of `at`. All the ink is gathered first, so a mark is whole and a
 * word is offered as the word, never as the letters under the pen. Farthest first, so the
 * nearest is the deepest rung; at most {@link MARKS_OFFERED}.
 */
function nearbyMarks(ctl: ControllerState, at: Point): Mark[] {
  const held = heldIds(ctl);
  return marks(ctl.scene)
    .filter((mark) => !mark.ids.some((id) => held.includes(id)))
    // Writing is offered where it grows ({@link writingZone}); anything else all round.
    .filter((mark) =>
      mark.writing ? within(writingZone(mark.box, mark.tall), at, 0) : within(mark.box, at, RUN_REACH),
    )
    .sort((a, b) => distanceToRect(at, boundsRect(b.box)) - distanceToRect(at, boundsRect(a.box)))
    .slice(-MARKS_OFFERED);
}

/** Whether the run is still open to another stroke ({@link RUN_GAP_MS}), which is how
 *  long its outline is worth a frame. */
export function runOpen(ctl: ControllerState): boolean {
  return ctl.run !== null && marksFit(ctl) && performance.now() - ctl.run.at <= RUN_GAP_MS;
}

/**
 * Whether the ladder is saying something: a rung the user chose or just moved, a
 * control the guessing picked inside the window, or a hovering pen's offer.
 *
 * Held ink says nothing until the wheel moves it off the rung it is already on: the panel
 * confirming where ink already lives is chrome over every drag. Only a pen is shown an
 * offer, since only it hovers; a finger's panel would be permanent chrome. A pen's offer
 * stands down on {@link ATTACH_HOVER_MS}, since a stylus out of range reports nothing.
 *
 * The quiet rung is the window ({@link windowRungIndex}), not the tool's default:
 * measuring against the default silenced a depth-first tool's whole ladder, and the end
 * being aimed is where the user most needs to see the answer. It is the quiet rung for
 * every instrument: a pen or finger drawing on it used to keep the panel up for the whole
 * of a stroke, which on a tablet is a corner of chrome over every drawing.
 *
 * Ink joining other ink says nothing: what it would do is already drawn — the run's
 * outline ({@link runMark}), the underline under a word ({@link writingGroup}) — so the
 * panel would only name it again. Those two ride {@link AttachState} on their own and are
 * NOT gated on this: a surface that hid them with the panel would leave the cluster with
 * no feedback at all, which is the reason the panel may go quiet here.
 *
 * This is the outline's flag. Whether the panel comes with it is a second question
 * ({@link panelWorthShowing}): a rung nobody chose is outlined and not named.
 */
export function attachWorthShowing(ctl: ControllerState, session: AttachSession): boolean {
  if (session.selection) return session.stepped;
  const lingering = ctl.attachStepAt !== null && performance.now() - ctl.attachStepAt <= ATTACH_LINGER_MS;
  if (session.rungs[session.index]?.mark) return lingering;
  // The source needs no frame — ink there stays put by being top-level ({@link AttachRung.target})
  // — and nobody chose it, so there is nothing to confirm. A hovering pen shown its offer
  // regardless is what drew a border round the whole screen, and named it "Screen", in the
  // moment before a Highlighter's reader answered.
  if (!session.rungs[session.index]?.target && !ctl.attachChoice) return lingering;
  if (session.hovering && session.instrument === "pen" && penFresh(ctl)) return true;
  if (session.index !== quietRung(ctl, session.rungs)) return true;
  return lingering;
}

/**
 * The rung a ladder lands on when the user has said nothing: the guess
 * ({@link defaultRungIndex}) with {@link setAttachAuto} on, the source with it off.
 *
 * A Highlighter over writing guesses either way ({@link overWriting}): a band is laid on an
 * element's words and belongs to that element, so leaving it top-level would file ink that
 * is plainly about a paragraph against the screen.
 */
export function unchosenRung(ctl: ControllerState, rungs: AttachRung[]): number {
  // Writing under the pointer names its own block ({@link TextRun.ownerRect}), and that is
  // the rung, not whatever sits deepest there: a file-link chip in the middle of a paragraph
  // is a word of it, and a band over it takes the paragraph. Without this the outline jumps
  // to the chip on hover and back to the paragraph the moment a sweep starts.
  const owner = overWriting(ctl) ? ctl.bandAim?.run.ownerRect : undefined;
  const named = owner ? rungForBox(rungs, owner) : -1;
  if (named >= 0) return named;
  return ctl.attachAuto || overWriting(ctl) ? defaultRungIndex(rungs, ctl.tool) : SOURCE_RUNG;
}

/**
 * The rung that says nothing worth showing ({@link attachWorthShowing}): the window with
 * guessing on, the source with it off, where every rung above it is something the
 * user said and worth confirming.
 */
export function quietRung(ctl: ControllerState, rungs: AttachRung[]): number {
  return ctl.attachAuto || overWriting(ctl) ? windowRungIndex(rungs) : SOURCE_RUNG;
}

/** Whether a pen has been over the surface recently enough for its offer to still be up. */
export function penFresh(ctl: ControllerState): boolean {
  return ctl.penAt !== null && performance.now() - ctl.penAt <= ATTACH_HOVER_MS;
}

/**
 * The user is working the panel: keep it on screen. A slow swipe must not have the
 * panel vanish from under the hand. Rides the same linger a step does.
 */
export function keepAttachLadder(ctl: ControllerState): void {
  const session = ctl.attach;
  if (!session) return;
  // Only a repaint when it was hidden: this arrives on every move of a swipe.
  const was = attachWorthShowing(ctl, session);
  ctl.attachStepAt = performance.now();
  if (!was) ctl.hooks.onChange();
}

/** Bind `shape` to the rung in effect in the op that creates it, so no moment exists
 *  where it is unattached. Unchanged for the source rung or without a session. */
export function attachDraft(ctl: ControllerState, shape: Shape): Shape {
  const session = ctl.attach;
  if (!session) return shape;
  const rung = landingRung(ctl, session, shape);
  // A segment aimed end by end pins each to its own rung. One read out of a freehand
  // stroke was drawn as one mark, so both ends belong where the stroke does.
  if (shape.type === "arrow") {
    return pinEnds(ctl, shape, session.aiming ? session.startRung : rung, rung);
  }
  const frameId = rung?.target ? frameForRung(ctl, rung) : null;
  if (!frameId) return shape;
  return {
    ...shape,
    transform: toFrameLocal(frameAsShown(ctl, frameId), ANCHOR_INHERITANCE, shape.transform),
    parentId: frameId,
    transformInheritance: { ...ANCHOR_INHERITANCE },
  };
}

/**
 * The frame as this surface is showing it: the live pose the world last reported where one
 * is in effect, else the stored one. A shape is drawn against the picture, and the picture
 * is where the live pose says the frame is; converting through the stored pose while a
 * scroll's live pose stands would file the ink at the old offset and let the next frame
 * of motion carry it away.
 */
export function frameAsShown(ctl: ControllerState, frameId: string): ReferenceFrame {
  const frame = ctl.scene.getFrame(frameId)!;
  const live = ctl.scene.livePoseOf(frameId);
  return live ? { ...frame, pose: live } : frame;
}

/**
 * The thing the shape lands on. A mark rung is ink, which belongs to a thing itself, so
 * landing on one means joining that ink: a stroke makes the mark its run, so the earlier
 * ink re-homes with it ({@link runHomeOps}), and the whole mark is fitted to the ladder's
 * things ({@link bestFitRungIndex}), falling back to where the ink already was.
 */
function landingRung(ctl: ControllerState, session: AttachSession, shape: Shape): AttachRung | null {
  const rung = session.rungs[session.index] ?? null;
  if (rung?.mark && shape.type === "stroke" && writes(ctl.tool)) {
    const mark = rung.mark;
    const own = ctl.run?.ids.some((id) => mark.ids.includes(id)) ?? false;
    if (!own) {
      ctl.run = {
        tool: ctl.tool,
        ids: [...mark.ids],
        bounds: rectBounds(rung.rect),
        at: performance.now(),
        frameId: mark.frameId,
      };
    }
  }
  return rungOver(ctl, session, bounds(shape));
}

/** The rung something laid over `over` lands on: the one in effect, or for a mark rung the
 *  thing that fits the mark joined with it best. */
function rungOver(ctl: ControllerState, session: AttachSession, over: Bounds): AttachRung | null {
  const rung = session.rungs[session.index] ?? null;
  if (!rung?.mark) return rung;
  const mark = rung.mark;
  const things = session.rungs.filter((r) => !r.mark);
  const carrier = mark.frameId ? ctl.scene.targetFrameOf(mark.frameId) : null;
  const on = carrier ? (ctl.scene.getFrame(carrier)?.target ?? null) : null;
  let fallback = on ? things.findIndex((r) => r.target && sameTarget(r.target, on)) : -1;
  if (fallback < 0) fallback = mark.frameId === null ? SOURCE_RUNG : defaultRungIndex(things, ctl.tool);
  const whole = spanBoth(rectBounds(rung.rect), over);
  const index = marksFit(ctl) ? bestFitRungIndex(things, whole, fallback) : fallback;
  return things[index] ?? null;
}

/** The frame something laid over `over` belongs to under the gesture's session, created if it
 *  is the first thing on it; `null` for the page. What a comment's pin goes on. */
export function frameOver(ctl: ControllerState, over: Bounds): string | null {
  const session = ctl.attach;
  if (!session) return null;
  // An area marked out is about the deepest thing that holds all of it, unless the wheel
  // said otherwise: the press's guess is only about the point it started on.
  if (!session.stepped && over.maxX > over.minX) {
    for (let i = session.rungs.length - 1; i >= 0; i--) {
      const r = session.rungs[i]!;
      if (!r.mark && containsBounds(r.rect, over)) {
        session.index = i;
        break;
      }
    }
  }
  const rung = rungOver(ctl, session, over);
  return rung?.target ? frameForRung(ctl, rung) : null;
}

/**
 * Pin an arrow's two ends, each to its own rung. The one shape whose ends mean different
 * things, so it uses endpoint anchors rather than a whole-shape binding (see `EndpointAnchor`).
 */
export function pinEnds(
  ctl: ControllerState,
  shape: Shape,
  start: AttachRung | null,
  end: AttachRung | null,
): Shape {
  const g = shape.geometry as SegmentGeometry;
  const pageA = applyTransform(shape.transform, g.a.x, g.a.y);
  const pageB = applyTransform(shape.transform, g.b.x, g.b.y);
  const a = pinnedEnd(ctl, start, pageA);
  const b = pinnedEnd(ctl, end, pageB);
  if (!a && !b) return shape;
  // An anchored segment is placed by its ends, so its geometry becomes page-space under
  // an identity transform, the fallback an unpinned end is drawn from.
  return {
    ...shape,
    transform: [...IDENTITY_TRANSFORM],
    geometry: copySpan({ a: pageA, b: pageB, curve: g.curve }),
    parentId: null,
    transformInheritance: { ...GROUP_INHERITANCE },
    anchors: normalizeAnchors({ a, b }),
  };
}

/** One end's anchor: a point in its target's base box, so it keeps meaning the same
 *  spot as the target moves and grows. `null` for the source rung. */
export function pinnedEnd(
  ctl: ControllerState,
  rung: AttachRung | null,
  page: Point,
): EndpointAnchor | null {
  if (!rung?.target) return null;
  const frameId = frameForRung(ctl, rung);
  if (!frameId) return null;
  const at = ctl.scene.toFrameBasePoint(frameId, page);
  return at ? { frameId, at: { x: at.x, y: at.y } } : null;
}

/** The frame following this rung's target, created if this is the first attachment.
 *  Frames are shared: twenty shapes on one window land on one frame. */
export function frameForRung(ctl: ControllerState, rung: AttachRung): string | null {
  const target = rung.target;
  if (!target) return null;
  const existing = ctl.scene.frameForTarget(target);
  if (existing) return existing.id;
  // A remembered rect, from the last screen walk; see {@link correctAnchor}.
  const size: FrameSize = { w: rung.rect.w, h: rung.rect.h };
  ctl.frameSeq += 1;
  const id = `${ctl.hooks.author}:frame:${ctl.frameSeq}`;
  commit(ctl, [
    {
      kind: "frame",
      id,
      stamp: ctl.clock.tick(),
      fields: {
        pose: targetFramePose(size, rung.rect),
        size,
        pivot: { ...TARGET_PIVOT },
        target: { ...target },
        deleted: false,
      },
    },
  ]);
  // Only frames minted here: the peer that guessed is the one that corrects, so two
  // surfaces never both rewrite the same ink.
  ctl.provisionalFrames.add(id);
  return id;
}

/**
 * Which rung is in effect on a freshly resolved ladder: the standing answer carried
 * onto it, or the default ({@link carriedRungIndex}). Also writes the answer back, so
 * new ladders aren't measured against a rung the pointer left long ago. The depth never
 * comes down here; it can go up when the chosen rung itself is found deeper.
 */
export function rungIndexFor(ctl: ControllerState, rungs: AttachRung[]): number {
  const index = carriedRungIndex(ctl.attachChoice, rungs, unchosenRung(ctl, rungs));
  if (ctl.attachChoice) {
    ctl.attachChoice = { rungs, index, depth: Math.max(ctl.attachChoice.depth, index) };
  }
  return index;
}

/**
 * Whether a newly resolved ladder should be refused because the pointer has only just
 * stepped off the chosen rung ({@link ATTACH_LEAVE_SLOP}). The whole ladder is held
 * because a press reads `ctl.ladder`.
 */
export function holdsChoice(ctl: ControllerState, next: AttachRung[]): boolean {
  const choice = ctl.attachChoice;
  const held = choice?.rungs[choice.index];
  // The source rung is on every ladder; nothing to lose.
  if (!held?.target) return false;
  if (next.some((r) => sameRung(r, held))) {
    ctl.attachLeftAt = null;
    return false;
  }
  const at = ctl.attachAt;
  if (!at) return false;
  if (ctl.attachLeftAt === null) ctl.attachLeftAt = performance.now();
  const beside = distanceToRect(at, held.rect) <= ATTACH_LEAVE_SLOP;
  const briefly = performance.now() - ctl.attachLeftAt <= ATTACH_LEAVE_MS;
  return beside || briefly;
}

/** Open a session for the gesture starting now, on the rung already in effect. An arrow
 *  captures the rung its first end is on. */
export function beginAttachSession(ctl: ControllerState): void {
  const rungs = ctl.ladder;
  if (!rungs) {
    ctl.attach = null;
    return;
  }
  const index = rungIndexFor(ctl, rungs);
  // Both segment tools make one `arrow` shape with two ends worth pinning separately.
  const segment = ctl.tool === "arrow" || ctl.tool === "line";
  ctl.attach = {
    rungs,
    index,
    hovering: false,
    aiming: segment,
    startRung: segment ? (rungs[index] ?? null) : null,
    carryDepth: segment ? index : null,
    selection: null,
    stepped: false,
    instrument: ctl.instrument,
    readEnd: null,
  };
}

/**
 * A held freehand stroke has just been read as an arrow or line: its two ends can now
 * belong to different things, so aim the far end as the Arrow tool would. The first end
 * keeps the answer the stroke had; the far end takes the ladder where the shape's `b`
 * points (`ladderAt`, else the stroke's own), floored at the first end's depth, and the
 * wheel walks it from here. The pen moving on undoes all of this ({@link unaimReadEnd}).
 */
export function aimReadEnd(ctl: ControllerState, shape: Shape): void {
  const session = ctl.attach;
  if (!session || session.hovering || session.selection || session.aiming) return;
  if (shape.type !== "arrow") return;
  session.readEnd = {
    rungs: session.rungs,
    index: session.index,
    choice: ctl.attachChoice,
    ladder: ctl.ladder,
    heldLadder: ctl.heldLadder,
  };
  // As a thing, never a mark: an end pins to a target (see {@link pinnedEnd}).
  const start = landingRung(ctl, session, shape);
  const depth = start ? session.rungs.indexOf(start) : -1;
  session.aiming = true;
  session.startRung = start;
  session.carryDepth = depth >= 0 ? depth : session.index;
  const g = shape.geometry as SegmentGeometry;
  const b = applyTransform(shape.transform, g.b.x, g.b.y);
  const far = ctl.hooks.ladderAt?.(b.x, b.y) ?? null;
  const next = far && far.length > 0 ? withMarks(ctl, far, b) : null;
  if (next) {
    ctl.ladder = next;
    ctl.heldLadder = null;
    session.rungs = next;
  }
  session.index = aimedRungIndex(ctl, session, session.rungs);
  ctl.hooks.onChange();
}

/** The stroke is ink again: one answer, the one it had before it was read. */
export function unaimReadEnd(ctl: ControllerState): void {
  const session = ctl.attach;
  const was = session?.readEnd;
  if (!session || !was) return;
  session.readEnd = null;
  session.aiming = false;
  session.startRung = null;
  session.carryDepth = null;
  session.rungs = was.rungs;
  session.index = was.index;
  ctl.attachChoice = was.choice;
  ctl.ladder = was.ladder;
  ctl.heldLadder = was.heldLadder;
  ctl.hooks.onChange();
}

/** Offer a rung for the shape not yet drawn. Only for a tool that places something; an
 *  outline offering to bind ink while erasing describes a decision nobody is making. */
export function openHoverSession(ctl: ControllerState): void {
  const rungs = ctl.ladder;
  if (!rungs || !placesShape(ctl.tool)) {
    if (ctl.attach?.hovering) ctl.attach = null;
    return;
  }
  const before = ctl.attach?.hovering ? ctl.attach : null;
  const index = rungIndexFor(ctl, rungs);
  // The instrument is part of "the same offer": it decides whether this one is on screen.
  const same =
    !!before &&
    before.index === index &&
    before.instrument === ctl.instrument &&
    sameLadders(before.rungs, rungs);
  ctl.attach = {
    rungs,
    index,
    hovering: true,
    aiming: true,
    startRung: null,
    carryDepth: null,
    selection: null,
    stepped: false,
    // A hovering pen has no wheel, so the panel is its only way to choose, and put up
    // once the tip lands the choice is too late.
    instrument: ctl.instrument,
    readEnd: null,
  };
  // A pointer inside one window re-resolves the same ladder many times a second; taking
  // the rungs but reporting no change avoids a repaint each time.
  if (!same) ctl.hooks.onChange();
}

/**
 * Open a ladder for the held selection under a Select-tool press. Only reachable while
 * the pointer is down on the selection (the wheel is otherwise scroll). The rung starts
 * where the ink already is, and no gesture may change it: a drag is a move, not a re-home.
 */
export function openSelectionSession(ctl: ControllerState): void {
  const ids = [...ctl.selectedIds];
  if (ids.length === 0) return;
  const own = selectionAttachment(ctl);
  // Ask at the target's own middle, not the press or the ink: an underline sits below
  // its text, and either would open the ladder on the window. Top-level ink uses its own
  // middle; the press-point ladder covers a surface that can't answer.
  const where = (own?.target ? targetMiddle(ctl, own.target) : null) ?? selectionMiddle(ctl);
  const rungs = (where && ctl.hooks.ladderAt?.(where.x, where.y)) ?? ctl.ladder;
  if (!rungs || rungs.length === 0) return;
  // The ink's attachment seeds the same carrier a wheeled choice uses, so a later roll
  // enters the ladder by identity or common ancestor. Top-level is an answer too, hence
  // {@link selectionAttachment}'s `{target}` box.
  const at = own
    ? own.target
      ? rungs.findIndex((r) => r.target && sameTarget(r.target, own.target!))
      : 0
    : -1;
  if (at >= 0) ctl.attachChoice = { rungs, index: at, depth: at };
  ctl.attach = {
    rungs,
    index: at >= 0 ? at : rungIndexFor(ctl, rungs),
    hovering: false,
    // Not aiming: held ink is a fact, not a decision in progress, and an outline
    // wandering with the drag would describe a change nobody is making.
    aiming: false,
    startRung: null,
    carryDepth: null,
    selection: ids,
    stepped: false,
    instrument: ctl.instrument,
    readEnd: null,
  };
  ctl.hooks.onChange();
}

/** The middle of what a frame follows, in page coordinates, from its live pose. `null`
 *  when nothing is bound to that target. */
export function targetMiddle(ctl: ControllerState, target: FrameTarget): Point | null {
  const frame = ctl.scene.frameForTarget(target);
  if (!frame) return null;
  // `TARGET_PIVOT` is the top-left, so the pose is the corner and its scale the size.
  const { pose, size } = frame;
  return {
    x: pose.x + (size.w * pose.scaleX) / 2,
    y: pose.y + (size.h * pose.scaleY) / 2,
  };
}

/** The middle of the selection in page coordinates, or `null`. */
export function selectionMiddle(ctl: ControllerState): Point | null {
  const shapes = selectedShapes(ctl);
  if (shapes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    const b = bounds(s);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/** What every selected shape is attached to (`{target: null}` for top-level), or `null`
 *  where they disagree or are pinned by their endpoints. Ink in a group on a window is on
 *  that window. */
export function selectionAttachment(ctl: ControllerState): { target: FrameTarget | null } | null {
  let seen: { target: FrameTarget | null } | null = null;
  for (const id of ctl.selectedIds) {
    const stored = ctl.scene.get(id);
    if (!stored) continue;
    if (stored.anchors) return null;
    const carrier = stored.parentId ? ctl.scene.targetFrameOf(stored.parentId) : null;
    const own = (carrier && ctl.scene.getFrame(carrier)?.target) || null;
    if (!seen) seen = { target: own };
    else if (!sameTarget(seen.target, own)) return null;
  }
  return seen;
}

/**
 * End a selection's ladder, applying the rung if the user moved it, as one undoable
 * action. Endpoint-anchored shapes are dropped from the set: a whole-shape binding would
 * fight their anchors. A group held whole goes onto the rung as a group ({@link rehomeHeld}).
 */
export function finishSelectionSession(ctl: ControllerState): void {
  const session = ctl.attach;
  if (!session?.selection) return;
  ctl.attach = null;
  if (session.stepped) {
    const rung = session.rungs[session.index] ?? null;
    const ids = session.selection.filter((id) => {
      const shape = ctl.scene.resolvedShape(id);
      return !!shape && !isEndpointAnchored(shape);
    });
    const target = rung?.target ?? null;
    const current = selectionAttachment(ctl);
    const moved = !current || !sameTarget(current.target, target);
    if (ids.length > 0 && moved) {
      const frameId = target ? frameForRung(ctl, rung!) : null;
      if (!target || frameId) rehomeHeld(ctl, ids, frameId, ANCHOR_INHERITANCE);
    }
  }
  // The seeded rung was the ink's, not an answer about what to draw next.
  ctl.attachChoice = null;
  // The Select tool offers nothing; the next thing drawn is a fresh question.
  openHoverSession(ctl);
  ctl.hooks.onChange();
}

/** End a finished placement's session, falling back to the hovering offer on the same
 *  rung where one was chosen: the shape ended, not the answer. */
export function endAttachSession(ctl: ControllerState): void {
  if (!ctl.attach) return;
  ctl.attach = null;
  openHoverSession(ctl);
  ctl.hooks.onChange();
}
