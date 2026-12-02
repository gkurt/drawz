import type { FramePutOp, OpBatch, PutOp, ShapePutOp } from '#src/sync/ops.ts';
/**
 * The document store: a last-write-wins map of records keyed by id, merged per field
 * group by stamp. Peers that see the same ops in any order converge.
 *
 * Records are kept when incomplete or tombstoned so ordering and undo merge cleanly;
 * only complete, live records surface from {@link shapes}.
 *
 * Two keyspaces: drawable shapes, and non-rendering reference frames
 * ({@link ReferenceFrame}) that own shapes and lend them part of their pose. Frames never
 * appear in {@link shapes}, {@link topZ} or {@link creationOrder}. An attached shape
 * stores a frame-local transform; {@link resolvedShape} composes it back to page space
 * through every frame above it ({@link frameTransform}) and {@link toLocalTransform}
 * converts the other way. Frames nest; {@link frameParentOf} is the one place a frame's
 * stored parent is weighed, so every reader walks the same acyclic tree.
 *
 * Comment threads and their messages are two more ({@link threads}), kept apart for the
 * same reason as frames: nothing that reads ink ever meets them.
 */
import { compareStamp, isNewer, type Stamp } from './clock.ts';
import { withOpacity } from './color.ts';
import {
  effectiveFrameTransform,
  ENDPOINT_INHERITANCE,
  type EndpointAnchor,
  type EndpointAnchors,
  type FramePose,
  type FrameRect,
  type FrameTarget,
  GROUP_INHERITANCE,
  type ReferenceFrame,
  type ReferenceFrameFields,
  sameTarget,
  type TransformInheritance,
} from './frames.ts';
import { GROUND_FIELD_KEYS, GROUND_ID, type GroundFields } from './ground.ts';
import { apply, equals as transformsEqual, invert, multiply } from './matrix.ts';
import {
  BARE_MARKERS,
  comparePaint,
  DEFAULT_STYLE,
  type Geometry,
  IDENTITY_TRANSFORM,
  isNoteType,
  isTransientType,
  NOTE_PIN_PX,
  type NoteGeometry,
  type Point,
  type SegmentGeometry,
  type Shape,
  type ShapeFields,
  type ShapeType,
  type Style,
  type Transform,
} from './shapes.ts';
import {
  type CommentRecordSnapshot,
  liveThreads,
  MESSAGE_FIELD_KEYS,
  type MessageFields,
  type MessageRecordSnapshot,
  notePlace,
  RecordMap,
  type Thread,
  THREAD_FIELD_KEYS,
  type ThreadFields,
  type ThreadRecordSnapshot,
} from './threads.ts';

type FieldKey = keyof ShapeFields;
type FrameFieldKey = keyof ReferenceFrameFields;

const FIELD_KEYS: FieldKey[] = [
  'type',
  'transform',
  'geometry',
  'style',
  'z',
  'parentId',
  'transformInheritance',
  'anchors',
  'pivot',
  'locked',
  'deleted',
];

const FRAME_FIELD_KEYS: FrameFieldKey[] = ['pose', 'size', 'pivot', 'target', 'parentId', 'transformInheritance', 'deleted'];

interface Record {
  id: string;
  fields: { [K in FieldKey]?: NonNullable<ShapeFields[K]> };
  stamps: { [K in FieldKey]?: Stamp };
}

interface FrameRecord {
  id: string;
  fields: { [K in FrameFieldKey]?: NonNullable<ReferenceFrameFields[K]> };
  stamps: { [K in FrameFieldKey]?: Stamp };
}

/** One shape record with the stamp each field group carries: the compact form
 *  {@link Scene.snapshot} emits and a `drawzee/scene@1` document stores. */
export interface ShapeRecordSnapshot {
  id: string;
  fields: { [K in keyof ShapeFields]?: NonNullable<ShapeFields[K]> };
  stamps: { [K in keyof ShapeFields]?: Stamp };
}

/** One reference-frame record with its per-field stamps. */
export interface FrameRecordSnapshot {
  id: string;
  fields: { [K in keyof ReferenceFrameFields]?: NonNullable<ReferenceFrameFields[K]> };
  stamps: { [K in keyof ReferenceFrameFields]?: Stamp };
}

/** The ground's record with its per-field stamps. Its `color` and `sheet` may be `null`:
 *  none, chosen. */
export interface GroundRecordSnapshot {
  id: string;
  fields: GroundFields;
  stamps: { [K in keyof GroundFields]?: Stamp };
}

/** The whole document, tombstones included, with stamps. */
export interface SceneSnapshot {
  shapes: ShapeRecordSnapshot[];
  frames: FrameRecordSnapshot[];
  /** Absent in a snapshot from before comment threads, as none. */
  threads?: ThreadRecordSnapshot[];
  messages?: MessageRecordSnapshot[];
  /** Absent where nobody chose a ground. */
  ground?: GroundRecordSnapshot;
}

/** Where a record hangs: a live frame, and which of its pose components it inherits. */
export interface FrameLink {
  id: string;
  inheritance: TransformInheritance;
}

/** The shape type older documents use for a line. A line is an arrow wearing nothing
 *  (see {@link BARE_MARKERS}). */
