import { isEndpointAnchored } from "../model/frames.ts";
import {
  applyLinear,
  applyLinearInverse,
  decompose,
  invert,
  multiply,
  rotateAbout,
  scaleAboutLocal,
  snapAngle,
  translation,
} from "../model/matrix.ts";
import {
  COUNTER_SIZE_STEP,
  type CounterGeometry,
  isConstrainedImage,
  isConstrainedText,
  type Point,
  type Shape,
  type Transform,
  rulerUnit,
} from "../model/shapes.ts";
import {
  applyTransform,
  magnifierPartAt,
  localBounds,
  localPivot,
  pagePivot,
  snapSize,
} from "../render/geometry.ts";
import {
  RULER_DEPTH_STEP,
  logicalPer,
  rulerFrame,
  rulerLengthStep,
  rulerScale,
} from "../render/ruler.ts";
import type { ResizeGrip } from "../render/live.ts";
import type { PutOp } from "../sync/ops.ts";
import { commit } from "./commit.ts";
import { recordOrFold } from "./history.ts";
import { duplicateInPlace } from "./clipboard.ts";
import { groupPivotLocal } from "./pivot.ts";
import { groupFrameOf, notePoses, selectedShapes } from "./select.ts";
import { boxOver, snapMove, snapPoint } from "./snapping.ts";
import { beginSpanDrag } from "./span.ts";
import type { ControllerState, FieldPatch, XformDrag } from "./state.ts";

/**
 * How far a turn goes, from the gesture's own sweep. Shift lands the result on the angle
 * grid ({@link snapAngle}) rather than rounding the sweep: what the user is aiming at
 * is the shape's own angle, so a shape grabbed 4° off true snaps to true and not to 4°
 * plus a step. `base` is the pose the delta is composed onto — the shape's transform at
 * grab, or the group frame's.
 */
function turn(base: Transform, sweep: number, snap: boolean): number {
  if (!snap) return sweep;
  const from = decompose(base).rotation;
  return snapAngle(from + sweep) - from;
}

/** How far (logical) a modifier-press on selected ink travels before it is a move rather
 *  than a tap that drops the ink from the selection. */
const TAP_SLOP = 3;

/** Minimum absolute scale during a resize, so a shape never collapses or flips. */
const MIN_SCALE = 0.02;

/** Clamp a resize scale to a small positive minimum. */
function clampScale(s: number): number {
  return s < MIN_SCALE ? MIN_SCALE : s;
}

/** The shapes a transform gesture can move: an endpoint-anchored connector is positioned
 *  by its anchors. */
function transformable(shapes: Shape[]): Shape[] {
  return shapes.filter((s) => !isEndpointAnchored(s) && !s.locked);
}

/** Capture a gesture's per-shape bases: the resolved page-space transform the math runs
 *  in, and the stored frame-local transform undo and Escape restore. */
export function xformBases(
  ctl: ControllerState,
  shapes: Shape[],
): Pick<XformDrag, "origs" | "last" | "localOrigs"> {
  const origs = new Map<string, Transform>();
  const last = new Map<string, Transform>();
  const localOrigs = new Map<string, Transform>();
  for (const s of shapes) {
    origs.set(s.id, [...s.transform]);
    last.set(s.id, [...s.transform]);
    localOrigs.set(s.id, [...(ctl.scene.get(s.id)?.transform ?? s.transform)]);
  }
  return { origs, last, localOrigs };
}

/** Store a previewed page-space transform as the shape's stored transform, frame-local
 *  when attached. */
export function localPut(ctl: ControllerState, id: string, world: Transform): PutOp {
  return {
    id,
    stamp: ctl.clock.tick(),
    fields: { transform: ctl.scene.toLocalTransform(id, world) },
  };
}

/**
 * Take hold of `shapes` to move them. With Alt held at the press the gesture moves copies
 * instead, leaving the originals where they are — the pointer's own duplicate. The copies
 * land where the originals stand, since the drag about to run is what moves them.
 */
