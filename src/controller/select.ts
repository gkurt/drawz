import { isEndpointAnchored } from '#src/model/frames.ts';
import { equals as transformsEqual, translation } from '#src/model/matrix.ts';
import {
  backgroundOf,
  defaultTail,
  type Geometry,
  lensHalf,
  mosaicOf,
  type MosaicStyle,
  type NoteGeometry,
  plateOf,
  type Point,
  type SegmentGeometry,
  type Shape,
  type Style,
  type TextGeometry,
  type Transform,
  zoomOf,
} from '#src/model/shapes.ts';
import {
  applyTransform,
  controlScale,
  curveVia,
  hitTest,
  intersectsBox,
  localBounds,
  obbCorners,
  pagePivot,
  pagePoints,
  pageSegment,
  pinHit,
  pointInQuad,
} from '#src/render/geometry.ts';
import type { DetailGrip, InnerFrame, SegmentEnds, Selection, SelectionControl, SpinRing } from '#src/render/live.ts';
import { fontSizeOf } from '#src/render/measure.ts';
import type { PutOp } from '#src/sync/ops.ts';
import { grabsSelection, isTapPlace, picksUp } from '#src/tools/tools.ts';
import { markLevels, markOf } from './cluster.ts';
import { commit } from './commit.ts';
import { fitsRound, isCurved, lensScale, ROUND_RUN, roundBox, roundHandle, roundKnobs, roundLine } from './corners.ts';
import { beginCrop, canCrop, cropControlAt, cropFrame, endCrop } from './crop.ts';
import { erase, record, recordOrFold } from './history.ts';
import { beginPivotDrag, finishPivotDrag, groupPivotLocal } from './pivot.ts';
import { refitText, TEXT_SIZE_FACTOR } from './place.ts';
import { setTool } from './pointer.ts';
import { beginSpanDrag, finishSpanDrag } from './span.ts';
import { controlGrowth, type ControllerState, type Fade, type FieldPatch, type Marquee } from './state.ts';
import { beginGroupResize, beginGroupRotate, beginMove, beginResize, beginRotate, emitTransformPreview } from './transform.ts';
import type { FieldSummary, SelectionStyle } from './types.ts';

/** Select-tool hit tolerance (logical). */
const SELECT_TOL = 6;

/** Transform-handle hit tolerance for a mouse (logical): a little past the handle as it is
 *  drawn, since a mouse lands where it is put and the reach is what the pointer must miss
 *  to reach the ink behind it. */
const HANDLE_TOL = 9;

/** The same for a hand that wanders: a pen skates on glass and a fingertip covers the
 *  handle it is aiming at ({@link HAND_MIN_SEGMENT}). */
const HAND_HANDLE_TOL = 15;

/** How far a press may be from a frame control and still be that control's, for the hand
 *  in flight. */
export function handleTol(ctl: ControllerState): number {
  return (ctl.instrument === 'mouse' ? HANDLE_TOL : HAND_HANDLE_TOL) * controlGrowth(ctl);
}

/** How far the rotation ring stands outside the farthest corner (logical). */
const SPIN_OFFSET = 20;

/** How long the drawn arc runs along that ring (logical). A constant length rather than a
 *  constant angle: a sector of fixed angle is a speck on a small shape and half the page
 *  on a big one, or on a pivot dragged far enough out to make the circle huge. */
const SPIN_ARC = 62;

/** Guards on that length where the ring is too small or too large for it (radians of
 *  half-sweep): never so short it cannot be aimed at, never most of the circle. */
const SPIN_HALF_MIN = 0.03;
const SPIN_HALF_MAX = 0.7;

/** How far the pivot travels, as a fraction of the ring, before the arc has fully swung
 *  round to the shape's far side. A blend, not a switch: a pivot nudged off the middle
 *  would otherwise send the arc jumping to the other side of the shape. */
const SPIN_SWING = 0.3;

/** How sharply the farthest corner outweighs the rest in deciding which side that is: a
 *  corner this much nearer than the farthest counts for `1/e` of it. Weighed rather than
 *  picked, so two corners equally far put the arc between them instead of on one. */
const SPIN_FALLOFF = 0.15;

/** How long the rest of the ring takes to come up behind the arc, and go back down (ms).
 *  A hover is an answer to a question the hand is still asking; arriving instantly reads
 *  as the frame having changed rather than the pointer having found something. */
const RING_FADE_MS = 140;

/** Delete handle offset off the selection's top-right corner (logical). */
const DEL_OFFSET = 26;

/** How near the rotation ring a press has to land to take hold of it (logical). */
const RING_TOL = 12;

/** How near the pivot dot a press has to land to take it, rather than moving the shape.
 *  Tighter than the other controls: the pivot's default place is the middle of the box,
 *  which is also the easiest place to press to move it, so its reach is about the dot. */
const PIVOT_TOL = 7;

/** Minimum local box extent to expose resize/rotate handles (logical). */
const MIN_BOX = 4;

/** How long both sides of a box must be (logical, at control scale) before its side
 *  handles show: shorter, and the pill in the middle crowds the corners either side. */
const SIDE_MIN = 44;

/** Whether `p` is within `tol` (logical units) of `target`. */
export function near(p: Point, target: Point, tol: number): boolean {
  return Math.hypot(p.x - target.x, p.y - target.y) <= tol;
}

/** The middles of a box's sides (top, right, bottom, left), given its corners (TL, TR, BR, BL). */
export function sideMids(corners: readonly Point[]): Point[] {
  return corners.map((c, i) => {
    const n = corners[(i + 1) % corners.length]!;
    return { x: (c.x + n.x) / 2, y: (c.y + n.y) / 2 };
  });
}

/** Whether a box is long enough on both sides to wear side handles ({@link SIDE_MIN}). */
export function wearsSides(corners: readonly [Point, Point, Point, Point]): boolean {
  const [tl, tr, , bl] = corners;
  const min = SIDE_MIN * controlScale(corners);
  return Math.hypot(tr.x - tl.x, tr.y - tl.y) >= min && Math.hypot(bl.x - tl.x, bl.y - tl.y) >= min;
}

