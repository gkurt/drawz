/**
 * The shape model: a record with a stable, author-scoped id and independently mergeable
 * field groups. `transform` is kept separate from `geometry` so a move, resize or rotate
 * is a one-field update, never a rewrite of the point list. `z` is a fractional index
 * ({@link https://github.com/rocicorp/fractional-indexing}). `parentId` names the owning
 * {@link ReferenceFrame}, making `transform` frame-local; `transformInheritance` says which
 * pose components it picks up. `deleted` is a tombstone.
 *
 * All coordinates are in the shared logical space ({@link LOGICAL_WIDTH}), mapped to each
 * render target by a {@link Viewport}, so no source dimensions cross the wire.
 */
import { alphaOf, hexDigits, isLight, withOpacity } from './color.ts';
import type { OutlineCut } from './cuts.ts';
import type { ErasedTrail } from './erased.ts';
import type { EndpointAnchors, TransformInheritance } from './frames.ts';
import { BONE } from './palette.ts';

/** Logical canvas width both ends map to the full width of the viewed source; height
 *  follows the aspect. Arbitrary; 1000 keeps stroke widths sensible. */
export const LOGICAL_WIDTH = 1000;

/** A point in logical space, with optional pen pressure (strokes only). */
export interface Point {
  x: number;
  y: number;
  /** Pen pressure [0,1]; 0.5 when the device does not report it. Strokes only. */
  p?: number;
  /** Milliseconds since this stroke started, on committed freehand strokes only. Lets a
   *  stroke draw itself on replay. On the sample rather than the op because the document's
   *  {@link Stamp} is a Lamport counter with no wall clock. Stroke-relative so it compresses
   *  and means something outside a recorded session. */
  t?: number;
}

/** A 2D affine transform as `[a, b, c, d, e, f]` (Canvas / `DOMMatrix` order): local
 *  `(x, y)` maps to `(a·x + c·y + e, b·x + d·y + f)`. Read and build it via
 *  {@link ./matrix.ts} rather than by hand-indexing. */
export type Transform = [number, number, number, number, number, number];

export const IDENTITY_TRANSFORM: Transform = [1, 0, 0, 1, 0, 0];

/** What is drawn at a segment's end or middle: `none` for bare ink, `arrow` for the open V,
 *  then a small alphabet of terminators, each aimed along the ink's own direction. */
export type Marker = 'none' | 'arrow' | 'triangle' | 'dot' | 'circle' | 'bar';

/** All markers, in the order the on-canvas picker offers them. */
export const MARKERS = ['none', 'arrow', 'triangle', 'dot', 'circle', 'bar'] as const satisfies readonly Marker[];

/** A segment's three marker slots. `a` is the tail (where the drag started), `b` the head. */
export interface SegmentMarkers {
  a: Marker;
  b: Marker;
  mid: Marker;
}

/** What a segment with no `markers` means: the classic arrow, so every arrow drawn before
 *  markers existed still renders as one. */
export const DEFAULT_MARKERS: SegmentMarkers = { a: 'none', b: 'arrow', mid: 'none' };

/** Nothing on either end: what a line is. The Line tool seeds this. */
export const BARE_MARKERS: SegmentMarkers = { a: 'none', b: 'none', mid: 'none' };

/** How a `mosaic` withholds its pixels: averaged blocks, a blur, or averaged hexagons. All
 *  destroy the region; this is only which way. */
export type MosaicEffect = 'mosaic' | 'blur' | 'honeycomb';

/** Every effect, in the order the tool's popover offers them. */
export const MOSAIC_EFFECTS = ['mosaic', 'blur', 'honeycomb'] as const satisfies readonly MosaicEffect[];

/** What a `mosaic` shape does to its region. Its own fields rather than `style.size`, since
 *  sharing meant coarsening a mosaic widened the pen. The scrim is here rather than in the
 *  background's alpha because a six-digit background from an older build meant no wash, and
 *  reading that wrong shows what the user hid. Read through {@link mosaicOf}. */
export interface MosaicStyle {
  effect: MosaicEffect;
  /** How hard, on {@link MOSAIC_STRENGTH_MIN}..{@link MOSAIC_STRENGTH_MAX}. */
  strength: number;
  /** A wash of {@link Style.background} over the destroyed region, 0..1. Painted over an
   *  already-opaque region, so every value is as unreadable as the effect underneath. */
  scrim?: number;
}

/** The strength dial's ends. Every strength is unreadable by construction
 *  ({@link mosaicAmount}); the dial only chooses how coarse it looks. */
export const MOSAIC_STRENGTH_MIN = 1;
export const MOSAIC_STRENGTH_MAX = 12;

/** The scrim's ends. Both are usable settings. */
export const MOSAIC_SCRIM_MIN = 0;
export const MOSAIC_SCRIM_MAX = 1;

/** How much of {@link Style.background} a mosaic washes over its region, clamped. */
export function mosaicScrim(style: Style): number {
  const { scrim } = mosaicOf(style);
  if (!(typeof scrim === 'number') || !Number.isFinite(scrim)) return 0;
  return Math.min(MOSAIC_SCRIM_MAX, Math.max(MOSAIC_SCRIM_MIN, scrim));
}

/** What a mosaic with no options means: blocks at the old default, so older documents
 *  render unchanged. */
export const DEFAULT_MOSAIC: MosaicStyle = { effect: 'mosaic', strength: 4 };

