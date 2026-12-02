// The points of a selected shape that take a drag: an arrow's ends and bend, a magnifier's
// detail and lens, a callout's tail, a corner's rounding knobs.
import {
  LENS_MAX,
  LENS_MIN,
  lensHalf,
  type MagnifierGeometry,
  type Point,
  RADIUS_MAX,
  type SegmentCurve,
  type SegmentGeometry,
  type Shape,
  type ShapeFields,
  type ShapeType,
  type Style,
  type TextGeometry,
  ZOOM_MAX,
  ZOOM_MIN,
  zoomOf,
} from '#src/model/shapes.ts';
import { curveOf, pagePoints, toLocal } from '#src/render/geometry.ts';
import type { SelectionControl } from '#src/render/live.ts';
import type { PutOp } from '#src/sync/ops.ts';
import { commit } from './commit.ts';
import { cornerInward, lensScale, roundBox, type Rounding, roundingOf, roundsToOval, roundUnit } from './corners.ts';
import { record } from './history.ts';
import { near } from './select.ts';
import type { ControllerState, SpanDrag, SpanPart } from './state.ts';

/** How far a grab on a handle may travel and still count as a tap (logical). */
const TAP_SLOP = 3;

/** A detached copy of a segment's geometry, whatever else it carries (a magnifier's lens).
 *  `curve` is omitted rather than nulled when none, so "straight" has one representation on
 *  the wire and in undo patches. */
export function copySpan(g: SegmentGeometry): SegmentGeometry {
  const { curve, ...rest } = g;
  const span: SegmentGeometry = { ...rest };
  // A callout's box comes through here for its tail, and has no ends.
  const { a, b } = g as Partial<SegmentGeometry>;
  if (a) span.a = { ...a };
  if (b) span.b = { ...b };
  if (curve) span.curve = { ...curve };
  const tail = (g as unknown as TextGeometry).tail;
  if (tail) (span as unknown as TextGeometry).tail = { ...tail };
  return span;
}

/** Whether two geometries put every point a drag moves in the same place. */
function sameSpan(x: SegmentGeometry, y: SegmentGeometry): boolean {
  const at = (g: SegmentGeometry) => {
    const lens = g as unknown as MagnifierGeometry;
    return [g.a, g.b, g.curve ?? null, (g as unknown as TextGeometry).tail ?? null, lens.r ?? null, lens.ry ?? null];
  };
  return JSON.stringify(at(x)) === JSON.stringify(at(y));
}

/** The parts whose drag changes the style: a magnifier's zoom, a corner's radius. */
export function writesStyle(part: SpanDrag['part']): boolean {
  return part === 'detail' || part === 'round-a' || part === 'round-b';
}

/** How far past a pill the pointer goes before a box is an ellipse (logical). An ellipse
 *  taken hold of starts half that again further on, so a nudge leaves it one. */
const OVAL_PAST = 24;

/** A curve this shallow (logical units from the chord) is stored as straight, so a straight
 *  arrow never carries an invisible bow. */
const STRAIGHT_TOL = 3;

/** The curve to store for a bend handle at `via`, or null when it means "straight". */
export function curveFor(a: Point, b: Point, via: Point): SegmentCurve | null {
  const curve = curveOf(a, b, via);
  if (!curve) return null;
  const bow = Math.abs(curve.u) * Math.hypot(b.x - a.x, b.y - a.y);
  return bow < STRAIGHT_TOL ? null : curve;
}

/** Begin dragging one of a shape's handles. Works on the stored geometry, leaving the
 *  transform and any reference frame as found. `grip` is the frame control pressed, where
 *  that is not the part itself; a rounding knob says its corner. */