const LEGACY_LINE: string = 'line';

/** Rewrite a `line` put as the arrow it describes, so the rest of the codebase never
 *  meets the word. Saved drawings, reopened exports and older peers all arrive this way. */
function adoptLegacyLine(fields: ShapeFields): ShapeFields {
  if ((fields.type as string | undefined) !== LEGACY_LINE) return fields;
  const next: ShapeFields = { ...fields, type: 'arrow' };
  if (fields.style) next.style = { ...fields.style, markers: fields.style.markers ?? BARE_MARKERS };
  return next;
}

/**
 * Fold a legacy style's `opacity` into its colours. {@link Style.color} carries its alpha
 * now; the fill takes it too, since the renderer used to fade both with one
 * `globalAlpha`. Unambiguous: `opacity` present means an older style, and every colour
 * written before this was opaque.
 */
function adoptLegacyOpacity(fields: ShapeFields): ShapeFields {
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- it adds `opacity`, which `Style` no longer has; `--fix` drops it.
  const style = fields.style as (Style & { opacity?: unknown }) | undefined;
  if (!style || typeof style.opacity !== 'number' || !Number.isFinite(style.opacity)) return fields;
  const { opacity, ...rest } = style;
  const folded: Style = { ...rest, color: withOpacity(rest.color, opacity) };
  if (typeof rest.fill === 'string') folded.fill = withOpacity(rest.fill, opacity);
  return { ...fields, style: folded };
}

/** Which of the scene's lists a shape is in: ink, an aid, or a note. */
function kindOf(type: ShapeType): 'ink' | 'aid' | 'note' {
  return isTransientType(type) ? 'aid' : isNoteType(type) ? 'note' : 'ink';
}

export class Scene {
  private records = new Map<string, Record>();
  private frameRecords = new Map<string, FrameRecord>();
  private threadRecords = new RecordMap<ThreadFields>(THREAD_FIELD_KEYS);
  private messageRecords = new RecordMap<MessageFields>(MESSAGE_FIELD_KEYS);
  private groundRecord = new RecordMap<GroundFields>(GROUND_FIELD_KEYS);
  /** The threads as stored, worked out again after any thread or message put. */
  private threadList: Thread[] | null = null;
  /** {@link threads}: {@link threadList} with each one placed where its note stands, worked
   *  out again after a note, a frame or a thread changes. */
  private threadView: Thread[] | null = null;
  /** {@link setNotePin}. */
  private notePinSide = NOTE_PIN_PX;
  private livePoses = new Map<string, FramePose>();
  private liveClips = new Map<string, FrameRect[]>();
  private liveOrphans = new Set<string>();
  private orphansShown = false;
  /** The frame links ignored to keep the frame tree acyclic ({@link brokenLinks}), worked out
   *  again after any frame put. */
  private cuts: Set<string> | null = null;

  /** Apply one put; true if it changed any field, so callers can skip a redraw on a stale
   *  op. An untagged op is a shape put. */
  applyPut(op: PutOp): boolean {
    switch (op.kind) {
      case 'frame':
        return this.applyFramePut(op);
      case 'thread':
        return this.noteThreads(this.threadRecords.apply(op.id, op.stamp, op.fields));
      case 'message':
        return this.noteThreads(this.messageRecords.apply(op.id, op.stamp, op.fields));
      case 'ground':
        // One ground: a put under another id is no ground of this drawing.
        return op.id === GROUND_ID && this.groundRecord.apply(op.id, op.stamp, op.fields);
      case undefined:
      case 'shape':
        return this.applyShapePut(op);
      default:
        // A kind from a newer peer: kept off every reader rather than read as a shape.
        return false;
    }
  }

  private noteThreads(changed: boolean): boolean {
    if (changed) {
      this.threadList = null;
      this.threadView = null;
    }
    return changed;
  }

  /** A frame moved: a note on one moves with it. */
  private noteFrameMoved(): void {
    this.threadView = null;
  }

  /** The live comment threads, oldest first, each with its live messages and, where it has
   *  a note, its pin and area in page space ({@link notePlace}). The same list until a
   *  thread, a message, a note or a frame changes. */
  threads(): Thread[] {
    this.threadList ??= liveThreads(this.threadRecords, this.messageRecords);
    if (!this.threadView) {
      const notes = new Map<string, Shape>();
      for (const note of this.resolvedNotes()) notes.set((note.geometry as NoteGeometry).thread, note);
      this.threadView = this.threadList.map((t) => {
        const note = notes.get(t.id);
        return note ? { ...t, ...notePlace(note) } : t;
      });
    }
    return this.threadView;
  }

  /** The note a thread stands at, stored, or `null` for a thread about the whole drawing. */
  noteOf(thread: string): Shape | null {
    return this.notes().find((n) => (n.geometry as NoteGeometry).thread === thread) ?? null;
  }

  /** A live thread by id, or `null`. */
  getThread(id: string): Thread | null {
    return this.threads().find((t) => t.id === id) ?? null;
  }

  /** Whether a thread record exists, live or not: a reply may land before its thread. */
  hasThreadRecord(id: string): boolean {
    return this.threadRecords.get(id) !== undefined;
  }