/** Visual style shared across shape types (unused fields are ignored per type). */
export interface Style {
  /**
   * Stroke/text/outline colour as `#rrggbb` or `#rrggbbaa`. Opacity is part of the colour:
   * they are one decision made in one control, and a separate field was one a renderer had
   * to remember. Older styles with `opacity` are folded on the way in by the scene.
   */
  color: string;
  /** Stroke width / outline width in logical units. */
  size: number;
  /** Fill colour for closed shapes, or `null`/absent. Carries its own alpha. */
  fill?: string | null;
  /** Font size in logical units (text only). */
  fontSize?: number;
  /** What an `arrow` wears on its ends and middle. Read through {@link markersOf}. Style
   *  rather than geometry because it changes the look, not the ends or the bow. */
  markers?: SegmentMarkers;
  /** How a `mosaic` destroys its region. Read through {@link mosaicOf}. */
  mosaic?: MosaicStyle;
  /** The colour of what this shape puts behind something (a mosaic's scrim). Its own field
   *  because `color` is ink and one state for both meant arming Mosaic changed the pen. Read
   *  through {@link backgroundOf}. */
  background?: string;
  /** The Highlighter's own ink, alpha and all. Its own field for the same reason a ground
   *  is: a marker is chosen see-through and a pen is not, and one state for both meant
   *  arming the Highlighter dimmed the pen. Read through {@link highlightOf}, which answers
   *  the old rule ({@link HIGHLIGHT_ALPHA} of the ink) where nothing was chosen, so a
   *  palette from before this field looks exactly as it did. */
  highlight?: string;
  /** How an outline or a segment is drawn: unbroken, dashed or dotted. Read through
   *  {@link dashOf}. */
  dash?: LineDash;
  /** A rectangle's, a picture's, a mosaic's, a rectangular spotlight's or lens's corner radius: in page
   *  units, so the corners stay round as the box is reshaped, and a lens's in its own units.
   *  Read through {@link cornerRadius}. */
  radius?: number;
  /** A segment's path: `elbow` runs it in right angles and ignores its bow. Absent is the
   *  straight or bowed path the segment's geometry says. */
  route?: SegmentRoute;
  /** How a highlight marks what it covers. Read through {@link bandOf}. */
  band?: BandStyle;
  /** How a counter's badge looks and counts. Read through {@link badgeOf}. */
  badge?: BadgeStyle;
  /** How freehand ink is laid. Read through {@link inkOf}. */
  ink?: InkStyle;
  /** Text: which face it is set in. Read through {@link textFaceOf}. */
  font?: TextFont;
  /** Text: set bold. */
  bold?: boolean;
  /** Text: how its lines sit in its box. Read through {@link textAlignOf}. */
  align?: TextAlign;
  /** Text: what it sits on so it reads over a busy picture. Read through {@link plateOf}. */
  plate?: TextPlate;
  /** A picture's frame width, in its own units; absent or 0 is none. */
  border?: number;
  /** What lifts a mark off the picture under it. Read through {@link finishOf}. */
  finish?: Finish;
  /** The finish's colour: a sticker's edge, a shadow's ink. Absent is the kind's own
   *  ({@link DEFAULT_FINISH}). Read through {@link finishColorOf}. */
  finishColor?: string;
  /** The finish's size in logical units: a sticker's edge, a hard shadow's drop, a soft
   *  shadow's blur. Absent is the kind's own. Read through {@link finishSizeOf}. */
  finishSize?: number;
  /** A stamp's glyph. Read through {@link stampOf}. */
  stamp?: StampGlyph;
  /** A spotlight's opening: a box or an ellipse. Read through {@link spotOf}. */
  spot?: SpotShape;
  /** How many times a magnifier enlarges what it shows. Read through {@link zoomOf}. */
  zoom?: number;
  /** A magnifier's lens: an ellipse, or a rectangle. Read through {@link lensShapeOf}. */
  lensShape?: LensShape;
  /**
   * Whether this ink was laid by the Highlighter. A marker's freehand stroke is not
   * writing: it never runs together with its neighbours into a word ({@link marks}) and
   * never continues a run, where the pen's does both.
   */
  marker?: boolean;
  /** How the Highlighter's ink lies on what is under it: over it, or multiplied with it as a
   *  real marker's is, so writing under it stays as dark as it was. Absent is over. Read through
   *  {@link multiplies}. */
  blend?: InkBlend;
}

/** How a marker's ink lies on what is under it. */
export type InkBlend = 'over' | 'multiply';

/** How an outline or a segment is drawn. */
export type LineDash = 'solid' | 'dashed' | 'dotted';
export const LINE_DASHES = ['solid', 'dashed', 'dotted'] as const satisfies readonly LineDash[];

/** A shape's dash, with the no-field case (and anything unknown) resolved to unbroken. */
export function dashOf(style: Style): LineDash {
  return (LINE_DASHES as readonly string[]).includes(style.dash ?? '') ? style.dash! : 'solid';
}

/** A segment's path: as its geometry says (straight, or bowed by its curve), or in right
 *  angles. */
export type SegmentRoute = 'straight' | 'elbow';

/** Whether a segment runs in right angles ({@link elbowBends}). */
export function isElbow(style: Style): boolean {
  return style.route === 'elbow';
}

/** A rectangle's or a picture's corner radius, never negative. */
/**
 * A mark's secondary colour, what its ink is set against: a plate's or a bubble's ground, a
 * label's outline, a badge's digits or ground, a stamp's edge. The user's own where one is
 * set (`fill`, which is a box's fill too); else near-black (`dark`) behind light ink and
 * white behind dark.
 */
export function secondaryOf(style: Style, dark = '#111111'): string {
  return style.fill ? style.fill : isLight(style.color) ? dark : '#FFFFFF';
}

export function cornerRadius(style: Style): number {
  const r = style.radius;
  return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : 0;
}

/** How far a corner can be rounded ({@link Style.radius}): the slider's end. Round enough
 *  for a pill of most heights; a radius past half the shorter side draws as that half. */
export const RADIUS_MAX = 160;

/** How a highlight marks the words it covers: a band of ink over them, a line under or
 *  through them, or a box round them. */