export function beginSpanDrag(
  ctl: ControllerState,
  shape: Shape,
  part: SpanPart,
  pt: Point,
  opts: { grip?: SelectionControl; corner?: number } = {},
): void {
  const stored = ctl.scene.get(shape.id);
  if (!stored) return;
  const g = stored.geometry as SegmentGeometry;
  const [a, b] = pagePoints(shape);
  ctl.spanDrag = {
    id: shape.id,
    part,
    grip: opts.grip ?? (part as SelectionControl),
    base: { ...shape, geometry: copySpan(g), style: { ...stored.style } },
    corner: opts.corner ?? 0,
    grab: pt,
    moved: false,
    world: [...shape.transform],
    page: { a: a ?? { x: 0, y: 0 }, b: b ?? { x: 0, y: 0 } },
    orig: copySpan(g),
    last: copySpan(g),
    origStyle: { ...stored.style },
    lastStyle: { ...stored.style },
    lastType: shape.type,
  };
  ctl.hooks.onChange();
}

/** Move the grabbed handle to the pointer, previewing locally and to peers; commits on
 *  release. The bend handle re-solves the curve to pass through the pointer, which is
 *  what keeps the bow put when the ends later move. Shift keeps a lens's proportions and
 *  Alt sizes it, or its detail, about its middle, as they do a box's. */
export function updateSpanDrag(
  ctl: ControllerState,
  pt: Point,
  mods: { aspect: boolean; fromPivot: boolean } = { aspect: false, fromPivot: false },
): void {
  const drag = ctl.spanDrag;
  if (!drag) return;
  // Until the pointer has travelled this is a tap in progress; a tremor would both nudge
  // the arrow and cost the tap its menu.
  if (!drag.moved && near(pt, drag.grab, TAP_SLOP)) return;
  drag.moved = true;
  const next = copySpan(drag.orig);
  const style = { ...drag.origStyle };
  let type = drag.base.type;
  const local = toLocal(drag.world, pt.x, pt.y);
  const d = { x: pt.x - drag.grab.x, y: pt.y - drag.grab.y };
  const magnifier = drag.base.type === 'magnifier';
  if (drag.part === 'lens') {
    sizeLens(drag.base, drag.grip, d, mods, next as unknown as MagnifierGeometry);
  } else if (drag.part === 'detail') {
    style.zoom = sizeDetail(drag.base, drag.grip, d, mods.fromPivot, next as unknown as MagnifierGeometry);
  } else if (drag.part === 'round-a' || drag.part === 'round-b') {
    type = applyRounding(drag.base, roundTo(drag, pt), style);
  } else if (drag.part === 'bend') {
    // Solved against the ends as drawn: the curve is relative to them.
    const curve = curveFor(drag.page.a, drag.page.b, pt);
    if (curve) next.curve = curve;
    else delete next.curve;
  } else if (drag.part === 'tail') {
    (next as unknown as TextGeometry).tail = { x: local.x, y: local.y };
  } else if (magnifier) {
    // A lens or its detail moves by what the pointer does, wherever on it it was taken.
    const from = toLocal(drag.world, drag.grab.x, drag.grab.y);
    const was = drag.orig[drag.part];
    next[drag.part] = { x: was.x + local.x - from.x, y: was.y + local.y - from.y };
  } else {
    next[drag.part] = { x: local.x, y: local.y };
  }
  drag.last = next;
  drag.lastStyle = style;
  drag.lastType = type;
  ctl.scene.applyPut(spanPut(ctl, drag.id, next, writesStyle(drag.part) ? { style, type } : undefined));
  emitSpanPreview(ctl, drag, false);
  ctl.hooks.onChange();
}

/** Each corner's way out from its box's middle, as the frame counts corners, and each
 *  side's: top, right, bottom, left. */
const CORNER_OUT = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
] as const;
const SIDE_OUT = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
] as const;

/** The way a frame grip pulls a box out from its middle. */
function gripOut(grip: SelectionControl): { x: number; y: number } {
  const i = Number(grip.slice(-1));
  return (grip.startsWith('side') ? SIDE_OUT[i] : CORNER_OUT[i]) ?? { x: 0, y: 0 };
}

/** Size a lens from the corner or side taken hold of, the one across from it holding still,
 *  as a box is sized. Worked on the page, where the lens is drawn upright. */
