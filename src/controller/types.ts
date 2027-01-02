import type { FrameRect, FrameTarget } from '#src/model/frames.ts';
import type { GroundFields } from '#src/model/ground.ts';
import type { TextRun } from '#src/model/highlight.ts';
import type { Palette } from '#src/model/palette.ts';
import type { Bounds, MosaicEffect, Point, Shape } from '#src/model/shapes.ts';
// The controller's public types, re-exported by controller.ts.
import type { SnapTargets } from '#src/model/snap.ts';
import type { ThreadPlace } from '#src/model/threads.ts';
import type { PointerStyle } from '#src/pointer/style.ts';
import type { ImageCache } from '#src/render/images.ts';
import type { SourcePixels } from '#src/render/ruler.ts';
import type { OpBatch, Provisional, TransformPreview } from '#src/sync/ops.ts';

/** Where the Image tool asked for a picture: the middle of the place in page units, and the
 *  area the user drew, or `null` for a tap, which takes the picture's own size. */
export interface PicturePlace {
  at: Point;
  box: { w: number; h: number } | null;
}

export interface ControllerHooks {
  /** This peer's author id (also the id namespace). */
  author: string;
  /** The colours this drawing offers, over the defaults; the first ink is the one it starts
   *  with. Read by every chrome through {@link Controller.palette}. */
  palette?: Partial<Palette>;
  /** The ground a drawing is made on until someone chooses another: a blank canvas passes a
   *  colour (and a pattern, a sheet); absent, none, and the ink lies over whatever the page
   *  shows. Not stored, so peers of one app agree on it without a write. */
  ground?: GroundFields;
  /** The surface puts the selection's actions in a bar of its own beside the frame, so the
   *  frame carries no delete handle. */
  selectionBar?: boolean;
  /** Committed ops → the reliable transport. */
  emitOps: (batch: OpBatch) => void;
  /** Live stroke frames → the low-latency transport. Optional. */
  emitProvisional?: (p: Provisional) => void;
  /** Live transform preview → low-latency transport, each move plus a final `done` frame
   *  on release/cancel. Optional. */
  emitTransform?: (frame: TransformPreview) => void;
  /**
   * The local pointer → low-latency transport: position, which pointer, whether a button
   * is held. The receiver derives the comet itself on its own clock.
   */
  emitCursor?: (x: number, y: number, opts: { kind: string; down: boolean; color: string; pressure?: number }) => void;
  /**
   * Whether this surface draws the user's own pointer in its live layer. False where the
   * app draws the pointer somewhere else, such as a window of its own above the surface's
   * toolbars, or a surface that never takes focus and so hears `pointermove` too seldom
   * for a pointer to follow the hand.
   */
  drawsOwnPointer?: boolean;
  /**
   * What a kind of pointer needs kept to be drawn, and the id it is drawn as; `null` asks
   * about a hand that chose none. Without it drawz's own kinds are theirs
   * (`builtinPointerStyle`: `aim`, `laser`, `arrowhead`, `os`) and every other is the plain
   * dot, kept just long enough to draw a remote one smoothed. `pointerStyles({ marks })`
   * draws the gestures around them.
   */
  pointerStyle?: (kind: string | null) => PointerStyle;
  /** The scene changed; schedule a redraw. */
  onChange: () => void;
  /**
   * The attachment ladder at a page point, for taking hold of ink to re-home it (see
   * {@link pointerDown}): a circle around a button is grabbed by its stroke,
   * outside the button, so the ladder is resolved at the ink. Optional; without it the
   * press-point ladder is used.
   */
  ladderAt?: (x: number, y: number) => AttachRung[] | null;
  /**
   * Lines a mark moved, resized or drawn under ⌘ or Ctrl snaps onto besides the other marks and
   * the elements {@link ladderAt} offers, in page space: the lines and areas found in a still
   * picture, which an editor over one knows and a live screen has no use for.
   */
  snapLines?: () => SnapTargets | null;
  /**
   * Read a run of ink back as the word it spells, or `null`. Asked once, when a stroke is
   * held still and {@link recognize} said it is not a shape (see {@link readRun}). The
   * shapes are in page space, and the last may be the stroke still under the pen.
   * Only an app with a handwriting recognizer passes it; without it a held wobble stays a
   * wobble.
   * Answers late: under a pen still held the word lands there and ends the stroke, after
   * a lift it is an ordinary undoable edit, and it is dropped if the ink is gone.
   */
  readHandwriting?: (ink: Shape[]) => Promise<string | null>;
  /**
   * Where the writing under the Highlighter is, and what it says, or `null` for none. Both
   * points are in page space: equal, the question is which line is under this point;
   * apart, it is that line and exactly the words between them.
   *
   * This is what turns a highlighter stroke into a band on a line (`controller/band.ts`).
   * Only a surface that can see through the picture answers — a live screen from the
   * platform's accessibility tree, an editor over a still from the text recognized in it —
   * and without it the Highlighter draws freehand.
   *
   * Asked at the pen-down, again where the tip wanders off the line, and once more at the
   * lift for the words. Answers late; an answer for a gesture already over is dropped.
   */
  readTextRun?: (from: Point, to: Point) => Promise<TextRun | null>;
  /** A synchronous hit test for the highlighter cursor, in page units. Repaint when recognized lines arrive. */
  isTextAt?: (at: Point) => boolean;
  /**
   * Close the surface's text editor, if one is open: submit what was written and put the
   * box away. The editor is a DOM element each surface owns, so the controller can only ask
   * — but a tool change ends writing wherever the tool came from, and that is here.
   */
  closeTextEditor?: () => void;
  /**
   * Open the surface's text editor on a node: one the Text tool just tapped out, one a
   * second press landed on, one Enter asked for. `by` is the hand, which decides whether the
   * box takes the caret — a pen writes into an *unfocused* editable, and that is what
   * engages the OS handwriting engine.
   */
  openTextEditor?: (id: string, by: Instrument) => void;
  /**
   * Ask for a picture to put down, the Image tool having marked out where it goes: `at` is
   * the middle of the place in page units, `box` the area the user drew or `null` for a
   * tap, which takes the picture's own size.
   *
   * The picker is the surface's — a file dialog belongs to a window, and each app that draws
   * opens its own. The answer comes back through
   * {@link Controller.addImage}, `constrained` where there was a box; a picker the user
   * closed answers with nothing, and nothing was placed. Without it the controller keeps the
   * place ({@link Controller.pictureAsk}) for a chooser of the page's to answer.
   */
  pickImage?: (at: Point, box: { w: number; h: number } | null) => void;
  /**
   * The Comment tool's gesture, on its release: a tap pins a point, a drag the area it marked
   * out. The surface opens a composer there and, once something is written, starts the thread
   * ({@link Controller.addThread}). A press on a pin never reaches here — pins are the
   * surface's own elements. Without it the controller keeps the place
   * ({@link Controller.commentDraft}) for a thread layer to open its composer on.
   */
  placeComment?: (place: ThreadPlace) => void;
  /**
   * What the source measures, for a ruler marked in its pixels: `perUnit` is how many of
   * the source's own device pixels one logical unit is worth, `scale` how many of those go
   * to one logical point (its backing scale). The surface's to answer, since the logical
   * page deliberately carries no source dimensions ({@link LOGICAL_WIDTH}).
   *
   * `null`, or absent, means this surface cannot say, and then a ruler here offers percent
   * alone rather than a number that would be wrong. A surface over a video stream of a
   * screen is the usual case: the stream's size is whatever it was last scaled to on the
   * way, not the source's. A surface drawn straight over its source can answer from its own
   * width and pixel ratio, an editor from its picture's raster and the ratio it was taken
   * at, and a remote surface from a native size its source sends along.
   */
  sourcePixels?: () => SourcePixels | null;
  /** Override {@link MARK_FITS} for this controller, so both branches can be tested. */
  markFits?: boolean;
  /**
   * Where this surface's pictures are, so the Eraser can take pixels out of an image shape.
   * Without it pictures are the Deleter's alone. A surface with no keeper of its own still
   * passes its cache: the baked picture then rides in the op, as a placed one does.
   */
  pictures?: PictureKeeper;
}

