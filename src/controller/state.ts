import { Clock, type Stamp } from '#src/model/clock.ts';
import type { FrameRect, ReferenceFrameFields } from '#src/model/frames.ts';
import { type Ground, type GroundFields, groundOf } from '#src/model/ground.ts';
import type { SweepEnd, TextRun } from '#src/model/highlight.ts';
import { type Palette, paletteOf } from '#src/model/palette.ts';
import type { Recognized } from '#src/model/recognize.ts';
import { Scene } from '#src/model/scene.ts';
import {
  type Bounds,
  DEFAULT_STYLE,
  type Geometry,
  type ImageGeometry,
  type Point,
  type SegmentGeometry,
  type Shape,
  type ShapeFields,
  type ShapeType,
  type Style,
  type Transform,
} from '#src/model/shapes.ts';
import type { SnapTargets } from '#src/model/snap.ts';
import type { Author, ThreadFields, ThreadPlace } from '#src/model/threads.ts';
// The controller's state, which every module under here works on.
import { PointerHistory } from '#src/pointer/history.ts';
import type { PointerStyle } from '#src/pointer/style.ts';
import { builtinPointerStyle } from '#src/pointer/styles.ts';
import type { PictureRect } from '#src/render/geometry.ts';
import type { ResizeGrip, SelectionControl } from '#src/render/live.ts';
import type { TextRows } from '#src/render/text-range.ts';
import type { StrokeProvisional } from '#src/sync/ops.ts';
import type { ToolId } from '#src/tools/tools.ts';
import type { CarveGesture } from './carve.ts';
import type { CopiedShape, CopiedStyle } from './clipboard.ts';
import { MARK_FITS } from './ladder.ts';
import { SNAP_DEFAULTS, type SnapGuides, type SnapSettings } from './snapping.ts';
import type { AttachRung, ControllerHooks, Instrument, PicturePlace } from './types.ts';

/**
 * Where the pen has been standing still: the sample the pause began on. The ink after
 * `index` is tremor, which would fail the straightness test and drag a closed figure's
 * box, so {@link snap} reads the stroke as it stood when the pen stopped.
 */
export interface StrokeStill {
  /** `performance.now()` at the sample the pause began on. */
  at: number;
  /** That sample's index in {@link strokePoints}. */
  index: number;
  /** Where it was, which the drift is measured from. */
  x: number;
  y: number;
}

/**
 * A peer's pointer: which pointer it is and its {@link PointerHistory}. A peer sends
 * positions, kind and button level; what it draws is worked out here on this clock,
 * which lets it drain smoothly through a carrier stall.
 */
export interface RemotePointer {
  x: number;
  y: number;
  color: string;
  kind: string;
  /** Whether the last sample said a button was held, so a press edge can be derived. The
   *  level is sent, not the edge, so a dropped message costs one frame, not a trail. */
  down: boolean;
  /** `performance.now()` at the last sample, for the TTL. */
  at: number;
  history: PointerHistory;
}

/**
 * A run of freehand strokes the user means as one mark, drawn in several lifts.
 * Consecutive strokes accumulate, {@link fitAttachToMark} reads their combined
 * box, and earlier strokes are re-homed when the growing box changes the answer, so a run
 * never tears across rungs when the control moves. Page-space bounds captured per commit.
 */
export interface StrokeRun {
  /** Which freehand tool drew it; a different one is a different mark. */
  tool: ToolId;
  /** The strokes so far, oldest first. May include ids since undone;
   *  {@link runHomeOps}, the only reader, filters them. */
  ids: string[];
  /** Union of their page-space boxes. */
  bounds: Bounds;
  /** When the last of them committed. */
  at: number;
  /** The frame they are all attached to, `null` for the source itself. */
  frameId: string | null;
}

/**
 * A highlighter band being laid on a line of writing. Set once the surface says there is
 * writing under the pen, which is what turns a freehand highlighter stroke into a band;
 * off text the field stays `null` and the highlighter draws ink as it always has.
 *
 * One gesture makes as many bands as it crosses lines ({@link sweepBands}), each committed
 * at the lift. They join no {@link StrokeRun} — a run re-homes its strokes together, and
 * each band belongs to the line it was measured against.
 */
export interface Banding {
  /** The writing the sweep is on, as the surface placed it at the pen-down. */
  run: TextRun;
  /** The drawing's own text node the sweep is on, or `null` for writing in the picture.
   *  Where set, {@link run}, {@link lines} and both ends are in the node's layout units. */
  node: BandNode | null;
  /** Its lines, in reading order ({@link linesOf}). All of them the surface could place,
   *  which is what lets the sweep change line without asking again. */
  lines: FrameRect[];
  /** Where the pen went down, and which line that is. */
  anchor: SweepEnd;
  /** The latest sample, and the line it is on. The sweep covers everything between this
   *  and {@link anchor}, the way a text selection does ({@link sweepBands}). */
  head: SweepEnd;
  /** The mark each covered line commits as, by line index; minted as the sweep first
   *  reaches a line and given up when it leaves it. */
  marks: Map<number, BandMark>;
}

