import { equals as transformsEqual } from '#src/model/matrix.ts';
import { fromStrokePoints, type Point, type Shape, type StrokePoints, toStrokePoints } from '#src/model/shapes.ts';
/**
 * A resolved scene handed to a renderer a change at a time: what `render/handoff.rs` keeps on
 * the other side. Each frame it is given the shapes to paint and says what changed since the
 * last: the fields of each shape that changed, and the paint order whenever a shape was added,
 * removed or restacked. A frame where one mark moves then costs that mark's transform, not the
 * whole drawing again.
 *
 * A scene builds new shape objects every frame, but each field of one is the stored value
 * until an edit replaces it, so a field is compared by identity. The transform is the
 * exception: a framed shape's is worked out afresh every frame, so it is compared by value.
 *
 * The live layer ({@link LiveHandoff}) goes whole every frame, since it is small and nearly all
 * of it moves, but for what only grows: a pointer goes with the events pushed to its history
 * since the last frame, and a stroke being drawn with the points past those already sent,
 * and the other side keeps the rest.
 */
import { type PointerEvent, type PointerHistory } from '#src/pointer/history.ts';
import type { LiveLayer, LivePointer, PointerPicture } from './live.ts';

/** The fields the renderer reads: a resolved shape is already in page space. */
const FIELDS = ['type', 'transform', 'geometry', 'style', 'z'] as const;

type Field = (typeof FIELDS)[number];

/** One shape's changed fields; a shape not handed over before comes whole. */
export type ShapePatch = { id: string } & Partial<Pick<Shape, Field>>;

export interface Handoff {
  put: ShapePatch[];
  /** Every shape's id in paint order, whenever that changed. */
  order?: string[];
}

export class SceneHandoff {
  private sent = new Map<string, Shape>();
  private order: string[] = [];

  /** What changed since the last frame, or `null` when nothing did. */
  next(shapes: readonly Shape[]): Handoff | null {
    const put: ShapePatch[] = [];
    let restacked = shapes.length !== this.order.length;
    const sent = new Map<string, Shape>();
    shapes.forEach((shape, i) => {
      if (!restacked && this.order[i] !== shape.id) restacked = true;
      sent.set(shape.id, shape);
      const was = this.sent.get(shape.id);
      if (!was) {
        put.push(whole(shape));
        return;
      }
      let patch: ShapePatch | null = null;
      for (const field of FIELDS) {
        if (same(field, was, shape)) continue;
        patch ??= { id: shape.id };
        (patch as Record<string, unknown>)[field] = shape[field];
      }
      if (patch) put.push(patch);
    });
    this.sent = sent;
    if (restacked) this.order = shapes.map((s) => s.id);
    if (put.length === 0 && !restacked) return null;
    return restacked ? { put, order: this.order } : { put };
  }

  /** Forget what was handed over: the next frame sends the whole scene. */
  reset(): void {
    this.sent.clear();
    this.order = [];
  }
}

/** Whether the point sent at `i` is `p`. */
function samePoint(values: readonly number[], i: number, p: Point): boolean {
  const at = i * FIELDS_PER_POINT;
  return values[at] === p.x && values[at + 1] === p.y && Object.is(values[at + 2], p.p ?? NaN) && Object.is(values[at + 3], p.t ?? NaN);
}

function same(field: Field, a: Shape, b: Shape): boolean {
  if (a[field] === b[field]) return true;
  return field === 'transform' && transformsEqual(a.transform, b.transform);
}

function whole(shape: Shape): ShapePatch {
  const { id, type, transform, geometry, style, z } = shape;
  return { id, type, transform, geometry, style, z };
}

/** A live pointer this frame, with what its history gained since the last. */
export interface PointerPatch {
  /** Its history's id, stable while that history lives. */
  id: number;
  kind: string;
  atSecs: number;
  x: number;
  y: number;
  color: string;
  /** Whether its gesture marks are drawn. */
  marks: boolean;
  /** `LivePointer.articulated` and `.clearance`, for an app's own kind's marks. */
  articulated: readonly string[];
  clearance: number | null;
  /** How far back the history is held, so the other side trims its copy alike. */
  keep: number;
  /** `events` is the whole history rather than an addition: a new pointer, or a cleared one. */
  fresh: boolean;
  events: PointerEvent[];
  size: number;
  picture: PointerPicture | null;
  over: { x: number; y: number; w: number; h: number } | null;
}

