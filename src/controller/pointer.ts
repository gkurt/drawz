import { type BoxGeometry, isTransient, type Point, type Shape, toStrokePoints } from '#src/model/shapes.ts';
import { applyTransform } from '#src/render/geometry.ts';
import { erases, isBoxPlace, isDragShape, isFreehand, isTapPlace, isTextTool, picksUp, type ToolId } from '#src/tools/tools.ts';
import {
  beginAttachSession,
  continuesRun,
  endAttachSession,
  finishSelectionSession,
  fitAttachToMark,
  frameOver,
  openHoverSession,
  openSelectionSession,
  unaimReadEnd,
} from './attach.ts';
import { askBandAt, bandTo, bandUp, clearBand } from './band.ts';
import { beginCarve, cancelCarve, carveTo, finishCarve } from './carve.ts';
import { commit, commitAdd, commitRead, deletePut, nextId } from './commit.ts';
import { cancelCropDrag, cropDown, endCrop, finishCropDrag, updateCropDrag } from './crop.ts';
import { eraseAt, finishEraseGesture } from './history.ts';
import { placesShape } from './ladder.ts';
import { cancelPivotDrag, updatePivotDrag } from './pivot.ts';
import {
  addCounter,
  addMagnifier,
  addStamp,
  addText,
  type DragMods,
  dragShape,
  dragShapeIsDegenerateFor,
  placeSlop,
  strokeShape,
} from './place.ts';
import { cycleRulerUnit, rulerUnitTagAt } from './ruler.ts';
import {
  deselect,
  finishMarquee,
  grabbableAt,
  hoverAt,
  hoverControl,
  marqueeHover,
  notePoses,
  pinAt,
  selectDown,
  selectedShapes,
  selectionDown,
  selectPlaced,
  selectUp,
  setSelection,
} from './select.ts';
import { emitSpanPreview, spanPut, updateSpanDrag, writesStyle } from './span.ts';
import { type ControllerState, pointerStyleOf } from './state.ts';
import { heldPressure, heldTail, jitterTolerance, landText, LIFT_MS, readRun, snap, SNAP_HOLD_MS, snapShape } from './stroke.ts';
import { markedOut } from './threads.ts';
import { beginMove, emitTransformPreview, updateXform } from './transform.ts';
import type { Instrument } from './types.ts';

/** Take away the copies a cancelled Alt-drag minted, with the undo entry that bore them:
 *  they were never an action of the user's, only the gesture that was called off. */
function dropCopies(ctl: ControllerState, born: string[]): void {
  const top = ctl.undoStack[ctl.undoStack.length - 1];
  if (top && top.length === born.length && top.every((p) => born.includes(p.id))) ctl.undoStack.pop();

  setSelection(
    ctl,
    ctl.selectedIds.filter((id) => !born.includes(id)),
  );
  commit(
    ctl,
    born.map((id) => deletePut(ctl, id, true)),
  );
}

/** The trails' clock: `performance.now()` in seconds, a time base a pointer's painter and a
 *  recorded session of it can share, so a live trail and a replayed one are identical. */
function nowSecs(): number {
  return performance.now() / 1000;
}

export function setTool(ctl: ControllerState, tool: ToolId): void {
  // Reaching for another tool is the end of writing, however the tool was reached for: an
  // open editor would take the keystrokes meant for the new tool, and an empty box left
  // standing behind it is ink nobody put there ({@link ControllerHooks.closeTextEditor}).
  if (tool !== ctl.tool && ctl.textEditing) ctl.hooks.closeTextEditor?.();
  // The selection outlives the tool that made it: its frame is grabbable with the next tool
  // in hand ({@link grabsSelection}), and the first press elsewhere is what puts it away. A
  // gesture in flight does not outlive it — the hand that held it is on the palette.
  // Nothing can act on a selection with no tool in hand, and on a surface that lets clicks
  // through, the frame would be painted over one nobody can press.
  if (tool === 'none' || ctl.xform || ctl.spanDrag || ctl.pivotDrag || ctl.marquee) deselect(ctl);
  // Crop mode is a way of holding the picture, and the hand is now on the palette.
  if (tool !== ctl.tool) endCrop(ctl);
  // Reaching for a tool ends the mark, even the same one: a trip to the palette and back.
  ctl.run = null;
  // The hand that held the pointer's press is now on the palette; record the press as over.
  if (tool !== ctl.tool) releasePointerPress(ctl);
  ctl.tool = tool;
  // A pointer is held in place of a tool, so taking up a tool puts it away.
  if (tool !== 'none' && ctl.pointer) ctl.pointer = null;
  // The outline says what a press would take hold of, so it belongs to the tools whose
  // press takes something ({@link picksUp}) and to no others.
  if (!picksUp(tool)) ctl.hoverIds = [];
  if (!erases(tool) && ctl.eraserAt) {
    ctl.eraserAt = null;
    ctl.hooks.onChange();
  }
  // The hand that was erasing is on the palette: nothing it had taken away is written.
  if (tool !== 'eraser' && ctl.carve) cancelCarve(ctl);
  // Putting the tool down is the one thing that forgets the chosen rung.
  if (!placesShape(tool)) ctl.attachChoice = null;
  // Picking an erasing tool takes the offer away; picking a shape tool makes it on the ladder
  // the pointer was last over, so it doesn't wait for a mouse move.
  if (!ctl.attach || ctl.attach.hovering) {
    const had = ctl.attach !== null;
    ctl.attach = null;
    openHoverSession(ctl);
    // Taking the panel down is a change the surface must hear about.
    if (had && ctl.attach === null) ctl.hooks.onChange();
  }
}