export type BandStyle = 'marker' | 'underline' | 'strike' | 'box';
export const BAND_STYLES = ['marker', 'underline', 'strike', 'box'] as const satisfies readonly BandStyle[];

/** A highlight's style, with the no-field case resolved to the band it always was. */
export function bandOf(style: Style): BandStyle {
  return (BAND_STYLES as readonly string[]).includes(style.band ?? '') ? style.band! : 'marker';
}

/** How a counter's badge looks and what it counts in. */
export interface BadgeStyle {
  /** Filled with the ink and the label cut out of it, or a ring of ink round the label. */
  look: 'filled' | 'outline';
  shape: 'circle' | 'square';
  /** `1, 2, 3` or `A, B, C`. */
  count: 'numbers' | 'letters';
}

export const BADGE_LOOKS = ['filled', 'outline'] as const;
export const BADGE_SHAPES = ['circle', 'square'] as const;
export const BADGE_COUNTS = ['numbers', 'letters'] as const;

/** What a counter with no options is: the filled round numbered badge it always was. */
export const DEFAULT_BADGE: BadgeStyle = { look: 'filled', shape: 'circle', count: 'numbers' };

/** A counter's options, each unknown or missing one resolved to {@link DEFAULT_BADGE}'s. */
export function badgeOf(style: Style): BadgeStyle {
  const b = style.badge;
  return {
    look: b?.look === 'outline' ? 'outline' : 'filled',
    shape: b?.shape === 'square' ? 'square' : 'circle',
    count: b?.count === 'letters' ? 'letters' : 'numbers',
  };
}

/** What a badge numbered `n` reads, in its count: `n` itself, or spreadsheet letters
 *  (`1` is `A`, `26` is `Z`, `27` is `AA`). A letter count has no zero or below, so those
 *  stay digits. */
export function counterLabel(n: number, count: BadgeStyle['count']): string {
  if (count === 'numbers' || !Number.isInteger(n) || n < 1) return String(n);
  let out = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(65 + ((k - 1) % 26)) + out;
  return out;
}

/** How freehand ink is laid. */
export interface InkStyle {
  /** How much the hand's wobble is smoothed away, 0..1. */
  smoothing: number;
  /** How much of each end narrows to a point, 0..1 of the stroke's length. */
  taper: number;
  /** How far the pen's pressure (or its speed, without one) thins the line, 0..1. `0` is an
   *  even line. */
  pressure: number;
}

/** What ink with no options is: the pen as it always drew. */
export const DEFAULT_INK: InkStyle = { smoothing: 0.5, taper: 0, pressure: 0.6 };

/** The Brush's ink: the pen's, with the width following the hand all the way and ends that
 *  lift off. */
export const BRUSH_INK: InkStyle = { smoothing: 0.6, taper: 0.35, pressure: 0.95 };

/** A stroke's ink options, each missing or unusable one resolved to {@link DEFAULT_INK}'s. */
export function inkOf(style: Style): InkStyle {
  const k = style.ink;
  const unit = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
  return {
    smoothing: unit(k?.smoothing, DEFAULT_INK.smoothing),
    taper: unit(k?.taper, DEFAULT_INK.taper),
    pressure: unit(k?.pressure, DEFAULT_INK.pressure),
  };
}

/** Which face text is set in: the bundled handwriting, the platform's sans, or a mono. */
export type TextFont = 'hand' | 'sans' | 'mono';
export const TEXT_FONTS = ['hand', 'sans', 'mono'] as const satisfies readonly TextFont[];

/** How a text node's lines sit in its box. */
export type TextAlign = 'left' | 'center' | 'right';
export const TEXT_ALIGNS = ['left', 'center', 'right'] as const satisfies readonly TextAlign[];

/** What text sits on: nothing, a filled pill, an outline, or a
 *  speech bubble whose tail points at {@link TextGeometry.tail} — a callout. */
export type TextPlate = 'none' | 'pill' | 'outline' | 'bubble';
export const TEXT_PLATES = ['none', 'pill', 'outline', 'bubble'] as const satisfies readonly TextPlate[];

/** Where a callout's tail points when nobody has aimed it: below and to the left of the
 *  box's corner, in the units its font size is given in. */
export function defaultTail(fontSize: number, h: number): Point {
  return { x: -fontSize * 1.5, y: h + fontSize * 2 };
}

/** A stamp's glyph: a tick, a cross, a warning, a question. */
export type StampGlyph = 'check' | 'cross' | 'warning' | 'question';
export const STAMP_GLYPHS = ['check', 'cross', 'warning', 'question'] as const satisfies readonly StampGlyph[];

export function stampOf(style: Style): StampGlyph {
  return (STAMP_GLYPHS as readonly string[]).includes(style.stamp ?? '') ? style.stamp! : 'check';
}

/** A stamp's radius for a brush size: bigger than a counter's badge, since a glyph has no
 *  number to make room for and is read at a glance. */
export function stampRadius(size: number): number {
  return Math.max(12, size * 3);
}

/** A spotlight's opening. */
export type SpotShape = 'rect' | 'ellipse';
export const SPOT_SHAPES = ['rect', 'ellipse'] as const satisfies readonly SpotShape[];

export function spotOf(style: Style): SpotShape {
  return style.spot === 'ellipse' ? 'ellipse' : 'rect';
}

/** What a spotlight dims the rest of the picture with when nobody has said: black, a little
 *  over half the way. */
export const SPOTLIGHT_DIM = '#0000008c';

/** How far a magnifier enlarges, its ends and what it opens at. */
export const ZOOM_MIN = 1.5;
export const ZOOM_MAX = 6;
export const DEFAULT_ZOOM = 2.5;

export function zoomOf(style: Style): number {
  const z = style.zoom;
  return typeof z === 'number' && Number.isFinite(z) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) : DEFAULT_ZOOM;
}