  /** A message's stored fields, deleted or not, or `null` if unknown. */
  messageFields(id: string): MessageFields | null {
    return (this.messageRecords.get(id)?.fields as MessageFields | undefined) ?? null;
  }

  /** A thread's stored fields, deleted or not, or `null` if unknown. */
  threadFields(id: string): ThreadFields | null {
    return (this.threadRecords.get(id)?.fields as ThreadFields | undefined) ?? null;
  }

  threadStampOf(id: string, key: keyof ThreadFields): Stamp | undefined {
    return this.threadRecords.stampOf(id, key);
  }

  /** The ground's stored fields, or `undefined` where nobody chose one. */
  groundFields(): GroundFields | undefined {
    return this.groundRecord.get(GROUND_ID)?.fields;
  }

  groundStampOf(key: keyof GroundFields): Stamp | undefined {
    return this.groundRecord.stampOf(GROUND_ID, key);
  }

  private applyShapePut(op: ShapePutOp): boolean {
    let record = this.records.get(op.id);
    if (!record) {
      record = { id: op.id, fields: {}, stamps: {} };
      this.records.set(op.id, record);
    }
    const fields = adoptLegacyOpacity(adoptLegacyLine(op.fields));
    let changed = false;
    for (const key of FIELD_KEYS) {
      const value = fields[key];
      if (value === undefined) continue;
      const prev = record.stamps[key];
      if (prev && !isNewer(op.stamp, prev)) continue;
      // Sound: `key` indexes the matching value type by construction.
      record.fields[key] = value as never;
      record.stamps[key] = op.stamp;
      changed = true;
    }
    if (changed && record.fields.type !== undefined && isNoteType(record.fields.type)) this.threadView = null;
    return changed;
  }

  private applyFramePut(op: FramePutOp): boolean {
    let record = this.frameRecords.get(op.id);
    if (!record) {
      record = { id: op.id, fields: {}, stamps: {} };
      this.frameRecords.set(op.id, record);
    }
    let changed = false;
    for (const key of FRAME_FIELD_KEYS) {
      const value = op.fields[key];
      if (value === undefined) continue;
      const prev = record.stamps[key];
      if (prev && !isNewer(op.stamp, prev)) continue;
      // Sound for the same reason as the shape path.
      record.fields[key] = value as never;
      record.stamps[key] = op.stamp;
      changed = true;
    }
    if (changed) {
      this.cuts = null;
      this.noteFrameMoved();
    }
    return changed;
  }

  /** Apply a batch; true if anything changed. */
  applyBatch(batch: OpBatch): boolean {
    let changed = false;
    for (const op of batch) changed = this.applyPut(op) || changed;
    return changed;
  }

  /** A single shape by id, or `null` if unknown/incomplete/deleted. */
  get(id: string): Shape | null {
    const record = this.records.get(id);
    return record ? toShape(record) : null;
  }

  /** Whether a complete, live shape with this id exists. */
  has(id: string): boolean {
    return this.get(id) !== null;
  }

  /**
   * All complete, live shapes of the drawing, in paint order ({@link comparePaint}).
   *
   * Transient shapes are not among them ({@link isTransientType}), and this is the one
   * place that is decided: everything reached through here — rendering, export, the op
   * seed, hit-testing, orphan and coverage reports — leaves a ruler out without knowing
   * rulers exist. What wants them asks {@link transients} by name.
   */
  shapes(): Shape[] {
    return this.shapeList('ink');
  }

  /** The live transient shapes, in paint order: the aids this device placed
   *  ({@link isTransientType}). */
  transients(): Shape[] {
    return this.shapeList('aid');
  }

  /** The live notes, in paint order: where the comment threads stand ({@link isNoteType}). */
  notes(): Shape[] {
    return this.shapeList('note');
  }

  private shapeList(kind: 'ink' | 'aid' | 'note'): Shape[] {
    const out: Shape[] = [];
    for (const record of this.records.values()) {
      const shape = toShape(record);
      if (shape && kindOf(shape.type) === kind) out.push(shape);
    }
    out.sort(comparePaint);
    return out;
  }

  /** Whether `id` names a transient shape, tombstoned or not: what {@link Controller}
   *  asks before emitting an op, so an aid's every edit stays on this device. */
  isTransient(id: string): boolean {
    const type = this.records.get(id)?.fields.type;
    return type !== undefined && isTransientType(type);
  }

  /** The highest `z` among the drawing's shapes, for appending on top. `null` if empty. */
  topZ(): string | null {
    let top: string | null = null;
    for (const shape of this.shapes()) if (top === null || shape.z > top) top = shape.z;

    return top;
  }

  /** A single reference frame by id, or `null`. Carries the live pose when one is in
   *  effect (see {@link previewFramePoses}). */
  getFrame(id: string): ReferenceFrame | null {
    const record = this.frameRecords.get(id);
    return record ? toFrame(record, this.livePoses.get(id)) : null;
  }

  /** The shapes sharing a user's group with `id`, itself included, in paint order —
   *  or `null` where it is in none. The outermost group counts, everything nested in it
   *  included: a press takes the whole of what was grouped. A frame with no target is a
   *  group somebody made; one with a target is a window, and ink on a window is not thereby
   *  one thing, so a group on a window ends there. */
  groupOf(id: string): string[] | null {
    if (!this.get(id)) return null;
    const outer = this.groupsOf(id)[0];
    return outer === undefined ? null : this.shapesUnder(outer);
  }

