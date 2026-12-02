import {
  ANCHOR_INHERITANCE,
  type EndpointAnchor,
  type EndpointAnchors,
  type FramePose,
  type FrameRect,
  type FrameSize,
  GROUP_INHERITANCE,
  type NormalizedPivot,
  type ReferenceFrame,
  type TransformInheritance,
  anchorBaseOn,
  anchorPageOn,
  effectiveFrameTransform,
  isEndpointAnchored,
  reposeUnder,
  targetFramePose,
  toFrameLocal,
} from "../model/frames.ts";
import { invert, multiply } from "../model/matrix.ts";
import type { FrameLink } from "../model/scene.ts";
import {
  IDENTITY_TRANSFORM,
  type Point,
  type SegmentGeometry,
  type Shape,
  type ShapeFields,
  type Transform,
} from "../model/shapes.ts";
import { obbCorners, pagePoints } from "../render/geometry.ts";
import type { PutOp } from "../sync/ops.ts";
import { commit } from "./commit.ts";
import { erase, record } from "./history.ts";
import { setSelection } from "./select.ts";
import { copySpan } from "./span.ts";
import type { ControllerState, FieldPatch } from "./state.ts";

/**
 * How far a frame target's rect may differ from the anchor before the ladder counts as
 * wrong rather than imprecise (logical px; see {@link correctAnchor}). Only
 * here so floating-point noise doesn't write to the op log per stroke.
 */
const ANCHOR_TOLERANCE = 0.5;

/** A shape's endpoint anchors as a complete pair. */
function currentAnchors(shape: Shape): EndpointAnchors {
  return { a: shape.anchors?.a ?? null, b: shape.anchors?.b ?? null };
}

/** Collapse an all-null pair to `null`, so "unanchored" has one representation. */
export function normalizeAnchors(anchors: EndpointAnchors | null): EndpointAnchors | null {
  if (!anchors) return null;
  return anchors.a === null && anchors.b === null ? null : anchors;
}

/** Create a non-rendering {@link ReferenceFrame} and return its id. `size` is the base
 *  box child transforms are expressed against, `pivot` the point `pose.x/y` pins in the
 *  space it lives in: the page, or `parent`'s when it hangs off another frame. Frames don't
 *  render, take paint order, consume an annotation id, or enter undo. Throws `RangeError` for an
 *  unknown parent. */
export function addReferenceFrame(
  ctl: ControllerState,
  size: FrameSize,
  pivot: NormalizedPivot,
  pose: FramePose,
  parent: FrameLink | null = null,
): string {
  if (parent) requireFrame(ctl, parent.id);
  ctl.frameSeq += 1;
  const id = `${ctl.hooks.author}:frame:${ctl.frameSeq}`;
  commit(ctl, [
    {
      kind: "frame",
      id,
      stamp: ctl.clock.tick(),
      fields: {
        pose: { ...pose },
        size: { ...size },
        pivot: { ...pivot },
        parentId: parent?.id ?? null,
        transformInheritance: { ...(parent?.inheritance ?? GROUP_INHERITANCE) },
        deleted: false,
      },
    },
  ]);
  return id;
}

/** Re-pose a frame, moving every attached shape per its policy. Not undoable. Throws
 *  `RangeError` for an unknown frame. */
export function updateReferenceFrame(ctl: ControllerState, id: string, pose: FramePose): void {
  requireFrame(ctl, id);
  commit(ctl, [{ kind: "frame", id, stamp: ctl.clock.tick(), fields: { pose: { ...pose } } }]);
}

/** Attach shapes to a frame under one inheritance policy, preserving visible geometry:
 *  page-space transforms become frame-local, written with `parentId` and
 *  `transformInheritance` under one stamp. One undo entry. Throws `RangeError` before
 *  mutating if the frame or any shape is unknown. */
export function attachToReferenceFrame(
  ctl: ControllerState,
  shapeIds: string[],
  frameId: string,
  inheritance: TransformInheritance,
): void {
  const { ops, undo } = homeOps(ctl, shapeIds, frameId, inheritance);
  if (ops.length === 0) return;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
}