/** A magnifier's lens radius for a brush size, and the range it can be set to. */
export function lensRadius(size: number): number {
  return Math.max(48, size * 12);
}
export const LENS_MIN = 16;
export const LENS_MAX = 240;

/** A magnifier's lens: an ellipse or a rectangle, of any proportion. */
export type LensShape = 'ellipse' | 'rect';
export const LENS_SHAPES = ['ellipse', 'rect'] as const satisfies readonly LensShape[];

export function lensShapeOf(style: Style): LensShape {
  return style.lensShape === 'rect' ? 'rect' : 'ellipse';
}

/** A magnifier's lens half-extents in its own units: half its width and half its height,
 *  the same both ways until it is stretched. The detail it shows is these over the zoom. */
export function lensHalf(shape: Shape): { rx: number; ry: number } {
  const g = shape.geometry as MagnifierGeometry;
  return { rx: g.r, ry: typeof g.ry === 'number' && g.ry > 0 ? g.ry : g.r };
}

/** A rectangular lens's corner radius in its own units, held to half its shorter side; an
 *  elliptical one has none. The detail's corners are this over the zoom. */
export function lensCorner(shape: Shape): number {
  if (lensShapeOf(shape.style) !== 'rect') return 0;
  const { rx, ry } = lensHalf(shape);
  return Math.min(cornerRadius(shape.style), rx, ry);
}

/** The face and weight text is set in: everything about the font but its size. */
export interface TextFace {
  font: TextFont;
  bold: boolean;
}

/** What text with no options is set in: the handwriting, at its own weight. */
export const HAND_FACE: TextFace = { font: 'hand', bold: false };

/** A text node's face, each missing or unknown part resolved to {@link HAND_FACE}'s. */
export function textFaceOf(style: Style): TextFace {
  return {
    font: (TEXT_FONTS as readonly string[]).includes(style.font ?? '') ? style.font! : 'hand',
    bold: style.bold === true,
  };
}

export function textAlignOf(style: Style): TextAlign {
  return (TEXT_ALIGNS as readonly string[]).includes(style.align ?? '') ? style.align! : 'left';
}

export function plateOf(style: Style): TextPlate {
  return (TEXT_PLATES as readonly string[]).includes(style.plate ?? '') ? style.plate! : 'none';
}

/** A picture's frame width, never negative. */
export function borderOf(style: Style): number {
  const w = style.border;
  return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 0;
}

/** The widest a picture's frame is set. */
export const BORDER_MAX = 24;

/**
 * What lifts a mark off the picture under it: a white sticker edge round it, a hard drop
 * shadow, or a soft one. The mark's own pixels, whatever shape they make, are what is
 * edged or shadowed, so a plugin's shape wears one as well as a built-in's.
 */
export type Finish = 'none' | 'outline' | 'sticker' | 'shadow' | 'soft';
export const FINISHES = ['none', 'outline', 'sticker', 'shadow', 'soft'] as const satisfies readonly Finish[];

export function finishOf(style: Style): Finish {
  return (FINISHES as readonly string[]).includes(style.finish ?? '') ? style.finish! : 'none';
}

/** The least and most a finish's size is set, in logical units. */
export const FINISH_SIZE_MIN = 1;
export const FINISH_SIZE_MAX = 24;

/** Each finish as it is with nothing chosen, which is how every finish from before these
 *  could be chosen still paints. No finish reads as a hard shadow, so its rows show one. */
export const DEFAULT_FINISH: Record<Finish, { color: string; size: number }> = {
  none: { color: '#00000073', size: 4 },
  outline: { color: '#000000', size: 1 },
  sticker: { color: '#FFFFFF', size: 4 },
  shadow: { color: '#00000073', size: 4 },
  soft: { color: '#00000059', size: 10 },
};

/** A finish's colour: the user's where it is a hex colour, else its kind's own. An outline's
 *  own is the mark's secondary, so it stands against the ink. */
export function finishColorOf(style: Style): string {
  const c = style.finishColor;
  if (typeof c === 'string' && hexDigits(c)) return c;
  return finishOf(style) === 'outline' ? secondaryOf(style, '#000000') : DEFAULT_FINISH[finishOf(style)].color;
}

/** A finish's size, clamped to {@link FINISH_SIZE_MIN}..{@link FINISH_SIZE_MAX}, else its
 *  kind's own. */
export function finishSizeOf(style: Style): number {
  const n = style.finishSize;
  if (typeof n !== 'number' || !Number.isFinite(n)) return DEFAULT_FINISH[finishOf(style)].size;
  return Math.min(FINISH_SIZE_MAX, Math.max(FINISH_SIZE_MIN, n));
}

/**
 * The style with its finish changed to `finish`. A chosen colour and size carry between a
 * hard and a soft shadow, which read them alike; any other change starts from the new kind's
 * own, since a shadow's ink makes no sticker's edge.
 */
export function withFinish(style: Style, finish: Finish): Style {
  const shadow = (f: Finish) => f === 'shadow' || f === 'soft';
  if (shadow(finishOf(style)) && shadow(finish)) return { ...style, finish };
  const { finishColor: _color, finishSize: _size, ...rest } = style;
  return { ...rest, finish };
}

/** Whether a shape of this type wears a finish: a redaction is never dressed up, a spotlight
 *  is a dim, a lens shows what is under it where it sits, and a ruler is chrome. */
export function takesFinish(type: ShapeType): boolean {
  return type !== 'mosaic' && type !== 'spotlight' && type !== 'magnifier' && type !== 'ruler';
}

/** A shape's background colour, with the no-field case resolved to {@link BONE}. */
export function backgroundOf(style: Style): string {
  return style.background ?? BONE;
}

/** How see-through a marker is when nobody has said otherwise. The user may take it
 *  all the way to opaque, and an opaque band over writing is a redaction
 *  ({@link isRedaction}) rather than a highlight. */
