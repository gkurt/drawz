/**
 * What a surface hands the ink renderer besides its scene: the transient layer drawn over it
 * each frame, and the Select tool's frame in it. Painted by `crates/draw` (natively, and in a
 * page through `drawzee/web`); described here because the controller makes them.
 */
import type { Point, SegmentCurve, Shape } from '#src/model/shapes.ts';
import type { PointerHistory } from '#src/pointer/history.ts';
import type { StrokeProvisional } from '#src/sync/ops.ts';
import type { SourcePixels } from './ruler.ts';

/**
 * One live pointer to paint. What it looks like is not described here: a painter the surface
 * lends the renderer draws it from its history, and one nobody paints is the plain dot. This
 * layer maps logical coordinates onto the canvas.
 */
export interface LivePointer {
  /** Which pointer; its painter is found at paint time. */
  kind: string;
  /** Everything it has done, in logical coordinates on the local clock. */
  history: PointerHistory;
  /** How many seconds of that history its look reads (`PointerStyle.keepSecs`). */
  keepSecs: number;
  /** The instant to draw, on that clock. */
  atSecs: number;
  /** Where it is now. Separate from the history because the surface often has a fresher position than the last event. */
  x: number;
  y: number;
  /** The colour it was sent with; empty falls back to the pointer's own. */
  color: string;
  /** Whether the gesture alphabet is drawn around it (`PointerStyle.marks`). */
  marks?: boolean;
  /** For an app's own kind, the gestures its body says itself (`PointerStyle.articulated`). */
  articulated?: readonly string[];
  /** For an app's own kind, how far its body reaches, in points (`PointerStyle.clearance`). */
  clearance?: number;
  /** How big it is drawn, a multiple of its natural size; 1 when absent. For an app that sizes
   *  a pointer by something of its own, such as how far it has zoomed into another screen. */
  size?: number;
  /** A picture that is the pointer, drawn under whatever its painter draws: another machine's
   *  own arrow, for a pointer whose kind draws no body (`os`). Its marks keep clear of it. */
  picture?: PointerPicture | null;
  /** What it is over, in logical coordinates: another screen's picture, for a pointer that
   *  places itself against what it points at. The whole canvas when absent. */
  over?: { x: number; y: number; w: number; h: number } | null;
}

/** A picture drawn as a live pointer, its hotspot on the pointer's place. */
export interface PointerPicture {
  /** Where it comes from, as an image mark's `src`: decoded through the paint's `ImageCache`. */
  src: string;
  /** Its size at {@link LivePointer.size} 1, in canvas units. */
  width: number;
  height: number;
  /** The point on it that is the pointer's place, as fractions of its width and height. */
  hotspot: [number, number];
}

/** Everything transient (not part of the document) to draw over the scene this frame. */
export interface LiveLayer {
  /** The local in-progress shape, if any. A mosaic or spotlight draft is not one: it paints with the scene, which holds the ink a mosaic hides and the dim goes under. */
  draft?: Shape | null;
  /** Peers' in-progress drag-shape drafts. Mosaics and spotlights excluded, as above. */
  drafts?: Shape[];
  /** Provisional strokes being drawn (local echo and/or peers). */
  provisional?: StrokeProvisional[];
  /** The eraser indicator (logical center and radius), or null. */
  eraser?: { x: number; y: number; r: number } | null;
  /** Live pointers: peers' and, while the laser is out, this one's own. */
  pointers?: LivePointer[];
  /** The Select tool's transform frame, or null. */
  selection?: Selection | null;
  /** The mark under the pointer, outlined faintly: what a press would take hold of. */
  hover?: [Point, Point, Point, Point][];
  /** The line of a text node a hovering Highlighter would band, in page space, or null. */
  bandAim?: [Point, Point, Point, Point] | null;
  /** The in-flight rubber-band rectangle (page space), or null. */
  marquee?: { x: number; y: number; w: number; h: number } | null;
  /** The lines a mark being moved, resized or drawn under ⌘ or Ctrl snapped onto (page space),
   *  drawn across the whole surface; `null` on an axis that did not snap. */
  guides?: { x: number | null; y: number | null } | null;
  /**
   * The area a text box marked out on this surface covers while it is still empty: the box
   * being dragged out, or the one this surface has an editor open on. Feedback for whoever
   * is marking it out, so it is here rather than in the scene — a peer sees nothing until
   * the writing arrives, the same as for a tapped box.
   */
  marked?: Shape | null;
  /**
   * The straightedges this device has placed, the one in hand included. Transient, so they
   * paint here rather than with the scene: what the scene paints is what a
   * still export and a video export bake ({@link isTransientType}).
   */
  rulers?: Shape[];
  /**
   * What the source measures, for a ruler marked in its pixels ({@link SourcePixels}). Only
   * a surface can say, the logical page carrying no source dimensions; `null` or absent
   * leaves a ruler here able to read percent alone.
   */
  rulerSource?: SourcePixels | null;
  /** The image being cropped, or null. The selection frame is then the crop's. */
  crop?: CropGhost | null;
}

