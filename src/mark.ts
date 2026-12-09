import { hexDigits } from './model/color.ts';
import { cutsOf, type OutlineCut } from './model/cuts.ts';
import { apply, decompose, invert, multiply, rotateAbout, translation } from './model/matrix.ts';
/**
 * A mark: one shape as something without a hand reads and writes it. A {@link Shape} is
 * shaped for merging (an affine `transform`, a fractional-index `z`, an `author:seq` id),
 * which is wrong for a caller describing what it wants drawn. This is the projection:
 * final absolute logical coordinates, a box and an angle in degrees, `#rrggbb(aa)`
 * colours. The same reading as an exported annotation (`./export.ts`), but it
 * round-trips. The field is {@link Mark.box}, not `bbox`: with an angle the two
 * differ (`bbox` is the axis-aligned cover, `box` the box being tilted).
 *
 * Read with {@link marksOf}; author with {@link draftFromMark}; edit with
 * {@link patchFromMark}, which touches only the field groups the caller named.
 */
import type { Scene } from './model/scene.ts';
import {
  backgroundOf,
  type BoxGeometry,
  clampCrop,
  type CounterGeometry,
  counterRadius,
  cropOf,
  DEFAULT_MARKERS,
  defaultTail,
  type Finish,
  FINISH_SIZE_MAX,
  FINISH_SIZE_MIN,
  finishColorOf,
  FINISHES,
  finishOf,
  finishSizeOf,
  type Geometry,
  type ImageCrop,
  type ImageGeometry,
  isWholePicture,
  LENS_MAX,
  LENS_MIN,
  LENS_SHAPES,
  lensHalf,
  lensRadius,
  type LensShape,
  lensShapeOf,
  type MagnifierGeometry,
  markedText,
  type Marker,
  MARKERS,
  markersOf,
  MOSAIC_EFFECTS,
  MOSAIC_SCRIM_MAX,
  MOSAIC_SCRIM_MIN,
  MOSAIC_STRENGTH_MAX,
  MOSAIC_STRENGTH_MIN,
  type MosaicEffect,
  mosaicOf,
  mosaicScrim,
  plateOf,
  type Point,
  type SegmentGeometry,
  type Shape,
  type ShapeFields,
  type ShapeType,
  SPOT_SHAPES,
  spotOf,
  type SpotShape,
  STAMP_GLYPHS,
  type StampGeometry,
  type StampGlyph,
  stampOf,
  type StrokeGeometry,
  type Style,
  takesFinish,
  TEXT_PLATES,
  type TextGeometry,
  type TextPlate,
  toStrokePoints,
  type Transform,
  withFinish,
  ZOOM_MAX,
  ZOOM_MIN,
  zoomOf,
} from './model/shapes.ts';
import { curveOf, curveVia, isCurved, obbCorners, pagePoints } from './render/geometry.ts';
import { fontSizeOf, TEXT_DEFAULT_SIZE } from './render/measure.ts';
import { styleFor } from './tools/tools.ts';

/** `[x, y, w, h]` in logical space, before {@link Mark.angle} turns it about its centre. */
export type MarkBox = [number, number, number, number];

/** `[x, y]` in logical space. */
export type MarkPoint = [number, number];

/** `[x, y, w, h]` in fractions of a picture's own width and height. */
export type MarkCrop = [number, number, number, number];

/**
 * One mark, in final absolute coordinates. Flat rather than a union per kind: a wire
 * record, patched a few fields at a time. Only the fields that apply to a kind are present.
 */