export const HIGHLIGHT_ALPHA = 0.35;

/** The Highlighter's ink: what was chosen for it, or the pen's colour worn thin. */
export function highlightOf(style: Style): string {
  return style.highlight ?? withOpacity(style.color, HIGHLIGHT_ALPHA);
}

/** What the size control can be set to, in logical units: a hairline to a broad marker.
 *  The slider's ends, and what stepping the size from the keyboard is held to. */
export const SIZE_MIN = 1;
export const SIZE_MAX = 32;

export const DEFAULT_STYLE: Style = {
  color: '#C8102E',
  size: 4,
  fill: null,
  background: BONE,
};

export type ShapeType =
  | 'stroke'
  // No `line`: a line is an arrow with bare markers ({@link BARE_MARKERS}). Older documents
  // carry `type: "line"`; the scene rewrites those on the way in.
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  // A highlighter's band, laid along a line of writing and carrying what it covers
  // ({@link HighlightGeometry}). A highlighter off text is an ordinary `stroke`.
  | 'highlight'
  | 'image'
  | 'counter'
  | 'mosaic'
  // A straightedge marked in the unit its owner chose. Transient
  // ({@link isTransientType}): it measures the page rather than joining it.
  | 'ruler'
  // A box the rest of the picture is dimmed round. Every spotlight opens the one dim, so two
  // light two places rather than darkening each other ({@link SpotShape}).
  | 'spotlight'
  // A round lens showing the picture round one point enlarged, with a line back to it
  // ({@link MagnifierGeometry}).
  | 'magnifier'
  // A fixed glyph: a tick, a cross, a warning, a question ({@link StampGlyph}).
  | 'stamp'
  // Where a comment thread stands: its pin, or the area it is about ({@link NoteGeometry}).
  // A node like any other — held, moved, sized, attached and deleted the same way — but
  // chrome rather than ink ({@link isNoteType}).
  | 'note';

/**
 * Whether a shape of this type is an aid to the hand holding it rather than part of the
 * drawing: it is placed, moved and turned like any other shape and lives in the same store,
 * so one set of gestures serves both, but it belongs to the one device that placed it. It
 * is never emitted to a peer, never saved into a document and never painted into an
 * artifact — every list accessor on {@link Scene} leaves it out, so the default for any new
 * reader is to not see it.
 */
export function isTransientType(type: ShapeType): boolean {
  return type === 'ruler';
}

/**
 * Whether a shape of this type is a comment thread's place. It is shared and saved with the
 * drawing like ink, but the surface draws it as chrome over the canvas (a pin and the area
 * outlined), so nothing that paints, exports, bakes or erases ink sees it: {@link Scene.shapes}
 * leaves it out, and what wants notes asks {@link Scene.notes} by name.
 */
export function isNoteType(type: ShapeType): boolean {
  return type === 'note';
}

/**
 * Which unit a ruler's scale is marked in:
 *
 * - `px`: the source's own device pixels — what a screenshot of it actually contains.
 * - `pt`: logical points, those pixels divided by the source's backing scale. The unit a
 *   stylesheet and a window manager are written in, and the same as `px` on a 1x source,
 *   which is why it is only offered where the two differ.
 * - `pct`: percent of the source's width. The only one that needs nothing plumbed in, the
 *   logical page spanning that width exactly ({@link LOGICAL_WIDTH}).
 *
 * No length units — nothing tells a drawing surface the physical size of the screen it is
 * on ({@link ControllerHooks.sourcePixels}).
 */
export type RulerUnit = 'px' | 'pt' | 'pct';

/** Every unit, in the order pressing the ruler's chip walks them. Pixels first: it is what
 *  a ruler opens marked in, and what most measuring on a screen is about. */
export const RULER_UNITS = ['px', 'pt', 'pct'] as const satisfies readonly RulerUnit[];

/** How the chip and the tick labels write a unit. */
export const RULER_UNIT_LABEL: Record<RulerUnit, string> = { px: 'px', pt: 'pt', pct: '%' };

/** A ruler's full depth (logical units): enough for the ticks, their numbers and the unit
 *  chip with room around them. What the markings are sized against and what the depth step
 *  is a quarter of; a ruler is laid down shallower ({@link RULER_PLACED_DEPTH}) and scaled
 *  afterwards like any other box. */
export const RULER_DEPTH = 44;

/** A straightedge: a box whose long edge carries a measured scale. Nothing about the scale
 *  is stored — it is read off the edge's page-space length every frame, so a ruler that is
 *  resized keeps measuring truly instead of carrying a stale reading. */
export interface RulerGeometry extends BoxGeometry {
  /** Read through {@link rulerUnit}. */
  unit?: RulerUnit;
}

/** A ruler's unit, with the no-field case resolved to pixels: what a ruler opens marked in. */
export function rulerUnit(geometry: Geometry): RulerUnit {
  const unit = (geometry as RulerGeometry).unit;
  return unit && (RULER_UNITS as readonly string[]).includes(unit) ? unit : 'px';
}

/**
 * The unit a press on the chip moves to: the next one round that this surface can measure
 * in. `offered` is the subset it can answer for ({@link ControllerHooks.sourcePixels}) — a
 * unit nothing can put a number to is not walked to, and a lone unit stays put.
 */
export function nextRulerUnit(unit: RulerUnit, offered: readonly RulerUnit[] = RULER_UNITS): RulerUnit {
  const ring = RULER_UNITS.filter((u) => offered.includes(u));
  if (ring.length === 0) return 'pct';
  const from = ring.indexOf(unit);
  return ring[(from + 1) % ring.length]!;
}

/** Freehand ink. `points` are in local space; a highlighter is a wide, translucent stroke. */
export interface StrokeGeometry {
  points: StrokePoints;
}

