// A freehand stroke's hold: read as a shape, or as handwriting.
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import { written } from '#src/model/handwriting.ts';
import { multiply, rotateAbout, translation } from '#src/model/matrix.ts';
import { recognize, type Recognized } from '#src/model/recognize.ts';
import { BARE_MARKERS, type Bounds, IDENTITY_TRANSFORM, type Point, type Shape, type ShapeFields } from '#src/model/shapes.ts';
import { bounds } from '#src/render/geometry.ts';
import { styleFor } from '#src/tools/tools.ts';
import { aimReadEnd } from './attach.ts';
import { commit, deletePut, nextId, nextZ } from './commit.ts';
import { normalizeAnchors } from './frames.ts';
import { record } from './history.ts';
import { LINE_SLACK, spanBoth } from './ladder.ts';
import { curveFor } from './span.ts';
import type { ControllerState } from './state.ts';

/**
 * How long the pen must stand still mid-stroke for the mark to be read as a shape (ms);
 * see {@link snap}. Long enough that lifting never trips it and a pause to
 * think doesn't turn handwriting into an ellipse.
 */
export const SNAP_HOLD_MS = 600;

/**
 * How far the pen may drift and still be standing still, in logical page units. A pen or
 * finger never stops reporting, so stillness is a distance. Absolute, not a fraction of
 * the stroke: a tremor is a property of the hand and the glass, not the drawing.
 */
const JITTER_TOL = 1.6;

/**
 * How much more it may drift per unit of pressure: a firm press widens the contact patch
 * and the reported point wanders. A device with no pressure reports 0.5.
 */
const JITTER_PER_PRESSURE = 4;

/**
 * How far the contact point may slide while coming off the surface, in logical page
 * units. The lift is inside the window being measured, so it has to be removed from the
 * measurement ({@link heldTail}) rather than tolerated within it. Not derived from
 * pressure, which collapses during a lift (see {@link heldPressure}).
 */
const LIFT_REACH = 24;

/**
 * How much of the end of a stroke a lift may account for. About as long as breaking
 * contact takes: a pen still travelling this close to release was being drawn with.
 */
export const LIFT_MS = 120;

/** How far the pen may drift and still be standing still, given its pressure. */
export function jitterTolerance(pressure: number | undefined): number {
  const p = Math.min(1, Math.max(0, pressure ?? 0.5));
  return JITTER_TOL + JITTER_PER_PRESSURE * p;
}

/**
 * The index the pause before `end` began on: walked backwards while every sample stays
 * within `tol` of it. The same predicate {@link StrokeStill} maintains forwards.
 */
function stillFrom(points: Point[], end: number, tol: number): number {
  let start = end;
  while (start > 0) {
    const candidate = points[start - 1]!;
    let steady = true;
    for (let i = start; i <= end; i += 1) {
      const p = points[i]!;
      if (Math.hypot(p.x - candidate.x, p.y - candidate.y) > tol) {
        steady = false;
        break;
      }
    }
    if (!steady) break;
    start -= 1;
  }
  return start;
}

/**
 * The pause at the end of `points` once the lift is taken off it, or `null` for a stroke
 * still moving. Every sample within {@link LIFT_MS} is tried as the end, and the pause
 * reaching furthest back wins; dropping stops once a sample is farther than
 * {@link LIFT_REACH} from the pause, so a deliberate flick is not a lift.
 */
export function heldTail(points: Point[], times: number[], tol: number): number | null {
  const last = times[times.length - 1];
  if (last === undefined) return null;
  let best: number | null = null;
  for (let end = points.length - 1; end > 0; end -= 1) {
    const at = times[end];
    if (at === undefined || last - at > LIFT_MS) break;
    const edge = points[end]!;
    let lifting = true;
    for (let i = end + 1; i < points.length; i += 1) {
      const p = points[i]!;
      if (Math.hypot(p.x - edge.x, p.y - edge.y) > LIFT_REACH) {
        lifting = false;
        break;
      }
    }
    if (!lifting) break;
    const start = stillFrom(points, end, tol);
    if (times[start] !== undefined && (best === null || start < best)) best = start;
  }
  return best;
}

/** The firmest the pen pressed over the last `span` ms. Not the release pressure, which
 *  collapses as the pen comes off and would hand the lift the tightest tolerance. */