/** Writing a hovering Highlighter is over: what the surface said, where it was asked, and
 *  when — the last two so the same answer is not asked for on every reported position. */
export interface BandAim {
  run: TextRun;
  at: Point;
  asked: number;
  /** The text node the pointer is over, which outranks any writing in the picture under
   *  it; {@link run} is then in the node's layout units. */
  node?: BandNode | null;
}

/** A text node in the drawing that a band is laid on: which one, and its writing as it was
 *  laid out when the pen came over it. */
export interface BandNode {
  id: string;
  text: TextRows;
}

/** What one line of a sweep will become: its id and paint-order key, minted when the sweep
 *  reaches the line so its preview is stable and the mark does not climb the stack as it
 *  grows, and the bands it has grown over meanwhile. */
export interface BandMark {
  id: string;
  z: string;
  /**
   * Committed bands this line's band has run into and is taking over, in the order it met
   * them. Recomputed from where the pen is on every sample, so drawing onto a neighbour
   * joins the two and pulling back off it hands the neighbour back — nothing is written
   * either way until the lift. Hidden while the gesture lasts ({@link withoutAbsorbed}).
   */
  absorbed?: string[];
}

/**
 * The user's standing answer about what ink belongs to: the rung, the ladder it was
 * on, and how deep it sat. The depth is kept separately because it must not decay:
 * `index` gives ground as the pointer travels, the depth is what every new ladder is
 * measured against. It moves only on an intentional step, or when the chosen thing itself
 * turns up deeper (a tree that grew a wrapper).
 */
export interface AttachChoice {
  rungs: AttachRung[];
  index: number;
  depth: number;
}

/** One record's field change within an undoable action: `prev` restored on undo, `next`
 *  re-applied on redo. All kinds compose into one entry so a delete-with-renumber undoes
 *  atomically, and a group re-homed with its loose neighbours is one action. */
export type FieldPatch = ShapePatch | FramePatch | ThreadPatch | GroundPatch | AppPatch;

/** A shape's part of an undoable action ({@link FieldPatch}). */
export interface ShapePatch {
  kind?: 'shape';
  id: string;
  prev: ShapeFields;
  next: ShapeFields;
  /** The stamp this action wrote onto each field group. Undo compares it against the scene
   *  now: a field a peer has written since is left alone rather than silently reverted.
   *  Absent means apply unconditionally. */
  wrote?: { [K in keyof ShapeFields]?: Stamp };
}

/** A reference frame's part of an undoable action: re-parenting a group is the user's
 *  edit, where a frame's pose following its window is not. */
export interface FramePatch {
  kind: 'frame';
  id: string;
  prev: ReferenceFrameFields;
  next: ReferenceFrameFields;
  wrote?: { [K in keyof ReferenceFrameFields]?: Stamp };
}

/** A comment thread's part of an undoable action: placing, moving, resolving or deleting
 *  its pin. What is said in it is not undone: a message is written, edited and deleted on
 *  its own, as in a chat. */
export interface ThreadPatch {
  kind: 'thread';
  id: string;
  prev: ThreadFields;
  next: ThreadFields;
  wrote?: { [K in keyof ThreadFields]?: Stamp };
}

/** The ground's part of an undoable action. */
export interface GroundPatch {
  kind: 'ground';
  id: string;
  prev: GroundFields;
  next: GroundFields;
  wrote?: { [K in keyof GroundFields]?: Stamp };
}

/**
 * An edit the app made beside the drawing, to state of its own, kept in the drawing's
 * history so one Undo walks back through both in the order they were made. The app has made
 * it; `undo` and `redo` take it back and make it again. Not a record, so nothing syncs.
 */
export interface AppPatch {
  kind: 'app';
  /** Names the edit, so a run of the same edit can fold into one action. */
  id: string;
  undo: () => void;
  redo: () => void;
}

/** One undoable user action. */
export type UndoEntry = FieldPatch[];