/** The index of the corner within `tol` of `p` (nearest wins), or -1. */
function nearestCorner(p: Point, corners: Point[], tol: number): number {
  let best = -1;
  let bestD = tol;
  for (let i = 0; i < corners.length; i++) {
    const d = Math.hypot(p.x - corners[i]!.x, p.y - corners[i]!.y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** An arrow's handles: its ends and its bend. */
type ArrowHandle = 'a' | 'b' | 'bend';

/** Which of a selected arrow's handles the pointer grabbed, or null. An end pinned by an
 *  anchor has no handle. */
export function grabbedHandle(p: Point, ends: SegmentEnds, tol: number = HANDLE_TOL): ArrowHandle | null {
  const reach: [ArrowHandle, number][] = [
    ['a', ends.a ? Math.hypot(p.x - ends.span[0].x, p.y - ends.span[0].y) : Infinity],
    ['b', ends.b ? Math.hypot(p.x - ends.span[1].x, p.y - ends.span[1].y) : Infinity],
    ['bend', ends.bend ? Math.hypot(p.x - ends.bend.x, p.y - ends.bend.y) : Infinity],
  ];
  let best: ArrowHandle | null = null;
  let bestD = tol;
  for (const [part, d] of reach) {
    if (d <= bestD) {
      bestD = d;
      best = part;
    }
  }
  return best;
}

/** A span's unit normal, pointing up-screen (right for a vertical span), so a handle
 *  offset along it lands clear of the arrow and both ends. */
function spanNormal(a: Point, b: Point): Point {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len === 0) return { x: 0, y: -1 };
  const nx = (b.y - a.y) / len;
  const ny = -(b.x - a.x) / len;
  const flip = ny > 0 || (ny === 0 && nx < 0);
  return flip ? { x: -nx, y: -ny } : { x: nx, y: ny };
}

/**
 * Drop the selection and everything hanging off it: frame, handles, gesture, marker
 * picker. Leaving the surface does this too, or a surface that lets clicks through would still
 * paint a frame nobody can touch.
 */
export function deselect(ctl: ControllerState): void {
  const held = ctl.selectedIds.length > 0 || ctl.xform !== null || ctl.spanDrag !== null || ctl.pivotDrag !== null || ctl.marquee !== null;
  if (!held && !ctl.cropId) return;
  // A ladder about the held ink goes without applying: this is the selection ending.
  if (ctl.attach?.selection) {
    ctl.attach = null;
    ctl.attachChoice = null;
  }
  setSelection(ctl, []);
  ctl.xform = null;
  ctl.spanDrag = null;
  ctl.pivotDrag = null;
  ctl.marquee = null;
  ctl.hooks.onChange();
}

/** Select a single shape by id (or clear with `null`), replacing any selection. Used to
 *  auto-select a freshly inserted image. */
export function select(ctl: ControllerState, id: string | null): void {
  setSelection(ctl, id && ctl.scene.has(id) ? [id] : []);
  ctl.hooks.onChange();
}

/** The sole selected shape id, or null when nothing or more than one is selected. */
export function getSelectedId(ctl: ControllerState): string | null {
  const ids = getSelectedIds(ctl);
  return ids.length === 1 ? ids[0]! : null;
}

/** The selected shape ids, pruned of any that no longer exist. */
export function getSelectedIds(ctl: ControllerState): string[] {
  return selectedShapes(ctl).map((s) => s.id);
}

/** Replace the selection, dropping the group frame so it rebuilds upright: a posed box
 *  belongs to the selection that posed it, and this is the one place membership is
 *  assigned. Everything else that could stale the box is answered where it is read
 *  ({@link groupFrameOf}) rather than remembered here. */
export function setSelection(ctl: ControllerState, ids: string[]): void {
  // Crop mode holds one image, and ends as soon as anything else is held.
  if (ctl.cropId !== null && !(ids.length === 1 && ids[0] === ctl.cropId)) endCrop(ctl);
  ctl.selectedIds = ids;
  ctl.quietSelection = false;
  if (!(ids.length === 1 && ids[0] === ctl.openNote)) ctl.openNote = null;
  ctl.groupFrame = null;
  // The ring was put up around this selection's pivot, and it goes with it.
  ctl.pivotArmed = false;
  ctl.pivotShown = false;
}

/** Take hold of everything on the surface, the way a marquee over the whole page would:
 *  the same resolved set, so ink whose frame is gone is left out, and the Select tool in
 *  hand to act on it. Returns whether it took anything. */
export function selectAll(ctl: ControllerState): boolean {
  const ids = notesAside(
    ctl,
    pickable(ctl)
      .filter((s) => !s.locked)
      .map((s) => s.id),
  );
  if (ids.length === 0) return false;
  // Taking hold of everything is a prelude to doing something to it, so it reaches for
  // the tool that can: the frame is otherwise an outline with nothing on it, and with an
  // empty hand it would not be painted at all.
  if (ctl.tool !== 'select') setTool(ctl, 'select');
  setSelection(ctl, ids);
  // Holding everything opens no note's thread, even where a note is everything.
  ctl.openNote = null;
  ctl.hooks.onChange();
  return true;
}

/** The live selected shapes with page-space transforms, pruning ids gone from the scene.
 *  Every geometry consumer reads the selection through here. */
export function selectedShapes(ctl: ControllerState): Shape[] {
  const shapes: Shape[] = [];
  const keep: string[] = [];
  for (const id of ctl.selectedIds) {
    const s = ctl.scene.resolvedShape(id);
    if (s) {
      shapes.push(s);
      keep.push(id);
    }
  }
  if (keep.length !== ctl.selectedIds.length) setSelection(ctl, keep);
  return shapes;
}

/**
 * The multi-selection's oriented bounding box, built lazily as the upright AABB and then
 * posed in place by group gestures, which is how a turned group keeps its angle and its
 * pivot after the gesture that gave them to it.
 *
 * It stands until the ink under it moves. That is the whole rule, and it is asked here
 * rather than remembered by every caller that might disturb it: the box records where its
 * shapes stood, and a box whose shapes have moved since — by a peer's edit, an undo, a
 * reference frame carrying its children, an attachment — is stale and rebuilt upright.
 * Anything that leaves them where they are (a pose tick that re-states the same pose, an
 * orphan census, this author's own ops coming back round the sync path) leaves it alone.
 * Changing the selection is the other way out, and {@link setSelection} owns that.
 */
export function groupFrameOf(ctl: ControllerState, shapes: Shape[]): { w: number; h: number; transform: Transform } {
  if (ctl.groupFrame && standsOn(ctl.groupFrame.poses, shapes)) return ctl.groupFrame;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    for (const p of obbCorners(s)) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  ctl.groupFrame = {
    w: maxX - minX,
    h: maxY - minY,
    transform: translation(minX, minY),
    poses: posesOf(shapes),
  };
  return ctl.groupFrame;
}

/** Say the box has been posed onto where these shapes now stand, so a gesture that moves
 *  both together does not read as the ink moving out from under the box. */
export function notePoses(ctl: ControllerState, shapes: Shape[]): void {
  if (ctl.groupFrame) ctl.groupFrame.poses = posesOf(shapes);
}

function posesOf(shapes: Shape[]): Map<string, Transform> {
  return new Map(shapes.map((s) => [s.id, s.transform]));
}

/** Whether the shapes are the same ones the box was posed against, each still where it
 *  was then. Page transforms, so a parent frame moving a child counts as the child moving. */
function standsOn(poses: Map<string, Transform>, shapes: Shape[]): boolean {
  if (poses.size !== shapes.length) return false;
  for (const s of shapes) {
    const was = poses.get(s.id);
    if (!was) return false;
    for (let i = 0; i < 6; i++) if (was[i] !== s.transform[i]) return false;
  }
  return true;
}

/** The selection's style for the palette inspector, or null. Size reads a text node's
 *  font size (the glyph the slider scales), stroke/outline width otherwise. */
export function selectionStyle(ctl: ControllerState): SelectionStyle | null {
  const shapes = getSelectedIds(ctl)
    .map((id) => ctl.scene.get(id))
    .filter((s): s is Shape => !!s);
  if (shapes.length === 0) return null;
  const summarize = <T>(vals: T[]): FieldSummary<T> => ({
    value: vals[0]!,
    mixed: vals.some((v) => v !== vals[0]),
  });
  const mosaics = shapes.filter((s) => s.type === 'mosaic').map((s) => mosaicOf(s.style));
  return {
    color: summarize(shapes.map((s) => s.style.color)),
    background: summarize(shapes.map((s) => backgroundOf(s.style))),
    size: summarize(shapes.map((s) => styleSizeOf(s))),
    fontSize: shapes.every((s) => s.type === 'text') ? summarize(shapes.map((s) => Math.round(fontSizeOf(s)))) : null,
    // Per option, never over the non-mosaics: `mosaicOf`'s fallback reads any shape's
    // `size` and would report a disagreement with a pen stroke that has no opinion.
    mosaic:
      mosaics.length > 0
        ? {
            effect: summarize(mosaics.map((m) => m.effect)),
            strength: summarize(mosaics.map((m) => m.strength)),
            scrim: summarize(mosaics.map((m) => m.scrim ?? 0)),
          }
        : null,
    mosaicOnly: mosaics.length === shapes.length,
  };
}

/** The size the inspector edits for a shape: a text node's font size, else the stroke width. */
export function styleSizeOf(shape: Shape): number {
  const fontSize = shape.style.fontSize;
  if (shape.type === 'text' && fontSize !== undefined && fontSize !== 0 && !Number.isNaN(fontSize))
    return Math.round(fontSize / TEXT_SIZE_FACTOR);

  return shape.style.size;
}

/** Restyle the selection as one undoable action, the palette inspector's edit path. A
 *  text node's `fontSize` tracks the size; mosaic options reach mosaics only. Leaves the
 *  global palette untouched. */
export function styleSelection(
  ctl: ControllerState,
  patch: {
    color?: string;
    background?: string;
    size?: number;
    mosaic?: Partial<MosaicStyle>;
  },
): void {
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const id of getSelectedIds(ctl)) {
    const shape = ctl.scene.get(id);
    if (!shape) continue;
    const prev = { ...shape.style };
    const next: Style = { ...prev };
    if (patch.color !== undefined) next.color = patch.color;
    if (patch.background !== undefined) next.background = patch.background;
    let geometry: Geometry | null = null;
    if (patch.size !== undefined) {
      next.size = patch.size;
      if (shape.type === 'text') {
        next.fontSize = patch.size * TEXT_SIZE_FACTOR;
        // The box is the text's, so a font size that moves takes the box with it.
        geometry = refitText({ ...shape, style: next });
      }
    }
    // Only a mosaic has an effect; elsewhere the field would ride along unread forever.
    if (patch.mosaic && shape.type === 'mosaic') next.mosaic = { ...mosaicOf(prev), ...patch.mosaic };

    const fields = geometry ? { style: next, geometry } : { style: next };
    ops.push({ id, stamp: ctl.clock.tick(), fields });
    undo.push({
      id,
      prev: geometry ? { style: prev, geometry: shape.geometry } : { style: prev },
      next: fields,
    });
  }
  if (ops.length === 0) return;
  ctl.redoStack = [];
  commit(ctl, ops);
  // A continuous drag of the slider is one action to take back.
  recordOrFold(ctl, undo, `style:${getSelectedIds(ctl).join(',')}`);
}

/** The marquee's normalized page-space rectangle. */
export function marqueeRect(m: Marquee): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.min(m.start.x, m.cur.x),
    y: Math.min(m.start.y, m.cur.y),
    w: Math.abs(m.cur.x - m.start.x),
    h: Math.abs(m.cur.y - m.start.y),
  };
}