export interface Mark {
  /** The shape's real id, which {@link patchFromMark} and an erase name. */
  id: string;
  kind: ShapeType;
  /** Box kinds (`rect`, `ellipse`, `text`, `image`, `counter`, `mosaic`, `spotlight`, `stamp`). */
  box?: MarkBox;
  /** Degrees clockwise about the box's centre. Absent when upright. */
  angle?: number;
  /** `stroke` only: the ink's path. Omitted from a listing unless asked for; a stroke is hundreds of points. */
  points?: MarkPoint[];
  /** `stroke` only: how many points, so a listing that withheld them says how big they are. */
  pointCount?: number;
  /** `arrow`: the tail. `magnifier`: the detail it shows enlarged. */
  from?: MarkPoint;
  /** `arrow`: the head. `magnifier`: the middle of the lens. */
  to?: MarkPoint;
  /** `magnifier` only: the lens's half-width, {@link LENS_MIN}..{@link LENS_MAX}. */
  radius?: number;
  /** `magnifier` only: the lens's half-height, the same range; absent where it is the half-width. */
  radiusY?: number;
  /** `magnifier` only: `ellipse` (the default) or `rect`. */
  lens?: LensShape;
  /** `magnifier` only: how many times the lens enlarges, {@link ZOOM_MIN}..{@link ZOOM_MAX}. */
  zoom?: number;
  /** `arrow` only: the point a bowed segment passes through halfway. Absent when straight. */
  via?: MarkPoint;
  /** `arrow` only, each absent for the default: nothing at the tail, an arrowhead at the head. */
  tail?: Marker;
  head?: Marker;
  mid?: Marker;
  /** `text` only. */
  text?: string;
  /** `text` only: what the words sit on. Absent for none; `bubble` makes the text a callout. */
  plate?: TextPlate;
  /** `text` under a `bubble` only: where the callout's tail points. Named apart from
   *  {@link Mark.tail}, which is an arrow's marker. */
  pointsAt?: MarkPoint;
  /** `spotlight` only: the shape of the opening left lit. */
  spot?: SpotShape;
  /** `stamp` only: the glyph. */
  glyph?: StampGlyph;
  /** `highlight` only: the words the band covered when it was drawn. */
  marked?: string;
  /** `counter` only: the digit in the badge. */
  n?: number;
  /** `image` only: the picture, as the `data:` URL every peer paints from. */
  src?: string;
  /** `image` only: the part of {@link Mark.src} the box shows, `[x, y, w, h]` in fractions of
   *  the whole picture. Absent is all of it. */
  crop?: MarkCrop;
  /** Ink colour, `#rrggbb` or `#rrggbbaa`; transparency is part of the colour. A
   *  spotlight's is the dim over everything outside it. */
  color?: string;
  /** A mark's secondary colour: a box's fill, or what a text plate, callout, counter or stamp
   *  sets its ink against; `null` for none, which those read as the ink's own contrast. */
  fill?: string | null;
  /** Stroke/outline width in logical units. */
  size?: number;
  /** `text` only: cap height in logical units. */
  fontSize?: number;
  /** `mosaic` only: which way the region is destroyed. */
  effect?: MosaicEffect;
  /** `mosaic` only: how hard, {@link MOSAIC_STRENGTH_MIN}..{@link MOSAIC_STRENGTH_MAX}. */
  strength?: number;
  /** `mosaic` only: a wash of {@link Mark.background} over the region, 0..1. */
  scrim?: number;
  /** `mosaic` only: the scrim's colour. */
  background?: string;
  /** What lifts the mark off the picture under it. Absent for none, and on a `mosaic`,
   *  `spotlight` or `magnifier`, which wear none. */
  finish?: Finish;
  /** The finish's colour, `#rrggbb` or `#rrggbbaa`. Absent for its kind's own. */
  finishColor?: string;
  /** The finish's size, {@link FINISH_SIZE_MIN}..{@link FINISH_SIZE_MAX} logical units: a
   *  sticker's edge, a shadow's drop, a soft shadow's blur. Absent for its kind's own. */
  finishSize?: number;
  /** `rect`, `ellipse` and `arrow`: spans of the outline the eraser took away, in the
   *  outline's parameter (`model/cuts.ts`). Read-only; a patch keeps them. */
  cuts?: OutlineCut[];
  /** Set when the mark rides a window rather than the screen. Read-only. */
  attached?: true;
}

