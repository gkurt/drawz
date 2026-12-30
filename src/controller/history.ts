import type { Stamp } from '#src/model/clock.ts';
import type { FrameRect, ReferenceFrameFields } from '#src/model/frames.ts';
import type { GroundFields } from '#src/model/ground.ts';
import { translation } from '#src/model/matrix.ts';
import type { CounterGeometry, NoteGeometry, Point, Shape, ShapeFields } from '#src/model/shapes.ts';
import type { ThreadFields } from '#src/model/threads.ts';
import { hitTest } from '#src/render/geometry.ts';
import { bandsOnText } from '#src/render/text-range.ts';
import type { OpBatch, PutOp } from '#src/sync/ops.ts';
import { commit, deletePut } from './commit.ts';
import { setSelection } from './select.ts';
import { type AppPatch, controlGrowth, type ControllerState, type FieldPatch, noteHistory, type UndoEntry } from './state.ts';

/** The Deleter's hit tolerance in logical units (also its indicator disc's radius). */
export const ERASE_TOL = 6;

// The entry changes stacks before its patches commit, so the commit's notice tells the new
// Undo and Redo; a patch a peer has since overwritten commits nothing, and the stacks moved anyway.
export function undo(ctl: ControllerState): void {
  const entry = ctl.undoStack.pop();
  if (!entry) return;
  ctl.redoStack.push(entry);
  applyPatches(ctl, entry, 'prev');
  noteHistory(ctl);
}

export function redo(ctl: ControllerState): void {
  const entry = ctl.redoStack.pop();
  if (!entry) return;
  ctl.undoStack.push(entry);
  applyPatches(ctl, entry, 'next');
  noteHistory(ctl);
}

/**
 * Apply an action's patches in one direction (undo → `prev`, redo → `next`). Undo is a
 * new authored write with fresh stamps, which keeps it convergent, so each field is
 * written only while the scene still holds the stamp this action put there, or one this
 * author wrote since: my undo reverts my work, never a peer's later edit. An own later
 * stamp is always an undo further up the stack (entries go in order, and every own write
 * to a shape is recorded), so undoing a stroke after undoing its erasure still removes it.
 * Whatever is written is re-tagged so the opposite direction can make the same check.
 */
export function applyPatches(ctl: ControllerState, patches: UndoEntry, dir: 'prev' | 'next'): void {
  const batch: OpBatch = [];
  const applied: RecordPatch[] = [];
  const apps: AppPatch[] = [];
  for (const patch of patches) {
    if (patch.kind === 'app') {
      apps.push(patch);
      continue;
    }
    const fields = (dir === 'prev' ? patch.prev : patch.next) as Record<string, unknown>;
    const wrote: Record<string, Stamp | undefined> = patch.wrote ?? {};
    const keep: Record<string, unknown> = {};
    let any = false;
    for (const key of Object.keys(fields)) {
      const mine = wrote[key];
      const now = stampNow(ctl, patch, key);
      if (mine && now && now.a !== ctl.hooks.author && (mine.c !== now.c || mine.a !== now.a)) continue;

      keep[key] = fields[key];
      any = true;
    }
    if (!any) continue;
    batch.push(patchPut(patch, ctl.clock.tick(), keep));
    applied.push(patch);
  }
  if (batch.length > 0) {
    commit(ctl, batch);
    for (const patch of applied) tag(ctl, patch, dir === 'prev' ? patch.prev : patch.next);
  }
  // The app's own state is the app's: it is put back as the app says, whoever wrote since.
  for (const app of apps) (dir === 'prev' ? app.undo : app.redo)();
}

/** A patch on a record of the scene: every kind but the app's own. */
type RecordPatch = Exclude<FieldPatch, AppPatch>;

