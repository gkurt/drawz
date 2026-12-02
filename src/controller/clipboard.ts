import { GROUP_INHERITANCE } from '#src/model/frames.ts';
// Taking a copy of the selection, and putting copies down again.
import { multiply, translation } from '#src/model/matrix.ts';
import { comparePaint, type CounterGeometry, type Shape } from '#src/model/shapes.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { commit, nextId, nextZs, putOf } from './commit.ts';
import { record } from './history.ts';
import { type CopiedParam, lookOf, wearLook } from './params.ts';
import { nextCounterN } from './place.ts';
import { setTool } from './pointer.ts';
import { getSelectedIds, setSelection } from './select.ts';
import type { ControllerState } from './state.ts';

/** How far a copy lands from what it was copied from (logical), on both axes. Enough to
 *  read as a second thing at any size, and repeated pastes walk it. */
export const COPY_NUDGE = 12;

/**
 * One shape taken out of the scene, in both the forms a copy of it could need: `stored` is
 * the record as it is kept (a frame-local transform while it has a parent), `page` the same
 * shape resolved to page space. Which one lands is decided when it lands, not here — the
 * window a copy was taken from may be gone by then.
 */
export interface CopiedShape {
  stored: Shape;
  page: Shape;
}

/** The selection as copies, in paint order, pruned of ids the scene no longer holds. */
export function copiesOf(ctl: ControllerState, ids: string[]): CopiedShape[] {
  const copies: CopiedShape[] = [];
  for (const id of ids) {
    const stored = ctl.scene.get(id);
    const page = ctl.scene.resolvedShape(id);
    // A note is where a conversation stands, and a copy of it would be a second pin on the
    // same thread.
    if (!stored || !page || stored.type === 'note') continue;
    copies.push({ stored: structuredClone(stored), page: structuredClone(page) });
  }
  return copies.sort((p, q) => comparePaint(p.stored, q.stored));
}

/** Take the selection onto the drawing's clipboard. Returns how many shapes it now holds;
 *  a copy of nothing leaves what was there, the way every clipboard does. */
export function copySelection(ctl: ControllerState): number {
  const copies = copiesOf(ctl, getSelectedIds(ctl));
  if (copies.length === 0) return 0;
  ctl.clipboard = copies;
  ctl.pastes = 0;
  return copies.length;
}

/** Whether a paste would put anything down. */
export function canPaste(ctl: ControllerState): boolean {
  return ctl.clipboard.length > 0;
}

/** Put the clipboard down, each paste a step further from the last so a repeat stacks
 *  visibly rather than on the spot. Returns the new ids. */
export function paste(ctl: ControllerState): string[] {
  if (ctl.clipboard.length === 0) return [];
  ctl.pastes += 1;
  return place(ctl, ctl.clipboard, COPY_NUDGE * ctl.pastes);
}

/** Put the clipboard down exactly where it was copied from, with no step: what a copy is
 *  for when the point is the position — the same mark on the next picture, over the thing
 *  it was measured against. */
export function pasteInPlace(ctl: ControllerState): string[] {
  if (ctl.clipboard.length === 0) return [];
  return place(ctl, ctl.clipboard, 0);
}

/** Copy the selection and take hold of the copies where they stand, for a drag that leaves
 *  the original behind (Alt). No step: the gesture about to run is what moves them. */
export function duplicateInPlace(ctl: ControllerState): string[] {
  const copies = copiesOf(ctl, getSelectedIds(ctl));
  if (copies.length === 0) return [];
  return place(ctl, copies, 0);
}

/** What a style copy holds: every parameter of the copied shape's look, so a paste gives a
 *  shape of any type whatever of it that type has. */
export type CopiedStyle = CopiedParam[];

/** Take the look of what is held: the first selected shape's, so a mixed selection copies
 *  the one on top of the stack rather than nothing. Returns whether it took one. */
export function copyStyle(ctl: ControllerState): boolean {
  const ids = getSelectedIds(ctl);
  const shape = ids.length > 0 ? ctl.scene.get(ids[0]!) : null;
  if (!shape) return false;
  ctl.styleClipboard = lookOf(shape);
  return true;
}

/** Whether a style paste would change anything. */
export function canPasteStyle(ctl: ControllerState): boolean {
  return ctl.styleClipboard !== null && ctl.selectedIds.length > 0;
}

/** Wear the copied look, as one undoable action. */
export function pasteStyle(ctl: ControllerState): boolean {
  const style = ctl.styleClipboard;
  if (!style || getSelectedIds(ctl).length === 0) return false;
  wearLook(ctl, style);
  return true;
}

/** Copy the selection and put it down in one act, leaving the clipboard alone: a duplicate
 *  is not a copy, and taking one must not throw away what was copied earlier. */
export function duplicateSelection(ctl: ControllerState): string[] {
  const copies = copiesOf(ctl, getSelectedIds(ctl));
  if (copies.length === 0) return [];
  return place(ctl, copies, COPY_NUDGE);
}

/**
 * Mint `copies` as new shapes `nudge` away, as one undoable action, and hand the selection
 * to them: what was just put down is what the next gesture acts on.
 *
 * A copy keeps the window it was attached to, so a duplicated mark still travels with what
 * it annotates, but not its pinned ends — an anchored endpoint resolves to the anchor and
 * would drag the copy back onto the original.
 */
function place(ctl: ControllerState, copies: CopiedShape[], nudge: number): string[] {
  const zs = nextZs(ctl, copies.length);
  const batch: OpBatch = [];
  const ids: string[] = [];
  let counter = nextCounterN(ctl);
  copies.forEach((copy, i) => {
    const home = copy.stored.parentId;
    const frame = home === null ? null : ctl.scene.getFrame(home);
    const keeps = home !== null && !!frame && !frame.deleted;
    const from = keeps ? copy.stored : copy.page;
    const shape: Shape = {
      ...structuredClone(from),
      id: nextId(ctl),
      z: zs[i]!,
      parentId: keeps ? home : null,
      transformInheritance: keeps ? copy.stored.transformInheritance : GROUP_INHERITANCE,
      anchors: null,
      transform: multiply(translation(nudge, nudge), from.transform),
      deleted: false,
    };
    // Two badges reading the same number is a drawing that cannot be talked about.
    if (shape.type === 'counter') {
      shape.geometry = { ...(shape.geometry as CounterGeometry), n: counter };
      counter += 1;
    }
    batch.push(putOf(ctl, shape, false));
    ids.push(shape.id);
  });
  // Nothing here is a gesture, so the run of strokes that was going is over.
  ctl.run = null;
  ctl.redoStack = [];
  commit(ctl, batch);
  record(
    ctl,
    ids.map((id) => ({ id, prev: { deleted: true }, next: { deleted: false } })),
  );
  // Same reasoning as `selectAll`: shapes are handed over to be acted on, and only the
  // Select tool can act on them.
  if (ctl.tool !== 'select') setTool(ctl, 'select');
  setSelection(ctl, ids);
  ctl.hooks.onChange();
  return ids;
}