function sizeLens(
  base: Shape,
  grip: SelectionControl,
  d: Point,
  mods: { aspect: boolean; fromPivot: boolean },
  next: MagnifierGeometry,
): void {
  const [, b] = pagePoints(base);
  if (!b) return;
  const k = lensScale(base);
  const { rx, ry } = lensHalf(base);
  const out = gripOut(grip);
  const x = pull(b.x, rx * k, out.x, d.x, mods.fromPivot);
  const y = pull(b.y, ry * k, out.y, d.y, mods.fromPivot);
  let hx = x.half;
  let hy = y.half;
  if (mods.aspect) {
    if (out.x !== 0 && out.y !== 0) {
      const f = Math.max(hx / (rx * k), hy / (ry * k));
      hx = rx * k * f;
      hy = ry * k * f;
    } else if (out.x !== 0) {
      hy = (ry * hx) / rx;
    } else {
      hx = (rx * hy) / ry;
    }
  }
  hx = Math.min(LENS_MAX * k, Math.max(LENS_MIN * k, hx));
  hy = Math.min(LENS_MAX * k, Math.max(LENS_MIN * k, hy));
  const mid = toLocal(base.transform, x.held === null ? b.x : x.held + x.way * hx, y.held === null ? b.y : y.held + y.way * hy);
  next.b = { x: mid.x, y: mid.y };
  next.r = Math.round(hx / k);
  const tall = Math.round(hy / k);
  if (tall !== next.r) next.ry = tall;
  else delete next.ry;
}

/** One axis of a box pulled `by` on its `out` side: its new half-length, and the edge that
 *  holds still with the way from it to the pulled one. No edge holds about the middle. */
function pull(
  mid: number,
  half: number,
  out: number,
  by: number,
  aboutMiddle: boolean,
): { half: number; held: number | null; way: number } {
  if (out === 0) return { half, held: null, way: 0 };
  const moved = mid + out * half + by;
  if (aboutMiddle) return { half: Math.abs(moved - mid), held: null, way: 0 };
  const held = mid - out * half;
  const way = Math.sign(moved - held);
  return { half: Math.abs(moved - held) / 2, held, way: way === 0 || Number.isNaN(way) ? out : way };
}

/** Size a magnifier's detail from the corner taken hold of: it keeps the lens's proportions,
 *  so its size is the zoom, and that is what this answers. Moves the detail so the corner
 *  across holds still. */
function sizeDetail(base: Shape, grip: SelectionControl, d: Point, aboutMiddle: boolean, next: MagnifierGeometry): number {
  const [a] = pagePoints(base);
  const z = zoomOf(base.style);
  if (!a) return z;
  const k = lensScale(base);
  const { rx, ry } = lensHalf(base);
  const out = CORNER_OUT[Number(grip.slice(-1))] ?? CORNER_OUT[2];
  const half = { x: (out.x * rx * k) / z, y: (out.y * ry * k) / z };
  const held = aboutMiddle ? a : { x: a.x - half.x, y: a.y - half.y };
  const reach = { x: a.x + half.x - held.x, y: a.y + half.y - held.y };
  const reach2 = reach.x ** 2 + reach.y ** 2;
  const along = ((reach.x + d.x) * reach.x + (reach.y + d.y) * reach.y) / (reach2 > 0 ? reach2 : 1);
  const zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z / Math.max(1e-3, along))) * 10) / 10;
  if (!aboutMiddle) {
    const t = z / zoom;
    const mid = toLocal(base.transform, held.x + (reach.x * t) / 2, held.y + (reach.y * t) / 2);
    next.a = { x: mid.x, y: mid.y };
  }
  return zoom;
}

/** The rounding a rounding knob's drag asks for: the radius grows by as far as the pointer
 *  has gone into the box from the corner, along the corner's diagonal, and a box pulled on
 *  past a pill is an ellipse. The knob need not stay under the pointer. */
