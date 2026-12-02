/**
 * What a shape lets the user change about it, declared rather than coded into a panel:
 * each shape type lists its parameters, each a key, the style field it lives in, and the
 * kind of control that edits it. A surface draws whatever it is handed, so a shape that
 * arrives from a plugin later only has to bring its own list ({@link registerShapeParams}).
 *
 * A key means the same thing on every type that declares it, which is how a selection of
 * different shapes finds what they have in common: a rectangle's and an arrow's `color` are
 * one control, and a parameter only one of them has is not offered for both.
 */
import {
  BADGE_COUNTS,
  BADGE_LOOKS,
  BADGE_SHAPES,
  BAND_STYLES,
  BORDER_MAX,
  FINISHES,
  FINISH_SIZE_MAX,
  FINISH_SIZE_MIN,
  type Finish,
  finishColorOf,
  finishOf,
  finishSizeOf,
  withFinish,
  LINE_DASHES,
  MARKERS,
  MOSAIC_EFFECTS,
  MOSAIC_SCRIM_MAX,
  MOSAIC_SCRIM_MIN,
  MOSAIC_STRENGTH_MAX,
  MOSAIC_STRENGTH_MIN,
  RADIUS_MAX,
  SIZE_MAX,
  SIZE_MIN,
  TEXT_ALIGNS,
  TEXT_FONTS,
  TEXT_PLATES,
  type CounterGeometry,
  type MagnifierGeometry,
  type TextGeometry,
  type TextPlate,
  DEFAULT_ZOOM,
  LENS_MAX,
  LENS_SHAPES,
  LENS_MIN,
  SPOT_SHAPES,
  STAMP_GLYPHS,
  ZOOM_MAX,
  ZOOM_MIN,
  defaultTail,
  plateOf,
  type Geometry,
  type SegmentGeometry,
  type Shape,
  type Style,
  type Transform,
  backgroundOf,
  badgeOf,
  inkOf,
  markersOf,
  mosaicOf,
  secondaryOf,
} from "./shapes.ts";
import { fontSizeOf } from "../render/measure.ts";
import { SIZINGS, resizedTo, sizingOf } from "../render/sizing.ts";

export type ParamControl =
  /** A colour; `alpha` offers its opacity too, `none` lets it be taken away (a fill).
   *  `keepsClear` stores a clear pick as that colour: there, none reads back as a contrast. */
  | { kind: "color"; alpha: boolean; none?: boolean; keepsClear?: boolean }
  | { kind: "number"; min: number; max: number; step: number }
  /** One of a few named options; a surface draws each by its key and option id. */
  | { kind: "choice"; options: readonly string[] }
  | { kind: "toggle" };

export type ParamValue = string | number | boolean | null;

export interface ParamDecl {
  /** What the parameter is, the same on every type that has it. */
  key: string;
  /** Parameters in one group are edited together, in one popover. */
  group: string;
  /** Where the value lives in the style: a field, or `field.option` inside one of the
   *  style's option bags (an arrow's markers, a mosaic's options). */
  path: string;
  control: ParamControl;
  /** Common enough to stand on the bar as its own button rather than inside its group. */
  primary?: boolean;
  /** What to call it, for a parameter a surface has no name of its own for: one a plugin
   *  declares. A built-in's name is the surface's, in its own language. */
  label?: string;
  /** What it reads as where the style has nothing at `path`. */
  fallback?: ParamValue;
  /** What this type calls a parameter whose key it shares with others: a box's secondary
   *  colour is its fill, a callout's its background. A selection whose types call it
   *  different things is offered it under its key. */
  alias?: string;
  /** For a parameter that is not one style field: how to read it off a shape, and the
   *  fields a new value writes. Takes the place of `path`. */
  access?: ParamAccess;
  /** Whether it means anything on the shape as it stands: a finish's colour on a mark with
   *  no finish. One that means nothing on every shape held stays in its group, disabled, so
   *  the group keeps its rows while one of them changes. */
  applies?: (shape: Shape) => boolean;
  /** `false` for what a shape is rather than how it looks — a badge's number, a box's
   *  sizing — which Copy style leaves where it is. */
  look?: false;
}