export function beginMove(ctl: ControllerState, shapes: Shape[], pt: Point): void {
  ctl.pivotShown = false;
  // A magnifier's lens and the detail it shows move apart, each taken by itself; between
  // them, on the line back, the whole of it moves.
  const only = shapes.length === 1 && !ctl.duplicating && !shapes[0]!.locked ? shapes[0]! : null;
  const part = only ? magnifierPartAt(only, pt) : null;
  if (only && part) {
    beginSpanDrag(ctl, only, part, pt);
    return;
  }
  let held = shapes;
  if (ctl.duplicating && transformable(shapes).length > 0) {
    const born = duplicateInPlace(ctl);
    if (born.length > 0) {
      ctl.dragBorn = born;
      held = selectedShapes(ctl);
    }
  }
  const movable = transformable(held);
  if (movable.length === 0) return;
  const drag: XformDrag = {
    mode: "move",
    ids: movable.map((s) => s.id),
    ...xformBases(ctl, movable),
    grab: pt,
  };
  // A multi-move carries the group frame so it slides with the shapes.
  if (movable.length > 1) {
    drag.group = true;
    drag.frameOrig = [...groupFrameOf(ctl, held).transform];
  }
  ctl.xform = drag;
  ctl.hooks.onChange();
}

/** How far one press of an arrow key moves the selection (logical), and how far with
 *  Shift: a step to place something by eye, and a stride to cross the page with. */
export const NUDGE_STEP = 1;
export const NUDGE_STRIDE = 10;

/**
 * Move the selection by a page-space delta, as the keyboard does it. A run of presses on
 * one selection folds into a single undo entry, so a mark walked into place is one action
 * to take back. Ink pinned by both ends is left alone, as a drag leaves it alone.
 */
export function nudgeSelection(ctl: ControllerState, dx: number, dy: number): boolean {
  const movable = transformable(selectedShapes(ctl));
  if (movable.length === 0 || (dx === 0 && dy === 0)) return false;
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const shape of movable) {
    const world = multiply(translation(dx, dy), shape.transform);
    const local = ctl.scene.toLocalTransform(shape.id, world);
    const was = ctl.scene.get(shape.id)?.transform;
    if (!was) continue;
    ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields: { transform: local } });
    undo.push({ id: shape.id, prev: { transform: was }, next: { transform: local } });
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  recordOrFold(ctl, undo, `nudge:${movable.map((s) => s.id).join(",")}`);
  ctl.hooks.onChange();
  return true;
}

/** Begin rotating the whole group about the group-frame center. */
export function beginGroupRotate(ctl: ControllerState, shapes: Shape[], pt: Point): void {
  const movable = transformable(shapes);
  if (movable.length === 0) return;
  const gf = groupFrameOf(ctl, shapes);
  const gp = groupPivotLocal(gf);
  const center = applyTransform(gf.transform, gp.x, gp.y);
  ctl.xform = {
    mode: "rotate",
    group: true,
    ids: movable.map((s) => s.id),
    ...xformBases(ctl, movable),
    grab: pt,
    frameOrig: [...gf.transform],
    center,
    pivotAt: center,
    startAngle: Math.atan2(pt.y - center.y, pt.x - center.x),
  };
  ctl.hooks.onChange();
}

/** Where a grip takes hold of a box given by its local corners (TL, TR, BR, BL), the point
 *  across the box a plain resize holds still, and the one axis a side scales along. */
function gripPoints(
  box: Point[],
  grip: ResizeGrip,
): { grabbed: Point; opp: Point; axis?: "x" | "y" } {
  const i = Number(grip.slice(-1));
  if (grip.startsWith("corner")) return { grabbed: box[i]!, opp: box[(i + 2) % 4]! };
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  return {
    grabbed: mid(box[i]!, box[(i + 1) % 4]!),
    opp: mid(box[(i + 2) % 4]!, box[(i + 3) % 4]!),
    axis: i % 2 === 0 ? "y" : "x",
  };
}

/** Begin resizing the whole group about the opposite corner or side along the frame's own axes.
 *  Free unless Shift is held; a rotated member ends up sheared, which the affine
 *  transform represents exactly. */