/**
 * An image in crop mode, as the layer shows it: the whole picture veiled outside the part it
 * keeps, so what a handle would bring back is in view. The kept part is the scene's to paint.
 */
export interface CropGhost {
  /** The image as it would be uncropped: its transform places the whole picture at
   *  `geometry.w` x `geometry.h`. */
  picture: Shape;
  /** The kept part's corners (TL, TR, BR, BL), in page space. */
  kept: [Point, Point, Point, Point];
}

/** A selected arrow's draggable handles: the frame it gets instead of a box (see {@link Selection.ends}). */
export interface SegmentEnds {
  /** The arrow's page-space ends. The guide between them follows {@link curve}. */
  span: [Point, Point];
  /** Whether each end offers a drag handle. An end pinned to a reference frame is placed by its anchor. */
  a: boolean;
  b: boolean;
  /** How the arrow bows, or null when straight. */
  curve: SegmentCurve | null;
  /** The curvature handle: the point halfway along the arrow that bends it. Null on an
   *  arrow run in right angles, which has no bow to give it. */
  bend: Point | null;
  /** Where an arrow run in right angles turns, which the guide follows; null otherwise. */
  bends: [Point, Point] | null;
}

/** A resize grip on the frame: a corner of the box by index (TL, TR, BR, BL), or the middle
 *  of a side (top, right, bottom, left), which scales along one axis only. */
export type ResizeGrip = 'corner0' | 'corner1' | 'corner2' | 'corner3' | 'side0' | 'side1' | 'side2' | 'side3';

/**
 * One control on the selection frame, named so the renderer can light the one under the
 * hand: a resize grip, the rotate or delete handle, or an arrow's ends and bend.
 */
export type SelectionControl =
  ResizeGrip | 'rotate' | 'pivot' | 'delete' | 'a' | 'b' | 'bend' | 'tail' | DetailGrip | 'round-a' | 'round-b';

/** A corner of a magnifier's detail, which sizes it and so sets the zoom. */
export type DetailGrip = 'detail0' | 'detail1' | 'detail2' | 'detail3';

/**
 * The handle that rounds a box's corner, after the webcam's: a stretch of the frame's own
 * line either side of the corner's knob, so it lies on the edges and on the shape's
 * rounding rather than standing off them. A knob on each end takes a drag.
 */
export interface RoundHandle {
  /** Which corner, as the frame's corners count them. */
  corner: number;
  /** That corner's knob, on the line. */
  knob: Point;
  /** The stretch of line, in page space: from the tip before the corner, through its knob,
   *  to the tip after it. */
  path: Point[];
  /** The knobs: before the corner (`round-a`), then after it (`round-b`). */
  tips: [Point, Point];
  /** How far it has faded in, 0 to 1: it shows while the pointer is over what it rounds. */
  reveal: number;
}

/** A magnifier's detail as its frame shows it: its box, its line where that is rounded,
 *  where its corner knobs sit, and whether they are drawn. */
export interface InnerFrame {
  corners: [Point, Point, Point, Point];
  line: Point[] | null;
  knobs: [Point, Point, Point, Point] | null;
  handles: boolean;
}

