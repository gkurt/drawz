/**
 * Reference frames: a non-rendering record that owns shapes and decides which parts of its
 * transform they inherit. One primitive serves a durable group (inherit everything) and a
 * semantic element anchor (position only). A frame carries a canonical TRS pose rather
 * than a matrix, since dropping rotation or scale is only well-defined on stored
 * components. `pose.x`/`pose.y` is where the pivot lands, as a fraction of the base
 * {@link FrameSize}. Attachment always includes translation.
 *
 * Frames nest to any depth: a frame may hang off another exactly as a shape does
 * (`parentId` + `transformInheritance`), its pose then local to that parent, so a group
 * can live on a window and a group in a group. Each link filters only the pose of the
 * frame it attaches to; what that frame took from its own ancestors is the space it lives
 * in, so a chain resolves as a scene graph does. A frame following a target is always a
 * root, its parent ignored, because whatever tracks the target poses it on the page. A cycle (only two
 * peers re-parenting at once can make one) is broken at its newest link, the one that
 * closed it, on every replica alike ({@link Scene.frameParentOf}).
 */
import { apply, applyLinear, fromTRS, invert, multiply, translation } from "./matrix.ts";
import type { Point, Transform } from "./shapes.ts";

/** A frame's canonical translate/rotate/scale pose. `x`/`y` place the pivot; `rotation` is radians. */
export interface FramePose {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}

/** A frame's base size in logical units. Fixed at creation: `pose.scaleX/scaleY` express
 *  later growth, so the pivot fraction keeps meaning the same point. */
export interface FrameSize {
  w: number;
  h: number;
}

/** The pivot as a fraction of the base size: `{ x: 0.5, y: 0.5 }` is the center. */
export interface NormalizedPivot {
  /** 0..1 across the frame's base width. */
  x: number;
  /** 0..1 across the frame's base height. */
  y: number;
}

/** Which components of the pose a child picks up. Translation is not a flag: it is the meaning of attachment. */
export interface TransformInheritance {
  rotation: boolean;
  scale: boolean;
}

/** A durable group: children follow the frame completely. */
export const GROUP_INHERITANCE: TransformInheritance = { rotation: true, scale: true };

/** A semantic element anchor: children follow the position only. */
export const ANCHOR_INHERITANCE: TransformInheritance = { rotation: false, scale: false };

/**
 * What in the world a frame tracks. The binding is durable, the pose is not: the id
 * survives a save and a late join, and whatever tracks targets resolves it back to a live
 * rectangle. `id` is that tracker's own name for it (`window:42`, say, or a path into the
 * window's accessibility tree, `window:42#3/1`).
 */
export interface FrameTarget {
  kind: "window" | "element";
  id: string;
}

/** Whether two bindings name the same thing: the find-or-create key, so twenty shapes on one window share one frame. */
export function sameTarget(a: FrameTarget | null, b: FrameTarget | null): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.id === b.id;
}

/** A target frame's pivot: its box's top-left, not the center. A window that grew downward
 *  kept its top-left, so pivoting there keeps ink still through a resize. */
export const TARGET_PIVOT: NormalizedPivot = { x: 0, y: 0 };

/** A box in the drawing's own logical page space. */
export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The pose that puts a frame's `base` box over `rect`. `base` is the target's box when
 *  bound, so a target resized since reports it as scale. */
export function targetFramePose(base: FrameSize, rect: FrameRect): FramePose {
  return {
    x: rect.x,
    y: rect.y,
    scaleX: base.w > 0 ? rect.w / base.w : 1,
    scaleY: base.h > 0 ? rect.h / base.h : 1,
    rotation: 0,
  };
}

/** A reference frame record. Merged field-by-field like a shape, tombstoned rather than
 *  removed. Never rendered, hit-tested or part of paint order. */
export interface ReferenceFrame {
  id: string;
  pose: FramePose;
  size: FrameSize;
  pivot: NormalizedPivot;
  /** What this frame follows, or `null` for a plain group posed only by the user. */
  target: FrameTarget | null;
  /** The frame this one hangs off, or `null` at top level; `pose` is then local to it. As
   *  stored: a target frame, a dead or missing parent, or a link that closes a cycle
   *  resolves as top level ({@link Scene.frameParentOf}). */
  parentId: string | null;
  /** Which parts of the parent's pose this frame inherits. Written with `parentId` and
   *  `pose` in one op, as a shape's binding is. */
  transformInheritance: TransformInheritance;
  /** Tombstone; a deleted frame resolves as identity for any child still bound to it. */
  deleted: boolean;
}