export function beginGroupResize(
  ctl: ControllerState,
  shapes: Shape[],
  grip: ResizeGrip,
  pt: Point,
): void {
  const movable = transformable(shapes);
  if (movable.length === 0) return;
  const gf = groupFrameOf(ctl, shapes);
  const boxCorners: Point[] = [
    { x: 0, y: 0 },
    { x: gf.w, y: 0 },
    { x: gf.w, y: gf.h },
    { x: 0, y: gf.h },
  ];
  const { grabbed, opp: oppLocal, axis } = gripPoints(boxCorners, grip);
  const oppPage = applyTransform(gf.transform, oppLocal.x, oppLocal.y);
  ctl.xform = {
    mode: "resize",
    group: true,
    grip,
    axis,
    ids: movable.map((s) => s.id),
    ...xformBases(ctl, movable),
    grab: pt,
    frameOrig: [...gf.transform],
    oppLocal,
    oppPage,
    grabLocal: grabbed,
    // The frame's own pivot: the middle until it is dragged elsewhere, and dragged there
    // it lasts as long as the selection does ({@link groupPivotLocal}).
    pivotLocal: groupPivotLocal(gf),
    pivotAt: oppPage,
  };
  ctl.hooks.onChange();
}

/** Apply one page-space delta to every group member and the frame, previewing locally
 *  and streaming to peers; the batch commits on release. */
export function applyGroupDelta(ctl: ControllerState, drag: XformDrag, d: Transform): void {
  const batch: PutOp[] = [];
  for (const id of drag.ids) {
    const next = multiply(d, drag.origs.get(id)!);
    drag.last.set(id, next);
    batch.push(localPut(ctl, id, next));
  }
  ctl.scene.applyBatch(batch);
  if (drag.frameOrig && ctl.groupFrame) {
    ctl.groupFrame.transform = multiply(d, drag.frameOrig);
    // The box moved with the ink, so this is where it now stands: without saying so it
    // would read as the ink having moved out from under it ({@link groupFrameOf}).
    notePoses(ctl, selectedShapes(ctl));
  }
  emitTransformPreview(ctl, drag, false);
  ctl.hooks.onChange();
}

/** Stream the gesture's transforms to peers as a preview (or a final `done` frame). An
 *  aid's is nobody else's to preview, so a gesture that moved only rulers streams nothing
 *  and needs no `done` either. */
export function emitTransformPreview(ctl: ControllerState, drag: XformDrag, done: boolean): void {
  const ids = drag.ids.filter((id) => !ctl.scene.isTransient(id));
  if (ids.length === 0) return;
  ctl.hooks.emitTransform?.({
    author: ctl.hooks.author,
    entries: ids.map((id) => ({ id, transform: drag.last.get(id)! })),
    done,
  });
}

/**
 * What a ruler being resized snaps to under Shift, or `null` for anything else: its sizes at
 * grab, and how far apart the lengths it lands on are — half a minor tick of the scale it is
 * being read at, which does not move with the length ({@link rulerLengthStep}).
 */
function rulerSnapBase(
  ctl: ControllerState,
  shape: Shape,
): { len: number; depth: number; lenStep: number } | null {
  if (shape.type !== "ruler") return null;
  const f = rulerFrame(shape);
  if (!f) return null;
  const unit = rulerUnit(shape.geometry);
  const per = logicalPer(unit, ctl.hooks.sourcePixels?.() ?? null) ?? logicalPer("pct", null)!;
  return { len: f.len, depth: f.depth, lenStep: rulerLengthStep(rulerScale(f.len, unit, per)) };
}

/**
 * A ruler's resize under Shift: both sizes stepped, rather than the ratio kept. Keeping the
 * ratio of a straightedge is the one thing Shift could do that nobody wants — length and
 * thickness are unrelated on one — where landing the length on a marking and the thickness
 * on a plain fraction of the depth it was drawn at is what a ruler is resized for. Returns
 * the factors that put the stepped sizes where the free ones were heading.
 */
function snappedFactors(
  snap: { len: number; depth: number; lenStep: number },
  freeX: number,
  freeY: number,
): [number, number] {
  const len = snapSize(snap.len * freeX, snap.lenStep);
  const depth = snapSize(snap.depth * freeY, RULER_DEPTH_STEP);
  return [snap.len > 0 ? len / snap.len : freeX, snap.depth > 0 ? depth / snap.depth : freeY];
}

/** What a counter being resized snaps to under Shift, or `null` for anything else: the scale
 *  it is drawn at now, and the step that scale lands on — {@link COUNTER_SIZE_STEP} of the
 *  size the badge was placed at. */