  /** The user's groups shape `id` is in, outermost first: the target-less frames above
   *  it, up to the window or element it is on, or the page. */
  groupsOf(id: string): string[] {
    const parent = this.bindingOf(id);
    if (!parent) return [];
    const out: string[] = [];
    for (const frameId of this.frameChain(parent.id)) {
      if (this.getFrame(frameId)?.target) break;
      out.unshift(frameId);
    }
    return out;
  }

  /** Every live shape bound to `frameId` or to a frame under it, in paint order. */
  shapesUnder(frameId: string): string[] {
    return [...this.shapes(), ...this.notes()]
      .filter((s) => {
        const parent = this.bindingOf(s.id);
        return !!parent && this.frameChain(parent.id).includes(frameId);
      })
      .map((s) => s.id);
  }

  /** The live frames resolving directly under `frameId` ({@link frameParentOf}), by id. */
  childFramesOf(frameId: string): ReferenceFrame[] {
    return this.frames().filter((f) => this.frameParentOf(f.id)?.id === frameId);
  }

  /**
   * The frame `id` resolves under and the inheritance of that link, or `null` at top level.
   * The stored parent, unless `id` follows a target (always a root: whatever tracks the
   * target poses it on the page), the parent is dead, missing or incomplete (the pose reads as page space until it
   * arrives, as a shape's transform does), or the link closes a cycle ({@link brokenLinks}).
   */
  frameParentOf(id: string): FrameLink | null {
    const frame = this.getFrame(id);
    const parentId = frame ? linkOf(frame) : null;
    if (!frame || !parentId || !this.getFrame(parentId) || this.brokenLinks().has(id)) return null;
    return { id: parentId, inheritance: frame.transformInheritance };
  }

  /** `id` and every frame it resolves under, nearest first. Finite: the links resolved are
   *  acyclic by construction. */
  frameChain(id: string): string[] {
    const out = [id];
    for (let up = this.frameParentOf(id); up; up = this.frameParentOf(up.id)) out.push(up.id);
    return out;
  }

  /** The nearest frame in `id`'s chain that follows a target, itself included, or `null`:
   *  the window or element ink in a group on it rides with. */
  targetFrameOf(id: string): string | null {
    return this.frameChain(id).find((f) => this.getFrame(f)?.target) ?? null;
  }

  private brokenLinks(): Set<string> {
    if (this.cuts) return this.cuts;
    const next = new Map<string, string>();
    for (const record of this.frameRecords.values()) {
      const frame = toFrame(record);
      const parentId = frame ? linkOf(frame) : null;
      const above = parentId ? this.frameRecords.get(parentId) : undefined;
      if (parentId && above && toFrame(above)) next.set(record.id, parentId);
    }
    this.cuts = brokenLinks(next, (id) => this.frameRecords.get(id)?.stamps.parentId);
    return this.cuts;
  }

  /** The matrix a child bound to frame `id` under `inheritance` composes its local transform
   *  with to reach the page: `id`'s own effective transform, then each ancestor's under the
   *  inheritance of the link above it. `null` while `id` is unresolvable. */
  frameTransform(id: string, inheritance: TransformInheritance): Transform | null {
    const frame = this.getFrame(id);
    if (!frame) return null;
    const own = effectiveFrameTransform(frame, inheritance);
    const parent = this.frameParentOf(id);
    const above = parent && this.frameTransform(parent.id, parent.inheritance);
    return above ? multiply(above, own) : own;
  }

  /** The transform to store on a child of `frameId` under `inheritance` (or at top level,
   *  for `null`) so it appears at page-space `world`. */
  toLocalIn(frameId: string | null, inheritance: TransformInheritance, world: Transform): Transform {
    const above = frameId === null ? null : this.frameTransform(frameId, inheritance);
    return above ? multiply(invert(above), world) : world;
  }

  /** The stamp a frame record holds for a field group, for building an inverse op on undo. */
  frameStampOf(id: string, key: FrameFieldKey): Stamp | undefined {
    return this.frameRecords.get(id)?.stamps[key];
  }

  /**
   * Where the world says some frames are right now, overriding their stored pose for
   * every geometry path without touching a record, op or stamp. A dragged window moves
   * at pointer rate, and committing each sample would turn the op log into a motion
   * stream; only a settled pose is committed. Replaced wholesale; `null` clears.
   */
  previewFramePoses(poses: Iterable<[string, FramePose]> | null): void {
    this.livePoses = poses ? new Map(poses) : new Map();
    this.noteFrameMoved();
  }

  /** The live pose in effect for a frame, if any: what the controller commits when motion
   *  settles. */
  livePoseOf(id: string): FramePose | undefined {
    return this.livePoses.get(id);
  }

  /**
   * How much of each frame's target is showing: the parts no other window covers, in page
   * coordinates. A live override, never committed and never geometry; only a live screen
   * consults it. An empty list means covered outright; absent means unclipped. `null`
   * clears.
   */
  previewFrameClips(clips: Iterable<[string, FrameRect[]]> | null): void {
    this.liveClips = clips ? new Map(clips) : new Map();
  }