/** The shapes wearing a frame: the selection, unless a text box is open. A box being typed
 *  into wears its editor, and handles over it would offer a transform the next press only
 *  closes. What is selected stays selected — the palette still answers for it. */
function framedShapes(ctl: ControllerState): Shape[] {
  return ctl.textEditing ? [] : selectedShapes(ctl);
}

/** The selection's transform frame, or null when nothing selected still exists. Not gated
 *  on the Select tool: a placed shape is selected the moment it lands, and its handles work
 *  with the tool that placed it still in hand. Freehand ink places nothing. */
export function selectionForRender(ctl: ControllerState): Selection | null {
  const crop = cropFrame(ctl);
  if (crop) return crop;
  const shapes = framedShapes(ctl);
  // Pins held alone wear no frame: a pin is a marker the size of a fingertip, and the
  // surface rings it as held ({@link heldPins}).
  if (shapes.every(isPin)) return null;
  return frameFor(ctl, shapes);
}

/** Whether a shape is a note on a point: a pin and nothing else, which no box goes round. */
export function isPin(shape: Shape): boolean {
  return shape.type === 'note' && !(shape.geometry as NoteGeometry).area;
}

/** The held pins' boxes when only pins are held: what the selection's bar stands beside in
 *  place of a frame. */
export function heldPins(ctl: ControllerState): [Point, Point, Point, Point][] | null {
  const shapes = framedShapes(ctl);
  return shapes.length > 0 && shapes.every(isPin) ? shapes.map((s) => obbCorners(s)) : null;
}

/** The on-canvas selection frame: a single shape's oriented box with handles, or a
 *  multi-selection's combined box. What of it is grabbable depends on the tool in hand:
 *  deleting is the Select tool's alone, and a tool that marks continuously gets an
 *  outline with nothing on it ({@link grabsSelection}). */
export function frameFor(ctl: ControllerState, shapes: Shape[]): Selection {
  const now = performance.now();
  const base =
    shapes.length === 1
      ? singleFrame(shapes[0]!, controlGrowth(ctl), { corner: ctl.roundCorner, reveal: fadeAt(ctl.rounding, now) })
      : multiFrame(ctl, shapes);
  // The control being dragged outranks the one under the pointer: the hand is on it.
  const dragged = draggedControl(ctl);
  const hot = dragged ?? ctl.hotControl;
  const frame = {
    ...base,
    hot,
    held: dragged !== null,
    // Picking the pivot opens the arc out into the whole ring, and picking it again
    // closes it back down; a pointer merely resting on the arc shows the rest of the
    // circle without making it grabbable — what is on offer is still the arc.
    spin: base.spin ? { ...base.spin, full: ctl.pivotArmed, reveal: fadeAt(ctl.ring, now) } : null,
    grown: grownNow(ctl, now),
    // A dot in the middle of every selection sits on what the press is aimed at.
    pivotGrab: base.pivotGrab && (ctl.pivotShown || ctl.pivotArmed || hot === 'rotate' || hot === 'pivot'),
    // Only a gesture that turns or scales pins a point; a move pins nothing.
    pinned: ctl.xform?.pivotAt ?? null,
  };
  if (ctl.tool === 'select') return ctl.hooks.selectionBar ? { ...frame, del: null } : frame;
  if (!grabsSelection(ctl.tool)) {
    return {
      ...frame,
      del: null,
      handles: false,
      sides: false,
      ends: null,
      hot: null,
      grown: {},
      pivot: null,
      pivotGrab: false,
      spin: null,
      inner: frame.inner ? { ...frame.inner, handles: false } : null,
      round: null,
      pinned: null,
    };
  }
  // Deleting stays the Select tool's: a handle by the ink is a press away from the next
  // stroke. The pivot does not — a dot that is drawn is a dot that can be moved, whatever
  // is in hand, and it outranks the press that would otherwise move what was just placed
  // ({@link PIVOT_TOL} is about the dot alone, so the rest of the box still moves it).
  return { ...frame, del: null };
}

/**
 * Point the frame's eased channels where its state says they belong: whichever control
 * the hand is on grows, every other one goes back down, and the rest of the rotation
 * circle shows while the pivot is picked or a turn is on offer or running. Called from
 * the frame tick rather than from the paint, so the loop learns a fade has started in
 * time to keep asking for frames ({@link advanceTransient}).
 */
export function syncFades(ctl: ControllerState): void {
  const now = performance.now();
  const hot = draggedControl(ctl) ?? ctl.hotControl;
  ctl.ring = aimed(ctl.ring, ctl.pivotArmed || hot === 'rotate', now);
  // A corner's rounding knobs show while the pointer is over what they round; a hand that
  // does not hover has no other way to find them. Nothing selected, nothing to show.
  const rounding = ctl.spanDrag?.part === 'round-a' || ctl.spanDrag?.part === 'round-b';
  const one = ctl.selectedIds.length === 1;
  ctl.rounding = aimed(ctl.rounding, rounding || (one && (ctl.instrument !== 'mouse' || ctl.overSelection)), now);
  for (const [control, f] of ctl.grown) {
    const next = aimed(f, control === hot, now);
    // Dropped once it is all the way back down: an absent control is one at rest.
    if (next.to === 0 && fadeAt(next, now) === 0) ctl.grown.delete(control);
    else ctl.grown.set(control, next);
  }
  if (hot && !ctl.grown.has(hot)) ctl.grown.set(hot, { from: 0, to: 1, at: now });
}

/** Where each control's growth stands, for the frame being painted. */
export function grownNow(ctl: ControllerState, now: number): Partial<Record<SelectionControl, number>> {
  const out: Partial<Record<SelectionControl, number>> = {};
  for (const [control, f] of ctl.grown) out[control] = fadeAt(f, now);
  return out;
}