function counterSnapBase(shape: Shape): { scale: number; step: number } | null {
  if (shape.type !== "counter" && shape.type !== "stamp") return null;
  if (!((shape.geometry as CounterGeometry).r > 0)) return null;
  return { scale: decompose(shape.transform).scaleX, step: COUNTER_SIZE_STEP };
}

/** A counter's resize under Shift: the one factor stepped. A badge is a circle scaled
 *  uniformly whichever corner is pulled, so the ratio Shift would keep is kept already;
 *  landing on a plain fraction or multiple of the size it was placed at is what is left for
 *  Shift to mean. */
function snappedScale(snap: { scale: number; step: number }, free: number): number {
  if (!(snap.scale > 0)) return free;
  return snapSize(snap.scale * free, snap.step) / snap.scale;
}

/** Resolve a resize's per-axis factors under the size constraints. The kinds with a native
 *  ratio keep it ({@link beginResize}). Shift preserves the ratio the box had when Shift was
 *  pressed (the prior move's factors), so you can free-resize into a shape and then Shift to
 *  keep it; on a ruler or a counter, which have no ratio worth keeping, it steps the sizes
 *  instead. No constraint passes the free factors through and resets the baseline. */
export function lockedFactors(
  drag: XformDrag,
  freeX: number,
  freeY: number,
  aspect: boolean,
): [number, number] {
  if (drag.axis) return sideFactors(drag, freeX, freeY, aspect);
  let outX = freeX;
  let outY = freeY;
  if (drag.rulerSnap) {
    if (aspect) [outX, outY] = snappedFactors(drag.rulerSnap, freeX, freeY);
    drag.prevFree = { x: freeX, y: freeY };
    return [outX, outY];
  }
  if (drag.counterSnap) {
    const f = Math.max(freeX, freeY);
    const s = aspect ? snappedScale(drag.counterSnap, f) : f;
    drag.prevFree = { x: freeX, y: freeY };
    return [s, s];
  }
  if (drag.lockAspect) {
    const f = Math.max(freeX, freeY);
    outX = f;
    outY = f;
  } else if (aspect) {
    if (!drag.aspectBaseline) {
      // The prior move's factors, or 1:1 when Shift was already held at grab.
      drag.aspectBaseline = drag.prevFree ? { ...drag.prevFree } : { x: 1, y: 1 };
    }
    const b = drag.aspectBaseline;
    const g = Math.max(freeX / b.x, freeY / b.y);
    outX = b.x * g;
    outY = b.y * g;
  } else {
    drag.aspectBaseline = undefined;
  }
  drag.prevFree = { x: freeX, y: freeY };
  return [outX, outY];
}

/** A side grip's factors: the other axis left alone, unless the shape keeps its ratio or
 *  Shift asks it to, when the one factor scales both and the box grows about its midline. */
function sideFactors(
  drag: XformDrag,
  freeX: number,
  freeY: number,
  aspect: boolean,
): [number, number] {
  drag.prevFree = { x: freeX, y: freeY };
  const f = drag.axis === "x" ? freeX : freeY;
  if (drag.counterSnap) {
    const s = aspect ? snappedScale(drag.counterSnap, f) : f;
    return [s, s];
  }
  if (drag.lockAspect || aspect) return [f, f];
  return drag.axis === "x" ? [f, 1] : [1, f];
}

export function beginRotate(ctl: ControllerState, shape: Shape, pt: Point): void {
  const center = pagePivot(shape);
  ctl.xform = {
    mode: "rotate",
    ids: [shape.id],
    ...xformBases(ctl, [shape]),
    grab: pt,
    center,
    pivotAt: center,
    startAngle: Math.atan2(pt.y - center.y, pt.x - center.x),
  };
  ctl.hooks.onChange();
}