/**
 * The ops and inverses that re-home `shapeIds` onto `frameId` (or the page, for `null`)
 * without moving them or committing. Split out for the caller that puts this in someone
 * else's batch: a run re-homes its earlier ink in the op that commits the stroke which
 * changed the answer ({@link runHomeOps}). Throws `RangeError` before building anything.
 */
export function homeOps(
  ctl: ControllerState,
  shapeIds: string[],
  frameId: string | null,
  inheritance: TransformInheritance,
): { ops: PutOp[]; undo: FieldPatch[] } {
  const frame = frameId === null ? null : requireFrame(ctl, frameId);
  const resolved = shapeIds.map((id) => {
    const shape = ctl.scene.resolvedShape(id);
    if (!shape) throw new RangeError(`unknown shape: ${id}`);
    // Endpoint anchors already say what to follow; a whole-shape binding would fight them.
    if (isEndpointAnchored(shape)) {
      throw new RangeError(`shape has endpoint anchors, detach them first: ${id}`);
    }
    return shape;
  });
  const policy: TransformInheritance = { ...inheritance };
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const shape of resolved) {
    const stored = ctl.scene.get(shape.id)!;
    if (frame === null && stored.parentId === null) continue;
    const fields: ShapeFields =
      frame === null
        ? detachFields(ctl, shape.id)
        : {
            transform: ctl.scene.toLocalIn(frame.id, policy, shape.transform),
            parentId: frame.id,
            transformInheritance: policy,
          };
    ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields });
    undo.push({
      id: shape.id,
      prev: {
        transform: stored.transform,
        parentId: stored.parentId,
        transformInheritance: stored.transformInheritance,
      },
      next: fields,
    });
  }
  return { ops, undo };
}

/**
 * The ops and inverses that hang frames `frameIds` off `parentId` (or the page, for `null`)
 * under `inheritance` without moving them or anything in them: each pose is re-expressed in
 * the new space ({@link reposeUnder}), and `parentId`, `transformInheritance` and `pose` go
 * in one op. Throws `RangeError` for an unknown frame, a target's frame (whatever tracks the
 * targets poses those on the page), or a parent inside the frame it would carry.
 */
export function frameHomeOps(
  ctl: ControllerState,
  frameIds: string[],
  parentId: string | null,
  inheritance: TransformInheritance,
): { ops: PutOp[]; undo: FieldPatch[] } {
  const to: Transform =
    parentId === null
      ? IDENTITY_TRANSFORM
      : (requireFrame(ctl, parentId), ctl.scene.frameTransform(parentId, inheritance)!);
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const id of frameIds) {
    const frame = requireFrame(ctl, id);
    if (frame.target) throw new RangeError(`a target's frame is always top-level: ${id}`);
    if (parentId !== null && ctl.scene.frameChain(parentId).includes(id)) {
      throw new RangeError(`frame would hang inside itself: ${id}`);
    }
    const link = ctl.scene.frameParentOf(id);
    const from = link ? ctl.scene.frameTransform(link.id, link.inheritance)! : IDENTITY_TRANSFORM;
    const next = {
      pose: reposeUnder(frame.pose, multiply(invert(to), from)),
      parentId,
      transformInheritance: { ...inheritance },
    };
    ops.push({ kind: "frame", id, stamp: ctl.clock.tick(), fields: next });
    undo.push({
      kind: "frame",
      id,
      prev: {
        pose: frame.pose,
        parentId: frame.parentId,
        transformInheritance: frame.transformInheritance,
      },
      next,
    });
  }
  return { ops, undo };
}

/** Detach shapes from their frame, baking the resolved page-space transform into the
 *  stored one. One undo entry. Top-level shapes are skipped; throws `RangeError` for an
 *  unknown shape. */
export function detachFromReferenceFrame(ctl: ControllerState, shapeIds: string[]): void {
  const stored = shapeIds.map((id) => {
    const shape = ctl.scene.get(id);
    if (!shape) throw new RangeError(`unknown shape: ${id}`);
    return shape;
  });
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const shape of stored) {
    if (shape.parentId === null) continue;
    const fields = detachFields(ctl, shape.id);
    ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields });
    undo.push({
      id: shape.id,
      prev: {
        transform: shape.transform,
        parentId: shape.parentId,
        transformInheritance: shape.transformInheritance,
      },
      next: fields,
    });
  }
  if (ops.length === 0) return;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
}