/** The attachment ladder for the gesture in hand, or before one, for the next shape. */
export interface AttachSession {
  rungs: AttachRung[];
  index: number;
  /** No gesture yet: the ladder follows the pointer and offers a rung a press inherits. */
  hovering: boolean;
  /** Whether this gesture has a second answer still being aimed (an arrow's far end). Only
   *  such a gesture, or a hover, adopts the ladder under the moving pointer. */
  aiming: boolean;
  /** An arrow's first end, as a rung rather than an index: the ladder is re-resolved as
   *  the pointer moves. */
  startRung: AttachRung | null;
  /**
   * How deep the first end of a two-ended shape was settled, which the second end starts
   * from; `null` for a one-answer shape or once the user has walked the rung. The two
   * ends of an arrow are almost always the same kind of thing, and a default leaves no
   * trace for {@link carriedRungIndex} to carry. A wheel step clears this.
   */
  carryDepth: number | null;
  /**
   * The shapes this session is about when it is about existing ink held with the Select
   * tool; `null` for a placement. The rung starts on their current attachment and the
   * release applies a new one.
   */
  selection: string[] | null;
  /** Whether the user has moved this session's rung. For a selection this is the whole
   *  gate: a press and release that only held ink must leave its attachment as it was. */
  stepped: boolean;
  /** What opened this session, which decides whether it is on screen
   *  ({@link attachWorthShowing}). */
  instrument: Instrument;
  /**
   * Set while a held freehand stroke stands as an arrow or line: the one answer the stroke
   * had, kept so the pen moving on gets it back. While set the session aims the far end
   * the way the Arrow tool does, on the ladder where that end points, and the pointer's
   * own ladder is ignored: the end is where the shape says, not where the hand rests.
   */
  readEnd: ReadEnd | null;
}

/** A stroke's attachment as it stood before it was read as a segment (see {@link AttachSession.readEnd}). */
export interface ReadEnd {
  rungs: AttachRung[];
  index: number;
  choice: AttachChoice | null;
  ladder: AttachRung[] | null;
  heldLadder: AttachRung[] | null;
}

/** In-flight Select-tool gesture. A `move` drags every selected shape; `resize`/`rotate`
 *  act on a single shape. Previewed locally each move; committed as one undo entry on release. */
export interface XformDrag {
  mode: 'move' | 'resize' | 'rotate';
  /** Every selected shape for a move, the one grabbed shape for a resize/rotate. */
  ids: string[];
  /** Page-space transform at grab, per id: the space the gesture math and preview run in. */
  origs: Map<string, Transform>;
  /** Latest previewed page-space transform, per id (frame-local when stored or committed). */
  last: Map<string, Transform>;
  /** The stored (frame-local) transform at grab, per id: what undo and Escape restore, so
   *  an attached child keeps its parent binding. */
  localOrigs: Map<string, Transform>;
  /** Pointer position at grab (logical). */
  grab: Point;
  /** A move begun by a modifier-press on ink already selected: the mark to drop from the
   *  selection if the press turns out to be a tap ({@link selectDown}). Until the pointer
   *  travels, the move holds still, so a tap's tremor neither moves the ink nor cancels the tap. */
  tapDrops?: string[];
  /** Whether the pointer has travelled past a tap since the grab. Read only with {@link tapDrops}. */
  moved?: boolean;
  /** The page box over what a move holds, at grab: what ⌘ or Ctrl snaps by its edges. Taken the
   *  first time a snap is asked for. */
  grabBox?: { x: number; y: number; width: number; height: number } | null;
  /** A multi-shape group gesture (one page-space delta applied to every member and the
   *  group frame), vs. single-shape local-space math. */
  group?: boolean;
  /** The group frame's transform at grab; the delta is composed onto this each move. */
  frameOrig?: Transform;
  /** Which corner or side was grabbed (resize): the control the frame draws as held. */
  grip?: ResizeGrip;
  /** The one axis a side grip scales along; a corner scales both. */
  axis?: 'x' | 'y';
  /** The point opposite the grabbed one, in local space (resize): what a plain resize holds still. */
  oppLocal?: Point;
  /** That corner in page space at grab, the point the resize keeps pinned. */
  oppPage?: Point;
  /** How far off the grabbed corner the press landed (resize, page space): a rounded box
   *  wears its corner knob on its rounding, inside the corner it pulls. */
  slip?: Point;
  /** The grabbed corner in local space (resize): where it is measured from depends on
   *  which point the gesture is pinned to, so the offset is taken per move. */
  grabLocal?: Point;
  /** The shape's pivot in local space (resize): what Alt pins the gesture to instead. */
  pivotLocal?: Point;
  /** The point this gesture is actually turning or scaling about, in page space, as of the
   *  last move: the opposite corner, the pivot under Alt, or a rotation's centre. What the
   *  frame shows ({@link Selection.pivot}), so what is drawn is what the math used. */
  pivotAt?: Point;
  lockAspect?: boolean;
  /**
   * A ruler being resized: the sizes it had at grab, and how far apart the lengths it snaps
   * to under Shift, which steps a ruler's sizes rather than keeping its ratio
   * ({@link snappedFactors}). `null` on every other shape.
   */
  rulerSnap?: { len: number; depth: number; lenStep: number } | null;
  /**
   * A counter being resized: the scale it is drawn at now, and the step that scale snaps to.
   * A badge scales uniformly whatever is held; Shift lands it on a step ({@link snappedScale}).
   */
  counterSnap?: { scale: number; step: number } | null;
  /** While Shift holds the aspect: the resize factors to preserve the ratio of, captured
   *  when Shift was pressed, not at grab. Cleared on release so a re-press re-captures. */
  aspectBaseline?: { x: number; y: number };
  /** The previous move's unconstrained factors, so the aspect baseline is the state just
   *  before the Shift-affected move. */
  prevFree?: { x: number; y: number };
  /** Rotation center in page space at grab (rotate). */
  center?: Point;
  startAngle?: number;
}