export function beginResize(ctl: ControllerState, shape: Shape, grip: ResizeGrip, pt: Point): void {
  const lb = localBounds(shape);
  const localCorners: Point[] = [
    { x: lb.minX, y: lb.minY },
    { x: lb.maxX, y: lb.minY },
    { x: lb.maxX, y: lb.maxY },
    { x: lb.minX, y: lb.maxY },
  ];
  const { grabbed, opp: oppLocal, axis } = gripPoints(localCorners, grip);
  const oppPage = applyTransform(shape.transform, oppLocal.x, oppLocal.y);
  const grabbedPage = applyTransform(shape.transform, grabbed.x, grabbed.y);
  ctl.xform = {
    mode: "resize",
    grip,
    axis,
    ids: [shape.id],
    ...xformBases(ctl, [shape]),
    grab: pt,
    slip: { x: pt.x - grabbedPage.x, y: pt.y - grabbedPage.y },
    oppLocal,
    oppPage,
    grabLocal: grabbed,
    pivotLocal: localPivot(shape),
    pivotAt: oppPage,
    // A box its own content gave keeps its ratio: a picture at its natural size, writing
    // measured from itself. A box the user drew is an area, reshaped freely, and what
    // goes in it refits — the writing to the box, the picture centred inside it.
    lockAspect:
      (shape.type === "image" && !isConstrainedImage(shape)) ||
      (shape.type === "text" && !isConstrainedText(shape)),
    rulerSnap: rulerSnapBase(ctl, shape),
    counterSnap: counterSnapBase(shape),
  };
  ctl.hooks.onChange();
}

/**
 * Where a resize holds still, and how far the grabbed corner is from it. The opposite
 * corner by default; the shape's pivot while the gesture is pinned there, which grows the
 * box out from that point. `base` is the frame the gesture's math runs in — the shape's
 * transform at grab, or the group frame's.
 */
function resizeAbout(
  drag: XformDrag,
  base: Transform,
  fromPivot: boolean,
): { local: Point; page: Point; d: Point } {
  const local = (fromPivot ? drag.pivotLocal : drag.oppLocal) ?? { x: 0, y: 0 };
  const page = fromPivot ? applyTransform(base, local.x, local.y) : drag.oppPage!;
  const grabbed = drag.grabLocal ?? local;
  return { local, page, d: { x: grabbed.x - local.x, y: grabbed.y - local.y } };
}

/** An axis the held point and the grabbed corner share has no length to scale along, so it
 *  is left alone rather than driven to infinity. */
const MIN_SPAN = 1e-6;

function axisFactor(reach: number, span: number): number {
  return Math.abs(span) < MIN_SPAN ? 1 : clampScale(reach / span);
}