/**
 * Be a pointer, or `null` to stop being one. A pointer is held like a tool: picking one
 * up puts the tool down, and picking a tool up puts the pointer away.
 */
export function setPointer(ctl: ControllerState, kind: string | null): void {
  if (kind === ctl.pointer) return;
  // Swapping pointers or putting one away mid-drag is a hand letting go.
  releasePointerPress(ctl);
  ctl.pointer = kind;
  if (kind) setTool(ctl, 'none');
  ctl.hooks.onChange();
}

/**
 * Whether this gesture belongs to the pointer rather than the document: with a tool in
 * hand a press is ink, and the pointer just goes where the hand goes.
 */
export function pointing(ctl: ControllerState): boolean {
  return ctl.pointer !== null && ctl.tool === 'none';
}

/** End a press the pointer is holding. Both ways out of a gesture land here so neither
 *  leaves a button down that nobody is pressing. */
export function releasePointerPress(ctl: ControllerState): void {
  if (!ctl.pointerPressed) return;
  ctl.pointerPressed = false;
  trace(ctl, 'up', ctl.lastPoint ?? { x: 0, y: 0 });
}

/** `by` says what pressed ({@link instrumentFor} maps a DOM `pointerType`). It decides
 *  only whether the attachment ladder is on screen for this gesture. */
export function pointerDown(
  ctl: ControllerState,
  pt: Point,
  opts?: {
    additive?: boolean;
    secondary?: boolean;
    by?: Instrument;
    taps?: number;
    duplicate?: boolean;
    selecting?: boolean;
  },
): void {
  // The hand alone does nothing, but a hand being a pointer is doing something.
  if (ctl.tool === 'none' && !ctl.pointer) return;
  ctl.instrument = opts?.by ?? 'mouse';
  // Read by {@link beginMove} for the length of this press and no longer: Alt on a handle
  // is the resize's own modifier, and a later move is a different gesture.
  ctl.duplicating = opts?.duplicate ?? false;
  try {
    downFrom(ctl, pt, opts);
  } finally {
    ctl.duplicating = false;
  }
}