/** What a caller sends. A create fills gaps from the current brush; a patch changes only what it names. */
export type MarkInput = Partial<Mark> & { kind?: ShapeType };

/** Why a mark could not be read as one, in one sentence for the caller. */
export interface MarkFault {
  fault: string;
}

export function isFault(value: unknown): value is MarkFault {
  return typeof value === 'object' && value !== null && typeof (value as MarkFault).fault === 'string';
}

/** The field groups a create needs. The id, `z` and the stamp are the controller's. */
export interface MarkDraft {
  type: ShapeType;
  transform: Transform;
  geometry: Geometry;
  style: Style;
}

/** The kinds a caller may author. `image` is missing on purpose: a data URL of arbitrary
 *  size must not cross a tool call. An existing image can still be moved, resized and erased. */
const AUTHORABLE: readonly ShapeType[] = [
  'stroke',
  'arrow',
  'rect',
  'ellipse',
  'text',
  'counter',
  'mosaic',
  'spotlight',
  'magnifier',
  'stamp',
];

/** The kinds whose paint reads no line width, so a listing does not offer a size that changes nothing. */
const UNSIZED: readonly ShapeType[] = ['text', 'image', 'spotlight', 'stamp'];

/** Logical units are 0..1000 across the source; a hundredth is invisible and keeps float noise out of a listing. */
const PLACES = 2;

function round(n: number): number {
  return Math.round(n * 10 ** PLACES) / 10 ** PLACES;
}