/** The eight directions a Shift-held move keeps to, exact so a move along an axis stays on it. */
const COMPASS: readonly Point[] = [
  { x: 1, y: 0 },
  { x: Math.SQRT1_2, y: Math.SQRT1_2 },
  { x: 0, y: 1 },
  { x: -Math.SQRT1_2, y: Math.SQRT1_2 },
  { x: -1, y: 0 },
  { x: -Math.SQRT1_2, y: -Math.SQRT1_2 },
  { x: 0, y: -1 },
  { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
];

/** A move held to the nearest compass direction, as Shift holds a turn to the angle grid; the
 *  pointer's reach along that line is how far it goes. */
export function onCompass(d: Point): Point {
  const k = (Math.round(Math.atan2(d.y, d.x) / (Math.PI / 4)) + 8) % 8;
  const u = COMPASS[k]!;
  const along = d.x * u.x + d.y * u.y;
  return { x: along * u.x, y: along * u.y };
}

/** What a move holds, posed as it was at grab. */
function shapesAtGrab(ctl: ControllerState, drag: XformDrag): Shape[] {
  const held = new Set(drag.ids);
  return [...ctl.scene.resolvedShapes(), ...ctl.scene.resolvedTransients(), ...ctl.scene.resolvedNotes()]
    .filter((s) => held.has(s.id))
    .map((s) => ({ ...s, transform: drag.origs.get(s.id) ?? s.transform }));
}

/** The page axes a resize's grabbed point snaps along: both for a corner, and for a side the
 *  one it pulls along while the frame stands square to the page — a side pulled across a
 *  line it cannot reach would only draw a guide that explains nothing. */
function sideFree(drag: XformDrag, base: Transform): { x: boolean; y: boolean } {
  if (!drag.axis) return { x: true, y: true };
  const way = applyLinear(base, drag.axis === "x" ? 1 : 0, drag.axis === "y" ? 1 : 0);
  if (Math.abs(way.y) < 1e-9 * Math.abs(way.x)) return { x: true, y: false };
  if (Math.abs(way.x) < 1e-9 * Math.abs(way.y)) return { x: false, y: true };
  return { x: true, y: true };
}

/** Apply the active transform gesture at the pointer, previewing locally; commits on release. */
export function updateXform(
  ctl: ControllerState,
  pt: Point,
  mods: { aspect: boolean; snap: boolean; fromPivot: boolean },
): void {
  const drag = ctl.xform;
  if (!drag) return;
  const { aspect, snap, fromPivot } = mods;
  ctl.snapGuides = null;
  if (drag.mode === "move") {
    const d = { x: pt.x - drag.grab.x, y: pt.y - drag.grab.y };
    if (drag.tapDrops && !drag.moved) {
      if (Math.hypot(d.x, d.y) < TAP_SLOP) return;
      drag.moved = true;
    }
    let { x, y } = aspect ? onCompass(d) : d;
    if (snap) {
      if (drag.grabBox === undefined) drag.grabBox = boxOver(shapesAtGrab(ctl, drag));
      // A move held to an axis snaps along it alone, and a diagonal not at all, so Shift's
      // hold stays a hold.
      const free = aspect ? { x: Math.abs(y) < 1e-9, y: Math.abs(x) < 1e-9 } : { x: true, y: true };
      if (drag.grabBox) ({ dx: x, dy: y } = snapMove(ctl, new Set(drag.ids), drag.grabBox, x, y, free));
    }
    applyGroupDelta(ctl, drag, translation(x, y));
    return;
  }
  if (drag.group) {
    // Group rotate/resize: one page-space delta applied to every member and the frame.
    // Resize scales about the opposite corner along the frame's axes (`frame·localScale·frame⁻¹`).
    let d: Transform;
    if (drag.mode === "rotate") {
      const c = drag.center!;
      const angle = Math.atan2(pt.y - c.y, pt.x - c.x);
      d = rotateAbout(c.x, c.y, turn(drag.frameOrig!, angle - drag.startAngle!, aspect));
    } else {
      const fo = drag.frameOrig!;
      const about = resizeAbout(drag, fo, fromPivot);
      drag.pivotAt = about.page;
      const at = snap ? snapPoint(ctl, new Set(drag.ids), pt, sideFree(drag, fo)) : pt;
      const w = applyLinearInverse(fo, at.x - about.page.x, at.y - about.page.y);
      const [fx, fy] = lockedFactors(drag, axisFactor(w.x, about.d.x), axisFactor(w.y, about.d.y), aspect);
      d = multiply(multiply(fo, scaleAboutLocal(about.local, fx, fy)), invert(fo));
    }
    applyGroupDelta(ctl, drag, d);
    return;
  }
  // Resize / rotate: a single grabbed shape, composed as a delta on `orig`.
  const id = drag.ids[0]!;
  const orig = drag.origs.get(id)!;
  let next: Transform;
  if (drag.mode === "rotate") {
    // A left-multiply keeps rotation and scale shear-free.
    const c = drag.center!;
    const angle = Math.atan2(pt.y - c.y, pt.x - c.x);
    next = multiply(rotateAbout(c.x, c.y, turn(orig, angle - drag.startAngle!, aspect)), orig);
  } else {
    // A local-space scaling about the fixed pivot so the grabbed corner lands under the
    // pointer: solve `orig` linear · (fx·dx, fy·dy) = (pointer − pivot), then
    // right-multiply so the pivot stays pinned.
    const about = resizeAbout(drag, orig, fromPivot);
    drag.pivotAt = about.page;
    // Where the grabbed corner is, rather than the pointer, which took it off to one side.
    const free = { x: pt.x - (drag.slip?.x ?? 0), y: pt.y - (drag.slip?.y ?? 0) };
    const to = snap ? snapPoint(ctl, new Set(drag.ids), free, sideFree(drag, orig)) : free;
    const w = applyLinearInverse(orig, to.x - about.page.x, to.y - about.page.y);
    const [fx, fy] = lockedFactors(drag, axisFactor(w.x, about.d.x), axisFactor(w.y, about.d.y), aspect);
    next = multiply(orig, scaleAboutLocal(about.local, fx, fy));
  }
  drag.last.set(id, next);
  ctl.scene.applyPut(localPut(ctl, id, next));
  emitTransformPreview(ctl, drag, false);
  ctl.hooks.onChange();
}