/**
 * A run of samples as it is stored and sent: one flat column per channel, rounded to
 * {@link roundPoint}'s grain. A stroke is hundreds of samples, so the keys of a point object
 * and the low digits of a double were most of a document; a column is present only when
 * every sample has it. Build it with {@link toStrokePoints}, read it with {@link fromStrokePoints}.
 */
export interface StrokePoints {
  /** `x, y` of each sample in turn. */
  xy: number[];
  /** Pressure of each sample. */
  p?: number[];
  /** Milliseconds since the stroke started, of each sample. */
  t?: number[];
}

/** `v` to `1 / per`; the `+ 0` leaves no `-0` to print. */
function grain(v: number, per: number): number {
  return Math.round(v * per) / per + 0;
}

/** `pt` at the grain ink is kept to: a hundredth of a logical unit, far below a pixel at
 *  any zoom a stroke is drawn at; a thousandth of pressure; a whole millisecond. Rounded
 *  where the stroke is made, so every peer hit-tests and paints the same values. */
export function roundPoint(pt: Point): Point {
  const out: Point = { x: grain(pt.x, 100), y: grain(pt.y, 100) };
  if (pt.p !== undefined) out.p = grain(pt.p, 1000);
  if (pt.t !== undefined) out.t = grain(pt.t, 1);
  return out;
}

/** `points` as stored, each rounded by {@link roundPoint}. */
export function toStrokePoints(points: readonly Point[]): StrokePoints {
  const rounded = points.map(roundPoint);
  const out: StrokePoints = { xy: rounded.flatMap((pt) => [pt.x, pt.y]) };
  if (rounded.length > 0 && rounded.every((pt) => pt.p !== undefined)) out.p = rounded.map((pt) => pt.p!);
  if (rounded.length > 0 && rounded.every((pt) => pt.t !== undefined)) out.t = rounded.map((pt) => pt.t!);
  return out;
}

/** The samples `points` stores. */
export function fromStrokePoints(points: StrokePoints): Point[] {
  const { xy, p, t } = points;
  const out: Point[] = [];
  for (let i = 0; i < xy.length / 2; i += 1) {
    const pt: Point = { x: xy[2 * i]!, y: xy[2 * i + 1]! };
    if (p) pt.p = p[i];
    if (t) pt.t = t[i];
    out.push(pt);
  }
  return out;
}

/** How many samples `points` stores. */
export function strokeLength(points: StrokePoints): number {
  return points.xy.length / 2;
}
/** Where a curved segment bows: the point the curve passes through at its middle, in the
 *  frame its two ends define (`t` along `a→b`, `u` across, as multiples of the chord). So a
 *  bend survives a move, resize and rotate untouched. */
export interface SegmentCurve {
  t: number;
  u: number;
}

/** A segment from `a` to `b` in local space, straight unless it carries a
 *  {@link SegmentCurve}. Its ends' markers are style ({@link Style.markers}). */
export interface SegmentGeometry {
  a: Point;
  b: Point;
  /** How the segment bows, or absent/null for the straight chord. */
  curve?: SegmentCurve | null;
  /** Spans the eraser took out of the ink, as fractions of the way from `a` to `b`
   *  ({@link OutlineCut}). Absent means the whole segment. */
  cuts?: OutlineCut[] | null;
}
/** A box of local size `w`x`h`; position lives in the transform. */
export interface BoxGeometry {
  w: number;
  h: number;
  /** Spans the eraser took out of the outline, in the outline's parameter
   *  ({@link OutlineCut}, {@link paramOutline}). Read by `rect` and `ellipse` only; absent
   *  means the whole outline. */
  cuts?: OutlineCut[] | null;
}
/** A mosaic: the box it hides, less the paths the eraser took out of it. */
export interface MosaicGeometry extends BoxGeometry {
  /** Where the eraser has been, in fractions of the box ({@link ErasedTrail}). Absent means
   *  the whole box. */
  erased?: ErasedTrail[] | null;
}
/** Text content plus its box size. Unconstrained, the box is measured from the text, so a
 *  node is exactly as big as what is written in it; `constrained` inverts that — the box is
 *  the area the user marked out and the writing is set at whatever size fits it. */
export interface TextGeometry extends BoxGeometry {
  text: string;
  /** The box was drawn, not measured: hold `w`x`h` and fit the text to it
   *  ({@link textLayout}). Absent on every node placed by a tap. Read through
   *  {@link isConstrainedText}. */
  constrained?: boolean;
  /** Where a callout's tail points, in the node's own space, so it moves with the box.
   *  Read only under a bubble ({@link TextPlate}). */
  tail?: Point | null;
}

/** A magnifier: the middle of the detail it shows enlarged (`a`), and the middle of the
 *  lens it shows it in (`b`), in local space, like a segment's ends; `r` is the lens's
 *  half-width ({@link lensHalf}). */
export interface MagnifierGeometry {
  a: Point;
  b: Point;
  r: number;
  /** The lens's half-height; a lens never stretched has none, and is as tall as it is wide. */
  ry?: number;
}

/** A stamp: a glyph in a square of local radius `r`, occupying `0..2r x 0..2r`. */
export interface StampGeometry {
  r: number;
}

/**
 * A note: which thread it is the place of, and what it is about. A note on a point is that
 * point, the transform's origin (`area` false, no size); a note about an area is that area,
 * `w` by `h` (`area` true). Its pin is a marker on the screen rather than a mark on the
 * page: the same size however far the view is zoomed or the note is scaled, with its
 * bottom-left corner on the point or on the area's top-right corner. `pin` is that side in
 * page units as the view stands, filled in when the note is resolved ({@link notePin});
 * never stored.
 */
export interface NoteGeometry {
  w: number;
  h: number;
  thread: string;
  area: boolean;
  pin?: number;
}

/** A pin's side on screen (px), at every zoom. */
export const NOTE_PIN_PX = 28;