function downFrom(
  ctl: ControllerState,
  pt: Point,
  opts?: { additive?: boolean; secondary?: boolean; taps?: number; selecting?: boolean },
): void {
  // The secondary button is the surface's context menu, never a mark.
  if (opts?.secondary) return;
  // A ruler's unit tag: a control on the ruler itself, not on a selection, so the unit is
  // changed where it is written, without first taking hold of the straightedge. Before
  // everything, and whatever tool is in hand: a ruler is an aid, and nobody reaches for the
  // pen to draw on the two characters naming its unit.
  const taggedRuler = rulerUnitTagAt(ctl, pt);
  if (taggedRuler) {
    cycleRulerUnit(ctl, taggedRuler);
    return;
  }
  // Crop mode takes every press on the picture, whatever is in hand; one off it ends the mode
  // and goes on to do what it would have done.
  if (ctl.cropId !== null && cropDown(ctl, pt)) return;
  // A press on a pin may be a click on it, which opens its thread once it is let go of
  // where it landed ({@link ControllerState.pinPress}).
  const pin = opts?.additive ? null : pinAt(ctl, pt);
  ctl.pinPress = pin ? { id: pin.id, at: pt, open: ctl.openNote === pin.id } : null;
  if (ctl.tool === 'select' || opts?.selecting) {
    selectDown(ctl, pt, opts?.additive ?? false, opts?.taps ?? 1);
    // Whatever the press took or put away, it was not a placement: the bar may open.
    ctl.quietSelection = false;
    // Holding ink puts its attachment on the wheel ({@link openSelectionSession}). Only a
    // press that took hold of the selection counts.
    if (ctl.xform || ctl.spanDrag) openSelectionSession(ctl);
    return;
  }
  // A shape is selected the moment it is placed, so its frame is on screen with the tool
  // that drew it still in hand. Held ink answers a press whatever that tool is: the handles
  // adjust it, a grab moves it, a second press opens a text box for writing.
  let putAway = false;
  if (ctl.selectedIds.length > 0) {
    const barOpen = !!ctl.hooks.selectionBar && !ctl.quietSelection;
    if (selectionDown(ctl, pt, opts?.taps ?? 1)) {
      ctl.quietSelection = false;
      if (ctl.xform || ctl.spanDrag) openSelectionSession(ctl);
      return;
    }
    // Anywhere else the press is the selection ending. The gesture still runs from here — a
    // drag draws — but a tool whose whole gesture is the tap places only past a selection it
    // just put down itself, whose bar never opened ({@link isTapPlace}); past one whose bar
    // is open, the press only closes it.
    deselect(ctl);
    if (barOpen && isTapPlace(ctl.tool)) {
      ctl.hooks.onChange();
      return;
    }
    putAway = true;
  }
  // A tool that takes hold of what it makes: a press on a box with the Text tool grabs it
  // to move — and, pressed again, to write in — rather than putting another one down
  // ({@link picksUp}). The Select tool has already had its press, above.
  // A note's pin is taken whatever is in hand: it is the one handle a thread has, and it is
  // small enough that nothing drawn there is lost.
  const grab = grabbableAt(ctl, pt) ?? pinAt(ctl, pt);
  if (grab) {
    setSelection(ctl, [grab.id]);
    beginMove(ctl, selectedShapes(ctl), pt);
    openSelectionSession(ctl);
    ctl.hooks.onChange();
    return;
  }
  // A comment is no mark: the gesture says where its pin goes, a point or an area, and the
  // surface asks what it says once it is let go ({@link placeComment}).
  // A tap that put a note away only closes it; a drag still marks out an area.
  if (ctl.tool === 'comment') {
    beginAttachSession(ctl);
    ctl.commentDrag = { start: pt, cur: pt, putAway };
    ctl.hooks.onChange();
    return;
  }
  if (isTapPlace(ctl.tool)) {
    beginAttachSession(ctl);
    if (isBoxPlace(ctl.tool)) {
      // Which of the tool's two placements this is depends on what the hand does next: a
      // tap puts the thing down where it lands at its own size, a drag marks out a box it
      // is fitted into. Nothing is placed until the release says which
      // ({@link dragShapeIsDegenerateFor}).
      ctl.dragStart = pt;
      ctl.dragRatio = null;
      return;
    }
    selectPlaced(ctl, ctl.tool === 'stamp' ? addStamp(ctl, pt.x, pt.y) : addCounter(ctl, pt.x, pt.y));
    return;
  }
  if (ctl.tool === 'deleter') {
    ctl.eraseGesture = new Set();
    ctl.erasedCounterNs = [];
    ctl.eraserAt = pt;
    eraseAt(ctl, pt);
    ctl.hooks.onChange();
    return;
  }
  if (ctl.tool === 'eraser') {
    ctl.eraserAt = pt;
    beginCarve(ctl, pt);
    ctl.hooks.onChange();
    return;
  }
  if (pointing(ctl)) {
    ctl.pointerPressed = true;
    ctl.localPointerColor = ctl.palette.color;
    trace(ctl, 'down', pt);
    emitPointer(ctl, pt);
    ctl.hooks.onChange();
    return;
  }
  if (isFreehand(ctl.tool)) {
    // Decided at the start point only: testing as the stroke grows would let a run join
    // and leave mid-gesture, moving the outline under the pen.
    if (!continuesRun(ctl, pt)) ctl.run = null;
    beginAttachSession(ctl);
    ctl.strokeId = nextId(ctl);
    // Record the start but render and emit nothing: a lone pointerdown has no
    // trustworthy pressure and would flash a dot. Rendering begins on the first move,
    // which backfills this point's pressure; a tap draws nothing (see pointerUp).
    ctl.strokePoints = [{ x: pt.x, y: pt.y, p: 0.5 }];
    ctl.strokeSent = 0;
    ctl.strokeStart = performance.now();
    ctl.strokeTimes = [0];
    ctl.snapped = null;
    ctl.snapTried = false;
    ctl.strokeStill = { at: ctl.strokeStart, index: 0, x: pt.x, y: pt.y };
    // The Highlighter asks what it is over; writing there turns the stroke into a band.
    askBandAt(ctl, pt);
    return;
  }
  if (isDragShape(ctl.tool)) {
    beginAttachSession(ctl);
    ctl.dragStart = pt;
    ctl.dragRatio = null;
    // No draft yet: a press that has not moved is still a tap, and a tap places nothing.
    // The shape appears on the first move that would leave something behind, the way a
    // freehand stroke's does (see above) — nothing is painted that the release throws away.
    ctl.hooks.onChange();
    return;
  }
}

