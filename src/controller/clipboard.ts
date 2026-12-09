import type { MarkDraft } from '#src/mark.ts';
// Taking a copy of the selection, and putting copies down again.
import type { SceneDocument } from '#src/model/document.ts';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import { multiply, translation } from '#src/model/matrix.ts';
import { Scene } from '#src/model/scene.ts';
import { comparePaint, type CounterGeometry, type Point, type Shape } from '#src/model/shapes.ts';
import { bounds, obbCorners } from '#src/render/geometry.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { union } from './arrange.ts';
import { commit, documentPuts, nextId, nextZs, putOf } from './commit.ts';
import { type HeldUnit, newGroup, unitHomeOps } from './frames.ts';
import { record, tag } from './history.ts';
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
  const nudge = COPY_NUDGE * ctl.pastes;
  return place(ctl, ctl.clipboard, nudge, nudge);
}

/** Put the clipboard down exactly where it was copied from, with no step: what a copy is
 *  for when the point is the position — the same mark on the next picture, over the thing
 *  it was measured against. */
export function pasteInPlace(ctl: ControllerState): string[] {
  if (ctl.clipboard.length === 0) return [];
  return place(ctl, ctl.clipboard, 0, 0);
}

/** Copy the selection and take hold of the copies where they stand, for a drag that leaves
 *  the original behind (Alt). No step: the gesture about to run is what moves them. */
export function duplicateInPlace(ctl: ControllerState): string[] {
  const copies = copiesOf(ctl, getSelectedIds(ctl));
  if (copies.length === 0) return [];
  return place(ctl, copies, 0, 0);
}

/**
 * Put another drawing's marks down in this one, centred on `at` and held as a paste is:
 * where a drawing kept in a file lands when it is dropped or pasted. Its marks only, at
 * their place on its page; its windows, threads and ground stay its own.
 */
export function insertDocument(ctl: ControllerState, doc: SceneDocument, at: Point): string[] {
  const scene = new Scene();
  let c = 0;
  scene.applyBatch(documentPuts(doc, () => ({ c: ++c, a: '' })).batch);
  return land(
    ctl,
    scene.resolvedShapes().filter((s) => s.type !== 'note'),
    at,
  );
}

/** Marks to put down together: a mark, or a group of them, which lands as one. */
export type MarkItem = MarkDraft | MarkGroup;

/** Marks that land grouped, as a group drawn and grouped by hand would be. */
export interface MarkGroup {
  group: MarkItem[];
}

/**
 * Put drafted marks down, in the order given, centred on `at` and held as a paste is, each
 * {@link MarkGroup} a group, nested as given; all of it one undo: what a picture read into
 * marks lands as. A group of fewer than two things is no group.
 */
export function insertMarks(ctl: ControllerState, items: MarkItem[], at: Point): string[] {
  const leaves: MarkDraft[] = [];
  const flatten = (list: MarkItem[]): void => {
    for (const item of list) {
      if ('group' in item) flatten(item.group);
      else leaves.push(item);
    }
  };
  flatten(items);
  const ids = land(
    ctl,
    leaves.map((d, i) => ({
      id: `draft:${i}`,
      type: d.type,
      transform: d.transform,
      geometry: d.geometry,
      style: d.style,
      z: '',
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
    })),
    at,
  );
  if (ids.length === 0) return ids;
  // The groups go into the entry the marks made, so one undo takes back the lot.
  const entry = ctl.undoStack.at(-1);
  let next = 0;
  const grouped = (list: MarkItem[]): HeldUnit[] =>
    list.flatMap((item): HeldUnit[] => {
      if (!('group' in item)) return [{ kind: 'shape', id: ids[next++]!, parent: null }];
      const units = grouped(item.group);
      if (units.length < 2) return units;
      const corners = units
        .flatMap((u) => (u.kind === 'frame' ? ctl.scene.shapesUnder(u.id) : [u.id]))
        .flatMap((id) => {
          const shape = ctl.scene.resolvedShape(id);
          return shape ? obbCorners(shape) : [];
        });
      const id = newGroup(ctl, corners, null);
      const { ops, undo } = unitHomeOps(ctl, units, id, GROUP_INHERITANCE);
      commit(ctl, ops);
      for (const patch of undo) if (patch.kind !== 'app') tag(ctl, patch, patch.next);
      entry?.push(...undo);
      return [{ kind: 'frame', id, parent: null }];
    });
  grouped(items);
  setSelection(ctl, ids);
  ctl.hooks.onChange();
  return ids;
}

/** Page-space `shapes` put down as new ones, centred on `at`. */
function land(ctl: ControllerState, shapes: Shape[], at: Point): string[] {
  if (shapes.length === 0) return [];
  const box = union(shapes.map(bounds));
  const copies = shapes.map((page) => ({ stored: { ...page, parentId: null }, page }));
  return place(ctl, copies, at.x - (box.minX + box.maxX) / 2, at.y - (box.minY + box.maxY) / 2);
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
  return place(ctl, copies, COPY_NUDGE, COPY_NUDGE);
}

/**
 * Mint `copies` as new shapes `nudge` away, as one undoable action, and hand the selection
 * to them: what was just put down is what the next gesture acts on.
 *
 * A copy keeps the window it was attached to, so a duplicated mark still travels with what
 * it annotates, but not its pinned ends — an anchored endpoint resolves to the anchor and
 * would drag the copy back onto the original.
 */
function place(ctl: ControllerState, copies: CopiedShape[], dx: number, dy: number): string[] {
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
      transform: multiply(translation(dx, dy), from.transform),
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