/** A parameter read and written as a whole shape rather than one style field: one that
 *  lives in the geometry, or is derived from more than one field. */
export interface ParamAccess {
  read(shape: Shape): ParamValue;
  write(shape: Shape, value: ParamValue): { style?: Style; geometry?: Geometry; transform?: Transform };
}

const color = (group: string): ParamDecl => ({
  key: "color",
  group,
  path: "color",
  control: { kind: "color", alpha: true },
  primary: true,
});
const width = (group: string): ParamDecl => ({
  key: "width",
  group,
  path: "size",
  control: { kind: "number", min: SIZE_MIN, max: SIZE_MAX, step: 1 },
});
const marker = (key: string, slot: "a" | "b" | "mid"): ParamDecl => ({
  key,
  group: "ends",
  path: `markers.${slot}`,
  control: { kind: "choice", options: MARKERS },
});
const dash = (group: string): ParamDecl => ({
  key: "dash",
  group,
  path: "dash",
  control: { kind: "choice", options: LINE_DASHES },
  fallback: "solid",
});
const radius = (group: string): ParamDecl => ({
  key: "radius",
  group,
  path: "radius",
  control: { kind: "number", min: 0, max: RADIUS_MAX, step: 1 },
  fallback: 0,
});
/** Whether a box is its content's or the user's ({@link resizedTo}). */
const sizing: ParamDecl = {
  key: "sizing",
  group: "sizing",
  path: "constrained",
  control: { kind: "choice", options: SIZINGS },
  look: false,
  access: {
    read: sizingOf,
    write: (shape, value) => resizedTo(shape, value === "fixed" ? "fixed" : "flexible") ?? {},
  },
};
/** What lifts any mark off the picture under it, and the colour and size it does it in. */
const finishWorn = (shape: Shape) => finishOf(shape.style) !== "none";
const finish: ParamDecl[] = [
  {
    key: "finish",
    group: "finish",
    path: "finish",
    control: { kind: "choice", options: FINISHES },
    fallback: "none",
    access: {
      read: (shape) => finishOf(shape.style),
      write: (shape, value) => ({ style: withFinish(shape.style, value as Finish) }),
    },
  },
  {
    key: "finish-color",
    group: "finish",
    path: "finishColor",
    control: { kind: "color", alpha: true },
    applies: finishWorn,
    access: {
      read: (shape) => finishColorOf(shape.style),
      write: (shape, value) => ({ style: writeParam(shape.style, "finishColor", value) }),
    },
  },
  {
    key: "finish-size",
    group: "finish",
    path: "finishSize",
    control: { kind: "number", min: FINISH_SIZE_MIN, max: FINISH_SIZE_MAX, step: 1 },
    applies: finishWorn,
    access: {
      read: (shape) => finishSizeOf(shape.style),
      write: (shape, value) => ({ style: writeParam(shape.style, "finishSize", value) }),
    },
  },
];
const choice = (key: string, group: string, path: string, options: readonly string[]): ParamDecl => ({
  key,
  group,
  path,
  control: { kind: "choice", options },
});
const unit = (key: string, group: string, path: string): ParamDecl => ({
  key,
  group,
  path,
  control: { kind: "number", min: 0, max: 1, step: 0.05 },
});

/** The ways a segment can run: the straight chord, a bow, or right angles. */
export const SEGMENT_PATHS = ["straight", "curved", "elbow"] as const;

/** How far a segment set to bow from the chord bows: a gentle curve the handle can take
 *  further. */
const DEFAULT_BOW = { t: 0.5, u: 0.2 };

/** Whether a segment bows: a zero cross-offset is the chord, whatever its `t` says. */
const bows = (g: SegmentGeometry): boolean => !!g.curve && g.curve.u !== 0;