export function pointerMove(ctl: ControllerState, pt: Point, opts?: DragMods & { fromPivot?: boolean }, before?: readonly Point[]): void {
  // The hand alone does nothing, but a hand being a pointer is doing something.
  if (ctl.tool === 'none' && !ctl.pointer) return;
  // A pin carried is moved, not clicked.
  const press = ctl.pinPress;
  if (press && Math.hypot(pt.x - press.at.x, pt.y - press.at.y) > placeSlop(ctl)) ctl.pinPress = null;
  trace(ctl, 'move', pt);
  emitPointer(ctl, pt);
  // A gesture on the selection frame runs to its end whatever tool started it.
  if (ctl.marquee) {
    ctl.marquee.cur = pt;
    marqueeHover(ctl);
    ctl.hooks.onChange();
    return;
  }
  if (ctl.xform) {
    updateXform(ctl, pt, {
      aspect: opts?.aspect ?? false,
      snap: opts?.snap ?? false,
      fromPivot: opts?.fromPivot ?? false,
    });
    return;
  }
  if (ctl.spanDrag) {
    updateSpanDrag(ctl, pt, { aspect: opts?.aspect ?? false, fromPivot: opts?.fromPivot ?? false });
    return;
  }
  if (ctl.cropDrag) {
    updateCropDrag(ctl, pt);
    return;
  }
  if (ctl.pivotDrag) {
    updatePivotDrag(ctl, pt);
    return;
  }
  if (ctl.commentDrag) {
    ctl.commentDrag.cur = pt;
    ctl.hooks.onChange();
    return;
  }
  // Between gestures the frame's controls light under the pointer, whatever tool is in
  // hand: they take a press with any of them ({@link selectionDown}).
  if (!ctl.strokePoints && !ctl.dragStart && hoverControl(ctl, pt)) ctl.hooks.onChange();
  // And the ink a press would take hold of outlines itself, for the tools that take one
  // ({@link grabbableAt}): any ink for the Select tool, a box for the Text tool.
  if (!ctl.strokePoints && !ctl.dragStart && hoverAt(ctl, pt)) ctl.hooks.onChange();
  if (ctl.tool === 'select') return;
  if (ctl.tool === 'deleter') {
    ctl.eraserAt = pt;
    if (ctl.eraseGesture) eraseAt(ctl, pt);
    ctl.hooks.onChange();
    return;
  }
  if (ctl.tool === 'eraser') {
    ctl.eraserAt = pt;
    if (ctl.carve) carveTo(ctl, pt);
    ctl.hooks.onChange();
    return;
  }
  if (pointing(ctl)) {
    ctl.hooks.onChange();
    return;
  }
  if (ctl.strokePoints && ctl.strokeId) {
    // Backfill the pen-down point's pressure from the first real move (see pointerDown).
    if (ctl.strokePoints.length === 1) ctl.strokePoints[0]!.p = (before?.[0] ?? pt).p ?? 0.5;
    const now = performance.now();
    const at = Math.round(now - ctl.strokeStart);
    // What the pen passed through since the last move, then where it is: a fast stroke's
    // curve, which one sample a frame would cut into straight lines.
    for (const sample of before ?? []) {
      ctl.strokePoints.push(sample);
      ctl.strokeTimes?.push(at);
    }
    ctl.strokePoints.push(pt);
    ctl.strokeTimes?.push(at);
    // A band is not ink: it is not read as a shape, never becomes handwriting, and streams
    // itself. Nothing below applies to one.
    if (bandTo(ctl, pt)) return;
    // A sample is not movement. The pen moved when it left the place it was standing
    // ({@link JITTER_TOL}); only then is the hold over and its reading withdrawn.
    const still = ctl.strokeStill;
    const drift = still ? Math.hypot(pt.x - still.x, pt.y - still.y) : Infinity;
    if (drift > jitterTolerance(pt.p)) {
      ctl.strokeStill = {
        at: now,
        index: ctl.strokePoints.length - 1,
        x: pt.x,
        y: pt.y,
      };
      ctl.snapped = null;
      ctl.snapTried = false;
      unaimReadEnd(ctl);
      // A reading asked for under the hold is withdrawn with it, answered or not.
      if (ctl.heldRead !== null) {
        ctl.heldRead = null;
        ctl.reading = null;
        ctl.heldWord = null;
      }
    }
    // The tidy shape, or the word, stays under the pen while the reading stands; rebuilding
    // the trail would take it off screen a frame after it arrived.
    const shown = ctl.snapped
      ? (ctl.draft ?? snapShape(ctl, ctl.strokeId, ctl.snapped))
      : ctl.heldWord && ctl.draft
        ? ctl.draft
        : strokeShape(ctl, ctl.strokeId, ctl.strokePoints);
    ctl.draft = shown;
    fitAttachToMark(ctl);
    // Peers see the freehand trail either way; the tidy shape reaches them as the
    // committed op, and two previews for one mark would be two marks. The trail goes whole
    // once and then as what it gained, or a long stroke would cost its length every move.
    const from = ctl.strokeSent;
    ctl.hooks.emitProvisional?.({
      id: ctl.strokeId,
      author: ctl.hooks.author,
      ...(from > 0 ? { from, points: toStrokePoints(ctl.strokePoints.slice(from)) } : { points: toStrokePoints(ctl.strokePoints) }),
      color: shown.style.color,
      size: shown.style.size,
    });
    ctl.strokeSent = ctl.strokePoints.length;
    ctl.hooks.onChange();
    return;
  }
  if (ctl.dragStart) {
    const shape = dragShape(ctl, ctl.dragStart, pt, opts);
    // Still within a tap of where it started, and nothing shown yet: show nothing. What is
    // painted and what is placed answer to one predicate ({@link dragShapeIsDegenerateFor}),
    // so no tool can flash a shape its own release would discard. Latched once it is a real
    // drag: dragging back to the start shrinks the shape rather than blinking it away.
    if (!ctl.draft && dragShapeIsDegenerateFor(shape, placeSlop(ctl))) return;
    ctl.draft = shape;
    fitAttachToMark(ctl);
    // Stream the whole draft so peers preview it live; the committed put supersedes it. An
    // aid is not streamed at all, so no peer previews something it will never be sent.
    if (!isTransient(shape)) ctl.hooks.emitProvisional?.({ kind: 'shape', author: ctl.hooks.author, shape: ctl.draft });

    ctl.hooks.onChange();
  }
}

