import type { PointerHistory } from './history.ts';

/**
 * What the engine needs to know of a kind of pointer to keep and redraw it. What it looks
 * like is a painter's ({@link ControllerHooks.pointerStyle}); without one every pointer is
 * the renderer's plain dot.
 */
export interface PointerStyle {
  /** The id it is drawn as: an unknown kind may answer with the one that stands in for it. */
  id: string;
  /** How many seconds of history its look reads, the rest trimmed. */
  keepSecs: number;
  /** Whether it still moves at `secs` with no new input, such as a trail fading out. */
  animating(history: PointerHistory, secs: number): boolean;
  /** Whether the gesture alphabet is drawn around it: a ripple for a press, a caret for the
   *  wheel, a halo for a held modifier. Off for a pen on a drawing; on for a presenter. */
  marks?: boolean;
  /**
   * For an app's own kind, which the app paints: the gestures its body says itself
   * (`press.primary`, `press.secondary`, `press.middle`, `scroll`, `modifier`), so its marks
   * leave those to it. drawzee's kinds know their own.
   */
  articulated?: readonly string[];
  /**
   * For an app's own kind: how far its body reaches from the hotspot, in points at a pointer
   * size of 1, so its marks keep clear of it. Absent, they clear its picture, or the arrow.
   */
  clearance?: number;
}

/**
 * How far behind a remote pointer is drawn, so there is always a later sample to interpolate
 * toward: about a 60Hz frame plus jitter. Only for a pointer that crossed a network.
 */
export const REMOTE_BEHIND_SECS = 0.06;

/** The plain dot's: a still body, with just enough history to draw a remote one smoothed. */
export function plainPointer(kind: string | null): PointerStyle {
  return { id: kind ?? '', keepSecs: REMOTE_BEHIND_SECS * 4, animating: () => false };
}