  /**
   * Which frames follow something that no longer exists. A live override, never committed:
   * the document still says the ink belongs to that button. Orphaned ink is left out of
   * {@link resolvedShapes}, since an annotation pointing at whatever took the target's
   * place is worse than none. Still in the document and reachable via {@link showOrphans}
   * and {@link orphanedShapeIds}. Replaced wholesale; `null` clears.
   */
  previewFrameOrphans(ids: Iterable<string> | null): void {
    this.liveOrphans = ids ? new Set(ids) : new Set();
  }

  /** Paint orphaned ink anyway. A view choice, not a document one. */
  showOrphans(on: boolean): void {
    this.orphansShown = on;
  }

  /** Whether orphaned ink is being shown (see {@link showOrphans}). */
  orphansAreShown(): boolean {
    return this.orphansShown;
  }

  /** Whether this shape hangs off a frame whose target is gone, through any number of groups.
   *  A connector counts only when every pinned end is gone: an arrow from a closed button to
   *  a row still there has half a thing to say. */
  isOrphaned(shape: { parentId?: string | null; anchors?: EndpointAnchors | null }): boolean {
    if (this.liveOrphans.size === 0) return false;
    const anchors = shape.anchors;
    const pinned = [anchors?.a?.frameId, anchors?.b?.frameId].filter((id): id is string => typeof id === 'string');
    const gone = (id: string) => this.frameChain(id).some((f) => this.liveOrphans.has(f));
    if (pinned.length > 0) return pinned.every(gone);
    return !!shape.parentId && gone(shape.parentId);
  }

  /** Every live shape whose target is gone, shown or not. */
  orphanedShapeIds(): string[] {
    if (this.liveOrphans.size === 0) return [];
    return this.shapes()
      .filter((shape) => this.isOrphaned(shape))
      .map((shape) => shape.id);
  }

  /** Every live shape not painted because its window is covered outright. Nothing is wrong
   *  here; the fix is to move a window. Orphans are excluded so a mark is not counted twice. */
  coveredShapeIds(): string[] {
    if (this.liveClips.size === 0) return [];
    const out: string[] = [];
    for (const shape of this.shapes()) {
      if (this.isOrphaned(shape)) continue;
      if (this.clipOf(shape)?.length === 0) out.push(shape.id);
    }
    return out;
  }

  /**
   * Where a shape may be painted, or `null` for anywhere (see {@link previewFrameClips}).
   * A pinned connector is clipped by its ends' closest common ancestor: both ends in one
   * window take that window's occlusion; ends in two windows, or one free, are clipped by
   * nothing, since hiding the arrow with either would lose the half still showing. Ink in a
   * group takes the clip of the nearest frame above it that has one: the window it rides.
   */
  clipOf(shape: { parentId?: string | null; anchors?: unknown }): FrameRect[] | null {
    if (this.liveClips.size === 0) return null;
    const anchored = (shape as { anchors?: EndpointAnchors | null }).anchors;
    if (anchored && (anchored.a || anchored.b)) {
      // A free end is top-level, an ancestor of everything.
      if (!anchored.a || !anchored.b) return null;
      const window = this.windowOfFrame(anchored.a.frameId);
      if (!window || window !== this.windowOfFrame(anchored.b.frameId)) return null;
      // Either end's entry will do: same window, same region.
      return this.clipAlong(anchored.a.frameId);
    }
    const parentId = shape.parentId;
    return parentId ? this.clipAlong(parentId) : null;
  }

  private clipAlong(frameId: string): FrameRect[] | null {
    for (const id of this.frameChain(frameId)) {
      const clip = this.liveClips.get(id);
      if (clip) return clip;
    }
    return null;
  }

  /**
   * Which window a frame's target lives in, or `null`. Element ids are `window:42#3/1`,
   * so the window is the part before `#`. An id with neither shape comes from a window
   * source, for which no clips are ever sent.
   */
  private windowOfFrame(frameId: string): string | null {
    const carrier = this.targetFrameOf(frameId);
    const target = carrier === null ? null : this.getFrame(carrier)?.target;
    if (!target) return null;
    const hash = target.id.indexOf('#');
    if (hash >= 0) return target.id.slice(0, hash);
    return target.id.startsWith('window:') ? target.id : null;
  }

  /** The live frame bound to `target`, or `null`. Two shapes drawn on one window must land
   *  on one frame, or moving the window would drag one and not the other. */
  frameForTarget(target: FrameTarget): ReferenceFrame | null {
    for (const record of this.frameRecords.values()) {
      const frame = toFrame(record, this.livePoses.get(record.id));
      if (frame && sameTarget(frame.target, target)) return frame;
    }
    return null;
  }