export function pointerUp(ctl: ControllerState, pt: Point, opts?: DragMods): void {
  // The hand alone does nothing, but a hand being a pointer is doing something.
  if (ctl.tool === 'none' && !ctl.pointer) return;
  const clicked = ctl.pinPress;
  ctl.pinPress = null;
  pointerUpFrom(ctl, pt, opts);
  // A click on a pin opens its thread, once the press has held it and nothing else, and a
  // click on the pin of the open one closes it, keeping the note held.
  if (clicked && ctl.selectedIds.length === 1 && ctl.selectedIds[0] === clicked.id) {
    ctl.openNote = clicked.open ? null : clicked.id;
    ctl.hooks.onChange();
  }
}

function pointerUpFrom(ctl: ControllerState, pt: Point, opts?: DragMods): void {
  if (ctl.cropDrag) {
    finishCropDrag(ctl);
    return;
  }
  if (ctl.commentDrag) {
    placeComment(ctl, pt);
    return;
  }
  if (ctl.tool === 'select' || ctl.marquee || ctl.xform || ctl.spanDrag || ctl.pivotDrag) {
    if (ctl.marquee) finishMarquee(ctl);
    else selectUp(ctl);
    // After the move commits, so the re-attachment preserves where the ink ended up.
    finishSelectionSession(ctl);
    return;
  }
  if (ctl.tool === 'deleter') {
    finishEraseGesture(ctl);
    ctl.eraserAt = null;
    ctl.hooks.onChange();
    return;
  }
  if (ctl.tool === 'eraser') {
    finishCarve(ctl);
    ctl.eraserAt = null;
    ctl.hooks.onChange();
    return;
  }
  if (pointing(ctl)) {
    // Nothing is cleared: the frame loop drains what the pointer draws through
    // `advanceTransient`, and every peer runs the same fade off its own clock.
    ctl.pointerPressed = false;
    trace(ctl, 'up', pt);
    emitPointer(ctl, pt);
    ctl.hooks.onChange();
    return;
  }
  if (ctl.strokePoints && ctl.strokeId) {
    // A band first: its stroke points are reset at every line it wraps onto, so the count
    // below says nothing about a sweep, and a band too short to keep retracts itself.
    if (bandUp(ctl, pt)) {
      clearStroke(ctl);
      return;
    }
    // A down with no move produced no stroke; a tap never leaves a dot.
    if (ctl.strokePoints.length < 2) {
      ctl.strokePoints = null;
      ctl.strokeTimes = null;
      ctl.strokeStill = null;
      ctl.strokeId = null;
      ctl.draft = null;
      endAttachSession(ctl);
      return;
    }
    // The hold, asked once more on the way out, before the release point joins the
    // stroke: a lifting pen drags its contact point ({@link LIFT_REACH}), which used to
    // withdraw the very reading the user was lifting to keep.
    if (!ctl.snapped && ctl.strokeTimes) {
      const tol = jitterTolerance(heldPressure(ctl.strokePoints, ctl.strokeTimes, SNAP_HOLD_MS + LIFT_MS));
      const paused = heldTail(ctl.strokePoints, ctl.strokeTimes, tol);
      const at = paused === null ? null : ctl.strokeTimes[paused]!;
      if (at !== null && performance.now() - ctl.strokeStart - at >= SNAP_HOLD_MS) snap(ctl, paused ?? undefined);
    }
    // Extend to the release point only if the pointer moved there (a duplicate point
    // reads as a blot), carrying the previous point's pressure: some devices report a
    // spurious pressure on `up`, which would blob the tail.
    const last = ctl.strokePoints[ctl.strokePoints.length - 1];
    if (!last || last.x !== pt.x || last.y !== pt.y) {
      ctl.strokePoints.push({ x: pt.x, y: pt.y, p: last?.p ?? pt.p ?? 0.5 });
      ctl.strokeTimes?.push(Math.round(performance.now() - ctl.strokeStart));
    }
    const id = ctl.strokeId;
    // A stroke held still lifts as the shape it draws; the tidy one is what was on
    // screen when they lifted. The ink is kept too, erased, so an undo can give it back.
    const shape = strokeShape(ctl, id, ctl.strokePoints, ctl.strokeTimes);
    const read = ctl.snapped ? snapShape(ctl, nextId(ctl), ctl.snapped) : null;
    // A hold that found no shape is the handwriting gesture. Read after the commit, unless
    // the hold already asked while the stroke was in hand ({@link readHeld}).
    const wondering = ctl.snapTried && !ctl.snapped && ctl.heldRead !== id;
    const word = ctl.heldWord;
    clearStroke(ctl);
    // Freehand leaves nothing selected: a frame the pen cannot grab ({@link grabsSelection})
    // adjusts nothing, and drawing is a run of strokes — an outline round each one is noise.
    if (read) commitRead(ctl, shape, read);
    else commitAdd(ctl, shape);
    // The word shown under the held pen lands now, over the stroke just committed with the
    // ink it read: undo brings the ink back, and once more takes this stroke away.
    if (word) landText(ctl, [...word.ids, id], word.text);
    else if (wondering) readRun(ctl);
    strokeDone(ctl, shape);
    return;
  }
  if (ctl.dragStart) {
    const start = ctl.dragStart;
    const shape = dragShape(ctl, start, pt, opts);
    const streamed = ctl.draft !== null;
    ctl.dragStart = null;
    ctl.dragRatio = null;
    ctl.draft = null;
    // Tell peers the live draft is over; `done` also covers the no-commit case. A gesture
    // that never grew past a tap streamed nothing, so there is nothing to retract.
    if (streamed && !isTransient(shape)) ctl.hooks.emitProvisional?.({ kind: 'shape', author: ctl.hooks.author, shape, done: true });

    // Ignore a zero-size accidental tap for drag shapes.
    if (dragShapeIsDegenerateFor(shape, placeSlop(ctl))) {
      // Except the tools whose tap is their other way of placing: at the point the hand
      // pressed, sized by what goes in rather than by a box ({@link isBoxPlace}).
      if (isTextTool(ctl.tool)) {
        openTextNode(ctl, addText(ctl, start.x, start.y));
        return;
      }
      if (ctl.tool === 'magnifier') {
        selectPlaced(ctl, addMagnifier(ctl, start.x, start.y));
        return;
      }
      if (ctl.tool === 'image') {
        askForPicture(ctl, start, null);
        return;
      }
      endAttachSession(ctl);
      ctl.hooks.onChange();
      return;
    }
    // A picture is chosen after its place is marked out, and the choosing is the surface's.
    // Nothing is committed here: a picker the user closed must leave the drawing alone.
    if (ctl.tool === 'image') {
      const g = shape.geometry as BoxGeometry;
      // The box's middle, off the shape itself: a constrained drag's far corner is not
      // where the pointer is ({@link dragShape}).
      askForPicture(ctl, applyTransform(shape.transform, g.w / 2, g.h / 2), { w: g.w, h: g.h });
      return;
    }
    commitAdd(ctl, shape);
    if (isTextTool(ctl.tool)) {
      openTextNode(ctl, shape.id);
      return;
    }
    selectPlaced(ctl, shape.id);
  }
}