/** The same fade heading somewhere else, from wherever it had got to — so a pointer that
 *  leaves and comes back eases on from there rather than jumping. */
function aimed(f: Fade, on: boolean, now: number): Fade {
  const to = on ? 1 : 0;
  return f.to === to ? f : { from: fadeAt(f, now), to, at: now };
}

/** Where a fade stands, smoothstepped over {@link RING_FADE_MS}. Ends exactly on `to`,
 *  since anything reading it asks whether it has arrived. */
export function fadeAt(f: Fade, now: number): number {
  if (f.from === f.to) return f.to;
  const t = (now - f.at) / RING_FADE_MS;
  if (t >= 1) return f.to;
  if (t <= 0) return f.from;
  return f.from + (f.to - f.from) * t * t * (3 - 2 * t);
}

/** Whether any of the frame's fades is still moving, so the surface keeps repainting. */
export function fadesRunning(ctl: ControllerState, now: number): boolean {
  if (fadeAt(ctl.ring, now) !== ctl.ring.to) return true;
  if (fadeAt(ctl.rounding, now) !== ctl.rounding.to) return true;
  for (const f of ctl.grown.values()) if (fadeAt(f, now) !== f.to) return true;
  return false;
}

/** The control the in-flight gesture is dragging, or null. A move grabs the body, which is
 *  no control. */
export function draggedControl(ctl: ControllerState): SelectionControl | null {
  if (ctl.cropDrag) return ctl.cropDrag.grip === 'pan' ? null : ctl.cropDrag.grip;
  if (ctl.spanDrag) return ctl.spanDrag.grip;
  if (ctl.pivotDrag) return 'pivot';
  const drag = ctl.xform;
  if (!drag) return null;
  if (drag.mode === 'rotate') return 'rotate';
  if (drag.mode === 'resize' && drag.grip) return drag.grip;
  return null;
}

/**
 * Which of the selection frame's controls is at `pt`, or null. The one hit test: what a
 * press takes hold of ({@link handleDown}) and what lights under a hovering pointer
 * ({@link hoverControl}) must be the same answer, or a control refuses the press it invited.
 */
export function controlAt(pt: Point, frame: Selection, tol: number, grow: number): SelectionControl | null {
  if (frame.del && near(pt, frame.del, tol)) return 'delete';
  // A callout's tail tip, before the box it points away from.
  if (frame.tail && near(pt, frame.tail, tol)) return 'tail';
  // A selected arrow's handles, before the shape hit test so a handle wins over the ink
  // beneath it; the bend handle sits on the arrow.
  if (frame.ends) return grabbedHandle(pt, frame.ends, tol);
  // A small frame's handles are drawn smaller, so they answer over less ground too: what
  // is pressable is what is on screen ({@link controlScale}).
  const unit = controlScale(frame.corners);
  // The pivot outranks a corner it lands on: it can be moved off the corner, where the
  // corner cannot be moved off it.
  if (frame.pivotGrab && frame.pivot && near(pt, frame.pivot, PIVOT_TOL * unit * grow)) return 'pivot';
  if (frame.handles) {
    const corner = nearestCorner(pt, frame.knobs ?? frame.corners, tol * unit);
    if (corner >= 0) return `corner${corner}` as SelectionControl;
  }
  // After the corner, which keeps the ground round it: a rounding knob stands off it.
  if (frame.round) {
    const tip = nearestCorner(pt, frame.round.tips, tol * unit);
    if (tip >= 0) return tip === 0 ? 'round-a' : 'round-b';
  }
  if (frame.inner?.handles) {
    const inner = frame.inner;
    const corner = nearestCorner(pt, inner.knobs ?? inner.corners, tol * controlScale(inner.corners));
    if (corner >= 0) return `detail${corner}` as SelectionControl;
  }
  if (frame.sides) {
    const side = nearestCorner(pt, sideMids(frame.corners), tol * unit);
    if (side >= 0) return `side${side}` as SelectionControl;
  }
  // The ring last: it lies outside the corners, so it only ever answers where nothing
  // else does.
  return onSpinRing(pt, frame, RING_TOL * grow) ? 'rotate' : null;
}

/** Whether `pt` grabs the rotation control: anywhere on the ring once the pivot is picked,
 *  and only along the drawn arc before that — what is pressable is what is on screen. */
function onSpinRing(pt: Point, frame: Selection, tol: number): boolean {
  const { pivot, spin } = frame;
  if (!pivot || !spin) return false;
  const dx = pt.x - pivot.x;
  const dy = pt.y - pivot.y;
  if (Math.abs(Math.hypot(dx, dy) - spin.r) > tol) return false;
  return spin.full || Math.abs(wrapPi(Math.atan2(dy, dx) - spin.at)) <= spin.half;
}

/** How much longer a box's side must be for it to count as the long one. */
const SPIN_AXIS_TOL = 1e-3;

/** Which way the shape's farthest corner lies from `pivot`, as a direction: every corner
 *  pulling by how near it is to being the farthest, so a pivot equally far from two of
 *  them aims between the two. Null where the answer is a wash — a pivot in the middle of
 *  the box, whose corners pull evenly and cancel. */
function farSide(pivot: Point, corners: readonly Point[], far: number): Point | null {
  if (!(far > 0)) return null;
  let x = 0;
  let y = 0;
  for (const c of corners) {
    const dx = c.x - pivot.x;
    const dy = c.y - pivot.y;
    const d = Math.hypot(dx, dy);
    if (d <= 0) continue;
    const w = Math.exp((d - far) / (far * SPIN_FALLOFF));
    x += (dx / d) * w;
    y += (dy / d) * w;
  }
  return Math.hypot(x, y) < 1e-6 ? null : { x, y };
}