/** Tombstone a frame. Everything bound to it, frames hanging off it included, is released to
 *  the page first, geometry preserved, in the same batch, so nothing dangles off a dead
 *  frame. Throws `RangeError` for an unknown frame. Not undoable; clears the redo stack so
 *  nothing can re-bind to the tombstone. */
export function deleteReferenceFrame(ctl: ControllerState, id: string): void {
  requireFrame(ctl, id);
  const children = ctl.scene.childFramesOf(id).map((f) => f.id);
  const ops: PutOp[] = [...frameHomeOps(ctl, children, null, GROUP_INHERITANCE).ops];
  for (const shape of ctl.scene.shapes()) {
    if (shape.parentId === id) {
      ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields: detachFields(ctl, shape.id) });
      continue;
    }
    // A connector pinned here is dangling too: bake its span and drop only the anchors
    // that pointed here.
    const anchors = currentAnchors(shape);
    if (anchors.a?.frameId !== id && anchors.b?.frameId !== id) continue;
    const span = resolvedSpan(ctl, shape.id);
    ops.push({
      id: shape.id,
      stamp: ctl.clock.tick(),
      fields: {
        transform: [...IDENTITY_TRANSFORM],
        geometry: span,
        anchors: normalizeAnchors({
          a: anchors.a?.frameId === id ? null : anchors.a,
          b: anchors.b?.frameId === id ? null : anchors.b,
        }),
      },
    });
  }
  ops.push({ kind: "frame", id, stamp: ctl.clock.tick(), fields: { deleted: true } });
  ctl.redoStack = [];
  commit(ctl, ops);
}

/** Pin one end of a segment to a reference frame, so an arrow spans two elements that
 *  move independently. `at` is a point in the frame's base box; omit it to pin where the
 *  end is now. Any whole-shape attachment is baked away in the same op. One undo entry.
 *  Throws `RangeError` for an unknown shape or frame, or a non-segment. */
export function anchorEndpoint(
  ctl: ControllerState,
  shapeId: string,
  end: "a" | "b",
  frameId: string,
  at?: Point,
): void {
  const stored = ctl.scene.get(shapeId);
  if (!stored) throw new RangeError(`unknown shape: ${shapeId}`);
  if (stored.type !== "arrow") {
    throw new RangeError(`endpoint anchors need an arrow, got ${stored.type}`);
  }
  requireFrame(ctl, frameId);
  const span = resolvedSpan(ctl, shapeId);
  const point = at ?? ctl.scene.toFrameBasePoint(frameId, span[end])!;
  commitAnchors(ctl, stored, span, {
    ...currentAnchors(stored),
    [end]: { frameId, at: { x: point.x, y: point.y } },
  });
}

/** Unpin one end, leaving it where it was drawn. Throws `RangeError` for an unknown shape. */
export function detachEndpoint(ctl: ControllerState, shapeId: string, end: "a" | "b"): void {
  const stored = ctl.scene.get(shapeId);
  if (!stored) throw new RangeError(`unknown shape: ${shapeId}`);
  if (!currentAnchors(stored)[end]) return;
  commitAnchors(ctl, stored, resolvedSpan(ctl, shapeId), {
    ...currentAnchors(stored),
    [end]: null,
  });
}

/** A segment's page-space geometry (frames and anchors resolved), curve included. */
export function resolvedSpan(ctl: ControllerState, shapeId: string): SegmentGeometry {
  const resolved = ctl.scene.resolvedShape(shapeId)!;
  const [a, b] = pagePoints(resolved);
  return copySpan({
    a: a ?? { x: 0, y: 0 },
    b: b ?? { x: 0, y: 0 },
    curve: (resolved.geometry as SegmentGeometry).curve,
  });
}

/** Write a segment's new anchor set as one op, baking its visible span into `geometry`
 *  under an identity transform as the fallback for an unresolvable frame, and clearing
 *  any whole-shape binding so only one thing places the shape. */