/** Ask the surface for a picture to fill a place just marked out, and end the placement:
 *  the answer arrives whenever the picker does, through {@link Controller.addImage}, and
 *  may never arrive at all. */
/**
 * The Comment tool's release: a tap pins a point, a drag the area it marked out, its pin on
 * the area's top-right corner so it stands clear of what it is about. The thread belongs
 * where a counter put down there would ({@link frameOver}). Nothing is written here: the
 * surface asks what the thread says, and one let go of empty leaves the drawing alone.
 */
function placeComment(ctl: ControllerState, pt: Point): void {
  const { start, putAway } = ctl.commentDrag!;
  ctl.commentDrag = null;
  const area = markedOut(start, pt, placeSlop(ctl));
  if (putAway && !area) {
    endAttachSession(ctl);
    ctl.hooks.onChange();
    return;
  }
  const over = area
    ? { minX: area.x, minY: area.y, maxX: area.x + area.w, maxY: area.y + area.h }
    : { minX: start.x, minY: start.y, maxX: start.x, maxY: start.y };
  const frame = frameOver(ctl, over);
  endAttachSession(ctl);
  const at = area ? { x: area.x + area.w, y: area.y } : { x: start.x, y: start.y };
  const place = { at, area, frame };
  if (ctl.hooks.placeComment) ctl.hooks.placeComment(place);
  else ctl.commentDraft = place;
  ctl.hooks.onChange();
}