export function heldPressure(points: Point[], times: number[], span: number): number | undefined {
  const last = times[times.length - 1];
  if (last === undefined) return undefined;
  let firmest: number | undefined;
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const at = times[i];
    if (at === undefined || last - at > span) break;
    const p = points[i]?.p;
    if (p !== undefined && (firmest === undefined || p > firmest)) firmest = p;
  }
  return firmest;
}

/** How long the pen has been still (ms): since it stopped travelling ({@link StrokeStill}),
 *  not since the last sample, because a still pen keeps sending them. */
export function heldFor(ctl: ControllerState, now: number): number {
  return ctl.strokeStill ? now - ctl.strokeStill.at : 0;
}

/**
 * Read the held stroke as the shape it draws and put it under the pen. Shown, not merely
 * applied at the lift, so the user can keep drawing instead (a move withdraws it).
 * Peers see the freehand trail until the lift; the tidy shape reaches them as the op.
 */
export function snap(ctl: ControllerState, upTo?: number): void {
  ctl.snapTried = true;
  const points = ctl.strokePoints;
  const id = ctl.strokeId;
  if (!points || !id) return;
  // The stroke as it stood when the pen stopped, never including the pause (see {@link StrokeStill}).
  const drawn = points.slice(0, (upTo ?? ctl.strokeStill?.index ?? points.length - 1) + 1);
  const found = recognize(drawn);
  if (!found) return;
  ctl.snapped = found;
  ctl.draft = snapShape(ctl, id, found);
  // A segment's two ends can belong to different things; the wheel now aims the far one.
  aimReadEnd(ctl, ctl.draft);
  ctl.hooks.onChange();
}

/**
 * Ask what this run of ink says, and put the answer in its place. The unit is the
 * {@link StrokeRun}: the span before the user has moved on. Fire-and-forget: the
 * recognizer answers whenever it answers, a run that says nothing stays ink, and failure
 * is the same as nothing.
 */
export function readRun(ctl: ControllerState, held?: Shape): void {
  const ask = ctl.hooks.readHandwriting;
  if (!ask) return;
  // A run holds ids so undo and the eraser can be noticed; the same filter as {@link runHomeOps}.
  const committed = (ctl.run?.ids ?? []).flatMap((id) => {
    const shape = ctl.scene.get(id);
    const resolved = shape && !shape.deleted ? ctl.scene.resolvedShape(id) : null;
    return resolved ? [resolved] : [];
  });
  // The stroke in hand is the word's last letter, and has no place in the run until it
  // is committed; it is read as it stands and stands in for itself.
  const line = sameLine(held ? [...committed, held] : committed);
  if (line.length === 0) return;
  const ids = line.map((shape) => shape.id);
  ctl.reading = ids;
  void ask(line).then(
    (text) => {
      if (ctl.reading !== ids) return;
      ctl.reading = null;
      if (text === null) return;
      // Answered under the pen still held: shown there, like a snapped shape, and committed
      // by the lift. The pen moving on withdraws it (see `pointerMove`).
      if (held && ctl.strokeId === held.id) {
        const draft = wordDraft(line, text);
        if (!draft) return;
        ctl.heldWord = { ids: ids.filter((id) => id !== held.id), text };
        ctl.draft = draft;
        ctl.hooks.onChange();
        return;
      }
      landText(ctl, ids, text);
    },
    () => {
      if (ctl.reading === ids) ctl.reading = null;
    },
  );
}

/** The word set over the ink it was read from, in page space, for showing under a held
 *  pen. What {@link landText} commits at the lift, measured then in the strokes' own frame. */
function wordDraft(line: Shape[], text: string): Shape | null {
  const first = line[0]!;
  const set = written(text, line.map(bounds).reduce(spanBoth));
  if (!set) return null;
  return {
    id: `${first.id}~word`,
    type: 'text',
    transform: translation(set.x, set.y),
    geometry: { text: set.text, w: set.w, h: set.h },
    style: { ...styleFor('text', first.style), fontSize: set.fontSize },
    z: first.z,
    parentId: null,
    transformInheritance: { ...GROUP_INHERITANCE },
    deleted: false,
  };
}

/**
 * The strokes of `ids` on the same written line as the last of them. A run is held
 * together by nearness in every direction; a word by nearness along a line, so a doodle
 * under a word or the line below is one mark but not the sentence. Grown outwards from
 * the held stroke: a stroke joins when its vertical span overlaps the line's within
 * {@link LINE_SLACK}, repeated until nothing more joins. Only ever removes strokes.
 */