/** A resolved note's pin side in page units ({@link NoteGeometry.pin}). */
export function notePin(g: NoteGeometry): number {
  return g.pin ?? NOTE_PIN_PX;
}

/** Whether a text node wears a box the user drew rather than one measured from its
 *  writing: the box is then resized to any shape, and the writing is fitted to it. */
export function isConstrainedText(shape: Shape): boolean {
  return shape.type === 'text' && (shape.geometry as TextGeometry).constrained === true;
}

/**
 * A highlighter's band over a line of writing: a box painted in the translucent ink, plus
 * what the writing under it said when it was drawn. The words are geometry rather than
 * style because they are what the mark is about — a highlight that lost them is a coloured
 * rectangle — and they are read once, at the lift: the band records what it covered then,
 * not what is under it now.
 */
export interface HighlightGeometry extends BoxGeometry {
  /** The marked words, or absent where nothing could read them. Never empty. */
  marked?: string;
}

/** Whether a mark is multiplied with what is under it: a marker's stroke or a highlight set to
 *  ({@link Style.blend}). No other mark is, whatever its style carries from the palette. */
export function multiplies(shape: Pick<Shape, 'type' | 'style'>): boolean {
  if (shape.style.blend !== 'multiply') return false;
  return shape.type === 'highlight' || (shape.type === 'stroke' && shape.style.marker === true);
}

/**
 * Whether this band hides the writing rather than marking it: a highlight taken all the
 * way to opaque covers the words instead of colouring them, and is a redaction. A line
 * under, through or round them hides nothing, however opaque, nor does one multiplied with
 * them. The one
 * predicate, because it decides both how it reads and whether it may carry text.
 */
export function isRedaction(shape: Shape): boolean {
  return shape.type === 'highlight' && bandOf(shape.style) === 'marker' && alphaOf(shape.style.color) >= 1 && !multiplies(shape);
}

/**
 * What a highlight covered when it was drawn, or `null`.
 *
 * A redaction answers `null` however the mark was made: a band drawn see-through records
 * its words, and turning it opaque afterwards is the user hiding them. Gated here
 * rather than at each reader so no path — the export, a copy, an agent — can hand out
 * what a redaction was drawn to cover.
 */
export function markedText(shape: Shape): string | null {
  if (shape.type !== 'highlight' || isRedaction(shape)) return null;
  const marked = (shape.geometry as HighlightGeometry).marked;
  return marked && marked.length > 0 ? marked : null;
}
/** A raster image at box size `w`x`h`: a self-contained `src` and, where the full picture
 *  travels beside the op, the blob that carries it. */
export interface ImageGeometry extends BoxGeometry {
  /** `data:` URL, so the shape paints on every peer the moment the op lands: the full
   *  picture without a {@link blob}, a small preview with one. */
  src: string;
  /** The full-resolution picture, moving under the `drawing` transfer consumer. A renderer
   *  that cannot resolve the hash draws {@link src}. */
  blob?: ImageBlob;
  /** The box was drawn, not taken from the picture: hold `w`x`h`, whatever shape it is,
   *  and sit the picture inside it at its own proportions. Absent on every picture placed
   *  by a tap or a drop. Read through {@link isConstrainedImage}. */
  constrained?: boolean;
  /** The part of the picture the box shows, as fractions of the whole picture's width and
   *  height. Absent is all of it. Read through {@link cropOf}. */
  crop?: ImageCrop | null;
}

/** A rectangle of a picture, in fractions of its own width and height. */
export interface ImageCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The whole picture, which an image without a crop shows. */
export const WHOLE_PICTURE: Readonly<ImageCrop> = { x: 0, y: 0, w: 1, h: 1 };

/** The smallest fraction of a picture a crop keeps on either axis: a sliver of nothing has no
 *  pixels to scale up from. */
const CROP_MIN = 1e-4;

/** A crop held inside the picture and at least {@link CROP_MIN} across, or the whole picture
 *  for one that is absent or not numbers. */
export function clampCrop(c: ImageCrop | null | undefined): ImageCrop {
  if (!c || ![c.x, c.y, c.w, c.h].every(Number.isFinite)) return { ...WHOLE_PICTURE };
  const x = Math.min(Math.max(c.x, 0), 1 - CROP_MIN);
  const y = Math.min(Math.max(c.y, 0), 1 - CROP_MIN);
  return {
    x,
    y,
    w: Math.min(Math.max(c.w, CROP_MIN), 1 - x),
    h: Math.min(Math.max(c.h, CROP_MIN), 1 - y),
  };
}

/** An image's crop, clamped, with the no-field case resolved to the whole picture. */
export function cropOf(g: ImageGeometry): ImageCrop {
  return clampCrop(g.crop);
}

/** Whether a crop keeps the whole picture, within what a stored float can tell apart. */
export function isWholePicture(c: ImageCrop): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  return near(c.x, 0) && near(c.y, 0) && near(c.w, 1) && near(c.h, 1);
}

/** Whether a picture wears a box the user drew rather than one its own pixels gave it:
 *  the box is then resized to any shape, and the picture is fitted into it. The Text tool's
 *  two nodes, for pictures ({@link isConstrainedText}). */
export function isConstrainedImage(shape: Shape): boolean {
  return shape.type === 'image' && (shape.geometry as ImageGeometry).constrained === true;
}
/** Where an image shape's full pixels are. The op and the offer name the same hash. */
export interface ImageBlob {
  /** sha256 hex, lowercase. */
  hash: string;
  /** Natural pixel size of the full picture. */
  w: number;
  h: number;
  type: string;
}
/** A numbered badge: `n` in a circle of local radius `r`, occupying `0..2r x 0..2r` so it
 *  moves through its `transform` like any box shape. */
export interface CounterGeometry {
  n: number;
  r: number;
}

/** A counter badge's radius for a brush size, floored so the smallest settings still leave
 *  a legible digit. Shared so the palette can say how big the number will be. */