/** An angle folded into (-pi, pi]. */
function wrapPi(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

/** The rotation ring for a frame: a circle outside the farthest corner, so it never runs
 *  through the shape it turns, and the stretch of it that is drawn — out past whichever
 *  side of the shape the pivot is farthest from. */
function spinRing(pivot: Point, corners: readonly [Point, Point, Point, Point], grow: number): SpinRing {
  const [tl, tr, br, bl] = corners;
  let far = 0;
  for (const c of corners) far = Math.max(far, Math.hypot(c.x - pivot.x, c.y - pivot.y));
  // Outside the farthest corner by a constant, so the ring's nearest approach to the
  // shape is that corner, and always the same gap whatever the shape.
  const r = far + SPIN_OFFSET * grow;
  // A pivot in the middle has no far side, so the arc goes off the end of the box's long
  // axis: the direction the shape actually reaches farthest, which puts the arc snug
  // against a wide box's side rather than floating off a corner's worth of clearance. A
  // square box has no long axis, and its two sides come out equal only to the last bit, so
  // the answer is held to the first ({@link SPIN_AXIS_TOL}) — free of that, a circle being
  // turned swung its arc a quarter turn per frame on rounding alone.
  const wide = Math.hypot(tr.x - tl.x, tr.y - tl.y) >= Math.hypot(bl.x - tl.x, bl.y - tl.y) * (1 - SPIN_AXIS_TOL);
  const along = wide ? Math.atan2(tr.y - tl.y, tr.x - tl.x) : Math.atan2(bl.y - tl.y, bl.x - tl.x);
  // Off it, the arc goes where the ring comes closest to the shape. The radius is the
  // farthest corner's, so that is the corner it was set by — swung to over the first
  // stretch away from the middle, where the answer is a coin toss and a switch would
  // send the arc across the shape for a nudge.
  const side = farSide(pivot, corners, far);
  const off = Math.hypot((tl.x + br.x) / 2 - pivot.x, (tl.y + br.y) / 2 - pivot.y);
  const swing = Math.min(1, r > 0 ? off / (r * SPIN_SWING) : 0);
  const at = side === null ? along : along + swing * wrapPi(Math.atan2(side.y, side.x) - along);
  const half = Math.min(SPIN_HALF_MAX, Math.max(SPIN_HALF_MIN, (SPIN_ARC * grow) / (2 * r)));
  return { r, at, half, full: false, reveal: 0 };
}

/** Which corner's rounding knobs show, and how far they have faded in. */
export interface RoundingAt {
  corner: number;
  reveal: number;
}

/** A single shape's frame: oriented box corners, resize corners, a rotate handle above
 *  the top edge, a delete handle off the top-right (logical page coords). Collapses to
 *  move+delete when too thin. An arrow gets {@link segmentFrame}, a magnifier
 *  {@link magnifierFrame}. A rounded box's line and corner knobs follow its rounding. */
export function singleFrame(shape: Shape, grow = 1, rounding: RoundingAt = { corner: 0, reveal: 1 }): Selection {
  if (shape.type === 'arrow') return segmentFrame(shape, grow);
  if (shape.type === 'magnifier') return magnifierFrame(shape, grow, rounding);
  const corners = obbCorners(shape);
  const [tl, tr, , bl] = corners;
  const lb = localBounds(shape);
  // An endpoint-anchored connector is placed by its anchors; resize/rotate handles would
  // promise a transform that resolution ignores.
  // A pin is the size it is on screen, and only an area note has an area to size.
  const note = shape.type === 'note';
  const resizable =
    lb.maxX - lb.minX >= MIN_BOX &&
    lb.maxY - lb.minY >= MIN_BOX &&
    !isEndpointAnchored(shape) &&
    !shape.locked &&
    (!note || (shape.geometry as NoteGeometry).area);
  // Unit vector along the box's local -y axis in page space.
  const upx = tl.x - bl.x;
  const upy = tl.y - bl.y;
  const up = Math.hypot(upx, upy);
  const len = up > 0 ? up : 1;
  const ux = upx / len;
  const uy = upy / len;
  const pivot = resizable ? pagePivot(shape) : null;
  // A badge is a circle with a number in it: there is no angle to put it at, so it wears no
  // turning arc, and it scales about its middle alone — a pivot moved off centre buys
  // nothing and its dot would sit on the digits.
  // A note stands square to the page like the card it opens, so it has no angle either.
  const badge = shape.type === 'counter' || shape.type === 'stamp' || note;
  return {
    corners,
    handles: resizable,
    // A badge scales uniformly whichever way it is pulled, so a side would be a corner.
    sides: resizable && (note || !badge) && wearsSides(corners),
    del: { x: tr.x + ux * DEL_OFFSET * grow, y: tr.y + uy * DEL_OFFSET * grow },
    outlines: [],
    ends: null,
    hot: null,
    held: false,
    grown: {},
    pivot,
    pivotGrab: pivot !== null && !badge,
    spin: pivot && !badge ? spinRing(pivot, corners, grow) : null,
    tail: calloutTail(shape),
    ...rounded(roundBox(shape), resizable, grow, rounding),
    inner: null,
    pinned: null,
  };
}

/** A box's rounding as its frame shows it: the line and the corner knobs on it where it is
 *  rounded or an ellipse, and the knobs that round it where it can be and has room for them. */
function rounded(
  box: ReturnType<typeof roundBox>,
  live: boolean,
  grow: number,
  at: RoundingAt,
): Pick<Selection, 'line' | 'knobs' | 'round'> {
  const curved = box && isCurved(box) ? box : null;
  return {
    line: curved ? roundLine(curved) : null,
    knobs: curved ? roundKnobs(curved) : null,
    round: live && box && fitsRound(box, grow) ? roundHandle(box, at.corner, ROUND_RUN * grow, at.reveal) : null,
  };
}

/** A box's four corners on the page, upright round `c`. */
function uprightBox(c: Point, hx: number, hy: number): [Point, Point, Point, Point] {
  return [
    { x: c.x - hx, y: c.y - hy },
    { x: c.x + hx, y: c.y - hy },
    { x: c.x + hx, y: c.y + hy },
    { x: c.x - hx, y: c.y + hy },
  ];
}

/** A magnifier's frame: its lens framed as a box is, corners and sides sizing it and its
 *  corners rounding where it is a rectangle, and the detail it shows framed inside the
 *  same selection, its corners setting the zoom. Neither turns: a lens is drawn upright.
 *  Pressing on either moves it alone ({@link magnifierPartAt}). */
function magnifierFrame(shape: Shape, grow: number, at: RoundingAt): Selection {
  const [a, b] = pagePoints(shape);
  const from = a ?? { x: 0, y: 0 };
  const to = b ?? { x: 0, y: 0 };
  const k = lensScale(shape);
  const { rx, ry } = lensHalf(shape);
  const z = zoomOf(shape.style);
  const corners = uprightBox(to, rx * k, ry * k);
  const live = !shape.locked;
  const box = roundBox(shape);
  const lens = rounded(box, live, grow, at);
  const detail = uprightBox(from, (rx * k) / z, (ry * k) / z);
  const small =
    box && isCurved(box)
      ? { ...box, x: from.x - box.w / z / 2, y: from.y - box.h / z / 2, w: box.w / z, h: box.h / z, r: box.r / z }
      : null;
  const inner: InnerFrame = {
    corners: detail,
    line: small ? roundLine(small) : null,
    knobs: small ? roundKnobs(small) : null,
    handles: live,
  };
  return {
    corners,
    handles: live,
    sides: live && wearsSides(corners),
    del: { x: corners[1].x, y: corners[1].y - DEL_OFFSET * grow },
    outlines: [],
    ends: null,
    hot: null,
    held: false,
    grown: {},
    pivot: null,
    pivotGrab: false,
    spin: null,
    tail: null,
    ...lens,
    inner,
    pinned: null,
  };
}

/** Where a callout's tail points, on the page; null for any other shape. */
function calloutTail(shape: Shape): Point | null {
  if (shape.type !== 'text' || plateOf(shape.style) !== 'bubble' || shape.locked) return null;
  const g = shape.geometry as TextGeometry;
  const tail = g.tail ?? defaultTail(fontSizeOf(shape), g.h);
  return applyTransform(shape.transform, tail.x, tail.y);
}

/** A selected arrow's frame: a drag handle on each end (skipping one a frame pins) and
 *  the bend handle halfway along. No resize or rotate: an arrow is placed by its ends.
 *  The delete handle goes off the midpoint on the side the arrow does not bow toward, so
 *  the bend handle never overtakes it. */
export function segmentFrame(shape: Shape, grow = 1): Selection {
  const [a, b] = pagePoints(shape);
  const span: [Point, Point] = [a ?? { x: 0, y: 0 }, b ?? { x: 0, y: 0 }];
  const curve = (shape.geometry as SegmentGeometry).curve ?? null;
  const bends = pageSegment(shape)?.bends ?? null;
  const mid = { x: (span[0].x + span[1].x) / 2, y: (span[0].y + span[1].y) / 2 };
  const bend = bends ? null : curve ? curveVia(span[0], span[1], curve) : mid;
  const n = spanNormal(span[0], span[1]);
  const away = bend && (bend.x - mid.x) * n.x + (bend.y - mid.y) * n.y > 0 ? -1 : 1;
  return {
    corners: obbCorners(shape),
    handles: false,
    sides: false,
    del: { x: mid.x + n.x * away * DEL_OFFSET * grow, y: mid.y + n.y * away * DEL_OFFSET * grow },
    outlines: [],
    // A locked arrow is held by its box alone: nothing on it takes a drag.
    ends: shape.locked ? null : { span, a: !shape.anchors?.a, b: !shape.anchors?.b, curve, bend, bends },
    hot: null,
    held: false,
    grown: {},
    pivot: null,
    pivotGrab: false,
    spin: null,
    tail: null,
    line: null,
    knobs: null,
    inner: null,
    round: null,
    pinned: null,
  };
}

/** A multi-selection's frame: the group's oriented box ({@link groupFrameOf}) with the
 *  single-shape handles, plus each member's box highlighted. The box rotates and scales
 *  with the group. */
export function multiFrame(ctl: ControllerState, shapes: Shape[]): Selection {
  const gf = groupFrameOf(ctl, shapes);
  const grow = controlGrowth(ctl);
  const t = gf.transform;
  const corners: [Point, Point, Point, Point] = [
    applyTransform(t, 0, 0),
    applyTransform(t, gf.w, 0),
    applyTransform(t, gf.w, gf.h),
    applyTransform(t, 0, gf.h),
  ];
  const [tl, tr, , bl] = corners;
  const resizable = gf.w >= MIN_BOX && gf.h >= MIN_BOX && !shapes.some((s) => s.locked);
  const upx = tl.x - bl.x;
  const upy = tl.y - bl.y;
  const up = Math.hypot(upx, upy);
  const len = up > 0 ? up : 1;
  const ux = upx / len;
  const uy = upy / len;
  const gp = groupPivotLocal(gf);
  const pivot = resizable ? applyTransform(t, gp.x, gp.y) : null;
  // A note stands square to the page, so a selection holding one turns no more than it does.
  const turns = !shapes.some((s) => s.type === 'note');
  return {
    corners,
    handles: resizable,
    sides: resizable && wearsSides(corners),
    del: { x: tr.x + ux * DEL_OFFSET * grow, y: tr.y + uy * DEL_OFFSET * grow },
    outlines: shapes.filter((s) => !isPin(s)).map((s) => obbCorners(s)),
    ends: null,
    hot: null,
    held: false,
    grown: {},
    pivot,
    pivotGrab: pivot !== null && turns,
    spin: pivot && turns ? spinRing(pivot, corners, grow) : null,
    tail: null,
    line: null,
    knobs: null,
    inner: null,
    round: null,
    pinned: null,
  };
}

/**
 * A press on the current selection's own frame: the delete handle, an arrow's ends, the
 * rotate handle, a resize corner. Its own function because the frame outlives the Select
 * tool — a shape placed with any tool is selected, and its handles take a press whatever
 * is in hand ({@link pointerDown}). Returns whether the press was the frame's.
 */
export function handleDown(ctl: ControllerState, pt: Point): boolean {
  const sel = framedShapes(ctl);
  if (sel.length === 0) return false;
  const control = controlAt(pt, frameFor(ctl, sel), handleTol(ctl), controlGrowth(ctl));
  if (!control) return false;
  ctl.pivotShown = control === 'rotate' || control === 'pivot';
  // A single shape spins/scales in its own frame; a group about the group frame.
  const single = sel.length === 1;
  if (control === 'delete') {
    erase(ctl, [...ctl.selectedIds]);
    return true;
  }
  if (control === 'a' || control === 'b' || control === 'bend' || control === 'tail') {
    beginSpanDrag(ctl, sel[0]!, control, pt);
    return true;
  }
  if (control === 'round-a' || control === 'round-b') {
    beginSpanDrag(ctl, sel[0]!, control, pt, { corner: ctl.roundCorner });
    return true;
  }
  if (isDetailGrip(control)) {
    beginSpanDrag(ctl, sel[0]!, 'detail', pt, { grip: control });
    return true;
  }
  // A lens is sized by its own corners and sides, which set its size rather than scale it.
  if (single && sel[0]!.type === 'magnifier' && control !== 'pivot' && control !== 'rotate') {
    beginSpanDrag(ctl, sel[0]!, 'lens', pt, { grip: control });
    return true;
  }
  if (control === 'pivot') {
    beginPivotDrag(ctl, single ? sel[0]! : null, pt);
    return true;
  }
  if (control === 'rotate') {
    if (single) beginRotate(ctl, sel[0]!, pt);
    else beginGroupRotate(ctl, sel, pt);
    return true;
  }
  if (single) beginResize(ctl, sel[0]!, control, pt);
  else beginGroupResize(ctl, sel, control, pt);
  return true;
}

/**
 * Light the frame control under a pointer that is not pressing anything, so a handle says
 * it takes a press before it is pressed. Whatever tool is in hand: the frame's handles are
 * not the Select tool's alone ({@link selectionDown}). Returns whether it changed.
 */
export function hoverControl(ctl: ControllerState, pt: Point | null): boolean {
  if (ctl.cropId !== null) {
    const control = pt ? cropControlAt(ctl, pt) : null;
    if (control === ctl.hotControl) return false;
    ctl.hotControl = control;
    syncFades(ctl);
    return true;
  }
  const sel = pt && grabsSelection(ctl.tool) ? framedShapes(ctl) : [];
  const frame = sel.length > 0 ? frameFor(ctl, sel) : null;
  const control = frame ? controlAt(pt!, frame, handleTol(ctl), controlGrowth(ctl)) : null;
  // A corner's rounding knobs go to the corner nearest the pointer — not while it is on
  // one of them, which would hand them on from under it — and show while it is over what
  // they round.
  const one = frame && sel.length === 1 ? frame : null;
  const corner = one && control !== 'round-a' && control !== 'round-b' ? nearestIndex(pt!, one.knobs ?? one.corners) : ctl.roundCorner;
  const over = !!one && (control !== null || hitsSelection(ctl, pt!, sel));
  const shown = ctl.pivotShown || control === 'rotate';
  if (control === ctl.hotControl && corner === ctl.roundCorner && over === ctl.overSelection && shown === ctl.pivotShown) return false;
  ctl.hotControl = control;
  ctl.pivotShown = shown;
  ctl.roundCorner = corner;
  ctl.overSelection = over;
  syncFades(ctl);
  return true;
}

function isDetailGrip(control: SelectionControl): control is DetailGrip {
  return control.startsWith('detail');
}

/** Which of `points` is nearest `pt`. */
function nearestIndex(pt: Point, points: readonly Point[]): number {
  let best = 0;
  let bestDist = Infinity;
  points.forEach((p, i) => {
    const d = Math.hypot(p.x - pt.x, p.y - pt.y);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

/**
 * A press with a selection standing and a tool other than Select in hand: the selection's
 * own handles, then the selection itself, which moves — a second press on a text node in it
 * opens the box for writing instead. Everything else is the press that puts the selection
 * away ({@link pointerDown}). Returns whether the press was the selection's.
 */
export function selectionDown(ctl: ControllerState, pt: Point, taps: number): boolean {
  // Before the handles: a second press on writing is writing, and a text node small enough
  // wears its pivot dot over the very glyphs the press is aimed at.
  if (taps > 1 && grabsSelection(ctl.tool)) {
    const id = selectedTextAt(pt, framedShapes(ctl));
    if (id && ctl.hooks.openTextEditor) {
      ctl.hooks.openTextEditor(id, ctl.instrument);
      return true;
    }
    if (cropAt(ctl, pt, true)) return true;
  }
  if (handleDown(ctl, pt)) return true;
  // A frame the tool cannot grab is an outline and nothing more ({@link grabsSelection}).
  if (!grabsSelection(ctl.tool)) return false;
  const sel = framedShapes(ctl);
  if (sel.length === 0 || !hitsSelection(ctl, pt, sel)) return false;
  beginMove(ctl, sel, pt);
  return true;
}

/** Whether a press at `pt` would take hold of what is held rather than put it away: a
 *  control of its frame, or, with a tool that grabs it, the selection itself. */
export function takesSelectionAt(ctl: ControllerState, pt: Point): boolean {
  const sel = framedShapes(ctl);
  if (sel.length === 0) return false;
  if (controlAt(pt, frameFor(ctl, sel), handleTol(ctl), controlGrowth(ctl)) !== null) return true;
  return grabsSelection(ctl.tool) && hitsSelection(ctl, pt, sel);
}

/** A second press on a picture crops it, unless it lands on a handle of its frame other than
 *  the pivot, a dot on the picture's middle. `held` takes only a picture already selected. */
function cropAt(ctl: ControllerState, pt: Point, held: boolean): boolean {
  const hit = topmostAt(ctl, pt);
  if (!canCrop(hit) || (held && !ctl.selectedIds.includes(hit.id))) return false;
  const sel = framedShapes(ctl);
  const frame = sel.length > 0 ? frameFor(ctl, sel) : null;
  const control = frame ? controlAt(pt, frame, handleTol(ctl), controlGrowth(ctl)) : null;
  if (control && control !== 'pivot') return false;
  return beginCrop(ctl, hit.id);
}

/** Whether a press lands on the selection: inside its box, or on one of the shapes in it —
 *  an arrow is its line, having no box to be inside of. */
function hitsSelection(ctl: ControllerState, pt: Point, sel: Shape[]): boolean {
  const frame = frameFor(ctl, sel);
  if (!frame.ends && pointInQuad(pt, frame.corners)) return true;
  return sel.some((s) => hitTest(s, pt.x, pt.y, SELECT_TOL * controlGrowth(ctl)));
}

/** The topmost selected text node under a point. Only a selected one: a press on ink that
 *  is not held is the press that puts the selection away. */
function selectedTextAt(pt: Point, sel: Shape[]): string | null {
  for (let i = sel.length - 1; i >= 0; i--) {
    const s = sel[i]!;
    if (s.type === 'text' && hitTest(s, pt.x, pt.y, SELECT_TOL)) return s.id;
  }
  return null;
}

/**
 * Ask the surface to open its editor on the selected text node, and say whether it did:
 * what Enter means with a text box held. One node only — Enter over a group would have to
 * pick one — and never while a box is already open, where Enter is the writing's own key.
 */
export function editSelectedText(ctl: ControllerState): boolean {
  if (ctl.textEditing || !ctl.hooks.openTextEditor) return false;
  const sel = selectedShapes(ctl);
  if (sel.length !== 1 || sel[0]!.type !== 'text') return false;
  // A keyboard is no hand, and asking to write means the caret goes in the box.
  ctl.hooks.openTextEditor(sel[0]!.id, 'mouse');
  return true;
}

/** Select-tool pointer-down. In order: a handle of the current selection; an additive press
 *  on ink adds its mark and moves the selection, or, on a mark already held, moves the
 *  selection and drops the mark only if the press was a tap — the modifiers that add are
 *  also the ones that snap and lock a move, so a drag must still move; a grab inside the
 *  frame moves the group; a tap on ink not selected selects its whole mark and starts
 *  moving; empty space begins a marquee. `taps` is the press count, so a second press
 *  narrows the mark to the one shape under it. */
export function selectDown(ctl: ControllerState, pt: Point, additive: boolean, taps = 1): void {
  if (taps > 1 && !additive && cropAt(ctl, pt, false)) return;
  if (handleDown(ctl, pt)) return;
  const sel = selectedShapes(ctl);
  const frame = sel.length > 0 ? frameFor(ctl, sel) : null;
  const hit = topmostAt(ctl, pt);
  if (additive && hit) {
    const mark = markOf(ctl.scene, hit.id);
    const held = mark.every((id) => ctl.selectedIds.includes(id));
    if (!held) toggleSelected(ctl, mark);
    beginMove(ctl, selectedShapes(ctl), pt);
    if (!held) return;
    if (ctl.xform?.mode === 'move') {
      ctl.xform.tapDrops = mark;
      return;
    }
    // Nothing a move could take hold of (locked ink, or a lone magnifier's part): the press
    // is only ever the tap, so the mark goes now.
    ctl.spanDrag = null;
    ctl.xform = null;
    toggleSelected(ctl, mark);
    return;
  }
  // A second press drills into the mark, each further press one group deeper, down to the
  // one shape under the pointer on its own.
  if (taps > 1 && hit) {
    const levels = markLevels(ctl.scene, hit.id);
    setSelection(ctl, levels[Math.min(taps - 1, levels.length - 1)]!);
    beginMove(ctl, selectedShapes(ctl), pt);
    return;
  }
  // A grab inside the frame drags the selection, except an arrow, which has no box: the
  // ink hit test below starts its move. With a modifier too, which snaps or locks the move.
  if (frame && !frame.ends && pointInQuad(pt, frame.corners)) {
    beginMove(ctl, sel, pt);
    return;
  }
  if (hit) {
    // Ink already held keeps the selection it is in, so a drilled-into shape stays alone.
    if (!ctl.selectedIds.includes(hit.id)) setSelection(ctl, markOf(ctl.scene, hit.id));
    beginMove(ctl, selectedShapes(ctl), pt);
    return;
  }
  // Empty space: marquee. Non-additive clears the selection now, so a bare tap deselects.
  if (additive) {
    ctl.marquee = { start: pt, cur: pt, base: [...ctl.selectedIds] };
  } else {
    const had = ctl.selectedIds.length > 0;
    setSelection(ctl, []);
    ctl.marquee = { start: pt, cur: pt, base: [] };
    if (had) ctl.hooks.onChange();
  }
}

/**
 * Say which text node the surface has an editor open on, `null` when it closed one. The
 * editor is the surface's own DOM element, so this is the only way the controller learns of
 * it: it hides the selection frame while a box is up ({@link framedShapes}) and it is what
 * a tool change closes ({@link setTool}). Returns whether it changed.
 */
export function setTextEditing(ctl: ControllerState, id: string | null): boolean {
  if (ctl.textEditing === id) return false;
  ctl.textEditing = id;
  return true;
}

/** Toggle shapes in/out of the selection, as one: a whole mark joins or leaves together. */
export function toggleSelected(ctl: ControllerState, ids: string[]): void {
  const held = ids.every((id) => ctl.selectedIds.includes(id));
  setSelection(
    ctl,
    held ? ctl.selectedIds.filter((x) => !ids.includes(x)) : [...ctl.selectedIds, ...ids.filter((id) => !ctl.selectedIds.includes(id))],
  );
  ctl.hooks.onChange();
}

/** Select what a tool just placed, and only that: the frame is there so the thing just
 *  added can be adjusted, so it holds the one shape, never the mark it landed in. An arrow
 *  dropped beside ink offers the arrow's own ends, not a box around the neighbourhood. */
export function selectPlaced(ctl: ControllerState, id: string): void {
  setSelection(ctl, [id]);
  ctl.quietSelection = isTapPlace(ctl.tool);
  ctl.hooks.onChange();
}

/** The topmost text node at a point, for a surface opening its editor. */
export function textAt(ctl: ControllerState, pt: Point): string | null {
  const hit = topmostAt(ctl, pt);
  return hit?.type === 'text' ? hit.id : null;
}

/**
 * The shape a press with the tool in hand would take hold of, or `null` ({@link picksUp}).
 * The one answer, so what lights under the pointer ({@link hoverAt}) is what the press
 * takes ({@link pointerDown}).
 */
export function grabbableAt(ctl: ControllerState, pt: Point): Shape | null {
  const picks = picksUp(ctl.tool);
  if (!picks) return null;
  return topmostAt(ctl, pt, picks === 'any' ? undefined : (s) => s.type === picks);
}

/** The topmost note whose pin is at `pt`: what a press takes whatever tool is in hand. */
export function pinAt(ctl: ControllerState, pt: Point): Shape | null {
  const notes = ctl.scene.resolvedNotes();
  const tol = SELECT_TOL * controlGrowth(ctl);
  for (let i = notes.length - 1; i >= 0; i--) if (pinHit(notes[i]!, pt.x, pt.y, tol)) return notes[i]!;

  return null;
}

/**
 * What the pointer is hovering over: the faint outline that says a press here would take
 * hold of this. Offered by the tools whose press takes something ({@link grabbableAt}),
 * and only between gestures. Returns whether it changed.
 */
export function hoverAt(ctl: ControllerState, pt: Point | null): boolean {
  const gesture = ctl.xform || ctl.spanDrag || ctl.pivotDrag || ctl.marquee;
  const idle = !gesture && !ctl.textEditing && !ctl.cropId;
  // A pin is under the hand whatever tool holds it, as it is taken whatever tool presses it.
  const hit = idle && pt ? (grabbableAt(ctl, pt) ?? pinAt(ctl, pt)) : null;
  // The Select tool takes the whole mark; a placing tool takes the one object it would adjust.
  const ids = hit ? (ctl.tool === 'select' ? markOf(ctl.scene, hit.id) : [hit.id]) : [];
  const same = ids.length === ctl.hoverIds.length && ids.every((id, i) => id === ctl.hoverIds[i]);
  if (same) return false;
  ctl.hoverIds = ids;
  return true;
}

/** The hovered mark's per-shape outlines, minus anything already selected, which wears the
 *  selection frame instead. */
export function hoverForRender(ctl: ControllerState): [Point, Point, Point, Point][] {
  const outlines: [Point, Point, Point, Point][] = [];
  for (const id of ctl.hoverIds) {
    if (ctl.selectedIds.includes(id)) continue;
    const shape = ctl.scene.resolvedShape(id);
    if (shape && !isPin(shape)) outlines.push(obbCorners(shape));
  }
  return outlines;
}

/**
 * What a marquee as it stands would take, unioned with what it started from: every shape
 * the sweep actually overlaps ({@link intersectsBox}), not every shape whose box it
 * touches. A bounding box would take an arrow the pointer is nowhere near, which is not
 * what hovering over the same place offers ({@link topmostAt}).
 */
export function marqueeIds(ctl: ControllerState, m: Marquee): string[] {
  const r = marqueeRect(m);
  const box = { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
  const swept: string[] = [];
  for (const s of pickable(ctl)) if (!s.locked && intersectsBox(s, box, SELECT_TOL)) swept.push(s.id);

  return [...new Set([...m.base, ...notesAside(ctl, swept)])];
}

/**
 * `ids` less its notes when it holds anything else: among marks a note is in the way of what
 * is being gathered, while a sweep over notes alone is about them. A note is still taken by
 * a press, or added to what is held by a modifier.
 */
function notesAside(ctl: ControllerState, ids: string[]): string[] {
  const ink = ids.filter((id) => ctl.scene.get(id)?.type !== 'note');
  return ink.length > 0 ? ink : ids;
}

/** Outline what the sweep is about to take, the way a hover outlines what a press would
 *  take. Returns whether it changed. */
export function marqueeHover(ctl: ControllerState): boolean {
  const ids = ctl.marquee ? marqueeIds(ctl, ctl.marquee) : [];
  const same = ids.length === ctl.hoverIds.length && ids.every((id, i) => id === ctl.hoverIds[i]);
  if (same) return false;
  ctl.hoverIds = ids;
  return true;
}

/** Finish a marquee: select what it covers ({@link marqueeIds}). */
export function finishMarquee(ctl: ControllerState): void {
  const m = ctl.marquee;
  ctl.marquee = null;
  if (!m) return;
  ctl.hoverIds = [];
  const ids = marqueeIds(ctl, m);
  setSelection(ctl, ids);
  ctl.hooks.onChange();
}

/** Commit the finished gesture: every shape whose transform changed, as one batch and
 *  undo entry. */
export function selectUp(ctl: ControllerState): void {
  if (ctl.pivotDrag) {
    finishPivotDrag(ctl);
    return;
  }
  if (ctl.spanDrag) {
    finishSpanDrag(ctl);
    return;
  }
  const drag = ctl.xform;
  ctl.xform = null;
  const born = ctl.dragBorn;
  ctl.dragBorn = null;
  if (!drag) return;
  // A no-op gesture emits no op, so this `done` is what drops peers' preview.
  emitTransformPreview(ctl, drag, true);
  // A modifier-tap on held ink: it leaves the selection, the move never having begun.
  if (drag.tapDrops && !drag.moved) {
    toggleSelected(ctl, drag.tapDrops);
    return;
  }
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const id of drag.ids) {
    const orig = drag.origs.get(id)!;
    const last = drag.last.get(id)!;
    if (transformsEqual(orig, last)) continue;
    const shape = ctl.scene.get(id);
    const settled = shape?.type === 'note' ? settledNote(shape.geometry as NoteGeometry, last) : null;
    if (shape && settled) {
      const local = ctl.scene.toLocalTransform(id, settled.transform);
      ops.push({ id, stamp: ctl.clock.tick(), fields: { transform: local, geometry: settled.geometry } });
      undo.push({
        id,
        prev: { transform: drag.localOrigs.get(id)!, geometry: shape.geometry },
        next: { transform: local, geometry: settled.geometry },
      });
      continue;
    }
    // The gesture ran in page space; what's stored is frame-local.
    const local = ctl.scene.toLocalTransform(id, last);
    ops.push({ id, stamp: ctl.clock.tick(), fields: { transform: local } });
    undo.push({ id, prev: { transform: drag.localOrigs.get(id)! }, next: { transform: local } });
  }
  if (ops.length === 0) {
    ctl.hooks.onChange();
    return;
  }
  commit(ctl, ops);
  // An Alt-drag's copies were born for this gesture, so their birth and their placement are
  // one action to take back.
  record(ctl, [...(born ? takeBirth(ctl, born) : []), ...undo]);
}

/**
 * Where a note a resize let go of stands, stored the way a note is (`null` for a move, which
 * stores as it is): an area takes the size it was pulled to into its box, and a point goes
 * where it was carried. Either way the transform is a plain move again, as a note's always
 * is.
 */
function settledNote(g: NoteGeometry, t: Transform): { transform: Transform; geometry: NoteGeometry } | null {
  if (t[0] === 1 && t[1] === 0 && t[2] === 0 && t[3] === 1) return null;
  const a = applyTransform(t, 0, 0);
  if (!g.area) return { transform: translation(a.x, a.y), geometry: g };
  const c = applyTransform(t, g.w, g.h);
  const minX = Math.min(a.x, c.x);
  const minY = Math.min(a.y, c.y);
  return {
    transform: translation(minX, minY),
    geometry: { ...g, w: Math.abs(c.x - a.x), h: Math.abs(c.y - a.y) },
  };
}

/** The undo entry a duplicating drag's copies were recorded with, taken off the stack so it
 *  can be folded into the gesture's own. Empty if anything else recorded meanwhile. */
function takeBirth(ctl: ControllerState, born: string[]): FieldPatch[] {
  const top = ctl.undoStack[ctl.undoStack.length - 1];
  if (!top || top.length !== born.length || !top.every((p) => born.includes(p.id))) return [];
  ctl.undoStack.pop();
  return top;
}

/**
 * Everything a press or a sweep can take hold of, in paint order: the drawing, then the
 * aids this device placed on top of it ({@link isTransientType}), then the notes pinned
 * over both ({@link isNoteType}). Their own lists on the Scene, appended here, because a
 * straightedge lies over the ink and is taken hold of before it, and a pin over that — but
 * nothing that renders, exports or erases wants them.
 */
function pickable(ctl: ControllerState): Shape[] {
  const shapes = ctl.scene.resolvedShapes();
  const aids = ctl.scene.resolvedTransients();
  const notes = ctl.scene.resolvedNotes();
  return aids.length === 0 && notes.length === 0 ? shapes : [...shapes, ...aids, ...notes];
}

/** The topmost live shape hit by a tap, resolved to page space. `wanted` narrows what
 *  counts, for a tool that only picks up one kind of thing ({@link grabbableAt}). */
export function topmostAt(ctl: ControllerState, pt: Point, wanted?: (s: Shape) => boolean): Shape | null {
  const shapes = pickable(ctl);
  const tol = SELECT_TOL * controlGrowth(ctl);
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]!;
    if (wanted && !wanted(s)) continue;
    if (hitTest(s, pt.x, pt.y, tol)) return s;
  }
  return null;
}