export function commitAnchors(
  ctl: ControllerState,
  stored: Shape,
  span: SegmentGeometry,
  anchors: EndpointAnchors | null,
): void {
  const fields: ShapeFields = {
    transform: [...IDENTITY_TRANSFORM],
    geometry: span,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    anchors: normalizeAnchors(anchors),
  };
  ctl.redoStack = [];
  commit(ctl, [{ id: stored.id, stamp: ctl.clock.tick(), fields }]);
  record(ctl, [
    {
      id: stored.id,
      prev: {
        transform: stored.transform,
        geometry: stored.geometry,
        parentId: stored.parentId,
        transformInheritance: stored.transformInheritance,
        anchors: normalizeAnchors(currentAnchors(stored)),
      },
      next: fields,
    },
  ]);
}

/** The field triple that lifts a shape back to top level at its visible position. */
export function detachFields(ctl: ControllerState, id: string): ShapeFields {
  return {
    transform: ctl.scene.resolvedShape(id)!.transform,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
  };
}

export function requireFrame(ctl: ControllerState, id: string): ReferenceFrame {
  const frame = ctl.scene.getFrame(id);
  if (!frame) throw new RangeError(`unknown reference frame: ${id}`);
  return frame;
}

/** Where the world says the targets are now, applied as a live override on every bound
 *  frame, committing nothing ({@link Scene.previewFramePoses}). `clip` is how much of
 *  each target shows ({@link Scene.previewFrameClips}); it rides the same call because
 *  a window's position and what covers it are one read, and a frame apart would show
 *  ink clipped to where its window used to be. */
export function previewFramePoses(
  ctl: ControllerState,
  poses: { frameId: string; pose: FramePose; clip?: FrameRect[] | null }[],
): void {
  // The first word on a frame we anchored ourselves is a correction, not motion: applied
  // to the document rather than overriding it.
  const applied = poses.map((entry) => {
    const corrected = correctAnchor(ctl, entry.frameId, entry.pose);
    return corrected ? { ...entry, pose: corrected } : entry;
  });
  ctl.scene.previewFramePoses(applied.map(({ frameId, pose }) => [frameId, pose]));
  ctl.scene.previewFrameClips(
    poses.filter((p) => p.clip).map(({ frameId, clip }) => [frameId, clip!] as [string, FrameRect[]]),
  );
  ctl.hooks.onChange();
}

/**
 * The world's first word on a frame this surface anchored itself: re-anchor it rather
 * than re-pose it. The frame's rect came from the ladder, a pushed copy of the last
 * screen walk, while the stroke was drawn against the live picture; a scroll or a
 * switched tab prompts no walk, so the ink is stored at a wrong offset. Treating the
 * first pose as motion drags the children with it and makes the error permanent. So the
 * true rect becomes the frame's pose and base size, and everything bound is rewritten so
 * no mark shifts. Committed and not undoable: an undo would put the error back.
 *
 * Returns the pose to preview instead of the one passed in, or `null` for an ordinary
 * frame whose poses are motion.
 */