export function counterRadius(size: number): number {
  return Math.max(7, size);
}

/**
 * How far apart the sizes a Shift-resize lands a badge on are, as a fraction of the size it
 * was placed at: quarters, so a snapped badge is a plain fraction or multiple of the one
 * that was put down. A badge scales uniformly whatever is held, so Shift has no ratio to
 * keep and stepping is what it is free to mean.
 */
export const COUNTER_SIZE_STEP = 0.25;

/** How tall the digits in a badge of radius `r` are drawn; shared so a palette cannot drift. */
export function counterDigitSize(r: number): number {
  return Math.round(r * 1.15);
}

export type Geometry =
  | StrokeGeometry
  | RulerGeometry
  | SegmentGeometry
  | BoxGeometry
  | MosaicGeometry
  | TextGeometry
  | HighlightGeometry
  | ImageGeometry
  | CounterGeometry
  | MagnifierGeometry
  | StampGeometry
  | NoteGeometry;

/**
 * A mosaic's options, with the no-field case resolved to the old rule (blocks at the brush
 * size), so an older mosaic keeps its grid. A shape with options ignores `size`.
 */
export function mosaicOf(style: Style): MosaicStyle {
  return style.mosaic ?? { effect: 'mosaic', strength: style.size };
}

/**
 * How much detail a mosaic destroys, in logical units: block edge or blur radius. Each
 * effect has a floor that is not cosmetic: a fine block is the original picture and a
 * narrow blur is famously readable, so the weakest setting still hides what it covers.
 */
export function mosaicAmount(style: Style): number {
  const { effect, strength } = mosaicOf(style);
  const min = effect === 'blur' ? MOSAIC_MIN_BLUR : MOSAIC_MIN_CELL;
  return Math.max(min, strength * MOSAIC_AMOUNT_FACTOR);
}

/** Logical units of block (or blur radius) per unit of strength. At the default strength a
 *  block is 1.2% of the source's width. */
const MOSAIC_AMOUNT_FACTOR = 3;

/** A honeycomb cell's centre-to-vertex radius, as a fraction of the block edge the same
 *  strength would give. `1/sqrt(3*sqrt(3)/2)`: the hexagon covers the same area as that
 *  block, so a strength means the same coarseness whichever shape wears it. */
export const HONEYCOMB_RADIUS_FACTOR = 0.6204;
const MOSAIC_MIN_CELL = 4;
/** Wider than a block's floor: a blur spreads a glyph rather than replacing it, so it
 *  needs a radius on the order of the glyph's height. */
const MOSAIC_MIN_BLUR = 8;

/** A segment's markers, with the no-field case resolved to {@link DEFAULT_MARKERS}. */
export function markersOf(style: Style): SegmentMarkers {
  return style.markers ?? DEFAULT_MARKERS;
}

/** Which band of the page a shape paints in, low first. A spotlight dims the picture, not
 *  the marks made on it, so it goes under them. A mosaic is a mark like any other: it hides
 *  the picture and whatever ink is under it, so its `z` decides which. `z` orders within a
 *  band. */
export function paintBand(shape: Shape): 1 | 2 {
  return shape.type === 'spotlight' ? 1 : 2;
}

/** Whether this shape is a note rather than ink ({@link isNoteType}). */
export function isNote(shape: Shape): boolean {
  return isNoteType(shape.type);
}

/** Whether this shape is an aid rather than ink ({@link isTransientType}). */
export function isTransient(shape: Shape): boolean {
  return isTransientType(shape.type);
}

/** Paint order for two shapes: band, then `z`, then id as a stable tiebreak. The one
 *  comparator. */
export function comparePaint(p: Shape, q: Shape): number {
  const bp = paintBand(p);
  const bq = paintBand(q);
  if (bp !== bq) return bp - bq;
  if (p.z !== q.z) return p.z < q.z ? -1 : 1;
  return p.id < q.id ? -1 : p.id > q.id ? 1 : 0;
}

/** A drawing shape. `type` selects how `geometry` is read and rendered. */
export interface Shape {
  id: string;
  type: ShapeType;
  transform: Transform;
  geometry: Geometry;
  style: Style;
  /** Fractional-index paint order key. */
  z: string;
  /** Owning reference-frame id, or `null` at top level. While set, `transform` is
   *  frame-local. */
  parentId: string | null;
  /** Which parts of the parent frame's pose this shape inherits. Changed together with
   *  `parentId` and `transform` in one op. */
  transformInheritance: TransformInheritance;
  /** Segments (`arrow`) only: each end optionally pinned to its own frame, so one arrow can
   *  span two elements. Mutually exclusive with `parentId`. A pinned end overrides
   *  `geometry`, which keeps the last resolved point as fallback. */
  anchors?: EndpointAnchors | null;
  /** What this shape turns about, in its own space. `null` or absent is the middle of its
   *  box, which is what a shape turns about when nobody has said otherwise. Local rather
   *  than page coordinates, so it travels with every move, turn and resize untouched. Read
   *  through {@link localPivot}. */
  pivot?: Point | null;
  /** Held where it is: selectable and restylable, but not moved, reshaped, swept up by a
   *  marquee or erased. Absent is unlocked. */
  locked?: boolean;
  /** Tombstone: erased shapes stay in the store so the flag merges and undo can flip it. */
  deleted: boolean;
}

/** The mutable field groups of a shape, each with its own merge stamp. The create op sets
 *  `type` and all groups; later edits set only what they change. */
export type ShapeFields = Partial<
  Pick<
    Shape,
    'type' | 'transform' | 'geometry' | 'style' | 'z' | 'parentId' | 'transformInheritance' | 'anchors' | 'pivot' | 'locked' | 'deleted'
  >
>;

/** Axis-aligned bounding box in logical space. */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