/** A surface's pictures, lent to the eraser: the cache they are decoded into, and a keeper for what it bakes. */
export interface PictureKeeper {
  /** The renderer's cache. Asked at the press, since a surface builds its cache after its controller. */
  images: () => ImageCache | null;
  /**
   * Keep a picture the eraser baked: hash the bytes, store or offer them, and answer the
   * hash the op will name. Synchronous, so the sweep commits as one batch; the bytes may
   * travel afterwards. `null` where nothing here can keep a picture.
   */
  keep: (bytes: Uint8Array, type: string) => string | null;
}

/** One field's value across the selection, for the palette inspector. `mixed` when the
 *  shapes disagree; a new pick still applies to all. */
export interface FieldSummary<T> {
  value: T;
  mixed: boolean;
}

/** A selection's mosaic options, each summarized on its own; see {@link SelectionStyle.mosaic}. */
export interface MosaicSummary {
  effect: FieldSummary<MosaicEffect>;
  strength: FieldSummary<number>;
  /** Absent on a shape means none, so always a number: the control has no "unset". */
  scrim: FieldSummary<number>;
}

export interface SelectionStyle {
  color: FieldSummary<string>;
  /** The background colour across the selection, which the colour control edits in place
   *  of `color` while what is selected only has a background (a mosaic's scrim). */
  background: FieldSummary<string>;
  size: FieldSummary<number>;
  /** The font size across a selection that is nothing but text, in logical units; `null` for
   *  any other, where {@link size} is a width for some of it. */
  fontSize: FieldSummary<number> | null;
  /** The mosaic options across the selection's mosaics, or `null` with none. Its own
   *  summary because only some shapes answer for these controls; per option because each
   *  must be able to say "this selection disagrees about me". */
  mosaic: MosaicSummary | null;
  /** Whether the selection is nothing but mosaics, which decides whether Size and Opacity
   *  morph into strength and scrim. Stricter than `mosaic`: one slider cannot mean a pen's
   *  width and a redaction's coarseness at once. */
  mosaicOnly: boolean;
}