/** The mutable field groups of a frame, each carrying its own merge stamp. */
export type ReferenceFrameFields = Partial<
  Pick<
    ReferenceFrame,
    "pose" | "size" | "pivot" | "target" | "parentId" | "transformInheritance" | "deleted"
  >
>;

/** The matrix a child inherits from `frame` under `inheritance`: the pose with non-inherited
 *  components neutralized, re-pinned so its pivot lands at `pose.x/y`. Maps the child into
 *  the space `frame` lives in, which is the page only for a top-level frame;
 *  {@link Scene.frameTransform} chains it through the ancestors. */
export function effectiveFrameTransform(
  frame: ReferenceFrame,
  inheritance: TransformInheritance,
): Transform {
  const scaleX = inheritance.scale ? frame.pose.scaleX : 1;
  const scaleY = inheritance.scale ? frame.pose.scaleY : 1;
  const rotation = inheritance.rotation ? frame.pose.rotation : 0;
  return multiply(
    fromTRS(frame.pose.x, frame.pose.y, scaleX, scaleY, rotation),
    translation(-frame.size.w * frame.pivot.x, -frame.size.h * frame.pivot.y),
  );
}

/** The frame-local transform to store on a child so it appears at `worldTransform`, against
 *  `frame` alone: a page-space answer only for a top-level frame, such as a target's. A
 *  nested one goes through {@link Scene.toLocalIn}. */
export function toFrameLocal(
  frame: ReferenceFrame,
  inheritance: TransformInheritance,
  worldTransform: Transform,
): Transform {
  return multiply(invert(effectiveFrameTransform(frame, inheritance)), worldTransform);
}

/**
 * The pose that keeps a frame where it is when the space its pose is read in changes:
 * `delta` maps the old space into the new one (`invert(newSpace) · oldSpace`). Exact when
 * `delta` keeps shape (a move, a turn, an even scale), which re-homing a position-only frame
 * always is. A pose has no room for the shear an uneven scale of a turned frame would need,
 * so there each of the frame's own axes keeps its direction and length instead.
 */
export function reposeUnder(pose: FramePose, delta: Transform): FramePose {
  const at = apply(delta, pose.x, pose.y);
  const c = Math.cos(pose.rotation);
  const s = Math.sin(pose.rotation);
  const ux = applyLinear(delta, c, s);
  const uy = applyLinear(delta, -s, c);
  return {
    x: at.x,
    y: at.y,
    scaleX: pose.scaleX * Math.hypot(ux.x, ux.y),
    scaleY: pose.scaleY * Math.hypot(uy.x, uy.y),
    rotation: pose.rotation + Math.atan2(c * ux.y - s * ux.x, c * ux.x + s * ux.y),
  };
}

/** One endpoint of a segment pinned to a frame. `at` is a point in the frame's base box,
 *  so it names a spot on the element. Endpoints always resolve with full inheritance: a
 *  pinned point must track its element as it resizes, or a growing element would swallow
 *  the arrowhead. */
export interface EndpointAnchor {
  frameId: string;
  at: Point;
}

/** Which ends of a segment are pinned. Either may be `null`. */
export interface EndpointAnchors {
  a: EndpointAnchor | null;
  b: EndpointAnchor | null;
}

/** Endpoint anchors resolve a point, which must follow its element completely. Not configurable. */
export const ENDPOINT_INHERITANCE: TransformInheritance = GROUP_INHERITANCE;

/** Where a point in `frame`'s base box lands in page space, and its inverse. These take the
 *  frame itself so one not yet in a scene can be measured, which re-anchoring a target's
 *  frame needs; a target's frame is top-level, so its pose is page space. */
export function anchorPageOn(frame: ReferenceFrame, at: Point): Point {
  return apply(effectiveFrameTransform(frame, ENDPOINT_INHERITANCE), at.x, at.y);
}

export function anchorBaseOn(frame: ReferenceFrame, page: Point): Point {
  return apply(invert(effectiveFrameTransform(frame, ENDPOINT_INHERITANCE)), page.x, page.y);
}

/** Whether either end is pinned to a frame. Such a shape's endpoints are defined by their anchors, so transform gestures exclude it. */
export function isEndpointAnchored(shape: { anchors?: EndpointAnchors | null }): boolean {
  const { anchors } = shape;
  return !!anchors && (anchors.a !== null || anchors.b !== null);
}