/** A segment's path, which is two fields: the route in its style and the bow in its
 *  geometry. */
const segmentPath: ParamDecl = {
  key: "path",
  group: "ends",
  path: "route",
  control: { kind: "choice", options: SEGMENT_PATHS },
  look: false,
  access: {
    read(shape) {
      if (shape.style.route === "elbow") return "elbow";
      return bows(shape.geometry as SegmentGeometry) ? "curved" : "straight";
    },
    write(shape, value) {
      const { route: _, ...style } = shape.style;
      const g = shape.geometry as SegmentGeometry;
      if (value === "elbow") return { style: { ...style, route: "elbow" } };
      if (value === "curved") {
        return { style, geometry: bows(g) ? g : { ...g, curve: { ...DEFAULT_BOW } } };
      }
      return { style, geometry: { ...g, curve: null } };
    },
  },
};

/** The number on a counter's badge, which is its geometry: the next badge placed counts on
 *  from the highest there is. */
const counterNumber: ParamDecl = {
  key: "number",
  group: "badge",
  path: "n",
  control: { kind: "number", min: 1, max: 99, step: 1 },
  look: false,
  access: {
    read: (shape) => (shape.geometry as CounterGeometry).n,
    write: (shape, value) => ({
      geometry: { ...(shape.geometry as CounterGeometry), n: typeof value === "number" ? Math.round(value) : 1 },
    }),
  },
};

/** What text sits on. A bubble needs a tail to point, so text that becomes a callout is
 *  given one. */
const textPlate: ParamDecl = {
  ...choice("plate", "text", "plate", TEXT_PLATES),
  fallback: "none",
  access: {
    read: (shape) => plateOf(shape.style),
    write(shape, value) {
      const style = { ...shape.style, plate: value as TextPlate };
      const g = shape.geometry as TextGeometry;
      if (value !== "bubble" || g.tail) return { style };
      return { style, geometry: { ...g, tail: defaultTail(fontSizeOf(shape), g.h) } };
    },
  },
};

/**
 * A mark's secondary colour, what its ink is set against: a box's fill, a plate's or a
 * bubble's ground and a label's halo, a badge's digits or ground, a stamp's edge. One field
 * (`fill`) and one key, so a mixed selection sets it together. Taken away, a box has no fill
 * and the rest go back to whichever of near-black and white their ink reads against, which
 * is what they read as meanwhile.
 */
const secondary = (alias?: string, contrasted = true): ParamDecl => ({
  key: "secondary",
  group: "secondary",
  path: "fill",
  control: { kind: "color", alpha: true, none: true, ...(contrasted ? { keepsClear: true } : {}) },
  primary: true,
  ...(alias ? { alias } : {}),
  ...(contrasted
    ? {
        access: {
          read: (shape: Shape) => secondaryOf(shape.style),
          write: (shape: Shape, value: ParamValue) => ({ style: writeParam(shape.style, "fill", value) }),
        },
      }
    : {}),
});

