import { cmdOrCtrlHeld } from "./chord.ts";
import type { DragMods } from "../controller/place.ts";

/** What the keyboard is saying while a gesture runs. Which key snaps differs by platform,
 *  so all three surfaces read it from here. */
export interface GestureMods extends DragMods {
  fromPivot: boolean;
}

/**
 * The modifiers a drawing or transform gesture reads, as other drawing tools read them: Shift
 * constrains (keeps the ratio of the box in hand, holds a move to an axis, steps an angle or a
 * size), ⌘ on a Mac and Ctrl elsewhere snaps an edge onto a line, and Alt scales about the
 * pivot instead of the opposite corner. Shift held from the press draws a square, having no
 * ratio to keep yet.
 */
export function gestureMods(e: {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): GestureMods {
  return { aspect: e.shiftKey, snap: cmdOrCtrlHeld(e), fromPivot: e.altKey };
}