  /** Every live frame that follows something in the world and still has a shape on it,
   *  directly or through a group: the set worth feeding poses, since an unused frame costs a
   *  read per tick for nothing. */
  boundTargets(): { frameId: string; target: FrameTarget }[] {
    const used = new Set<string>();
    const mark = (frameId: string) => {
      const carrier = this.targetFrameOf(frameId);
      if (carrier !== null) used.add(carrier);
    };
    // A note follows its window as ink does.
    for (const shape of [...this.shapes(), ...this.notes()]) {
      if (shape.parentId) mark(shape.parentId);
      if (shape.anchors?.a) mark(shape.anchors.a.frameId);
      if (shape.anchors?.b) mark(shape.anchors.b.frameId);
    }
    const out: { frameId: string; target: FrameTarget }[] = [];
    for (const id of used) {
      const frame = this.getFrame(id);
      if (frame?.target) out.push({ frameId: id, target: frame.target });
    }
    out.sort((a, b) => (a.frameId < b.frameId ? -1 : a.frameId > b.frameId ? 1 : 0));
    return out;
  }

  /** All complete, live reference frames, ordered by id. */
  frames(): ReferenceFrame[] {
    const out: ReferenceFrame[] = [];
    for (const record of this.frameRecords.values()) {
      const frame = toFrame(record, this.livePoses.get(record.id));
      if (frame) out.push(frame);
    }
    out.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
    return out;
  }

  /** The frame binding stored on a shape record, or `null` when top-level or its frame is
   *  unknown. Reads the raw record so it answers for incomplete or tombstoned shapes too.
   *  A frame that has not arrived resolves as no binding, so out-of-order delivery is
   *  representable and converges once the frame lands. */
  bindingOf(id: string): FrameLink | null {
    const record = this.records.get(id);
    if (!record) return null;
    const parentId = record.fields.parentId as string | null | undefined;
    if (!parentId || !this.getFrame(parentId)) return null;
    // A legacy attached shape predating the field defaults to full inheritance.
    const inheritance = record.fields.transformInheritance ?? GROUP_INHERITANCE;
    return { id: parentId, inheritance };
  }

  /** A shape's page-space transform: composed under its frame chain when attached. */
  private worldTransformOf(shape: Shape): Transform {
    const binding = this.bindingOf(shape.id);
    const above = binding && this.frameTransform(binding.id, binding.inheritance);
    return above ? multiply(above, shape.transform) : shape.transform;
  }

  /** One shape with its transform resolved to page space, or `null`. `worldOverride` is
   *  an already-resolved page-space transform and replaces the composed result outright. */
  resolvedShape(id: string, worldOverride?: Transform): Shape | null {
    const shape = this.get(id);
    if (!shape) return null;
    return this.finished(withWorld(shape, worldOverride ?? this.worldTransformOf(shape)));
  }

  /** How large a note's pin is on the page as the view stands: a pin is the same size on
   *  screen at every zoom ({@link NOTE_PIN_PX}). Set by the surface's view scale. */
  setNotePin(side: number): void {
    if (!(side > 0) || side === this.notePinSide) return;
    this.notePinSide = side;
    this.threadView = null;
  }

  /** A resolved shape made whole: a pinned segment's ends placed, a note's pin sized. */
  private finished(shape: Shape): Shape {
    if (shape.type === 'note') return { ...shape, geometry: { ...(shape.geometry as NoteGeometry), pin: this.notePinSide } };

    return this.withAnchoredEndpoints(shape);
  }

  /** Every live shape in paint order with page-space transforms: what rendering,
   *  hit-testing and export consume. Orphaned ink is filtered here and only here, so it is
   *  uniformly absent; {@link resolvedShape} is deliberately not filtered, which is how the
   *  verbs that flatten or remove orphans reach them. */
  resolvedShapes(overrides?: Map<string, Transform>): Shape[] {
    return this.resolveAll(this.shapes(), overrides);
  }

  /** {@link transients} resolved to page space, orphans filtered the same way: an aid
   *  pinned to a window that closed has nothing left to measure. */
  resolvedTransients(): Shape[] {
    return this.resolveAll(this.transients());
  }

  /** {@link notes} resolved to page space. */
  resolvedNotes(): Shape[] {
    return this.resolveAll(this.notes());
  }

  private resolveAll(shapes: Shape[], overrides?: Map<string, Transform>): Shape[] {
    const live = this.orphansShown || this.liveOrphans.size === 0 ? shapes : shapes.filter((shape) => !this.isOrphaned(shape));
    return live.map((shape) => this.finished(withWorld(shape, overrides?.get(shape.id) ?? this.worldTransformOf(shape))));
  }

  /** A segment with pinned endpoints re-expressed as page-space `geometry` under an
   *  identity `transform`. A pinned end whose frame is missing keeps its last committed
   *  point so the connector stays drawable and snaps on once the frame arrives. */
  private withAnchoredEndpoints(shape: Shape): Shape {
    const { anchors } = shape;
    if (!anchors) return shape;
    if (shape.type !== 'arrow') return shape;
    const pinnedA = this.anchorPoint(anchors.a);
    const pinnedB = this.anchorPoint(anchors.b);
    if (!pinnedA && !pinnedB) return shape;
    const g = shape.geometry as SegmentGeometry;
    const a = pinnedA ?? apply(shape.transform, g.a.x, g.a.y);
    const b = pinnedB ?? apply(shape.transform, g.b.x, g.b.y);
    // The curve is relative to the two ends, so it carries over untouched.
    return {
      ...shape,
      transform: IDENTITY_TRANSFORM,
      geometry: { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, curve: g.curve },
    };
  }