const BUILT_IN: Record<string, ParamDecl[]> = {
  stroke: [
    color("stroke"),
    width("stroke"),
    unit("smoothing", "ink", "ink.smoothing"),
    unit("taper", "ink", "ink.taper"),
    unit("pressure", "ink", "ink.pressure"),
    ...finish,
  ],
  arrow: [
    color("stroke"),
    width("stroke"),
    dash("stroke"),
    segmentPath,
    marker("start", "a"),
    marker("end", "b"),
    marker("middle", "mid"),
    ...finish,
  ],
  rect: [color("stroke"), secondary("fill", false), width("stroke"), dash("stroke"), radius("stroke"), ...finish],
  ellipse: [color("stroke"), secondary("fill", false), width("stroke"), dash("stroke"), ...finish],
  text: [
    color("text"),
    secondary("background"),
    // The text's size, which is its font size: the same value the palette's slider sets.
    { key: "text-size", group: "text", path: "size", control: { kind: "number", min: SIZE_MIN, max: SIZE_MAX, step: 1 } },
    { ...choice("font", "text", "font", TEXT_FONTS), fallback: "hand" },
    { key: "bold", group: "text", path: "bold", control: { kind: "toggle" }, fallback: false },
    { ...choice("align", "text", "align", TEXT_ALIGNS), fallback: "left" },
    textPlate,
    sizing,
    ...finish,
  ],
  spotlight: [
    // The dim's colour and how far it dims, in one: what the rest of the picture is washed in.
    { key: "dim", group: "spot", path: "color", control: { kind: "color", alpha: true }, primary: true },
    { ...choice("spot", "spot", "spot", SPOT_SHAPES), fallback: "rect" },
    radius("spot"),
  ],
  magnifier: [
    color("stroke"),
    // A lens may wear no rim at all: the enlargement is the mark.
    { ...width("stroke"), control: { kind: "number", min: 0, max: SIZE_MAX, step: 1 } },
    { ...choice("lens-shape", "lens", "lensShape", LENS_SHAPES), fallback: "ellipse" },
    radius("lens"),
    {
      key: "zoom",
      group: "lens",
      path: "zoom",
      control: { kind: "number", min: ZOOM_MIN, max: ZOOM_MAX, step: 0.5 },
      fallback: DEFAULT_ZOOM,
    },
    {
      key: "lens",
      group: "lens",
      path: "r",
      control: { kind: "number", min: LENS_MIN, max: LENS_MAX, step: 4 },
      look: false,
      access: {
        read: (shape) => (shape.geometry as MagnifierGeometry).r,
        // A rectangle keeps its proportions as it is sized.
        write: (shape, value) => {
          const g = shape.geometry as MagnifierGeometry;
          const r = typeof value === "number" ? value : LENS_MIN;
          return { geometry: { ...g, r, ...(g.ry !== undefined && g.r > 0 ? { ry: (g.ry * r) / g.r } : {}) } };
        },
      },
    },
  ],
  stamp: [color("stroke"), secondary(), { ...choice("stamp", "stamp", "stamp", STAMP_GLYPHS), fallback: "check" }, ...finish],
  highlight: [color("stroke"), choice("band", "band", "band", BAND_STYLES), ...finish],
  image: [
    // The frame's colour: a picture has no ink of its own.
    { ...color("frame"), primary: false },
    { key: "border", group: "frame", path: "border", control: { kind: "number", min: 0, max: BORDER_MAX, step: 1 }, fallback: 0 },
    radius("frame"),
    sizing,
    ...finish,
  ],
  counter: [
    color("stroke"),
    secondary(),
    counterNumber,
    choice("look", "badge", "badge.look", BADGE_LOOKS),
    choice("badge-shape", "badge", "badge.shape", BADGE_SHAPES),
    choice("count", "badge", "badge.count", BADGE_COUNTS),
    ...finish,
  ],
  mosaic: [
    { key: "effect", group: "effect", path: "mosaic.effect", control: { kind: "choice", options: MOSAIC_EFFECTS } },
    {
      key: "strength",
      group: "effect",
      path: "mosaic.strength",
      control: { kind: "number", min: MOSAIC_STRENGTH_MIN, max: MOSAIC_STRENGTH_MAX, step: 1 },
    },
    {
      key: "scrim",
      group: "effect",
      path: "mosaic.scrim",
      control: { kind: "number", min: MOSAIC_SCRIM_MIN, max: MOSAIC_SCRIM_MAX, step: 0.05 },
    },
    {
      key: "background",
      group: "effect",
      path: "background",
      control: { kind: "color", alpha: false },
      primary: true,
    },
    radius("effect"),
  ],
};

const registered = new Map<string, ParamDecl[]>();

/** Declare what a shape type lets the user change, for a type the engine does not know. */
export function registerShapeParams(type: string, decls: ParamDecl[]): void {
  registered.set(type, decls);
}