function roundTo(drag: SpanDrag, pt: Point): Rounding {
  const was = roundingOf(drag.base);
  const pill = roundBox(drag.base, { radius: Infinity, oval: false });
  if (!pill) return was;
  const unit = roundUnit(drag.base);
  const ovalAt = pill.r + OVAL_PAST;
  const from = was.oval ? ovalAt + OVAL_PAST / 2 : Math.min(was.radius * unit, pill.r);
  const { into } = cornerInward(pill, drag.corner);
  const reach = from + (pt.x - drag.grab.x) * into.x + (pt.y - drag.grab.y) * into.y;
  if (roundsToOval(drag.base) && reach > ovalAt) return { radius: was.radius, oval: true };
  // Past a pill every radius draws the same, and the least of them is the one to keep.
  const page = Math.max(0, Math.min(reach, pill.r));
  return { radius: Math.round(Math.min(page / unit, RADIUS_MAX)), oval: false };
}

/** Write a rounding onto `style`, answering the kind of shape it makes: a rectangle rounded
 *  past a pill is an ellipse, and an ellipse's corners pulled in a rectangle again. A
 *  spotlight or lens says which it is in its style. */
function applyRounding(base: Shape, to: Rounding, style: Style): ShapeType {
  const turned = to.oval !== roundingOf(base).oval;
  if (!to.oval) {
    if (to.radius > 0) style.radius = to.radius;
    else delete style.radius;
  }
  switch (base.type) {
    case 'rect':
    case 'ellipse':
      if (to.oval) delete style.radius;
      return to.oval ? 'ellipse' : 'rect';
    case 'spotlight':
      if (turned) style.spot = to.oval ? 'ellipse' : 'rect';
      return base.type;
    case 'magnifier':
      if (turned) style.lensShape = to.oval ? 'ellipse' : 'rect';
      return base.type;
    case 'stroke':
    case 'highlight':
    case 'arrow':
    case 'text':
    case 'counter':
    case 'stamp':
    case 'image':
    case 'mosaic':
    case 'note':
    case 'ruler':
    default:
      return base.type;
  }
}

/** Commit a finished span drag as one op and undo entry (nothing if the handle came
 *  back, or never travelled). */
export function finishSpanDrag(ctl: ControllerState): void {
  const drag = ctl.spanDrag;
  ctl.spanDrag = null;
  if (!drag) return;
  if (!drag.moved) {
    ctl.hooks.onChange();
    return;
  }
  // A handle dragged back commits nothing, so this `done` is what drops peers' preview.
  emitSpanPreview(ctl, drag, true);
  const moved = !sameSpan(drag.orig, drag.last);
  const styled = writesStyle(drag.part) && JSON.stringify(drag.origStyle) !== JSON.stringify(drag.lastStyle);
  const turned = drag.lastType !== drag.base.type;
  if (!moved && !styled && !turned) {
    ctl.hooks.onChange();
    return;
  }
  const look = (style: Style, type: ShapeType): ShapeFields => ({
    ...(styled ? { style } : {}),
    ...(turned ? { type } : {}),
  });
  commit(ctl, [{ id: drag.id, stamp: ctl.clock.tick(), fields: { geometry: drag.last, ...look(drag.lastStyle, drag.lastType) } }]);
  record(ctl, [
    {
      id: drag.id,
      prev: { ...(moved ? { geometry: drag.orig } : {}), ...look(drag.origStyle, drag.base.type) },
      next: { ...(moved ? { geometry: drag.last } : {}), ...look(drag.lastStyle, drag.lastType) },
    },
  ]);
}

/** A span drag's write: the geometry, and the style where the part changes that too, with
 *  the kind of shape a rounding makes. */
export function spanPut(ctl: ControllerState, id: string, span: SegmentGeometry, look?: { style: Style; type: ShapeType }): PutOp {
  return { id, stamp: ctl.clock.tick(), fields: look ? { geometry: span, ...look } : { geometry: span } };
}

/** Stream the dragged geometry to peers as a preview (or `done`). Rides the
 *  transform-preview channel: an arrow's ends and bow are its placement. */
export function emitSpanPreview(ctl: ControllerState, drag: SpanDrag, done: boolean): void {
  ctl.hooks.emitTransform?.({
    author: ctl.hooks.author,
    entries: [{ id: drag.id, transform: drag.world, geometry: drag.last }],
    done,
  });
}
