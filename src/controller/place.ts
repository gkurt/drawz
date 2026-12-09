// Shapes placed without a gesture, and the shape a gesture builds.
import { draftFromMark, isFault, type MarkFault, type MarkInput, patchFromMark } from '#src/mark.ts';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import { fromTRS, snapAngle, translation } from '#src/model/matrix.ts';
import {
  counterDigitSize,
  type CounterGeometry,
  counterRadius,
  defaultTail,
  IDENTITY_TRANSFORM,
  type ImageBlob,
  lensRadius,
  type Point,
  type RulerGeometry,
  type Shape,
  type ShapeFields,
  type ShapeType,
  stampRadius,
  textFaceOf,
  type TextGeometry,
  toStrokePoints,
} from '#src/model/shapes.ts';
import { HAND_MIN_SEGMENT, MIN_SEGMENT } from '#src/render/geometry.ts';
import { fontSizeOf, PEN_MIN_WIDTH_EM, textBox } from '#src/render/measure.ts';
import { RULER_PLACED_DEPTH } from '#src/render/ruler.ts';
import { shapeTypeFor, styleFor, type ToolId } from '#src/tools/tools.ts';
import { commit, commitAdd, nextId, nextZ } from './commit.ts';
import { record } from './history.ts';
import { snapPoint, snaps } from './snapping.ts';
import { controlGrowth, type ControllerState } from './state.ts';

/** Text font size = pen size × this, so the Size slider scales text like stroke width. */
export const TEXT_SIZE_FACTOR = 5;

/**
 * The glyph size the size slider picks for `tool`, or `null` for a tool whose size is not
 * one. Text scales by {@link TEXT_SIZE_FACTOR}; a counter's digits are sized by the badge.
 */
export function fontSizeFor(tool: ToolId, size: number): number | null {
  if (tool === 'text' || tool === 'callout') return Math.round(size * TEXT_SIZE_FACTOR);
  if (tool === 'counter') return counterDigitSize(counterRadius(size));
  return null;
}

/** Add a text shape at a logical point and return its id; the app drives entry then
 *  calls {@link setText}. The font size follows the pen size unless overridden. A box put
 *  down by a pen starts wide enough to write into by hand ({@link PEN_MIN_WIDTH_EM}); the
 *  writing sets its width from the first word on, whichever hand placed it. */
