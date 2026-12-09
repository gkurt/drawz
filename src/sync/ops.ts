/**
 * The op protocol. A single op is a put: create-or-patch of one record, carrying the field
 * groups it changes and one {@link Stamp}. Erase and clear are puts setting `deleted`, a
 * reorder a put setting `z`. Ops are commutative and idempotent under the scene's per-field
 * last-write-wins merge, so relaying in any order and replaying a log converges.
 *
 * Record kinds share the wire, tagged by `kind`: shapes (tag absent, so ops from before
 * reference frames stay valid), {@link ReferenceFrame}s, comment threads and their
 * messages (`../model/threads.ts`), and the drawing's ground (`../model/ground.ts`). A user action produces a batch
 * applied and undone as a unit; batches are what cross the wire (`draw-ops`). In-flight
 * strokes stream separately as {@link Provisional} frames on the low-latency channel and
 * are superseded by the committed put.
 */
import type { Stamp } from '#src/model/clock.ts';
import type { ReferenceFrameFields } from '#src/model/frames.ts';
import type { GroundFields } from '#src/model/ground.ts';
import type { Geometry, Shape, ShapeFields, StrokePoints, Transform } from '#src/model/shapes.ts';
import type { MessageFields, ThreadFields } from '#src/model/threads.ts';

/** Create-or-patch one shape's fields. `kind` defaults to a shape, so every op serialized before reference frames is still a valid shape put. */
export interface ShapePutOp {
  kind?: 'shape';
  id: string;
  stamp: Stamp;
  fields: ShapeFields;
}

/** Create-or-patch one reference frame's fields. Frames live in their own keyspace. */
export interface FramePutOp {
  kind: 'frame';
  id: string;
  stamp: Stamp;
  fields: ReferenceFrameFields;
}

/** Create-or-patch one comment thread's fields. */
export interface ThreadPutOp {
  kind: 'thread';
  id: string;
  stamp: Stamp;
  fields: ThreadFields;
}

/** Create-or-patch one message in a comment thread. */
export interface MessagePutOp {
  kind: 'message';
  id: string;
  stamp: Stamp;
  fields: MessageFields;
}

/** Patch the drawing's ground (`../model/ground.ts`): one record, `id` always `ground`. */
export interface GroundPutOp {
  kind: 'ground';
  id: string;
  stamp: Stamp;
  fields: GroundFields;
}

/** Create-or-patch one record, merged by `stamp` per field group. */
export type PutOp = ShapePutOp | FramePutOp | ThreadPutOp | MessagePutOp | GroundPutOp;

/** Whether `op` puts a shape: untagged, or tagged `shape`. Everything that reads ink asks this,
 *  so a kind it has never heard of is passed over rather than read as a stroke. */
export function isShapePut(op: { kind?: string }): op is ShapePutOp {
  return op.kind === undefined || op.kind === 'shape';
}

/** One user action's worth of puts, applied, relayed and undone together. */
export type OpBatch = PutOp[];

/** A live placement streamed while a Select-tool gesture runs (move / resize / rotate, or
 *  an arrow's end being dragged): the transform analogue of {@link Provisional}. Never part
 *  of the document; each frame carries the whole set of shapes under the gesture, so a
 *  dropped frame costs one stale paint, and the committed {@link PutOp} supersedes it. A
 *  final `done` frame lets a peer drop the preview at once. */
export interface TransformPreview {
  /** Author dragging, so a peer keeps concurrent gestures apart. */
  author: string;
  /** Each shape under the gesture at its previewed transform, plus its `geometry` when the
   *  gesture moves the shape's own points. Absent `geometry` means unchanged, so an older peer still previews what it understands. */
  entries: { id: string; transform: Transform; geometry?: Geometry }[];
  /** True once on release/cancel so the peer drops the preview even if the committed put never comes. */
  done?: boolean;
}

/** A live preview of an in-progress shape on the low-latency channel, superseded by the
 *  committed {@link PutOp} (same id). Tagged by `kind`: `"stroke"` (the default) is a
 *  freehand stroke sent whole once and then as what it gained ({@link StrokeProvisional.from}),
 *  which the channel's order makes safe; `"shape"` is a drag shape sent as the whole draft
 *  each move. Both end with a `done` frame. */
export type Provisional = StrokeProvisional | ShapeProvisional;

/** A live freehand stroke preview (see {@link Provisional}). */
export interface StrokeProvisional {
  /** Absent (or `"stroke"`) for a freehand stroke. */
  kind?: 'stroke';
  /** The eventual shape id, so the committed `put` supersedes this frame cleanly. */
  id: string;
  /** Author who is drawing, so a peer keeps concurrent live strokes apart. */
  author: string;
  /** The trail's points, or with {@link from} only those past it. */
  points: StrokePoints;
  /** Set when the frame carries only what the trail gained: the receiver keeps its first
   *  `from` points and adds these. Absent, the frame is the whole trail. */
  from?: number;
  /** The style to preview with. The colour carries its own opacity, so a highlighter previews translucent from the first frame. */
  color: string;
  size: number;
  /** A peer from before the colour carried its opacity sends it separately. Folded on the way in. */
  opacity?: number;
  /** True once for the final frame so the peer drops the provisional even if the committed put is delayed. */
  done?: boolean;
}

/** A live drag-shape preview (see {@link Provisional}). `shape.id` is the eventual committed id. */
export interface ShapeProvisional {
  kind: 'shape';
  /** Author who is drawing. */
  author: string;
  /** The draft shape at its current geometry. */
  shape: Shape;
  /** True once on release/cancel so the peer drops the preview even if the committed put never comes. */
  done?: boolean;
}