/** A stroke being drawn, whose points in the frame are only those past the first `keep` the
 *  other side already holds for trail `id`. */
export interface TrailPatch {
  /** The trail's id, stable while it is drawn. */
  id: number;
  keep: number;
  /** Which of the frame's `provisional` strokes it is; absent for the `draft`. */
  provisional?: number;
}

/** One frame's live layer as handed over. */
export type LiveFrame = Omit<LiveLayer, 'pointers'> & {
  pointers: PointerPatch[];
  trails: TrailPatch[];
};

/** The values of a trail's points as last sent: `x`, `y`, `p` and `t` of each, `NaN` for
 *  one absent. Values rather than the points, since a stroke grows its array in place. */
interface SentTrail {
  id: number;
  values: number[];
}

const FIELDS_PER_POINT = 4;

export class LiveHandoff {
  private ids = new WeakMap<PointerHistory, number>();
  private sent = new WeakMap<PointerHistory, { pushed: number; clears: number }>();
  private nextId = 1;
  /** Each trail sent last frame, by what names it: the draft's id, or a provisional's author
   *  and id. One the frame leaves out is forgotten, on the other side too. */
  private trails = new Map<string, SentTrail>();

  next(live: LiveLayer): LiveFrame {
    const { pointers = [], draft, provisional, ...rest } = live;
    const trails: TrailPatch[] = [];
    const sent = new Map<string, SentTrail>();
    const frame: LiveFrame = { ...rest, pointers: pointers.map((p) => this.pointer(p)), trails };
    if (draft !== undefined) {
      const points = draft && 'points' in draft.geometry ? draft.geometry.points : undefined;
      if (draft && points) {
        const { patch, tail } = this.trail(sent, `draft:${draft.id}`, fromStrokePoints(points));
        trails.push(patch);
        frame.draft = { ...draft, geometry: { ...draft.geometry, points: tail } };
      } else {
        frame.draft = draft;
      }
    }
    if (provisional) {
      frame.provisional = provisional.map((p, i) => {
        const { patch, tail } = this.trail(sent, `provisional:${p.author}:${p.id}`, fromStrokePoints(p.points));
        trails.push({ ...patch, provisional: i });
        return { ...p, points: tail };
      });
    }
    this.trails = sent;
    return frame;
  }

  /** Forget what was handed over: the next frame sends every history and stroke whole. */
  reset(): void {
    this.sent = new WeakMap();
    this.trails.clear();
  }

  /** `points` as the points past what was sent of the trail named `key`, which goes into
   *  `sent` as it now stands. */
  private trail(sent: Map<string, SentTrail>, key: string, points: readonly Point[]): { patch: TrailPatch; tail: StrokePoints } {
    const was = this.trails.get(key) ?? { id: this.nextId++, values: [] };
    const { values } = was;
    const held = Math.min(values.length / FIELDS_PER_POINT, points.length);
    let keep = 0;
    while (keep < held && samePoint(values, keep, points[keep]!)) keep++;
    values.length = points.length * FIELDS_PER_POINT;
    for (let i = keep; i < points.length; i++) {
      const p = points[i]!;
      const at = i * FIELDS_PER_POINT;
      values[at] = p.x;
      values[at + 1] = p.y;
      values[at + 2] = p.p ?? NaN;
      values[at + 3] = p.t ?? NaN;
    }
    sent.set(key, was);
    return { patch: { id: was.id, keep }, tail: toStrokePoints(points.slice(keep)) };
  }

  private pointer(p: LivePointer): PointerPatch {
    const { history } = p;
    let id = this.ids.get(history);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(history, id);
    }
    const was = this.sent.get(history);
    const fresh = !was || was.clears !== history.clears;
    this.sent.set(history, { pushed: history.pushed, clears: history.clears });
    return {
      id,
      kind: p.kind,
      atSecs: p.atSecs,
      x: p.x,
      y: p.y,
      color: p.color,
      marks: p.marks ?? false,
      articulated: p.articulated ?? [],
      clearance: p.clearance ?? null,
      keep: p.keepSecs,
      fresh,
      events: history.since(fresh ? 0 : was.pushed),
      size: p.size ?? 1,
      picture: p.picture ?? null,
      over: p.over ?? null,
    };
  }
}
