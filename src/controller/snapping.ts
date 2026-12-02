import type { Point, Shape } from '#src/model/shapes.ts';
/**
 * ⌘ or Ctrl's pull on a mark being moved, resized or drawn: its edges onto the lines around it —
 * the other marks' boxes, the elements the attachment ladder offers under it
 * ({@link ControllerHooks.ladderAt}), and whatever lines are known beyond those
 * ({@link ControllerHooks.snapLines}, and those a surface found in its picture). Which of
 * them, how near and when are the app's to say ({@link SnapSettings}). The same
 * primitive a crop frame snaps with (`model/snap.ts`), in page space, with the line it pulled
 * onto drawn while it holds ({@link SnapGuides}).
 */
import { mergeTargets, rectTargets, snapRect, type SnapTargets } from '#src/model/snap.ts';
import { bounds } from '#src/render/geometry.ts';
import { controlGrowth, type ControllerState } from './state.ts';

/**
 * How a surface snaps ({@link Controller.setSnapping}).
 */
export interface SnapSettings {
  /** When an edge is pulled onto a line: while ⌘ (Ctrl off a Mac) is held, the default;
   *  `always`, with ⌘ held letting the mark go free; or `never`. */
  when: 'held' | 'always' | 'never';
  /** How close (logical units, at a view as wide as the page) an edge must come to a line to
   *  be pulled onto it. 4 by default, the crop frames' reach: 0.004 of a source's width,
   *  near enough that a mark placed by eye is never yanked somewhere it was not going. */
  reach: number;
  /** Onto the boxes of the other marks. */
  marks: boolean;
  /** Onto the elements the attachment ladder offers under the gesture. */
  ladder: boolean;
  /** Onto the lines the app offers ({@link ControllerHooks.snapLines}) and the ones a surface
   *  found in its picture ({@link Controller.setPictureLines}). */
  lines: boolean;
}

export const SNAP_DEFAULTS: Readonly<SnapSettings> = { when: 'held', reach: 4, marks: true, ladder: true, lines: true };

/** Whether a gesture snaps, with ⌘ held or not. */
export function snaps(ctl: ControllerState, held: boolean): boolean {
  const { when } = ctl.snapping;
  return when === 'always' ? !held : when === 'held' && held;
}

/** The lines a snap engaged on, in page space, `null` on an axis that did not. */
export interface SnapGuides {
  x: number | null;
  y: number | null;
}

/** The pull's reach on this surface: grown on a view narrower than the page, as the hand's
 *  other reaches are, so it is no harder to land on a phone. */
function reach(ctl: ControllerState): number {
  return ctl.snapping.reach * controlGrowth(ctl);
}

/** A page box as the snap primitive's rect. */
function rectOf(b: { minX: number; minY: number; maxX: number; maxY: number }) {
  return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY };
}

/** The box over `shapes`, in page space, or `null` for none. */
export function boxOver(shapes: readonly Shape[]): { x: number; y: number; width: number; height: number } | null {
  if (shapes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const shape of shapes) {
    const b = bounds(shape);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  return rectOf({ minX, minY, maxX, maxY });
}

/**
 * What a gesture snaps onto near the page points given: every mark but the ones in hand, and
 * the elements under those points. A mark rung is left out of the ladder: it stands for ink,
 * which the marks already give, and may be the ink being moved.
 */
function targets(ctl: ControllerState, held: ReadonlySet<string>, near: readonly Point[]): SnapTargets {
  const parts: SnapTargets[] = [];
  const to = ctl.snapping;
  if (to.marks) {
    for (const shape of [...ctl.scene.resolvedShapes(), ...ctl.scene.resolvedTransients()])
      if (!held.has(shape.id)) parts.push(rectTargets(rectOf(bounds(shape))));
  }
  if (to.ladder) {
    for (const at of near) {
      for (const rung of ctl.hooks.ladderAt?.(at.x, at.y) ?? []) {
        if (rung.kind === 'mark') continue;
        const { x, y, w, h } = rung.rect;
        parts.push(rectTargets({ x, y, width: w, height: h }));
      }
    }
  }
  if (to.lines) {
    const lines = ctl.hooks.snapLines?.();
    if (lines) parts.push(lines);
    const picture = ctl.pictureLines?.();
    if (picture) parts.push(picture);
  }
  return mergeTargets(...parts);
}

/**
 * Where a box moved by `(dx, dy)` lands under ⌘ or Ctrl: moved on by the least that puts one of its
 * edges on a line, each axis by itself, and only along the axes it is free to move on (a move
 * held to an axis keeps to it). Returns the move, and says where it caught.
 */
export function snapMove(
  ctl: ControllerState,
  held: ReadonlySet<string>,
  box: { x: number; y: number; width: number; height: number },
  dx: number,
  dy: number,
  free: { x: boolean; y: boolean },
): { dx: number; dy: number } {
  const moved = { ...box, x: box.x + dx, y: box.y + dy };
  const corners = [
    { x: moved.x, y: moved.y },
    { x: moved.x + moved.width, y: moved.y + moved.height },
  ];
  const got = snapRect(
    targets(ctl, held, [...corners, ctl.lastPoint ?? corners[0]!]),
    moved,
    { left: free.x, right: free.x, top: free.y, bottom: free.y },
    { threshold: reach(ctl), bounds: false },
  );
  ctl.snapGuides = { x: got.guideX, y: got.guideY };
  return { dx: dx + got.rect.x - moved.x, dy: dy + got.rect.y - moved.y };
}

/**
 * A point being dragged — the corner or side a resize holds, the far corner of a box being
 * drawn — under ⌘ or Ctrl: onto the nearest line on each axis it moves along, whichever way the
 * line faces. Says where it caught.
 */
export function snapPoint(
  ctl: ControllerState,
  held: ReadonlySet<string>,
  p: Point,
  free: { x: boolean; y: boolean } = { x: true, y: true },
): Point {
  const got = snapRect(
    targets(ctl, held, [p]),
    { x: p.x, y: p.y, width: 0, height: 0 },
    { left: free.x, right: free.x, top: free.y, bottom: free.y },
    { threshold: reach(ctl), bounds: false },
  );
  ctl.snapGuides = { x: got.guideX, y: got.guideY };
  return { ...p, x: got.rect.x, y: got.rect.y };
}