export function correctAnchor(
  ctl: ControllerState,
  frameId: string,
  pose: FramePose,
): FramePose | null {
  // Consumed either way: a frame is guessed at once.
  if (!ctl.provisionalFrames.delete(frameId)) return null;
  // No live pose is in effect yet, so this is the stored one.
  const frame = ctl.scene.getFrame(frameId);
  if (!frame) return null;
  // The rect each pose describes, recovered through the base it was measured against;
  // here the base is the remembered size, so this reads back the true one.
  const rect: FrameRect = {
    x: pose.x,
    y: pose.y,
    w: pose.scaleX * frame.size.w,
    h: pose.scaleY * frame.size.h,
  };
  const off = (a: number, b: number) => Math.abs(a - b) > ANCHOR_TOLERANCE;
  // The ladder was right, the common case, which must cost no op.
  if (
    !off(rect.x, frame.pose.x) &&
    !off(rect.y, frame.pose.y) &&
    !off(rect.w, frame.size.w * frame.pose.scaleX) &&
    !off(rect.h, frame.size.h * frame.pose.scaleY)
  ) {
    return null;
  }
  const size: FrameSize = { w: rect.w, h: rect.h };
  const next: ReferenceFrame = { ...frame, pose: targetFramePose(size, rect), size };
  const ops: PutOp[] = [];
  for (const shape of ctl.scene.shapes()) {
    const stored = ctl.scene.get(shape.id);
    if (!stored) continue;
    const anchors = stored.anchors ?? null;
    const pinned = anchors?.a?.frameId === frameId || anchors?.b?.frameId === frameId;
    if (stored.parentId !== frameId && !pinned) continue;
    const fields: ShapeFields = {};
    if (stored.parentId === frameId) {
      // Where it is now, through the pose being replaced: where it was drawn and has to stay.
      const page = ctl.scene.resolvedShape(shape.id);
      if (page) {
        // The same default `bindingOf` resolves with.
        const inheritance = stored.transformInheritance ?? GROUP_INHERITANCE;
        fields.transform = toFrameLocal(next, inheritance, page.transform);
      }
    }
    if (pinned && anchors) {
      const move = (end: EndpointAnchor | null): EndpointAnchor | null =>
        end && end.frameId === frameId
          ? { frameId, at: anchorBaseOn(next, anchorPageOn(frame, end.at)) }
          : end;
      fields.anchors = { a: move(anchors.a), b: move(anchors.b) };
    }
    if (Object.keys(fields).length > 0) {
      ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields });
    }
  }
  // A group on the frame stays where it is the same way, and carries its own ink with it.
  for (const child of ctl.scene.childFramesOf(frameId)) {
    const inheritance = child.transformInheritance;
    const delta = multiply(
      invert(effectiveFrameTransform(next, inheritance)),
      effectiveFrameTransform(frame, inheritance),
    );
    ops.push({
      kind: "frame",
      id: child.id,
      stamp: ctl.clock.tick(),
      fields: { pose: reposeUnder(child.pose, delta) },
    });
  }
  ops.push({
    kind: "frame",
    id: frameId,
    stamp: ctl.clock.tick(),
    fields: { pose: next.pose, size },
  });
  // One batch, so no peer sees the frame moved without its children.
  commit(ctl, ops);
  return next.pose;
}

/** Commit the live poses in effect as ordinary frame ops. Called only by the surface
 *  whose app tracks the targets, once motion stops, so live overrides and committed poses can't race. */
export function settleFramePoses(ctl: ControllerState): void {
  const ops: PutOp[] = [];
  for (const frame of ctl.scene.frames()) {
    const live = ctl.scene.livePoseOf(frame.id);
    if (live) ops.push({ kind: "frame", id: frame.id, stamp: ctl.clock.tick(), fields: { pose: { ...live } } });
  }
  if (ops.length === 0) return;
  commit(ctl, ops);
}

/** Which frames follow something that no longer exists, so their ink stops being
 *  painted ({@link Scene.previewFrameOrphans}). Applied like a pose, committing nothing.
 *  Orphans are dropped from the selection: handles around invisible ink control nothing. */
export function previewFrameOrphans(ctl: ControllerState, frameIds: Iterable<string>): void {
  ctl.scene.previewFrameOrphans(frameIds);
  if (!ctl.scene.orphansAreShown() && ctl.selectedIds.length > 0) {
    const hidden = new Set(ctl.scene.orphanedShapeIds());
    const kept = ctl.selectedIds.filter((id) => !hidden.has(id));
    if (kept.length !== ctl.selectedIds.length) setSelection(ctl, kept);
  }
  ctl.hooks.onChange();
}

/** Paint orphaned ink anyway. A view choice this surface makes for itself. */
export function showOrphans(ctl: ControllerState, on: boolean): void {
  if (ctl.scene.orphansAreShown() === on) return;
  ctl.scene.showOrphans(on);
  ctl.hooks.onChange();
}

/** Every shape whose target is gone. */
export function orphanedShapeIds(ctl: ControllerState): string[] {
  return ctl.scene.orphanedShapeIds();
}

/** Leave orphaned ink on the page where it last was, as top-level ink. Undoable. */
export function flattenOrphans(ctl: ControllerState): void {
  const ids = orphanedShapeIds(ctl);
  if (ids.length === 0) return;
  const attached: string[] = [];
  for (const id of ids) {
    const stored = ctl.scene.get(id);
    if (!stored) continue;
    const anchors = currentAnchors(stored);
    if (anchors.a) detachEndpoint(ctl, id, "a");
    if (anchors.b) detachEndpoint(ctl, id, "b");
    if (stored.parentId) attached.push(id);
  }
  if (attached.length > 0) detachFromReferenceFrame(ctl, attached);
}