/** The put that writes `fields` onto the record `patch` is about. */
function patchPut(patch: RecordPatch, stamp: Stamp, fields: Record<string, unknown>): PutOp {
  switch (patch.kind) {
    case 'frame':
      return { kind: 'frame', id: patch.id, stamp, fields: fields };
    case 'thread':
      return { kind: 'thread', id: patch.id, stamp, fields: fields };
    case 'ground':
      return { kind: 'ground', id: patch.id, stamp, fields: fields };
    case 'shape':
    case undefined:
    default:
      return { id: patch.id, stamp, fields: fields };
  }
}

/** Push one undoable action, tagging each patch with what it wrote. Called after the ops
 *  are committed, so the scene already holds the stamps — and the commit's notice has gone
 *  out before Undo was possible. A new action is what takes Redo away: never a press, which
 *  may only select or look. */
export function record(ctl: ControllerState, patches: UndoEntry): void {
  for (const patch of patches) if (patch.kind !== 'app') tag(ctl, patch, patch.next);
  ctl.undoStack.push(patches);
  ctl.redoStack = [];
  noteHistory(ctl);
}

/** Edits to one selection within this many ms of each other fold into one undo entry, so a
 *  slider dragged or an arrow key held is one action to take back. */
const FOLD_MS = 350;

/**
 * Record `undo`, or fold it into the entry the last one made: keep that entry's `prev` and
 * advance its `next`. `key` names what is being repeated (the verb and what it acts on) —
 * a different selection, a different verb, a pause, or anything else recorded since starts
 * a fresh entry.
 */
export function recordOrFold(ctl: ControllerState, undo: UndoEntry, key: string): void {
  const now = performance.now();
  const top = ctl.undoStack[ctl.undoStack.length - 1];
  const folds =
    !!ctl.lastFoldEntry &&
    top === ctl.lastFoldEntry &&
    key === ctl.lastFoldKey &&
    now - ctl.lastFoldAt < FOLD_MS &&
    top.length === undo.length;
  if (folds) {
    // Including the stamps, or the next undo would mistake its own later write for a peer's.
    for (let i = 0; i < top.length; i++) {
      const [kept, made] = [top[i]!, undo[i]!];
      if (kept.kind === 'app' || made.kind === 'app') {
        // Taken back to before the first, made again as the last.
        if (kept.kind === 'app' && made.kind === 'app') kept.redo = made.redo;
        continue;
      }
      Object.assign(kept, { next: made.next });
      tag(ctl, kept, kept.next);
    }
  } else {
    record(ctl, undo);
    ctl.lastFoldEntry = undo;
  }
  ctl.lastFoldAt = now;
  ctl.lastFoldKey = key;
}

/**
 * Keep an edit the app made to state of its own in the drawing's history, as one action:
 * `edit.undo` and `edit.redo` take it back and make it again. A run of edits under the same
 * `fold` within a moment is one action, as a colour wheel turned is one choice.
 */
export function recordEdit(ctl: ControllerState, edit: { undo: () => void; redo: () => void }, fold?: string): void {
  const patch: AppPatch = { kind: 'app', id: fold ?? '', undo: edit.undo, redo: edit.redo };
  if (fold === undefined) record(ctl, [patch]);
  else recordOrFold(ctl, [patch], `app ${fold}`);
}

/**
 * Take every mark away as part of an edit the app made: the picture under the drawing now has
 * them in it. One action, so Undo brings the marks and the app's own state back together.
 * Comment threads are no part of a picture and stay, each moved to where `place` says what it
 * is about went. Aids stay as they are.
 */