  /** Where a pinned endpoint sits in page space, or `null` when unresolvable. */
  private anchorPoint(anchor: EndpointAnchor | null): Point | null {
    if (!anchor) return null;
    const m = this.frameTransform(anchor.frameId, ENDPOINT_INHERITANCE);
    return m ? apply(m, anchor.at.x, anchor.at.y) : null;
  }

  /** The frame-base point that resolves to page-space `page` on `frameId`: the inverse
   *  of endpoint resolution, so pinning an end can preserve where it is. */
  toFrameBasePoint(frameId: string, page: Point): Point | null {
    const m = this.frameTransform(frameId, ENDPOINT_INHERITANCE);
    return m ? apply(invert(m), page.x, page.y) : null;
  }

  /** The frame-local transform to store for a shape appearing at `worldTransform`: the
   *  inverse of {@link resolvedShape}'s composition. Identity for a top-level shape. */
  toLocalTransform(id: string, worldTransform: Transform): Transform {
    const binding = this.bindingOf(id);
    if (!binding) return worldTransform;
    return this.toLocalIn(binding.id, binding.inheritance, worldTransform);
  }

  /** The record's stamp for a field group, for building an inverse op on undo. */
  stampOf(id: string, key: FieldKey): Stamp | undefined {
    return this.records.get(id)?.stamps[key];
  }

  /** Every record that ever completed into a shape, in creation order. Tombstones come
   *  back with `shape: null` so they keep their slot: the annotation export derives
   *  annotation ids from this sequence. */
  creationOrder(): { id: string; shape: Shape | null }[] {
    const out: { id: string; shape: Shape | null; stamp: Stamp }[] = [];
    for (const record of this.records.values()) {
      const { fields, stamps } = record;
      if (fields.type === undefined || fields.geometry === undefined || fields.z === undefined) continue;

      // Neither an aid nor a note is a mark on the picture, so neither takes an annotation id.
      if (isTransientType(fields.type) || isNoteType(fields.type)) continue;
      const stamp = stamps.type ?? stamps.geometry ?? stamps.z;
      if (!stamp) continue;
      out.push({ id: record.id, shape: toShape(record), stamp });
    }
    out.sort((a, b) => compareStamp(a.stamp, b.stamp));
    return out.map(({ id, shape }) => ({ id, shape }));
  }

  /** Rebuild the document as ops, preserving each field's stamp, for seeding a joining
   *  peer. One put per field keeps the merge exact. */
  toOps(): PutOp[] {
    const shapeOps: PutOp[] = [];
    for (const record of this.records.values()) {
      // An aid is nobody else's ({@link isTransientType}), so a joiner is not seeded one.
      if (record.fields.type !== undefined && isTransientType(record.fields.type)) continue;
      for (const key of FIELD_KEYS) {
        const stamp = record.stamps[key];
        const value = record.fields[key];
        if (!stamp || value === undefined) continue;
        shapeOps.push({ id: record.id, stamp, fields: { [key]: value } });
      }
    }
    const frameOps: PutOp[] = [];
    for (const record of this.frameRecords.values()) {
      for (const key of FRAME_FIELD_KEYS) {
        const stamp = record.stamps[key];
        const value = record.fields[key];
        if (!stamp || value === undefined) continue;
        frameOps.push({
          kind: 'frame',
          id: record.id,
          stamp,
          fields: { [key]: value },
        });
      }
    }
    const threadOps: PutOp[] = this.threadRecords.fieldPuts().map(([id, stamp, fields]) => ({ kind: 'thread', id, stamp, fields }));
    const messageOps: PutOp[] = this.messageRecords.fieldPuts().map(([id, stamp, fields]) => ({ kind: 'message', id, stamp, fields }));
    const groundOps: PutOp[] = this.groundRecord.fieldPuts().map(([id, stamp, fields]) => ({ kind: 'ground', id, stamp, fields }));
    // Deterministic order: kind, id, stamp. Frames lead so a joiner has every parent first.
    shapeOps.sort(byIdThenStamp);
    frameOps.sort(byIdThenStamp);
    threadOps.sort(byIdThenStamp);
    messageOps.sort(byIdThenStamp);
    groundOps.sort(byIdThenStamp);
    return [...groundOps, ...frameOps, ...shapeOps, ...threadOps, ...messageOps];
  }

  /** Every shape record with its per-field stamps, tombstones included, ordered by id: the
   *  form a `drawzee/scene@1` document stores. Aids are not among them. Tombstones hold their
   *  slot in {@link creationOrder}. Copied, so a snapshot never aliases the live store. */
  snapshot(): SceneSnapshot {
    const shapes: ShapeRecordSnapshot[] = [];
    for (const record of this.records.values()) {
      // Aids are left out, tombstones and all: a snapshot is what a portable document is
      // built from, and a saved drawing carries the drawing ({@link isTransientType}).
      if (record.fields.type !== undefined && isTransientType(record.fields.type)) continue;
      shapes.push({ id: record.id, fields: { ...record.fields }, stamps: { ...record.stamps } });
    }
    const frames: FrameRecordSnapshot[] = [];
    for (const record of this.frameRecords.values())
      frames.push({ id: record.id, fields: { ...record.fields }, stamps: { ...record.stamps } });

    shapes.sort(byId);
    frames.sort(byId);
    const ground = this.groundRecord.snapshot()[0] as GroundRecordSnapshot | undefined;
    return {
      shapes,
      frames,
      threads: this.threadRecords.snapshot(),
      messages: this.messageRecords.snapshot(),
      ...(ground ? { ground } : {}),
    };
  }