/**
 * One rung of the attachment ladder: something a shape being drawn could belong to. The
 * app builds these from what it knows is under the page (windows, elements) in logical page
 * coordinates, since only it owns the viewport; the controller picks the rung.
 */
export interface AttachRung {
  /** What to follow, or `null` for the outermost rung, the source itself, which needs no
   *  frame: ink stays put by being top-level. */
  target: FrameTarget | null;
  /** What kind of thing it is: picks the default rung, and half of the panel's icon. A
   *  `mark` is ink already drawn nearby, the ladder's deepest rungs ({@link MarkRung}). */
  kind: 'screen' | 'window' | 'element' | 'mark';
  /** What to call it in the panel. */
  name: string;
  /** The AX role, for a control: the other half of the icon. Carried because the panel
   *  reads rungs from the controller, which never sees the targets tree. */
  role?: string | null;
  /** Its box in logical page coordinates: the frame's base box, and the outline's. */
  rect: FrameRect;
  /** For a `mark` rung, the ink it stands for. */
  mark?: MarkRung;
}

/**
 * Ink near the pointer offered as a rung: landing on it makes the shape part of that
 * mark, so the whole mark decides what it belongs to and moves as one. The controller
 * appends these below the surface's rungs; a surface never sees them coming.
 */
export interface MarkRung {
  /** The shapes in it, left to right: the order a word reads in. */
  ids: string[];
  /** The frame they are on, `null` for the source. */
  frameId: string | null;
  /** Whether this is the run in progress, which a stroke here continues unasked. */
  open: boolean;
  /** Whether it is freehand ink, and so a group a stroke grows rather than a thing a
   *  shape hangs off ({@link AttachState.writing}). */
  writing: boolean;
}