export function bakeInk(ctl: ControllerState, edit: { undo: () => void; redo: () => void }, place?: (box: FrameRect) => FrameRect): void {
  setSelection(ctl, []);
  const patches: FieldPatch[] = ctl.scene.shapes().map((s) => ({ id: s.id, prev: { deleted: false }, next: { deleted: true } }));
  const batch: PutOp[] = patches.map((p) => deletePut(ctl, p.id, true));
  for (const note of place ? ctl.scene.notes() : []) {
    // One on a frame goes where its frame goes, which is the app's to say.
    if (note.parentId !== null || !place) continue;
    const g = note.geometry as NoteGeometry;
    const box = place({ x: note.transform[4], y: note.transform[5], w: g.w, h: g.h });
    const next: ShapeFields = { transform: translation(box.x, box.y), geometry: { ...g, w: box.w, h: box.h } };
    batch.push({ id: note.id, stamp: ctl.clock.tick(), fields: next });
    patches.push({ id: note.id, prev: { transform: note.transform, geometry: g }, next });
  }
  if (batch.length > 0) commit(ctl, batch);
  record(ctl, [...patches, { kind: 'app', id: '', undo: edit.undo, redo: edit.redo }]);
}

/** Note the stamp the scene now holds for each field group `fields` names. */
export function tag(ctl: ControllerState, patch: RecordPatch, fields: object): void {
  const wrote: Record<string, Stamp> = {};
  for (const key of Object.keys(fields)) {
    const stamp = stampNow(ctl, patch, key);
    if (stamp) wrote[key] = stamp;
  }
  patch.wrote = wrote;
}

function stampNow(ctl: ControllerState, patch: RecordPatch, key: string): Stamp | undefined {
  switch (patch.kind) {
    case 'frame':
      return ctl.scene.frameStampOf(patch.id, key as keyof ReferenceFrameFields);
    case 'thread':
      return ctl.scene.threadStampOf(patch.id, key as keyof ThreadFields);
    case 'ground':
      return ctl.scene.groundStampOf(key as keyof GroundFields);
    case 'shape':
    case undefined:
    default:
      return ctl.scene.stampOf(patch.id, key as keyof ShapeFields);
  }
}

/** Erase specific shapes as one undoable action. Deleting a counter renumbers the
 *  survivors, and deleting a text node takes the highlights laid on it. Unknown ids are
 *  ignored. */
export function erase(ctl: ControllerState, ids: string[]): void {
  const known = withBandsOn(
    ctl,
    ids.filter((id) => ctl.scene.has(id)),
  );
  if (known.length === 0) return;
  ctl.redoStack = [];
  setSelection(
    ctl,
    ctl.selectedIds.filter((id) => !known.includes(id)),
  );
  const counterNs = known
    .map((id) => ctl.scene.get(id))
    .filter((s): s is Shape => s?.type === 'counter')
    .map((s) => (s.geometry as CounterGeometry).n);
  // A note deleted is its conversation deleted: a thread with nowhere to stand is not one
  // anybody can find again, and Undo brings both back.
  const threads = threadsOfNotes(ctl, known).filter((id) => ctl.scene.getThread(id));
  commit(ctl, [
    ...known.map((id) => deletePut(ctl, id, true)),
    ...threads.map((id): PutOp => ({ kind: 'thread', id, stamp: ctl.clock.tick(), fields: { deleted: true } })),
  ]);
  const patches = known.map((id) => ({ id, prev: { deleted: false }, next: { deleted: true } }));
  record(ctl, [
    ...patches,
    ...threads.map((id) => ({ kind: 'thread' as const, id, prev: { deleted: false }, next: { deleted: true } })),
    ...renumberCounters(ctl, counterNs),
  ]);
}

/** Erase every visible shape as one undoable action, the aids on the surface included: a
 *  straightedge still lying there after Clear reads as one Clear missed. The comment threads
 *  go with it, pinned or not: they are about what was on the screen — unless
 *  `keepOpenThreads`, where only the resolved ones go: a drawing sent to an agent leaves the
 *  threads still being worked on, for the agent's replies to land in. Only the ink's
 *  tombstones reach a peer ({@link commit}). */