function askForPicture(ctl: ControllerState, at: Point, box: { w: number; h: number } | null): void {
  endAttachSession(ctl);
  if (ctl.hooks.pickImage) ctl.hooks.pickImage(at, box);
  else ctl.pictureAsk = { at, box };
  ctl.hooks.onChange();
}

/** Hand a freshly placed text node to the surface's editor. The box is what the letters go
 *  to, so nothing is selected by placing it; it is selected once it says something (the
 *  editor decides, on the way out). */
function openTextNode(ctl: ControllerState, id: string): void {
  ctl.hooks.openTextEditor?.(id, ctl.instrument);
}

/** Forget the stroke in hand, committed or abandoned. */
function clearStroke(ctl: ControllerState): void {
  ctl.strokePoints = null;
  ctl.strokeSent = 0;
  ctl.strokeTimes = null;
  ctl.snapped = null;
  ctl.snapTried = false;
  ctl.strokeStill = null;
  ctl.strokeId = null;
  ctl.heldRead = null;
  ctl.heldWord = null;
  clearBand(ctl);
  ctl.draft = null;
}

/** Tell peers the live stroke is done. */
function strokeDone(ctl: ControllerState, shape: Shape): void {
  ctl.hooks.emitProvisional?.({
    id: shape.id,
    author: ctl.hooks.author,
    points: { xy: [] },
    color: shape.style.color,
    size: shape.style.size,
    done: true,
  });
}

/**
 * Ask what the held stroke and its run say, while the pen is still down: the hold is the
 * gesture, and waiting for the lift only adds the reader's latency to it. Once per stroke
 * as it stands; a move withdraws the question and the word (see {@link pointerMove}).
 */
export function readHeld(ctl: ControllerState): void {
  const id = ctl.strokeId;
  if (!id || !ctl.draft || ctl.draft.type !== 'stroke' || ctl.heldRead === id) return;
  ctl.heldRead = id;
  readRun(ctl, ctl.draft);
}

/** Abort the in-flight gesture without committing, e.g. when a second finger turns the
 *  interaction into a pan/zoom. A Deleter drag keeps what it took (undoable); an Eraser
 *  drag is dropped whole; a draft is discarded and any streamed provisional retracted. */