export function addText(ctl: ControllerState, x: number, y: number, fontSize?: number): string {
  const fs = fontSize ?? ctl.palette.size * TEXT_SIZE_FACTOR;
  const id = nextId(ctl);
  const style = styleFor(ctl.tool === 'callout' ? 'callout' : 'text', ctl.palette);
  const box = textBox('', fs, ctl.instrument === 'pen' ? PEN_MIN_WIDTH_EM : undefined, textFaceOf(style));
  const shape: Shape = {
    id,
    type: 'text',
    transform: translation(x, y),
    geometry: {
      text: '',
      ...box,
      // A callout's tail starts pointing down and away, for the hand to aim afterwards.
      ...(style.plate === 'bubble' ? { tail: defaultTail(fs, box.h) } : {}),
    },
    style: { ...style, fontSize: fs },
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  commitAdd(ctl, shape);
  return id;
}

/** Update a text shape's content, refitting the box to it: a text node is exactly as big
 *  as its text, so what a selection frame and a hit test cover is what is written. A
 *  constrained node keeps the box it was drawn with; the text is fitted to that instead. */
export function setText(ctl: ControllerState, id: string, text: string): void {
  const shape = ctl.scene.get(id);
  if (!shape || shape.type !== 'text') return;
  const g = shape.geometry as TextGeometry;
  const geometry = g.constrained ? { ...g, text } : { ...g, text, ...textBox(text, fontSizeOf(shape), undefined, textFaceOf(shape.style)) };
  commit(ctl, [{ id, stamp: ctl.clock.tick(), fields: { geometry } }]);
  // The one thing a group box cannot see for itself: the writing grew the node without
  // moving it, and {@link groupFrameOf} stands on where its shapes are, not their size.
  ctl.groupFrame = null;
}

/** The box `shape` should wear now, for a caller that changed its font size. A constrained
 *  node's box is the user's, so a new font size only raises the ceiling the writing is
 *  fitted under ({@link textSizeOf}) and the box stays where it was put. */
export function refitText(shape: Shape): TextGeometry {
  const g = shape.geometry as TextGeometry;
  if (g.constrained) return g;
  return { ...g, ...textBox(g.text, fontSizeOf(shape), undefined, textFaceOf(shape.style)) };
}

/** Place an auto-incrementing numbered badge at a logical point. The radius follows the
 *  pen size; the number resets on {@link clear}. */
export function addCounter(ctl: ControllerState, x: number, y: number): string {
  const r = counterRadius(ctl.palette.size);
  const id = nextId(ctl);
  const shape: Shape = {
    id,
    type: 'counter',
    transform: translation(x - r, y - r),
    geometry: { n: nextCounterN(ctl), r },
    style: { ...ctl.palette },
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  commitAdd(ctl, shape);
  return id;
}

/** Put a stamp down at a logical point, centred on it. Its size follows the pen's. */
export function addStamp(ctl: ControllerState, x: number, y: number): string {
  const r = stampRadius(ctl.palette.size);
  const id = nextId(ctl);
  const shape: Shape = {
    id,
    type: 'stamp',
    transform: translation(x - r, y - r),
    geometry: { r },
    style: { ...ctl.palette },
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  commitAdd(ctl, shape);
  return id;
}

/** Put a magnifier down from a tap: the lens up and to the right of the point it shows,
 *  so the two never overlap. */
export function addMagnifier(ctl: ControllerState, x: number, y: number): string {
  const r = lensRadius(ctl.palette.size);
  const id = nextId(ctl);
  const shape: Shape = {
    id,
    type: 'magnifier',
    transform: [...IDENTITY_TRANSFORM],
    geometry: { a: { x, y }, b: { x: x + r * 1.6, y: y - r * 1.6 }, r },
    style: styleFor('magnifier', ctl.palette),
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  commitAdd(ctl, shape);
  return id;
}

/** The next counter number, one past the highest live counter. Derived so it stays
 *  correct across delete/renumber, undo/redo and remote ops. Public for toolbar previews. */
export function nextCounterN(ctl: ControllerState): number {
  let max = 0;
  for (const s of ctl.scene.shapes()) if (s.type === 'counter') max = Math.max(max, (s.geometry as CounterGeometry).n);

  return max + 1;
}

/**
 * Add an image at a logical point: `src` is what every peer paints from the moment the op
 * lands, `blob` is what a peer holding the full pixels paints instead. `w`x`h` is the box,
 * which is the picture's own size unless `constrained` says the user drew it — then it
 * is the area and the picture sits inside it ({@link isConstrainedImage}).
 */
export function addImage(
  ctl: ControllerState,
  src: string,
  w: number,
  h: number,
  cx: number,
  cy: number,
  blob?: ImageBlob,
  constrained = false,
): string {
  const id = nextId(ctl);
  const shape: Shape = {
    id,
    type: 'image',
    transform: translation(cx - w / 2, cy - h / 2),
    geometry: { src, w, h, ...(blob ? { blob } : {}), ...(constrained ? { constrained } : {}) },
    style: { ...ctl.palette },
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  commitAdd(ctl, shape);
  return id;
}

/**
 * Place a mark described in final absolute coordinates (see `./mark.ts`): the one
 * authoring door that is not a gesture. The id, paint order and stamp are still minted
 * here, since a caller cannot invent them without colliding with the document.
 */
export function addMark(ctl: ControllerState, input: MarkInput): { id: string } | MarkFault {
  const draft = draftFromMark(input, ctl.palette);
  if (isFault(draft)) return draft;
  const id = nextId(ctl);
  const shape: Shape = {
    id,
    type: draft.type,
    transform: draft.transform,
    geometry: draft.geometry,
    style: draft.style,
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  commitAdd(ctl, shape);
  return { id };
}

/**
 * Change an existing mark, touching only the field groups the input names, so a peer
 * moving the same shape at the same time loses nothing.
 */
export function patchMark(ctl: ControllerState, id: string, input: MarkInput): { id: string } | MarkFault {
  const before = ctl.scene.get(id);
  const fields = patchFromMark(ctl.scene, id, input);
  if (isFault(fields)) return fields;
  commit(ctl, [{ id, stamp: ctl.clock.tick(), fields }]);
  // Undo puts back exactly the groups this touched.
  if (before) {
    const prev: ShapeFields = {};
    for (const key of Object.keys(fields) as (keyof ShapeFields)[]) (prev as Record<string, unknown>)[key] = before[key as keyof Shape];

    ctl.redoStack = [];
    record(ctl, [{ id, prev, next: fields }]);
  }
  return { id };
}

/** `times` is supplied only when the stroke commits; the per-move draft leaves it out.
 *  See {@link Point.t}. */
export function strokeShape(ctl: ControllerState, id: string, points: Point[], times?: number[] | null): Shape {
  return {
    id,
    type: 'stroke',
    transform: [...IDENTITY_TRANSFORM],
    geometry: {
      points: toStrokePoints(
        points.map((p, i) => {
          const t = times?.[i];
          return t === undefined ? p : { ...p, t };
        }),
      ),
    },
    style: styleFor(ctl.tool, ctl.palette),
    z: ctl.draft?.id === id ? ctl.draft.z : nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

/** What a modifier does to the shape a drag is making: `aspect` (Shift) constrains it — keeps
 *  a box's ratio, lands a segment's angle on its grid — and `snap` (⌘ or Ctrl) lands its far
 *  corner on a line. The same pair a resize reads ({@link updateXform}), since drawing a shape
 *  and reshaping one are the same act at two moments. */
export interface DragMods {
  aspect?: boolean;
  snap?: boolean;
}

/** A box too thin to have a ratio worth keeping, so Shift falls back to a square one. */
const MIN_RATIO_SIDE = 1e-6;

/**
 * Where a constrained drag's far corner really is.
 *
 * A box under Shift keeps the ratio it had the moment Shift went down, so one roughed out
 * by hand can be locked and then grown in proportion; Shift held from the press has no
 * ratio to keep and makes a square — and a square box is what draws a perfect circle. The
 * rule a resize follows, at the other end of the same shape's life ({@link lockedFactors}).
 *
 * A segment has no box: Shift lands its angle on the same 15° grid a turn keeps to
 * ({@link snapAngle}).
 */
function constrained(ctl: ControllerState, type: ShapeType, a: Point, b: Point, mods: DragMods): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (type === 'arrow' || type === 'ruler' || type === 'magnifier') {
    if (!mods.aspect) return b;
    const angle = snapAngle(Math.atan2(dy, dx));
    const len = Math.hypot(dx, dy);
    return { x: a.x + Math.cos(angle) * len, y: a.y + Math.sin(angle) * len };
  }
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  const w = Math.abs(dx);
  const h = Math.abs(dy);
  if (!mods.aspect) {
    // Kept every free move, so the one Shift arrives on locks the box as it was just
    // before, not as this move already stretched it.
    ctl.dragRatio = w < MIN_RATIO_SIDE || h < MIN_RATIO_SIDE ? null : w / h;
    return b;
  }
  const ratio = ctl.dragRatio ?? 1;
  const side = Math.max(w, h * ratio);
  return { x: a.x + sx * side, y: a.y + sy * (side / ratio) };
}

export function dragShape(ctl: ControllerState, a: Point, from: Point, mods: DragMods = {}): Shape {
  const type = shapeTypeFor(ctl.tool)!;
  const style = styleFor(ctl.tool, ctl.palette);
  ctl.snapGuides = null;
  // A box's far corner snaps onto the lines around it under ⌘ or Ctrl; a segment has no
  // corner to snap, and keeps its angle grid for Shift ({@link constrained}).
  const segment = type === 'arrow' || type === 'ruler' || type === 'magnifier';
  const to = snaps(ctl, mods.snap ?? false) && !segment ? snapPoint(ctl, new Set(), from) : from;
  const b = constrained(ctl, type, a, to, mods);
  if (type === 'ruler') {
    // The drag is the measuring edge itself, not a box corner to corner: a straightedge is
    // laid down along the thing it measures, and its depth is not a decision the hand makes.
    const geometry: RulerGeometry = {
      w: Math.hypot(b.x - a.x, b.y - a.y),
      h: RULER_PLACED_DEPTH,
      // Always pixels: the chip on the ruler is where a unit is chosen, and a fresh
      // straightedge should say plainly what it is counting.
      unit: 'px',
    };
    return {
      id: ctl.draft?.id ?? nextId(ctl),
      type,
      transform: fromTRS(a.x, a.y, 1, 1, Math.atan2(b.y - a.y, b.x - a.x)),
      geometry,
      style,
      z: ctl.draft?.z ?? nextZ(ctl),
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
    };
  }
  if (type === 'arrow' || type === 'magnifier') {
    return {
      id: ctl.draft?.id ?? nextId(ctl),
      type,
      transform: [...IDENTITY_TRANSFORM],
      // A magnifier is dragged from the detail to where its lens goes.
      geometry: type === 'magnifier' ? { a: { ...a }, b: { ...b }, r: lensRadius(ctl.palette.size) } : { a: { ...a }, b: { ...b } },
      style,
      z: ctl.draft?.z ?? nextZ(ctl),
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
    };
  }
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const box = { w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  return {
    id: ctl.draft?.id ?? nextId(ctl),
    type,
    transform: translation(minX, minY),
    // A dragged text box is the area the writing is fitted into, never a measurement of it,
    // and the tool's font size becomes the ceiling that fit is capped at.
    // A dragged box is the area what goes in it is fitted into, never a measurement of it:
    // for text the tool's font size becomes the ceiling that fit is capped at; for a
    // picture the box is empty until the surface's picker answers ({@link markedArea}).
    geometry:
      type === 'text'
        ? {
            ...box,
            text: '',
            constrained: true,
            ...(style.plate === 'bubble' ? { tail: defaultTail(ctl.palette.size * TEXT_SIZE_FACTOR, box.h) } : {}),
          }
        : type === 'image'
          ? { ...box, src: '', constrained: true }
          : box,
    style: type === 'text' ? { ...style, fontSize: ctl.palette.size * TEXT_SIZE_FACTOR } : style,
    z: ctl.draft?.z ?? nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

/**
 * How far a placing gesture has to travel before it is a drag rather than a tap, for the
 * hand in flight. A mouse lands where it is put; a pen skates on glass and a fingertip
 * rolls, and at this resolution their wander is easily a shape — a tap with the Arrow tool
 * leaving a stub of a line, a tap with the Text tool marking out a box a word could not
 * fit in when what was wanted was a box that grows with the writing.
 */
export function placeSlop(ctl: ControllerState): number {
  return (ctl.instrument === 'mouse' ? MIN_SEGMENT : HAND_MIN_SEGMENT) * controlGrowth(ctl);
}

/** Whether the gesture that made `shape` was a tap: too small to be what the hand meant.
 *  `slop` is how far that hand wanders ({@link placeSlop}). */
export function dragShapeIsDegenerateFor(shape: Shape, slop: number = MIN_SEGMENT): boolean {
  if (shape.type === 'arrow' || shape.type === 'magnifier') {
    const g = shape.geometry as { a: Point; b: Point };
    return Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) < slop;
  }
  const g = shape.geometry as { w: number; h: number };
  // A ruler's depth is the tool's, not the hand's, so only its length says whether the
  // gesture was a tap.
  if (shape.type === 'ruler') return g.w < slop;
  return g.w < slop && g.h < slop;
}