export function clear(ctl: ControllerState, opts: { keepOpenThreads?: boolean } = {}): void {
  setSelection(ctl, []);
  const threads = ctl.scene
    .threads()
    .filter((t) => !opts.keepOpenThreads || t.resolved !== null)
    .map((t) => t.id);
  const going = new Set(threads);
  // A note goes with its thread and stays with it, whatever else is cleared.
  const notes = ctl.scene.notes().filter((n) => going.has((n.geometry as NoteGeometry).thread));
  const ids = [...ctl.scene.shapes(), ...ctl.scene.transients(), ...notes].map((s) => s.id);
  if (ids.length === 0 && threads.length === 0) return;
  ctl.redoStack = [];
  commit(ctl, [
    ...ids.map((id) => deletePut(ctl, id, true)),
    ...threads.map((id): PutOp => ({ kind: 'thread', id, stamp: ctl.clock.tick(), fields: { deleted: true } })),
  ]);
  record(ctl, [
    ...ids.map((id) => ({ id, prev: { deleted: false }, next: { deleted: true } })),
    ...threads.map((id) => ({ kind: 'thread' as const, id, prev: { deleted: false }, next: { deleted: true } })),
  ]);
}

/** The threads whose notes these are: what deleting the notes deletes with them. */
export function threadsOfNotes(ctl: ControllerState, ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const shape = ctl.scene.get(id);
    if (shape?.type === 'note') out.push((shape.geometry as NoteGeometry).thread);
  }
  return out;
}

/** Record the Deleter drag's already-committed deletions as one undoable action on
 *  release, renumbering counters. */
export function finishEraseGesture(ctl: ControllerState): void {
  const ids = ctl.eraseGesture ? [...ctl.eraseGesture] : [];
  const counterNs = ctl.erasedCounterNs;
  ctl.eraseGesture = null;
  ctl.erasedCounterNs = [];
  if (ids.length === 0) return;
  const patches = ids.map((id) => ({ id, prev: { deleted: false }, next: { deleted: true } }));
  record(ctl, [...patches, ...renumberCounters(ctl, counterNs)]);
}

/** Shift every surviving counter down by the deleted counters ranked below it, keeping
 *  1..k. Commits the patches and returns them for the undo entry. */
export function renumberCounters(ctl: ControllerState, deletedNs: number[]): FieldPatch[] {
  if (deletedNs.length === 0) return [];
  const patches: FieldPatch[] = [];
  for (const s of ctl.scene.shapes()) {
    if (s.type !== 'counter') continue;
    const g = s.geometry as CounterGeometry;
    const shift = deletedNs.filter((n) => n < g.n).length;
    if (shift === 0) continue;
    const next: CounterGeometry = { ...g, n: g.n - shift };
    patches.push({ id: s.id, prev: { geometry: { ...g } }, next: { geometry: next } });
    commit(ctl, [{ id: s.id, stamp: ctl.clock.tick(), fields: { geometry: next } }]);
  }
  return patches;
}

export function eraseAt(ctl: ControllerState, pt: Point): void {
  const gesture = ctl.eraseGesture;
  if (!gesture) return;
  const tol = ERASE_TOL * controlGrowth(ctl);
  for (const shape of ctl.scene.resolvedShapes()) {
    if (gesture.has(shape.id) || shape.locked) continue;
    if (hitTest(shape, pt.x, pt.y, tol)) {
      const gone = withBandsOn(ctl, [shape.id]).filter((id) => !gesture.has(id));
      for (const id of gone) gesture.add(id);
      if (shape.type === 'counter') ctl.erasedCounterNs.push((shape.geometry as CounterGeometry).n);
      commit(
        ctl,
        gone.map((id) => deletePut(ctl, id, true)),
      );
    }
  }
}

/** `ids` with the highlights laid on any text node among them ({@link bandsOnText}): a
 *  band over writing that is gone marks nothing. */
function withBandsOn(ctl: ControllerState, ids: string[]): string[] {
  const out = [...ids];
  for (const id of ids) {
    if (ctl.scene.get(id)?.type !== 'text') continue;
    for (const band of bandsOnText(ctl.scene, id)) if (!out.includes(band)) out.push(band);
  }
  return out;
}