/** The circle a selection is turned on, about its pivot. Only a stretch of it is drawn at
 *  rest — a whole ring around every selection is a lot of chrome for something only
 *  sometimes wanted — and the whole of it once the pivot has been picked. */
export interface SpinRing {
  /** Radius about the frame's pivot, in logical units. */
  r: number;
  /** The angle (radians, page space) the drawn arc is centred on: the shape's far side. */
  at: number;
  /** Half the arc's sweep (radians). Held to a roughly constant length along the ring, so
   *  a big shape gets a narrow sector rather than a sweep the size of the shape. */
  half: number;
  /** Whether the pivot has been picked, which makes the whole circle answer a press, not
   *  just the arc. */
  full: boolean;
  /** How much of the rest of the circle is showing behind the arc, 0 to 1: up while the
   *  pointer rests on the arc or the pivot is picked, eased both ways. */
  reveal: number;
}

/** The Select tool's on-canvas frame. `corners` is the frame box (TL, TR, BR, BL) in logical coords; the renderer places handle glyphs in screen space. */
export interface Selection {
  corners: [Point, Point, Point, Point];
  /** Whether to draw the corner resize handles (single, resizable selection only). */
  handles: boolean;
  /** Whether to draw the side handles too: only on a box long enough on both sides that a
   *  pill in the middle of each stays clear of the corners. */
  sides: boolean;
  /** Delete handle position, or null where deleting is not on offer: with a drawing tool
   *  in hand the frame is for adjusting what was just placed, and a handle by the ink is a
   *  press away from the next stroke. */
  del: Point | null;
  /** Per-shape highlight outlines for a multi-selection; empty for a single one. */
  outlines: [Point, Point, Point, Point][];
  /** A single selected arrow's ends and bend, or null. When set the frame is the segment: no box, no corner or rotate handles, since an arrow is placed by its ends. */
  ends: SegmentEnds | null;
  /** The control the hand is on: the one under the pointer, or the one being dragged. A
   *  control that takes a press says so before it is pressed. */
  hot: SelectionControl | null;
  /** Whether {@link hot} is being dragged rather than hovered. */
  held: boolean;
  /** How far each control has grown under the hand, 0 to 1, eased both ways; absent is a
   *  control at rest. {@link hot} says which one is on offer, this says how far it has
   *  got there, and one just left is on its way back down. */
  grown: Partial<Record<SelectionControl, number>>;
  /** What the selection turns and scales about, or null where no transform is offered. */
  pivot: Point | null;
  /** Whether the dot is drawn, and so takes a press — to move the pivot, or to open the
   *  ring out: a control on screen answers the press it invites, and one that answers none
   *  is not drawn. False where no transform is offered at all, on an arrow, which has no
   *  pivot, and on a counter, whose pivot is not the user's to move. */
  pivotGrab: boolean;
  /** Where a selected callout's tail points, which takes a drag; null for anything else. */
  tail: Point | null;
  /** The frame's line where it is not the corners' box: a rounded box's, round its corners. */
  line: Point[] | null;
  /** Where the corner knobs sit where that is not on the corners: on a rounded box's line. */
  knobs: [Point, Point, Point, Point] | null;
  /** A selected magnifier's detail, framed inside the selection; null for anything else. */
  inner: InnerFrame | null;
  /** The knobs rounding a selected box's corner; null where it has none to round, or is
   *  too small for them to stand clear of its corners. */
  round: RoundHandle | null;
  /** The ring a turn is taken hold of on, or null where no transform is offered. Rotation
   *  is reached through it, so there is no handle standing off the box for it. */
  spin: SpinRing | null;
  /** The point the gesture in flight is pinned to, or null between gestures. A resize
   *  normally holds the opposite corner and holds the pivot while Alt is down, so where it
   *  is pinned is worth showing rather than remembering. */
  pinned: Point | null;
}

/** Where a shape may be painted, in logical page coordinates. An empty list means the target is covered outright. */
export type ShapeClip = { x: number; y: number; w: number; h: number }[];