/** A value easing from `from` to `to` over a fixed span, `at` being when it set off. Read
 *  through {@link fadeAt}; aimed somewhere new with {@link syncRing}. */
export interface Fade {
  from: number;
  to: number;
  at: number;
}

/** A grab on the selection's pivot dot: dragging moves it, a release that never travelled
 *  arms the ring around it instead ({@link ControllerState.pivotArmed}). */
export interface PivotDrag {
  /** The shape whose own pivot this moves, or null for a multi-selection's frame pivot. */
  id: string | null;
  grab: Point;
  moved: boolean;
  /** The pivot as stored at grab — the shape's, or the group frame's — so cancel and undo
   *  put back exactly what was there, including "never set". */
  orig: Point | null;
}

/** Which point of a shape a {@link SpanDrag} moves: an arrow's or a magnifier's ends, an
 *  arrow's bend, a callout's tail, a magnifier's size knobs, or a corner's rounding knobs. */
/** What a span drag pulls: an arrow's end or bend, a callout's tail, a magnifier's detail or
 *  lens moved (`a`, `b`) or sized (`detail`, `lens`), or one of a corner's rounding knobs. */
export type SpanPart = 'a' | 'b' | 'bend' | 'tail' | 'detail' | 'lens' | 'round-a' | 'round-b';

/** In-flight span drag: one of a selected arrow's handles being pulled. Its own gesture,
 *  not an {@link XformDrag}, because it rewrites `geometry`, not `transform`. */
export interface SpanDrag {
  id: string;
  part: SpanPart;
  /** The frame control pressed, which stays lit while it is dragged: a lens is sized from
   *  whichever of its corners or sides was taken hold of. */
  grip: SelectionControl;
  /** The shape as it stood at grab, its transform the page-space one. */
  base: Shape;
  /** A rounding knob's corner. */
  corner: number;
  /** Where the handle was grabbed, and whether the pointer has travelled far enough to
   *  mean it. A grab that never moves is a tap, which opens the marker picker. */
  grab: Point;
  moved: boolean;
  /** The arrow's page-space transform at grab; unchanged by the gesture. */
  world: Transform;
  /** The arrow's ends as drawn at grab (page space, anchors resolved). The bend is solved
   *  against these, since the curve is relative to the ends the renderer uses, which an
   *  anchor or a non-uniform scale moves off the stored pair. */
  page: { a: Point; b: Point };
  /** The stored geometry at grab, what undo and Escape restore. */
  orig: SegmentGeometry;
  /** The latest previewed stored geometry (committed on release). */
  last: SegmentGeometry;
  /** The style at grab and as last previewed: a size knob sets a magnifier's zoom, and a
   *  rounding knob a corner's radius. Written only by the parts that change it
   *  ({@link writesStyle}), so an end dragged never overwrites a peer's restyle. */
  origStyle: Style;
  lastStyle: Style;
  /** The kind of shape as last previewed, `base`'s at grab: a box rounded past a pill is
   *  an ellipse. */
  lastType: ShapeType;
}

/** What a crop writes onto an image: where its box is, what of the picture it shows, and
 *  its pivot where it has one of its own. `transform` is stored (frame-local) unless said. */
export interface CropPlacement {
  transform: Transform;
  geometry: ImageGeometry;
  pivot: Point | null;
}

/** In-flight drag in crop mode: a handle moving an edge of what is kept, or the picture
 *  slid under it (`pan`). Committed as one undo entry on release. */
export interface CropDrag {
  id: string;
  grip: ResizeGrip | 'pan';
  /** Where it was taken hold of, and whether the pointer has travelled far enough to mean it. */
  grab: Point;
  moved: boolean;
  /** The picture's frame at grab ({@link pictureFrame}), which the gesture runs in, and the
   *  kept part and the whole picture in it. */
  pose: Transform;
  kept: PictureRect;
  full: PictureRect;
  /** The image's page-space transform at grab, which its pivot is read through. */
  world: Transform;
  /** As stored at grab, what undo and Escape restore; and as last previewed. */
  orig: CropPlacement;
  last: CropPlacement;
}