/** A crop's fractions to a ten-thousandth: a pixel of a picture wider than any screen. */
function fraction(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

function point(p: Point): MarkPoint {
  return [round(p.x), round(p.y)];
}

/**
 * Every live mark, in paint order (bottom first). Geometry is resolved to page space, so
 * a mark attached to a window reports where it is drawn.
 */
export function marksOf(scene: Scene, opts: { points?: boolean } = {}): Mark[] {
  return scene.shapes().map((stored) => {
    const mark = markOf(scene.resolvedShape(stored.id) ?? stored, opts);
    return stored.parentId ? { ...mark, attached: true as const } : mark;
  });
}

/** One resolved shape as a mark. Exported for the caller that already holds a shape. */
export function markOf(shape: Shape, opts: { points?: boolean } = {}): Mark {
  const mark: Mark = { id: shape.id, kind: shape.type };
  switch (shape.type) {
    case 'stroke': {
      const path = pagePoints(shape);
      mark.pointCount = path.length;
      if (opts.points) mark.points = path.map(point);
      mark.box = boxOf(shape).box;
      break;
    }
    case 'arrow': {
      const [a, b] = pagePoints(shape);
      if (a && b) {
        mark.from = point(a);
        mark.to = point(b);
        const curve = (shape.geometry as SegmentGeometry).curve;
        if (isCurved(curve)) mark.via = point(curveVia(a, b, curve));
      }
      const markers = markersOf(shape.style);
      if (markers.a !== DEFAULT_MARKERS.a) mark.tail = markers.a;
      if (markers.b !== DEFAULT_MARKERS.b) mark.head = markers.b;
      if (markers.mid !== DEFAULT_MARKERS.mid) mark.mid = markers.mid;
      break;
    }
    case 'magnifier': {
      const [a, b] = pagePoints(shape);
      if (a && b) {
        mark.from = point(a);
        mark.to = point(b);
      }
      const { rx, ry } = lensHalf(shape);
      const { scaleX } = decompose(shape.transform);
      // Drawn at the transform's x scale both ways, as the renderer draws it.
      mark.radius = round(rx * scaleX);
      mark.lens = lensShapeOf(shape.style);
      if (ry !== rx) mark.radiusY = round(ry * scaleX);
      mark.zoom = zoomOf(shape.style);
      break;
    }
    case 'rect':
    case 'ellipse':
    case 'text':
    case 'highlight':
    case 'image':
    case 'counter':
    case 'mosaic':
    case 'ruler':
    case 'spotlight':
    case 'note':
    case 'stamp':
    default: {
      const { box, angle } = boxOf(shape);
      mark.box = box;
      if (angle !== 0) mark.angle = angle;
      break;
    }
  }
  if (shape.type === 'text') {
    const g = shape.geometry as TextGeometry;
    mark.text = g.text;
    const plate = plateOf(shape.style);
    if (plate !== 'none') mark.plate = plate;
    if (plate === 'bubble') {
      const tail = g.tail ?? defaultTail(fontSizeOf(shape), g.h);
      mark.pointsAt = point(apply(shape.transform, tail.x, tail.y));
    }
  }
  if (shape.type === 'spotlight') mark.spot = spotOf(shape.style);
  if (shape.type === 'stamp') mark.glyph = stampOf(shape.style);
  const marked = markedText(shape);
  if (marked) mark.marked = marked;
  if (shape.type === 'rect' || shape.type === 'ellipse' || shape.type === 'arrow') {
    const cuts = cutsOf(shape.geometry as BoxGeometry | SegmentGeometry);
    if (cuts.length > 0) mark.cuts = cuts.map(([a, b]) => [round(a), round(b)]);
  }
  if (shape.type === 'counter') mark.n = (shape.geometry as CounterGeometry).n;
  if (shape.type === 'image') {
    const g = shape.geometry as ImageGeometry;
    mark.src = g.src;
    const crop = cropOf(g);
    if (!isWholePicture(crop)) mark.crop = [fraction(crop.x), fraction(crop.y), fraction(crop.w), fraction(crop.h)];
  }
  if (shape.type !== 'image') mark.color = shape.style.color;
  if (shape.style.fill) mark.fill = shape.style.fill;
  if (!UNSIZED.includes(shape.type)) mark.size = shape.style.size;
  const { fontSize } = shape.style;
  if (shape.type === 'text' && fontSize != null && fontSize !== 0 && !Number.isNaN(fontSize)) mark.fontSize = fontSize;
  if (shape.type === 'mosaic') {
    const { effect, strength } = mosaicOf(shape.style);
    mark.effect = effect;
    mark.strength = strength;
    const scrim = mosaicScrim(shape.style);
    if (scrim > 0) {
      mark.scrim = round(scrim);
      mark.background = backgroundOf(shape.style);
    }
  }
  const finish = finishOf(shape.style);
  if (takesFinish(shape.type) && finish !== 'none') {
    mark.finish = finish;
    if (shape.style.finishColor !== undefined) mark.finishColor = finishColorOf(shape.style);
    if (shape.style.finishSize !== undefined) mark.finishSize = finishSizeOf(shape.style);
  }
  return mark;
}

/**
 * A shape's oriented box: where it is before it was turned, and by how much. Taken from
 * the four page-space corners rather than the matrix, so it is exact inside a rotated
 * frame too, and the inverse of {@link placement}.
 */
function boxOf(shape: Shape): { box: MarkBox; angle: number } {
  const [tl, tr, br] = obbCorners(shape);
  const w = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const h = Math.hypot(br.x - tr.x, br.y - tr.y);
  const cx = (tl.x + br.x) / 2;
  const cy = (tl.y + br.y) / 2;
  const deg = (Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI;
  return {
    box: [round(cx - w / 2), round(cy - h / 2), round(w), round(h)],
    // Rounding keeps a 90° turn from reading as 89.99999999.
    angle: Math.round(deg * 1000) / 1000,
  };
}

/** The transform putting a local box of the mark's size at its place. The inverse of {@link boxOf}. */
function placement(box: MarkBox, angle: number): Transform {
  const [x, y, w, h] = box;
  const at = translation(x, y);
  if (angle === 0) return at;
  return multiply(rotateAbout(x + w / 2, y + h / 2, (angle * Math.PI) / 180), at);
}

/**
 * A new mark's field groups, with everything unstated taken from `brush`. Page-space
 * coordinates land in the geometry with a placing transform, exactly like a shape drawn by hand.
 */
export function draftFromMark(input: MarkInput, brush: Style): MarkDraft | MarkFault {
  const kind = input.kind;
  if (!kind) return { fault: 'A mark needs a `kind`.' };
  if (!AUTHORABLE.includes(kind)) {
    return {
      fault:
        kind === 'image'
          ? 'Pictures are added by sending the file, not by drawing one.'
          : `Unknown kind ${JSON.stringify(kind)}; expected one of ${AUTHORABLE.join(', ')}.`,
    };
  }
  // A spotlight or a lens wears what its tool would give it (the dim as its colour, a thin
  // rim) rather than the pen's ink and width, as one placed from the toolbar does.
  const base = kind === 'spotlight' || kind === 'magnifier' ? styleFor(kind, brush) : { ...brush };
  const style = styleFrom(input, base, kind);
  if (isFault(style)) return style;
  const sized = kind === 'magnifier' && input.radius === undefined ? { ...input, radius: lensRadius(brush.size) } : input;
  const shaped = geometryFrom(sized, kind, style);
  if (isFault(shaped)) return shaped;
  return { type: kind, transform: shaped.transform, geometry: shaped.geometry, style };
}

/**
 * The field groups one edit changes, and no others. The projection is lossy where a
 * shape is sheared (reachable by resizing a group with a rotated member), so rewriting a
 * whole mark to change its colour would straighten it. Naming only touched groups also
 * lets a peer move the same shape at the same time without either edit losing.
 */
export function patchFromMark(scene: Scene, id: string, input: MarkInput): ShapeFields | MarkFault {
  const stored = scene.get(id);
  if (!stored || stored.deleted) return { fault: `No mark ${JSON.stringify(id)} on the canvas.` };
  if (input.kind && input.kind !== stored.type) return { fault: `${id} is a ${stored.type}; a mark cannot change kind.` };

  const resolved = scene.resolvedShape(id) ?? stored;
  const current = markOf(resolved, { points: true });
  const fields: ShapeFields = {};

  const wantsStyle = STYLE_KEYS.some((key) => input[key] !== undefined);
  if (wantsStyle) {
    const style = styleFrom(input, { ...stored.style }, stored.type);
    if (isFault(style)) return style;
    fields.style = style;
  }

  const wantsGeometry = GEOMETRY_KEYS.some((key) => input[key] !== undefined);
  if (wantsGeometry) {
    // Merged over what is there, so moving a box keeps its size and vice versa.
    const merged: MarkInput = { ...current, ...input };
    const style = fields.style ?? stored.style;
    // A callout that moves keeps pointing where it pointed. One that did not move keeps its
    // tail exactly as stored, absent included, so new words do not round it or pin a default.
    const keepTail =
      stored.type === 'text' &&
      input.pointsAt === undefined &&
      (plateOf(style) !== 'bubble' || (input.box === undefined && input.angle === undefined));
    if (keepTail) delete merged.pointsAt;
    const shaped = geometryFrom(merged, stored.type, style);
    if (isFault(shaped)) return shaped;
    fields.geometry = shaped.geometry;
    if (keepTail) {
      const { tail } = stored.geometry as TextGeometry;
      const g = fields.geometry as TextGeometry;
      if (tail) g.tail = tail;
      else delete g.tail;
    }
    // What the eraser took stays taken: a mark names no field to restate the cuts with.
    const cuts = cutsOf(stored.geometry as BoxGeometry | SegmentGeometry);
    if (cuts.length > 0 && stored.type !== 'stroke') (fields.geometry as BoxGeometry | SegmentGeometry).cuts = cuts;

    // A box the user drew stays one when what is in it is patched: the box is theirs,
    // and a mark names no such field to restate it with.
    if (stored.type === 'text' && (stored.geometry as TextGeometry).constrained) (fields.geometry as TextGeometry).constrained = true;

    // A picture keeps its pixels and how it sits in its box: a mark names only the box and
    // what of the picture shows in it.
    if (stored.type === 'image') {
      const { w, h } = fields.geometry as BoxGeometry;
      const picture: ImageGeometry = { ...(stored.geometry as ImageGeometry), w, h };
      if (input.crop !== undefined) {
        const crop = cropIn(input.crop);
        if (isFault(crop)) return crop;
        if (isWholePicture(crop)) delete picture.crop;
        else picture.crop = crop;
      }
      fields.geometry = picture;
    }
    // A parented shape stores a frame-local transform, so the page-space placement is
    // taken back into its frame.
    fields.transform = stored.parentId ? scene.toLocalTransform(id, shaped.transform) : shaped.transform;
  }

  if (!wantsStyle && !wantsGeometry) return { fault: 'Nothing to change.' };
  return fields;
}

/** The input keys that mean "restyle". */
const STYLE_KEYS = [
  'color',
  'fill',
  'size',
  'fontSize',
  'tail',
  'head',
  'mid',
  'effect',
  'strength',
  'scrim',
  'background',
  'plate',
  'spot',
  'zoom',
  'lens',
  'glyph',
  'finish',
  'finishColor',
  'finishSize',
] as const satisfies readonly (keyof Mark)[];

/** The input keys that mean "re-place or re-shape". */
const GEOMETRY_KEYS = [
  'box',
  'angle',
  'points',
  'from',
  'to',
  'via',
  'radius',
  'radiusY',
  'text',
  'pointsAt',
  'n',
  'crop',
] as const satisfies readonly (keyof Mark)[];

function styleFrom(input: MarkInput, base: Style, kind: ShapeType): Style | MarkFault {
  let style: Style = base;
  if (input.color !== undefined) {
    if (!hexDigits(input.color)) return { fault: `color must be #rrggbb or #rrggbbaa, not ${input.color}.` };
    style.color = input.color;
  }
  if (input.fill !== undefined) {
    if (input.fill !== null && !hexDigits(input.fill)) return { fault: `fill must be #rrggbb, #rrggbbaa or null, not ${input.fill}.` };

    style.fill = input.fill;
  }
  if (input.size !== undefined) {
    // A lens may go rimless; every other mark's line is what it is drawn with.
    const least = kind === 'magnifier' ? input.size >= 0 : input.size > 0;
    if (!least) return { fault: 'size must be a positive number of logical units, or 0 for a rimless magnifier.' };
    style.size = input.size;
  }
  if (input.fontSize !== undefined) {
    if (!(input.fontSize > 0)) return { fault: 'fontSize must be a positive number of logical units.' };
    style.fontSize = input.fontSize;
  }
  if (kind === 'arrow') {
    const markers = { ...markersOf(base) };
    for (const [key, slot] of [
      ['tail', 'a'],
      ['head', 'b'],
      ['mid', 'mid'],
    ] as const) {
      const value = input[key];
      if (value === undefined) continue;
      if (!MARKERS.includes(value)) return { fault: `${key} must be one of ${MARKERS.join(', ')}, not ${value}.` };

      markers[slot] = value;
    }
    style.markers = markers;
  }
  if (kind === 'mosaic') {
    const mosaic = { ...mosaicOf(base) };
    if (input.effect !== undefined) {
      if (!MOSAIC_EFFECTS.includes(input.effect))
        return { fault: `effect must be one of ${MOSAIC_EFFECTS.join(', ')}, not ${input.effect}.` };

      mosaic.effect = input.effect;
    }
    if (input.strength !== undefined) mosaic.strength = clamp(input.strength, MOSAIC_STRENGTH_MIN, MOSAIC_STRENGTH_MAX);

    if (input.scrim !== undefined) mosaic.scrim = clamp(input.scrim, MOSAIC_SCRIM_MIN, MOSAIC_SCRIM_MAX);

    style.mosaic = mosaic;
    if (input.background !== undefined) {
      if (!hexDigits(input.background)) return { fault: `background must be #rrggbb or #rrggbbaa, not ${input.background}.` };

      style.background = input.background;
    }
  }
  if (kind === 'text' && input.plate !== undefined) {
    if (!TEXT_PLATES.includes(input.plate)) return { fault: `plate must be one of ${TEXT_PLATES.join(', ')}, not ${input.plate}.` };

    style.plate = input.plate;
  }
  if (kind === 'spotlight' && input.spot !== undefined) {
    if (!SPOT_SHAPES.includes(input.spot)) return { fault: `spot must be one of ${SPOT_SHAPES.join(', ')}, not ${input.spot}.` };

    style.spot = input.spot;
  }
  if (kind === 'magnifier' && input.zoom !== undefined) style.zoom = clamp(input.zoom, ZOOM_MIN, ZOOM_MAX);

  if (kind === 'magnifier' && input.lens !== undefined) {
    if (!LENS_SHAPES.includes(input.lens)) return { fault: `lens must be one of ${LENS_SHAPES.join(', ')}, not ${input.lens}.` };

    style.lensShape = input.lens;
  }
  if (kind === 'stamp' && input.glyph !== undefined) {
    if (!STAMP_GLYPHS.includes(input.glyph)) return { fault: `glyph must be one of ${STAMP_GLYPHS.join(', ')}, not ${input.glyph}.` };

    style.stamp = input.glyph;
  }
  if (takesFinish(kind)) {
    if (input.finish !== undefined) {
      if (!FINISHES.includes(input.finish)) return { fault: `finish must be one of ${FINISHES.join(', ')}, not ${input.finish}.` };

      style = withFinish(style, input.finish);
    }
    const dressed = input.finishColor !== undefined || input.finishSize !== undefined;
    if (dressed && finishOf(style) === 'none')
      return { fault: 'finishColor and finishSize dress a finish, so the mark needs a `finish` too.' };

    if (input.finishColor !== undefined) {
      if (!hexDigits(input.finishColor)) return { fault: `finishColor must be #rrggbb or #rrggbbaa, not ${input.finishColor}.` };

      style.finishColor = input.finishColor;
    }
    if (input.finishSize !== undefined) style.finishSize = clamp(input.finishSize, FINISH_SIZE_MIN, FINISH_SIZE_MAX);
  }
  return style;
}

function geometryFrom(input: MarkInput, kind: ShapeType, style: Style): { geometry: Geometry; transform: Transform } | MarkFault {
  if (kind === 'stroke') {
    const path = pointsOf(input.points, 'points');
    if (isFault(path)) return path;
    if (path.length < 2) return { fault: 'A stroke needs at least two points.' };
    return { geometry: { points: toStrokePoints(path) } satisfies StrokeGeometry, transform: translation(0, 0) };
  }
  if (kind === 'arrow') {
    const from = pointOf(input.from, 'from');
    if (isFault(from)) return from;
    const to = pointOf(input.to, 'to');
    if (isFault(to)) return to;
    const geometry: SegmentGeometry = { a: from, b: to, curve: null };
    if (input.via) {
      const via = pointOf(input.via, 'via');
      if (isFault(via)) return via;
      geometry.curve = curveOf(from, to, via);
    }
    return { geometry, transform: translation(0, 0) };
  }
  if (kind === 'magnifier') {
    const from = pointOf(input.from, 'from');
    if (isFault(from)) return from;
    const to = pointOf(input.to, 'to');
    if (isFault(to)) return to;
    const r = clamp(input.radius ?? LENS_MIN, LENS_MIN, LENS_MAX);
    const geometry: MagnifierGeometry = { a: from, b: to, r };
    if (input.radiusY !== undefined) geometry.ry = clamp(input.radiusY, LENS_MIN, LENS_MAX);
    return { geometry, transform: translation(0, 0) };
  }
  const box = boxIn(input.box);
  if (isFault(box)) return box;
  const angle = input.angle ?? 0;
  if (!Number.isFinite(angle)) return { fault: 'angle must be a number of degrees.' };
  const transform = placement(box, angle);
  const [, , w, h] = box;
  if (kind === 'counter' || kind === 'stamp') {
    const n = input.n;
    if (kind === 'counter' && n !== undefined && !(Number.isInteger(n) && n > 0)) return { fault: 'n must be a positive whole number.' };

    // A badge or a stamp is drawn in a square box, so it takes the smaller side.
    const r = Math.min(w, h) / 2;
    const square = placement([box[0], box[1], r * 2, r * 2], angle);
    if (kind === 'stamp') return { geometry: { r } satisfies StampGeometry, transform: square };
    return { geometry: { n: n ?? 1, r } satisfies CounterGeometry, transform: square };
  }
  if (kind === 'text') {
    const text = input.text;
    if (text !== undefined && typeof text !== 'string') return { fault: 'text must be a string.' };
    const geometry: TextGeometry = { w, h, text: text ?? '' };
    const bubble = plateOf(style) === 'bubble';
    if (input.pointsAt !== undefined) {
      if (!bubble) return { fault: 'pointsAt aims a callout\'s tail, so it needs `plate: "bubble"`.' };
      const at = pointOf(input.pointsAt, 'pointsAt');
      if (isFault(at)) return at;
      // Stored in the text's own space, as a tail aimed by hand is.
      geometry.tail = apply(invert(transform), at.x, at.y);
    } else if (bubble) {
      geometry.tail = defaultTail(style.fontSize ?? TEXT_DEFAULT_SIZE, h);
    }
    return { geometry, transform };
  }
  return { geometry: { w, h }, transform };
}

/** A caller's crop, checked and held inside the picture. */
function cropIn(crop: MarkCrop): ImageCrop | MarkFault {
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(finite))
    return { fault: 'crop must be four fractions of the picture: [x, y, width, height].' };

  const [x, y, w, h] = crop;
  if (!(w > 0) || !(h > 0)) return { fault: 'crop needs a positive width and height.' };
  return clampCrop({ x, y, w, h });
}

/** A caller's box, checked. A zero-width or zero-height one paints nothing and is refused. */
function boxIn(box: MarkBox | undefined): MarkBox | MarkFault {
  if (!box) return { fault: 'This kind of mark needs a `box` of [x, y, width, height].' };
  if (!Array.isArray(box) || box.length !== 4 || !box.every((n) => typeof n === 'number' && Number.isFinite(n)))
    return { fault: 'box must be four finite numbers: [x, y, width, height].' };

  const [, , w, h] = box;
  if (!(w > 0) || !(h > 0)) return { fault: 'box needs a positive width and height.' };
  return box;
}

function pointOf(value: MarkPoint | undefined, key: string): Point | MarkFault {
  if (!value) return { fault: `A ${key} of [x, y] is required.` };
  if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => typeof n === 'number' && Number.isFinite(n)))
    return { fault: `${key} must be two finite numbers: [x, y].` };

  return { x: value[0], y: value[1] };
}

function pointsOf(value: MarkPoint[] | undefined, key: string): Point[] | MarkFault {
  if (!Array.isArray(value)) return { fault: `${key} must be an array of [x, y] pairs.` };
  const out: Point[] = [];
  for (const entry of value) {
    const pt = pointOf(entry, key);
    if (isFault(pt)) return pt;
    out.push(pt);
  }
  return out;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** One past the highest live badge, what the Counter tool would stamp next. */
export function nextCounterN(scene: Scene): number {
  let max = 0;
  for (const shape of scene.shapes()) if (shape.type === 'counter') max = Math.max(max, (shape.geometry as CounterGeometry).n);

  return max + 1;
}

/** A badge's radius for a brush size, so a caller placing one without a box gets the toolbar's size. */
export { counterRadius };