  /** Seed the store from a {@link snapshot}, dropping whatever it held. Copied on the way
   *  in as well, since a put writes into a record's own `fields`. */
  restore(snapshot: SceneSnapshot): void {
    this.reset();
    for (const record of snapshot.shapes) {
      this.records.set(record.id, {
        id: record.id,
        fields: { ...record.fields },
        stamps: { ...record.stamps },
      });
    }
    for (const record of snapshot.frames) {
      this.frameRecords.set(record.id, {
        id: record.id,
        fields: { ...record.fields },
        stamps: { ...record.stamps },
      });
    }
    this.threadRecords.restore(snapshot.threads ?? []);
    this.messageRecords.restore(snapshot.messages ?? []);
    // Its `null`s are values, which the record map's type does not admit but stores as any other.
    const ground = snapshot.ground && ({ ...snapshot.ground, id: GROUND_ID } as CommentRecordSnapshot<GroundFields>);
    this.groundRecord.restore(ground ? [ground] : []);
  }

  /** Drop every record (a local reset, not a synced clear). */
  reset(): void {
    this.records.clear();
    this.frameRecords.clear();
    this.threadRecords.clear();
    this.messageRecords.clear();
    this.groundRecord.clear();
    this.threadList = null;
    this.threadView = null;
    this.livePoses.clear();
    this.liveClips.clear();
    this.liveOrphans.clear();
    this.cuts = null;
  }
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function byIdThenStamp(a: PutOp, b: PutOp): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : compareStamp(a.stamp, b.stamp);
}

/** Assemble a frame record, or `null` while it lacks pose, size or pivot or is
 *  tombstoned. `live` replaces the stored pose (see {@link Scene.previewFramePoses}). */
function toFrame(record: FrameRecord, live?: FramePose): ReferenceFrame | null {
  const { fields } = record;
  if (fields.deleted === true) return null;
  if (fields.pose === undefined || fields.size === undefined || fields.pivot === undefined) return null;

  return {
    id: record.id,
    pose: live ?? fields.pose,
    size: fields.size,
    pivot: fields.pivot,
    target: (fields.target as FrameTarget | null | undefined) ?? null,
    parentId: (fields.parentId as string | null | undefined) || null,
    transformInheritance: fields.transformInheritance ?? GROUP_INHERITANCE,
    deleted: false,
  };
}

/** The parent a frame's own record names, before liveness and cycles are weighed: none for
 *  a frame following a target, which whatever tracks the target poses on the page. */
function linkOf(frame: ReferenceFrame): string | null {
  return frame.target ? null : frame.parentId;
}

/**
 * The links to ignore so `next` (frame to parent) has no cycle: in each cycle, the link
 * with the newest stamp, the one that closed it; a tie goes to the greater id. A function of
 * the links alone, so every replica cuts the same one whatever order the ops came in, and
 * the cut link counts again once something else breaks the cycle.
 */
function brokenLinks(next: Map<string, string>, stampOf: (id: string) => Stamp | undefined): Set<string> {
  const newer = (a: string, b: string) => {
    const sa = stampOf(a);
    const sb = stampOf(b);
    const order = sa && sb ? compareStamp(sa, sb) : sa ? 1 : sb ? -1 : 0;
    return order !== 0 ? order > 0 : a > b;
  };
  const cut = new Set<string>();
  const done = new Set<string>();
  for (const start of [...next.keys()].sort()) {
    const path: string[] = [];
    let at: string | undefined = start;
    while (at !== undefined && !done.has(at) && !path.includes(at)) {
      path.push(at);
      at = next.get(at);
    }
    if (at !== undefined && path.includes(at)) {
      const loop = path.slice(path.indexOf(at));
      cut.add(loop.reduce((best, id) => (newer(id, best) ? id : best)));
    }
    for (const id of path) done.add(id);
  }
  return cut;
}

/** `shape` carrying `world` as its transform; the same object when it already does. */
function withWorld(shape: Shape, world: Transform): Shape {
  return transformsEqual(shape.transform, world) ? shape : { ...shape, transform: world };
}

/** Assemble a record into a shape, or `null` if it lacks type, geometry or z or is
 *  tombstoned. */
function toShape(record: Record): Shape | null {
  const { fields } = record;
  if (fields.deleted === true) return null;
  if (fields.type === undefined || fields.geometry === undefined || fields.z === undefined) return null;

  return {
    id: record.id,
    type: fields.type,
    transform: fields.transform ?? IDENTITY_TRANSFORM,
    geometry: fields.geometry as Geometry,
    style: fields.style ?? DEFAULT_STYLE,
    z: fields.z,
    parentId: (fields.parentId as string | null | undefined) ?? null,
    transformInheritance: fields.transformInheritance ?? GROUP_INHERITANCE,
    anchors: fields.anchors ?? null,
    pivot: fields.pivot ?? null,
    ...(fields.locked === true ? { locked: true } : {}),
    deleted: false,
  };
}