/** A peer's previewed placement for one shape: its page-space transform, plus its span
 *  while an end is dragged (see {@link applyRemoteTransform}). */
export interface PreviewPlacement {
  transform: Transform;
  geometry?: Geometry;
}

/** In-flight rubber-band selection: start and current point (logical), and the selection
 *  to union into (empty unless additive). */
export interface Marquee {
  start: Point;
  cur: Point;
  base: string[];
}

export interface ControllerState {
  readonly scene: Scene;
  readonly hooks: ControllerHooks;
  readonly clock: Clock;
  tool: ToolId;
  palette: Style;
  seq: number;
  frameSeq: number;
  /** Frames minted here whose pose came from the ladder's remembered rect and that the
   *  world has not yet been heard on. Local and unpersisted: "this surface guessed" is
   *  untrue of the same frame reloaded (see {@link correctAnchor}). */
  readonly provisionalFrames: Set<string>;
  /** See {@link MARK_FITS}. */
  /** The colours this drawing offers ({@link ControllerHooks.palette}). */
  readonly offered: Palette;
  /** The ground where the drawing stores none ({@link ControllerHooks.ground}). */
  readonly groundDefault: Ground;
  readonly markFits: boolean;
  draft: Shape | null;
  strokePoints: Point[] | null;
  /** How many of {@link strokePoints} peers already hold: a provisional frame carries only
   *  the points past these. */
  strokeSent: number;
  strokeId: string | null;
  /** Milliseconds since stroke start per entry of {@link strokePoints}, kept alongside so
   *  the provisional frame never carries timing. Zipped in when the stroke commits. */
  strokeTimes: number[] | null;
  /** `performance.now()` at pen-down, the origin of the times above. */
  strokeStart: number;
  /** What the held stroke was read as, or null for one that is only itself. */
  snapped: Recognized | null;
  /** Whether the hold has been answered for the stroke as it stands. Separate from
   *  {@link snapped} because nothing is an answer too; otherwise the frame loop re-reads
   *  an unrecognizable stroke every frame. Cleared by the next move. */
  snapTried: boolean;
  /** Where the pen has been standing still within this stroke; see {@link StrokeStill}. */
  strokeStill: StrokeStill | null;
  /** The freehand strokes so far that are one mark; see {@link StrokeRun}. Ended by
   *  drawing elsewhere, waiting, or picking another tool. */
  run: StrokeRun | null;
  /** The ids a reading is out for ({@link readRun}), by identity, so a second hold in the
   *  same run supersedes the first rather than both landing. */
  reading: string[] | null;
  /** The stroke a hold has already asked about while it was in hand ({@link readHeld}), so
   *  the lift does not ask again. Cleared when the pen moves on. */
  heldRead: string | null;
  /** The word a hold has been answered with while the stroke is still in hand: shown as the
   *  draft over `ids`, the run's ink it stands for, which is not painted meanwhile. The lift
   *  commits it; a move withdraws it, the way a snapped shape is ({@link readRun}). */
  heldWord: { ids: string[]; text: string } | null;
  /** The highlighter's band in hand, once writing was found under it; see {@link Banding}. */
  band: Banding | null;
  /** The writing under a hovering pointer with the Highlighter armed, so the ladder can
   *  offer the element a band would land on before anything is drawn, and so the press
   *  itself needs no round trip. Cleared as soon as the pointer is off that writing. */
  bandAim: BandAim | null;
  /** Whether an aim ask is out. One at a time: a hover reports many positions a second. */
  bandAiming: boolean;
  dragStart: Point | null;
  /** The box ratio a drag under Shift keeps, captured when Shift was pressed rather than
   *  at the start: a box roughed out free-hand can be locked and then grown in proportion.
   *  Null whenever Shift is not holding one. */
  dragRatio: number | null;
  /** The Select tool's selected shape ids. */
  selectedIds: string[];
  /** The selection is what a tool placing on a tap just put down ({@link isTapPlace}): held,
   *  its frame shown, but its bar not opened, so the next tap places again rather than only
   *  closing it. A press on it opens the bar. */
  quietSelection: boolean;
  /** What a copy took, waiting to be put down; empty until something is copied. The
   *  drawing's own clipboard, not the machine's: a surface in a browser cannot read the
   *  system one without asking, and a copy here must work the same everywhere. */
  clipboard: CopiedShape[];
  /** How many times this clipboard has been pasted, so each paste lands a step further
   *  out. Reset by the next copy. */
  pastes: number;
  /** The look a style copy took, waiting to be worn by something else. Its own clipboard:
   *  copying a look must not throw away the marks that were copied. */
  styleClipboard: CopiedStyle | null;
  /**
   * The text node whose editor the surface has open, or null. The editor is a DOM element
   * the surface owns; this is the controller's knowledge of it, and it is what hides the
   * selection frame while a box is being typed into ({@link selectionForRender}) and what a
   * tool change closes ({@link ControllerHooks.closeTextEditor}).
   */
  textEditing: string | null;
  /** The mark under the pointer, outlined faintly so a press has something to aim at.
   *  Empty between marks and whenever the Select tool is not the one in hand. */
  hoverIds: string[];
  /** In-flight Select-tool transform gesture, or null. */
  xform: XformDrag | null;
  /** Whether the press that started the gesture in hand asked for a copy (Alt), read by
   *  {@link beginMove} alone: on a handle Alt means something else entirely. */
  duplicating: boolean;
  /** The copies a duplicating drag minted, so the release folds their birth into the
   *  move's undo entry and a cancel takes them away again. */
  dragBorn: string[] | null;
  /** In-flight arrow end / bend drag, or null. */
  spanDrag: SpanDrag | null;
  /** The selection-frame control under the pointer, or null: what lights before it is
   *  pressed ({@link hoverControl}). The one being dragged is read off the gesture. */
  hotControl: SelectionControl | null;
  /** The corner whose rounding knobs show: the one nearest the pointer when it was last
   *  over the selection. */
  roundCorner: number;
  /** Whether the pointer is over the selection or its controls, which shows the rounding
   *  knobs ({@link rounding}). */
  overSelection: boolean;
  /** How far the rounding knobs have faded in. */
  rounding: Fade;
  /** In-flight rubber-band selection, or null. */
  marquee: Marquee | null;
  /** The Comment tool's press, until its release says whether it pinned a point or marked
   *  out an area. */
  commentDrag: { start: Point; cur: Point; putAway?: boolean } | null;
  /** The note whose pin the press in hand landed on, until the pointer travels: let go of
   *  there, the press was a click on the pin, which opens its thread ({@link openNote}), or
   *  closes it where it was `open` when pressed. */
  pinPress: { id: string; at: Point; open: boolean } | null;
  /** The note whose thread is open: the one a click on its pin opened, for as long as it is
   *  the one thing held. Holding a note any other way opens nothing. */
  openNote: string | null;
  /** Who this surface resolves a held note's thread as ({@link Controller.setThreadAuthor}),
   *  or `null` before the surface has said. */
  threadAuthor: Author | null;
  /** Where the Comment tool asked for a thread, kept here for the surface's thread layer to
   *  open a composer on when the app took no {@link ControllerHooks.placeComment} of its own. */
  commentDraft: ThreadPlace | null;
  /** Where the Image tool asked for a picture, kept for a chooser of the page's when the app
   *  took no {@link ControllerHooks.pickImage} of its own ({@link Controller.pictureAsk}). */
  pictureAsk: PicturePlace | null;
  /** The image in crop mode, or null: held alone, its frame on the part of the picture it
   *  keeps. Ended by Enter, Escape, a press off the picture, a tool or a selection change. */
  cropId: string | null;
  /** In-flight drag in crop mode, or null. */
  cropDrag: CropDrag | null;
  /** The oriented bounding box of a multi-selection: a local `w×h` box placed by
   *  `transform`. Rebuilt as the upright AABB when the selection changes, then rotated and
   *  scaled in place by group gestures so it tracks the group. Null for 0–1 shapes. */
  groupFrame: {
    w: number;
    h: number;
    transform: Transform;
    pivot?: Point;
    /** Where the shapes under it stood when it was built or last posed, by id. The box
     *  stands while they do; anything that actually moves one rebuilds it upright, and
     *  nothing else needs to remember to ({@link groupFrameOf}). */
    poses: Map<string, Transform>;
  } | null;
  /** Whether the selection's pivot has been picked, which puts the rotation ring up
   *  around it. A pivot is pressed to arm it and pressed again to put the ring away;
   *  changing the selection puts it away too. */
  pivotArmed: boolean;
  /** Whether the pivot dot is out. It stays hidden, and takes no press, until the hand has
   *  been on the rotation arc: the last handle used was the arc, or the pointer rests there. */
  pivotShown: boolean;
  /** In-flight grab on the pivot dot, or null. */
  pivotDrag: PivotDrag | null;
  /** How much of the rotation ring is showing behind its arc, 0 the arc alone and 1 the
   *  whole circle. */
  ring: Fade;
  /** How far each frame control has grown under the hand, keyed by control: 1 fully, and
   *  absent once it is all the way back down. */
  grown: Map<SelectionControl, Fade>;
  /** Coalescing state for repeated edits to one selection — a slider dragged, an arrow key
   *  held — so a run of them folds into one undo entry ({@link recordOrFold}). */
  lastFoldEntry: UndoEntry | null;
  lastFoldAt: number;
  lastFoldKey: string;
  /** The Deleter's drag: what it has taken away so far, committed as it goes. */
  eraseGesture: Set<string> | null;
  /** Counter numbers the Deleter took in the current drag, to renumber survivors on up. */
  erasedCounterNs: number[];
  /** The Eraser's drag, or null; see {@link CarveGesture}. Nothing is written until release. */
  carve: CarveGesture | null;
  /** Where the Eraser or Deleter is (logical), shown as an indicator disc; `null` otherwise. */
  eraserAt: Point | null;
  /** What the local pointer has done. Fed on every gesture whatever the tool, so reaching
   *  for the laser mid-drag doesn't start it blind. */
  readonly localHistory: PointerHistory;
  /** Where the local pointer last was, so a gesture arriving without one (a cancel, a tool
   *  change mid-drag) can be closed where it is. */
  lastPoint: Point | null;
  /** Where the gesture in hand last snapped under ⌘ or Ctrl ({@link SnapGuides}), drawn as guide
   *  lines while it holds; `null` when it did not. */
  snapGuides: SnapGuides | null;
  /** When and onto what a gesture snaps ({@link Controller.setSnapping}). */
  snapping: SnapSettings;
  /** The lines a surface found in its picture, read when a gesture snaps
   *  ({@link Controller.setPictureLines}). */
  pictureLines: (() => SnapTargets | null) | null;
  /**
   * Which pointer this hand is being, or `null` for whatever the surface draws anyway.
   * Its own field, not a tool: pointing and drawing are two axes, and on a surface over
   * other apps being a pointer must not arm the drawing and take the screen away. The pointer's own
   * gestures are read only while the hand is up.
   */
  pointer: string | null;
  /** Whether the pointer is mid-press. Kept beside the history: "a button is down right
   *  now" is not something a fading streak can be asked. */
  pointerPressed: boolean;
  /** The chosen pointer's colour: the pen's, so tinting the palette tints the pointer. */
  localPointerColor: string;
  remoteProvisional: Map<string, StrokeProvisional>;
  /** Peers' in-flight drag-shape drafts, keyed by shape id. Rendered by {@link liveLayer};
   *  dropped on the gesture's `done` frame or the committed op. */
  remoteDrafts: Map<string, Shape>;
  remoteCursors: Map<string, RemotePointer>;
  /** Peers' in-flight placement previews: author → (shape id → placement). Substituted at
   *  render time ({@link shapesForRender}); dropped on `done` or the committed op. */
  remoteTransforms: Map<string, Map<string, PreviewPlacement>>;
  /** The ladder the app last resolved under the pointer, or `null` where nothing can be
   *  attached to. */
  ladder: AttachRung[] | null;
  /** The gesture in hand and what it will belong to, or before one, the offer for the next shape. */
  attach: AttachSession | null;
  /**
   * The rung the user said to use, or `null` while the default is only a guess. It
   * outlives the shape, the gesture, and the pointer leaving what it names; what carries
   * is its depth ({@link carriedRungIndex}). Annotating one window is many shapes, so
   * re-rolling the wheel per shape made it the price of every stroke. Ended by picking a
   * tool that places nothing.
   */
  attachChoice: AttachChoice | null;
  /** Where the pointer was when the ladder was last resolved (page coordinates), which
   *  {@link ATTACH_LEAVE_SLOP} is measured from. */
  attachAt: Point | null;
  /** When the pointer first left the chosen rung by more than the slop, or `null`. */
  attachLeftAt: number | null;
  /** The ladder the leave grace is holding back, for the one thing that overrules it: a wheel roll. */
  heldLadder: AttachRung[] | null;
  /** Whether what is over the surface is a pen or finger rather than a mouse. Presses and
   *  moves both keep it current, so a hovering pen is known to be one. */
  instrument: Instrument;
  /** Screen px per logical unit on this surface: how large the view draws the page. 1 until
   *  the surface says ({@link controlGrowth}). */
  viewScale: number;
  /** When the user last moved the ladder, which {@link ATTACH_LINGER_MS} runs from. */
  attachStepAt: number | null;
  /** When a pen was last over the surface, or `null` once stale ({@link ATTACH_HOVER_MS}).
   *  A pen out of range reports nothing, so this is the only tell. */
  penAt: number | null;
  /** Whether a rung nobody chose is guessed; see {@link setAttachAuto}. Both surfaces set
   *  it from the user's preference, which starts off. */
  attachAuto: boolean;
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  /** What {@link historyState} said when `onChange` last fired, so a change to the stacks
   *  after it is told ({@link noteHistory}). */
  toldHistory: number;
}