/** What a shape lets the user change. */
export function paramsOf(shape: Shape): readonly ParamDecl[] {
  return registered.get(shape.type) ?? BUILT_IN[shape.type] ?? [];
}

/** A style's option bags as they read with nothing set, so a path into one has a value. */
function bag(style: Style, field: string): Record<string, unknown> | undefined {
  if (field === "markers") return { ...markersOf(style) };
  if (field === "mosaic") return { scrim: 0, ...mosaicOf(style) };
  if (field === "badge") return { ...badgeOf(style) };
  if (field === "ink") return { ...inkOf(style) };
  const v = (style as unknown as Record<string, unknown>)[field];
  return v && typeof v === "object" ? { ...(v as Record<string, unknown>) } : undefined;
}

/** A parameter's value in a style. */
export function readParam(style: Style, path: string): ParamValue {
  const [field, option] = path.split(".", 2) as [string, string | undefined];
  if (option !== undefined) return (bag(style, field)?.[option] ?? null) as ParamValue;
  if (field === "background") return backgroundOf(style);
  return ((style as unknown as Record<string, unknown>)[field] ?? null) as ParamValue;
}

/** The style with one parameter set. */
export function writeParam(style: Style, path: string, value: ParamValue): Style {
  const [field, option] = path.split(".", 2) as [string, string | undefined];
  const next = { ...style } as unknown as Record<string, unknown>;
  next[field] = option === undefined ? value : { ...bag(style, field), [option]: value };
  return next as unknown as Style;
}

/** A parameter's value on a shape: through its own access where it has one, else its style
 *  path, else what it reads as with nothing set. */
export function paramValue(shape: Shape, decl: ParamDecl): ParamValue {
  if (decl.access) return decl.access.read(shape);
  return readParam(shape.style, decl.path) ?? decl.fallback ?? null;
}

/** The fields a new value of a parameter writes on a shape. */
export function paramWrite(
  shape: Shape,
  decl: ParamDecl,
  value: ParamValue,
): ReturnType<ParamAccess["write"]> {
  if (decl.access) return decl.access.write(shape, value);
  return { style: writeParam(shape.style, decl.path, value) };
}

/** One parameter across a selection: the value the first shape has, and whether the rest
 *  disagree. A new value still goes to all of them. */
export interface ParamState {
  decl: ParamDecl;
  value: ParamValue;
  mixed: boolean;
  /** It means nothing on any shape held ({@link ParamDecl.applies}). */
  disabled?: true;
}

/**
 * What a selection can change together: the parameters every shape in it declares, in the
 * order the first one lists them, each with its value across the selection. Keys match
 * across types only where the control matches too, so a colour never meets a number.
 */
export function sharedParams(
  shapes: readonly Shape[],
  read: (shape: Shape, decl: ParamDecl) => ParamValue = paramValue,
): ParamState[] {
  if (shapes.length === 0) return [];
  const out: ParamState[] = [];
  for (const decl of paramsOf(shapes[0]!)) {
    const values: ParamValue[] = [];
    const meant: ParamValue[] = [];
    for (const shape of shapes) {
      const own = paramsOf(shape).find((d) => d.key === decl.key && d.control.kind === decl.control.kind);
      if (!own) break;
      const value = read(shape, own);
      values.push(value);
      if (own.applies?.(shape) ?? true) meant.push(value);
    }
    if (values.length !== shapes.length) continue;
    // Called one thing by every type in it, it keeps that name; otherwise it goes by its key.
    const alias = shapes.every((s) => paramsOf(s).find((d) => d.key === decl.key)?.alias === decl.alias);
    const named = alias ? decl : { ...decl, alias: undefined };
    // Read off the shapes it means something on, so one without a finish doesn't mix it.
    const seen = meant.length > 0 ? meant : values;
    const state: ParamState = { decl: named, value: seen[0]!, mixed: seen.some((v) => v !== seen[0]) };
    if (meant.length === 0) state.disabled = true;
    out.push(state);
  }
  return out;
}