/**
 * How far along a placement the ladder is:
 *
 * - `hover`: nothing drawn yet; the ladder is offering what the next shape would belong
 *   to, and the wheel can change it before a stroke exists.
 * - `drawing`: a gesture is live and this is its answer.
 * - `selection`: existing ink is held with the Select tool and the ladder is about its
 *   attachment (see {@link pointerDown}). A step chooses; the release applies.
 *
 * No phase after a commit: an answer is settled while the placement is made, and a window
 * afterwards left ink re-homing itself moments after it was drawn.
 */
export type AttachPhase = 'hover' | 'drawing' | 'selection';

/** What the outline and the rung panel draw (see {@link attachState}). */
export interface AttachState {
  rungs: AttachRung[];
  /** Which rung is in effect: an index into {@link rungs}. */
  index: number;
  /** Where in a placement this is. */
  phase: AttachPhase;
  /**
   * Whether the RUNG PANEL and the rung's own outline are worth putting on screen: not
   * simply the default, and not a mark. The ladder stays live while false; a wheel roll
   * brings it back. See {@link ATTACH_LINGER_MS}.
   *
   * It does not gate {@link mark} or {@link writing}: those say what ink is joining, which
   * is a fact about the ink and stands on its own. Hiding them with the panel is how a
   * cluster ended up with no feedback at all.
   */
  shown: boolean;
  /**
   * For an arrow, the rung its first end is on while {@link index} aims the second: the
   * one shape whose two ends can belong to different things.
   */
  startRung: AttachRung | null;
  /**
   * The mark this shape joins, in page space, widened to the ink in hand. Where it is set
   * the outline and grid go round the mark rather than the rung, since what the shape
   * belongs to is decided by the whole mark. `null` for a shape on its own, and for
   * writing, which is underlined instead ({@link writing}).
   */
  mark: Bounds | null;
  /**
   * The group of writing a freehand stroke here joins, in page space, with the room it
   * still has to grow: from the ink's left edge to `RUN_REACH` past its right, since
   * writing runs along a line and to the right. `maxY` is where the underline goes, which
   * is the group's floor and not the ink's bottom edge (`UNDERLINE_DROP`).
   *
   * Drawn as a line along `maxY` and never a box, and never animated into the rung
   * outline: growing a word and attaching to a window are different acts, and one box
   * morphing into the other said they were the same. `null` where a stroke here would
   * start a group of its own.
   */
  writing: Bounds | null;
  /**
   * Whether the RUNG PANEL is part of what is shown, where {@link shown} says the outline
   * is. False for the Highlighter over writing: a band belongs to the element whose words
   * it is laid on, so the ladder guesses that rung whether or not guessing is on and the
   * border round it says the whole answer — a panel naming a rung the user has no
   * reason to change is chrome. It comes back the moment they roll the wheel.
   */
  panel: boolean;
}

/**
 * What is drawing, as the surface can tell. Only the attachment ladder cares: a mouse has
 * a wheel and can summon the ladder, so it is shown nothing unasked; a pen and a finger
 * need the panel visible. Only a pen reports a hover, so only it settles the rung before
 * the stroke.
 */
export type Instrument = 'mouse' | 'pen' | 'touch';

/** A DOM `PointerEvent.pointerType` as an {@link Instrument}. Anything a browser doesn't
 *  name is a mouse, the instrument that can ask for the ladder. */
export function instrumentFor(pointerType: string | undefined): Instrument {
  return pointerType === 'pen' ? 'pen' : pointerType === 'touch' ? 'touch' : 'mouse';
}