/** Throw orphaned ink away. Undoable. */
export function removeOrphans(ctl: ControllerState): void {
  const ids = orphanedShapeIds(ctl);
  if (ids.length > 0) erase(ctl, ids);
}

/** One thing a verb on the selection acts on: a group held whole, or a shape on its own,
 *  with where it hangs now. */
export interface HeldUnit {
  kind: "frame" | "shape";
  id: string;
  parent: FrameLink | null;
}

/**
 * The held shapes as things. A shape stands for itself unless every shape of a group it is
 * in is held, and then the outermost such group stands for all of them: a group selected
 * whole regroups, ungroups and re-homes as one frame, keeping whatever it has inside, and a
 * shape drilled out of one goes on its own. Ink pinned by its ends is left out: an anchor
 * already says what each end follows, and a binding would fight it.
 */
export function heldUnits(ctl: ControllerState, ids: readonly string[]): HeldUnit[] {
  const held = new Set(ids);
  const seen = new Set<string>();
  const out: HeldUnit[] = [];
  for (const id of ids) {
    const shape = ctl.scene.resolvedShape(id);
    if (!shape || isEndpointAnchored(shape)) continue;
    const whole = ctl.scene
      .groupsOf(id)
      .find((g) => ctl.scene.shapesUnder(g).every((s) => held.has(s)));
    const key = whole ?? id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(
      whole
        ? { kind: "frame", id: whole, parent: ctl.scene.frameParentOf(whole) }
        : { kind: "shape", id, parent: ctl.scene.bindingOf(id) },
    );
  }
  return out;
}

/** The ops and inverses that hang `units` off `frameId` (or the page) without moving them. */
export function unitHomeOps(
  ctl: ControllerState,
  units: HeldUnit[],
  frameId: string | null,
  inheritance: TransformInheritance,
): { ops: PutOp[]; undo: FieldPatch[] } {
  const of = (kind: HeldUnit["kind"]) => units.filter((u) => u.kind === kind).map((u) => u.id);
  const shapes = homeOps(ctl, of("shape"), frameId, inheritance);
  const frames = frameHomeOps(ctl, of("frame"), frameId, inheritance);
  return { ops: [...frames.ops, ...shapes.ops], undo: [...frames.undo, ...shapes.undo] };
}

/**
 * Re-home the held shapes onto `frameId` (or the page) as one undoable action, nothing
 * moving: a group held whole goes as the group, so a group taken onto a window stays a
 * group and rides it ({@link heldUnits}). What is already there is left alone.
 */
export function rehomeHeld(
  ctl: ControllerState,
  ids: readonly string[],
  frameId: string | null,
  inheritance: TransformInheritance,
): void {
  const same = (l: TransformInheritance) =>
    l.rotation === inheritance.rotation && l.scale === inheritance.scale;
  const there = (link: FrameLink | null) =>
    (link?.id ?? null) === frameId && (link === null || same(link.inheritance));
  const units = heldUnits(ctl, ids).filter((u) => !there(u.parent));
  const { ops, undo } = unitHomeOps(ctl, units, frameId, inheritance);
  if (ops.length === 0) return;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
}

/** The shapes `units` stand for. */
function unitShapes(ctl: ControllerState, units: HeldUnit[]): string[] {
  return units.flatMap((u) => (u.kind === "frame" ? ctl.scene.shapesUnder(u.id) : [u.id]));
}

/**
 * Where a group of `units` hangs: the nearest frame every one of them is in, a window, an
 * element or a group, with the link they share into it. Ink on two windows has no frame in
 * common and is grouped on the page, off both. A group on a window takes the windowed
 * ink's own link (position only unless every piece said otherwise), so the group responds
 * to the window as its pieces did; one inside a group follows it completely.
 */