/**
 * How much the frame's controls and the hand's reach grow on this surface. They are sized in
 * logical units, which a view narrower than the page draws smaller than a pixel each: on a
 * phone, a handle's reach came out under half its size on a page-wide view, under a
 * fingertip that had not shrunk. Grown back to that size there, and never shrunk on a view
 * that draws the page larger.
 */
export function controlGrowth(ctl: ControllerState): number {
  const s = ctl.viewScale;
  return s > 0 && s < 1 ? 1 / s : 1;
}

export function createState(hooks: ControllerHooks): ControllerState {
  const offered = paletteOf(hooks.palette);
  const ctl: ControllerState = {
    scene: new Scene(),
    // Every notice remembers what it told about the stacks: an undo entry is recorded after
    // its commit has already notified, and nothing else would say Undo is now possible.
    hooks: {
      ...hooks,
      onChange: () => {
        ctl.toldHistory = historyState(ctl);
        hooks.onChange();
      },
    },
    clock: new Clock(hooks.author),
    tool: 'brush',
    palette: { ...DEFAULT_STYLE, color: offered.colors[0] ?? DEFAULT_STYLE.color },
    offered,
    groundDefault: groundOf(hooks.ground),
    seq: 0,
    frameSeq: 0,
    provisionalFrames: new Set<string>(),
    markFits: hooks.markFits ?? MARK_FITS,
    draft: null,
    strokePoints: null,
    strokeSent: 0,
    strokeId: null,
    strokeTimes: null,
    strokeStart: 0,
    snapped: null,
    snapTried: false,
    strokeStill: null,
    run: null,
    reading: null,
    heldRead: null,
    heldWord: null,
    band: null,
    bandAim: null,
    bandAiming: false,
    dragStart: null,
    dragRatio: null,
    selectedIds: [],
    quietSelection: false,
    clipboard: [],
    pastes: 0,
    styleClipboard: null,
    textEditing: null,
    hoverIds: [],
    xform: null,
    duplicating: false,
    dragBorn: null,
    spanDrag: null,
    pivotArmed: false,
    pivotShown: false,
    pivotDrag: null,
    ring: { from: 0, to: 0, at: 0 },
    grown: new Map<SelectionControl, Fade>(),
    hotControl: null,
    roundCorner: 0,
    overSelection: false,
    rounding: { from: 0, to: 0, at: 0 },
    marquee: null,
    commentDrag: null,
    pinPress: null,
    openNote: null,
    threadAuthor: null,
    commentDraft: null,
    pictureAsk: null,
    cropId: null,
    cropDrag: null,
    groupFrame: null,
    lastFoldEntry: null,
    lastFoldAt: 0,
    lastFoldKey: '',
    eraseGesture: null,
    erasedCounterNs: [],
    carve: null,
    eraserAt: null,
    localHistory: new PointerHistory(),
    lastPoint: null,
    snapGuides: null,
    snapping: { ...SNAP_DEFAULTS },
    pictureLines: null,
    pointer: null,
    pointerPressed: false,
    localPointerColor: offered.colors[0] ?? DEFAULT_STYLE.color,
    remoteProvisional: new Map<string, StrokeProvisional>(),
    remoteDrafts: new Map<string, Shape>(),
    remoteCursors: new Map<string, RemotePointer>(),
    remoteTransforms: new Map<string, Map<string, PreviewPlacement>>(),
    ladder: null,
    attach: null,
    attachChoice: null,
    attachAt: null,
    attachLeftAt: null,
    heldLadder: null,
    instrument: 'mouse',
    viewScale: 1,
    attachStepAt: null,
    penAt: null,
    attachAuto: true,
    undoStack: [],
    redoStack: [],
    toldHistory: 0,
  };
  return ctl;
}

/** What the stacks answer to Undo and Redo, as bits: 1 undo, 2 redo. */
export function historyState(ctl: ControllerState): number {
  return (ctl.undoStack.length > 0 ? 1 : 0) | (ctl.redoStack.length > 0 ? 2 : 0);
}

/** Notify if Undo or Redo turned possible or impossible since the last notice. Called
 *  wherever the stacks change without a notice following. */
export function noteHistory(ctl: ControllerState): void {
  if (historyState(ctl) !== ctl.toldHistory) ctl.hooks.onChange();
}

/** What the surface says of a kind of pointer, or the plain dot's. */
export function pointerStyleOf(ctl: ControllerState, kind: string | null): PointerStyle {
  return ctl.hooks.pointerStyle?.(kind) ?? builtinPointerStyle(kind);
}