export function cancelStroke(ctl: ControllerState): void {
  // Nothing was placed, so the gesture's session goes, back to the hovering offer.
  if (ctl.attach && !ctl.attach.hovering) endAttachSession(ctl);
  // A crop handle goes back; crop mode itself stays, a second finger being no reason to end it.
  if (ctl.cropDrag) {
    cancelCropDrag(ctl);
    return;
  }
  if (ctl.commentDrag) {
    ctl.commentDrag = null;
    ctl.hooks.onChange();
    return;
  }
  // The three ways a gesture holds the selection, backed out whatever tool started it: its
  // frame answers a press with any tool in hand ({@link selectionDown}).
  if (ctl.marquee) {
    ctl.marquee = null;
    ctl.hooks.onChange();
    return;
  }
  // Put a dragged arrow end back; the `done` frame drops the peers' preview and their
  // committed span is still the old one.
  if (ctl.spanDrag) {
    const drag = ctl.spanDrag;
    ctl.spanDrag = null;
    emitSpanPreview(ctl, drag, true);
    const look = writesStyle(drag.part) ? { style: drag.origStyle, type: drag.base.type } : undefined;
    ctl.scene.applyPut(spanPut(ctl, drag.id, drag.orig, look));
    ctl.hooks.onChange();
    return;
  }
  if (ctl.pivotDrag) {
    cancelPivotDrag(ctl);
    return;
  }
  // Revert the in-flight transform. Restore the group frame to its grab-time pose, not
  // null: nulling would rebuild it upright and snap a rotated selection's box. Tell
  // peers the preview is over, since no committed op will supersede it.
  if (ctl.xform) {
    const drag = ctl.xform;
    ctl.xform = null;
    // A cancelled Alt-drag leaves nothing behind: the copies existed for the gesture.
    if (ctl.dragBorn) {
      const born = ctl.dragBorn;
      ctl.dragBorn = null;
      dropCopies(ctl, born);
      ctl.hooks.onChange();
      return;
    }
    if (drag.frameOrig && ctl.groupFrame) ctl.groupFrame.transform = [...drag.frameOrig];
    emitTransformPreview(ctl, drag, true);
    ctl.scene.applyBatch(
      drag.ids.map((id) => ({
        id,
        stamp: ctl.clock.tick(),
        fields: { transform: drag.localOrigs.get(id)! },
      })),
    );
    // Both are back where they started, and the box has to be told so: it stands on where
    // its shapes are, and it was following them a moment ago ({@link groupFrameOf}).
    notePoses(ctl, selectedShapes(ctl));
    ctl.hooks.onChange();
    return;
  }
  if (ctl.tool === 'select') {
    ctl.hooks.onChange();
    return;
  }
  if (ctl.tool === 'deleter') {
    finishEraseGesture(ctl);
    ctl.eraserAt = null;
    ctl.hooks.onChange();
    return;
  }
  // The Eraser wrote nothing yet, so a cancel leaves the ink as it was.
  if (ctl.tool === 'eraser') {
    cancelCarve(ctl);
    ctl.eraserAt = null;
    ctl.hooks.onChange();
    return;
  }
  if (pointing(ctl)) {
    // A cancel arrives with no point, so the press ends where the pointer already was.
    ctl.pointerPressed = false;
    trace(ctl, 'up', ctl.lastPoint ?? { x: 0, y: 0 });
    ctl.hooks.onChange();
    return;
  }
  if (ctl.strokePoints && ctl.strokeId) {
    const id = ctl.strokeId;
    const streamed = ctl.strokePoints.length >= 2;
    ctl.strokePoints = null;
    ctl.strokeTimes = null;
    clearStroke(ctl);
    if (streamed) {
      ctl.hooks.emitProvisional?.({
        id,
        author: ctl.hooks.author,
        points: { xy: [] },
        color: ctl.palette.color,
        size: ctl.palette.size,
        done: true,
      });
    }
    ctl.hooks.onChange();
    return;
  }
  if (ctl.dragStart) {
    const shape = ctl.draft;
    ctl.dragStart = null;
    ctl.dragRatio = null;
    ctl.draft = null;
    // Retract any streamed preview; no committed op will come.
    if (shape && !isTransient(shape)) ctl.hooks.emitProvisional?.({ kind: 'shape', author: ctl.hooks.author, shape, done: true });

    ctl.hooks.onChange();
  }
}

/**
 * Record what the local pointer did and tell peers, whatever the tool: the history is the
 * one input every pointer draws from, and a pointer picked up mid-gesture would otherwise
 * start blind. Sent on the press edges as well as moves, or a trail would start late.
 */
export function trace(ctl: ControllerState, kind: 'move' | 'down' | 'up', pt: Point): void {
  ctl.lastPoint = pt;
  ctl.localHistory.push({
    at: nowSecs(),
    kind,
    x: pt.x,
    y: pt.y,
    button: kind === 'move' ? undefined : 'primary',
    pressure: pt.p,
    mods: [],
    by: 'operator',
  });
}

export function emitPointer(ctl: ControllerState, pt: Point): void {
  const own = ctl.pointer;
  const kind = own ?? pointerStyleOf(ctl, null).id;
  ctl.hooks.emitCursor?.(pt.x, pt.y, {
    kind,
    down: own !== null && ctl.pointerPressed,
    color: ctl.localPointerColor,
    // Sent whether or not this pointer reads it: which pointer the receiver draws is not ours to know.
    pressure: pt.p,
  });
}