export function commonHome(ctl: ControllerState, units: HeldUnit[]): FrameLink | null {
  let shared: string[] | null = null;
  for (const unit of units) {
    const chain = unit.parent ? ctl.scene.frameChain(unit.parent.id) : [];
    shared = shared === null ? chain : shared.filter((f) => chain.includes(f));
  }
  const home = shared?.[0];
  if (home === undefined) return null;
  if (!ctl.scene.getFrame(home)?.target) {
    return { id: home, inheritance: { ...GROUP_INHERITANCE } };
  }
  const links = units.map((unit) => {
    const chain = ctl.scene.frameChain(unit.parent!.id);
    const below = chain.indexOf(home) - 1;
    return below < 0
      ? unit.parent!.inheritance
      : ctl.scene.frameParentOf(chain[below]!)!.inheritance;
  });
  const first = links[0]!;
  const agree = links.every((l) => l.rotation === first.rotation && l.scale === first.scale);
  return { id: home, inheritance: { ...(agree ? first : ANCHOR_INHERITANCE) } };
}

/** A new group frame hung off `home` (or the page), upright on the page round the
 *  page-space `corners` and posed at their box's top-left, so nothing moves by joining. */
export function newGroup(ctl: ControllerState, corners: Point[], home: FrameLink | null): string {
  const minX = Math.min(...corners.map((p) => p.x));
  const minY = Math.min(...corners.map((p) => p.y));
  const maxX = Math.max(...corners.map((p) => p.x));
  const maxY = Math.max(...corners.map((p) => p.y));
  const page: FramePose = { x: minX, y: minY, scaleX: 1, scaleY: 1, rotation: 0 };
  const space = home ? ctl.scene.frameTransform(home.id, home.inheritance) : null;
  return addReferenceFrame(
    ctl,
    { w: maxX - minX, h: maxY - minY },
    { x: 0, y: 0 },
    space ? reposeUnder(page, invert(space)) : page,
    home,
  );
}

/**
 * Make the selection one thing: a reference frame with no target — a group somebody made
 * rather than a window to follow — holding every held unit ({@link heldUnits}). A press on
 * any member then takes the whole group ({@link Scene.groupOf}).
 *
 * The group hangs where its pieces do ({@link commonHome}): ink on a window is grouped on
 * that window and keeps riding it, groups held whole nest inside the new one, and pieces
 * with nothing in common go on the page. One undoable action. Returns the frame's id, or
 * `null` where there were not two things to group.
 */
export function groupSelection(ctl: ControllerState): string | null {
  const units = heldUnits(ctl, ctl.selectedIds);
  if (units.length < 2) return null;
  const home = commonHome(ctl, units);
  const ids = unitShapes(ctl, units);
  const corners = ids.flatMap((s) => {
    const shape = ctl.scene.resolvedShape(s);
    return shape ? obbCorners(shape) : [];
  });
  const id = newGroup(ctl, corners, home);
  const { ops, undo } = unitHomeOps(ctl, units, id, GROUP_INHERITANCE);
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
  setSelection(ctl, ids);
  ctl.hooks.onChange();
  return id;
}

/**
 * Take apart the groups held whole, one level: what was in each goes where the group hung,
 * on the group's own link, so ink grouped on a window is back on the window. A shape
 * drilled out of a group steps out of that one group. Ink on a window stays on its window,
 * which is the attachment panel's business, not this chord's. One undoable action; nothing
 * moves.
 *
 * The emptied frame is left behind rather than tombstoned — a tombstone resolves as
 * identity for anything still bound to it, which is what an undo of this would rebind to.
 * It renders nothing, follows nothing and is never offered.
 */
export function ungroupSelection(ctl: ControllerState): boolean {
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  const take = (part: { ops: PutOp[]; undo: FieldPatch[] }) => {
    ops.push(...part.ops);
    undo.push(...part.undo);
  };
  for (const unit of heldUnits(ctl, ctl.selectedIds)) {
    const group = unit.kind === "frame" ? unit.id : unit.parent?.id;
    if (!group || ctl.scene.getFrame(group)?.target) continue;
    const out = ctl.scene.frameParentOf(group);
    const to = out?.id ?? null;
    const inheritance = out?.inheritance ?? GROUP_INHERITANCE;
    if (unit.kind === "shape") {
      take(homeOps(ctl, [unit.id], to, inheritance));
      continue;
    }
    const shapes = ctl.scene.shapes().filter((s) => ctl.scene.bindingOf(s.id)?.id === group);
    take(homeOps(ctl, shapes.map((s) => s.id), to, inheritance));
    take(frameHomeOps(ctl, ctl.scene.childFramesOf(group).map((f) => f.id), to, inheritance));
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
  ctl.hooks.onChange();
  return true;
}