export function sameLine(shapes: Shape[]): Shape[] {
  if (shapes.length < 2) return shapes;
  const boxes = new Map<string, Bounds>();
  for (const shape of shapes) boxes.set(shape.id, bounds(shape));
  const ids = shapes.map((shape) => shape.id);
  const anchorId = ids[ids.length - 1]!;
  const anchor = boxes.get(anchorId)!;
  const line = new Set<string>([anchorId]);
  let top = anchor.minY;
  let bottom = anchor.maxY;
  for (let joined = true; joined;) {
    joined = false;
    for (const id of ids) {
      if (line.has(id)) continue;
      const box = boxes.get(id);
      if (!box) continue;
      const slack = Math.max(bottom - top, box.maxY - box.minY) * LINE_SLACK;
      if (box.minY - slack > bottom || box.maxY + slack < top) continue;
      line.add(id);
      top = Math.min(top, box.minY);
      bottom = Math.max(bottom, box.maxY);
      joined = true;
    }
  }
  return shapes.filter((shape) => line.has(shape.id));
}

/**
 * Swap a read run of ink for the text it says, as one undoable action: ink out and type
 * in must be one entry, and the composition is {@link commitAdd}'s `deleted` toggle each
 * way. Measured in the strokes' own space: they share a parent by the time a run closes,
 * and the text inherits that frame. Dropped without a trace when the ink is gone.
 */
export function landText(ctl: ControllerState, ids: string[], text: string): void {
  const live = ids.map((id) => ctl.scene.get(id));
  if (live.some((shape) => !shape || shape.deleted)) return;
  const shapes = live as Shape[];
  const first = shapes[0]!;
  // One frame or nothing: guessing which frame the word belongs to would be worse than leaving it.
  if (shapes.some((shape) => (shape.parentId ?? null) !== (first.parentId ?? null))) return;
  const box = shapes.map(bounds).reduce(spanBoth);
  const set = written(text, box);
  if (!set) return;
  const id = nextId(ctl);
  const fields: ShapeFields = {
    type: 'text',
    transform: translation(set.x, set.y),
    geometry: { text: set.text, w: set.w, h: set.h },
    style: { ...styleFor('text', first.style), fontSize: set.fontSize },
    z: nextZ(ctl),
    parentId: first.parentId,
    transformInheritance: first.transformInheritance,
    anchors: normalizeAnchors(first.anchors ?? null),
    deleted: false,
  };
  commit(ctl, [...ids.map((gone) => deletePut(ctl, gone, true)), { id, stamp: ctl.clock.tick(), fields }]);
  record(ctl, [
    ...ids.map((gone) => ({ id: gone, prev: { deleted: false }, next: { deleted: true } })),
    { id, prev: { deleted: true }, next: { deleted: false } },
  ]);
  // The mark is spent; a following stroke starts its own.
  ctl.run = null;
}

/**
 * The shape a reading builds, in the stroke's ink. Built exactly as {@link dragShape}
 * builds the same shape, so the document has one spelling of a rectangle. A bow is the
 * `curve` the bend handle writes ({@link curveFor}); an angle is an ordinary rotation
 * about the box's centre, the transform the rotate handle leaves behind.
 */
export function snapShape(ctl: ControllerState, id: string, found: Recognized): Shape {
  const style = styleFor(ctl.tool, ctl.palette);
  const z = ctl.draft?.id === id ? ctl.draft.z : nextZ(ctl);
  const common = {
    id,
    z,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  } as const;
  if (found.type === 'line' || found.type === 'arrow') {
    const curve = found.via ? curveFor(found.a, found.b, found.via) : null;
    return {
      ...common,
      type: 'arrow',
      transform: [...IDENTITY_TRANSFORM],
      geometry: { a: { ...found.a }, b: { ...found.b }, ...(curve ? { curve } : {}) },
      // A line is an arrow wearing nothing; an arrow takes the palette's markers as the Arrow tool does.
      style: found.type === 'line' ? { ...style, markers: { ...BARE_MARKERS } } : style,
    };
  }
  const place = translation(found.a.x, found.a.y);
  return {
    ...common,
    type: found.type,
    transform:
      found.angle !== undefined && found.angle !== 0
        ? multiply(rotateAbout((found.a.x + found.b.x) / 2, (found.a.y + found.b.y) / 2, found.angle), place)
        : place,
    geometry: { w: found.b.x - found.a.x, h: found.b.y - found.a.y },
    style,
  };
}
