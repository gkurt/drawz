// Where every op lands, and the document round trip.
import { generateKeyBetween } from 'fractional-indexing';
import { compareStamp, type Stamp } from '#src/model/clock.ts';
import type { SceneDocument } from '#src/model/document.ts';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import type { ShapeRecordSnapshot } from '#src/model/scene.ts';
import { DEFAULT_STYLE, IDENTITY_TRANSFORM, type Shape, type ShapeFields } from '#src/model/shapes.ts';
import { isShapePut, type OpBatch, type PutOp } from '#src/sync/ops.ts';
import { writes } from '#src/tools/tools.ts';
import { attachDraft, beginAttachSession, endAttachSession, noteRun, runHomeOps } from './attach.ts';
import { normalizeAnchors } from './frames.ts';
import { loadGroundOps } from './ground.ts';
import { record } from './history.ts';
import { cancelStroke } from './pointer.ts';
import { setSelection } from './select.ts';
import type { ControllerState } from './state.ts';
import { loadThreadOps } from './threads.ts';

/**
 * Replace the drawing with `doc`, as a fresh authored write. Not a merge: the
 * document's stamps come from another clock and a peer would discard half of them, so
 * every record is re-stamped here and streamed as ordinary edits. Re-stamping walks the
 * records in original creation order, tombstones included, so exported annotation ids
 * mean the same after a round trip.
 *
 * Records that never completed into a shape are dropped: a replace has no partner op in
 * flight. Reference frames are replaced too but are not part of the undo entry. Undo
 * history is dropped. Confirming a replace of a non-empty drawing is the caller's job.
 */
export function loadDocument(ctl: ControllerState, doc: SceneDocument): void {
  cancelStroke(ctl);
  setSelection(ctl, []);

  const { batch, kept } = documentPuts(doc, () => ctl.clock.tick());
  // Whatever is on screen and not in the document goes away.
  for (const shape of [...ctl.scene.shapes(), ...ctl.scene.notes()]) if (!kept.has(shape.id)) batch.push(deletePut(ctl, shape.id, true));

  batch.push(...loadThreadOps(ctl, doc));
  batch.push(...loadGroundOps(ctl, doc));

  ctl.undoStack = [];
  ctl.redoStack = [];
  commit(ctl, batch);
  adoptIds(ctl, doc);
}

/** `doc`'s frames and finished shapes as puts stamped by `tick`, frames first and shapes in
 *  the order they were made; and the ids of those shapes. */
export function documentPuts(doc: SceneDocument, tick: () => Stamp): { batch: OpBatch; kept: Set<string> } {
  const batch: OpBatch = [];
  // Frames lead so every parent exists before its children.
  for (const record of doc.frames) {
    const f = record.fields;
    if (f.pose === undefined || f.size === undefined || f.pivot === undefined) continue;
    batch.push({
      kind: 'frame',
      id: record.id,
      stamp: tick(),
      fields: {
        pose: f.pose,
        size: f.size,
        pivot: f.pivot,
        parentId: f.parentId ?? null,
        transformInheritance: f.transformInheritance ?? GROUP_INHERITANCE,
        deleted: f.deleted ?? false,
      },
    });
  }

  const loaded = doc.shapes
    .filter((r) => r.fields.type !== undefined && r.fields.geometry !== undefined && r.fields.z !== undefined)
    .sort((p, q) => compareStamp(createdAt(p), createdAt(q)));
  const kept = new Set<string>();
  for (const record of loaded) {
    const f = record.fields;
    kept.add(record.id);
    batch.push({
      id: record.id,
      stamp: tick(),
      // Every group, defaults included: a same-id shape must not keep a field from the
      // previous drawing.
      fields: {
        type: f.type,
        transform: f.transform ?? [...IDENTITY_TRANSFORM],
        geometry: f.geometry,
        style: f.style ?? { ...DEFAULT_STYLE },
        z: f.z,
        parentId: f.parentId ?? null,
        transformInheritance: f.transformInheritance ?? GROUP_INHERITANCE,
        anchors: f.anchors ?? null,
        deleted: f.deleted ?? false,
      },
    });
  }
  return { batch, kept };
}

/** Advance the local id counters past every id this author owns in `doc`. */
export function adoptIds(ctl: ControllerState, doc: SceneDocument): void {
  for (const { id } of [...doc.shapes, ...doc.frames]) adoptId(ctl, id);
}

/** Advance the local id counters past `id` if this author owns it. Ids are `author:seq`
 *  from an in-memory counter while the author is stable across restarts, so any path
 *  feeding old ids back in must push the counter past them, or LWW silently swallows one
 *  of two shapes. */
export function adoptId(ctl: ControllerState, id: string): void {
  const prefix = `${ctl.hooks.author}:`;
  if (!id.startsWith(prefix)) return;
  const framePrefix = `${prefix}frame:`;
  if (id.startsWith(framePrefix)) {
    const n = Number(id.slice(framePrefix.length));
    if (Number.isFinite(n)) ctl.frameSeq = Math.max(ctl.frameSeq, n);
  } else {
    const n = Number(id.slice(prefix.length));
    if (Number.isFinite(n)) ctl.seq = Math.max(ctl.seq, n);
  }
}

export function nextId(ctl: ControllerState): string {
  ctl.seq += 1;
  return `${ctl.hooks.author}:${ctl.seq}`;
}

export function nextZ(ctl: ControllerState): string {
  return generateKeyBetween(ctl.scene.topZ(), null);
}

/** `count` paint-order keys above everything, in order. Several shapes landing in one batch
 *  cannot each ask {@link nextZ}: nothing is committed between them, so they would all get
 *  the same key and the batch would lose its order. */
export function nextZs(ctl: ControllerState, count: number): string[] {
  const zs: string[] = [];
  let below = ctl.scene.topZ();
  for (let i = 0; i < count; i++) {
    below = generateKeyBetween(below, null);
    zs.push(below);
  }
  return zs;
}

/**
 * Where every op lands: applied here, then handed to the transport. The one gate an aid's
 * ops pass through ({@link isTransientType}) — a ruler is placed, moved, turned and
 * deleted through exactly the same paths as ink, and this is the single place it stops
 * being everybody's business. Applied first, so the scene can be asked what an op's id is.
 */
export function commit(ctl: ControllerState, batch: OpBatch): void {
  ctl.scene.applyBatch(batch);
  const shared = batch.filter((op) => !isShapePut(op) || !ctl.scene.isTransient(op.id));
  if (shared.length > 0) ctl.hooks.emitOps(shared);
  closeEditorOverNothing(ctl);
  ctl.hooks.onChange();
}

/**
 * An editor standing on ink that has gone closes itself. The box is the surface's own
 * element and only the surface can take it away, so it is asked here rather than at each
 * of the ways a node can go — Clear, an erase, an undo, a peer clearing the screen while
 * this hand is still writing. Without it the box's shell stands over an empty screen until
 * something else happens to close it.
 */
export function closeEditorOverNothing(ctl: ControllerState): void {
  if (!ctl.textEditing || ctl.scene.has(ctl.textEditing)) return;
  // Forgotten here rather than waiting for the surface to say so: an id that resolves to
  // nothing still hides the selection frame ({@link framedShapes}) for as long as it stands.
  ctl.textEditing = null;
  ctl.hooks.closeTextEditor?.();
}

export function commitAdd(ctl: ControllerState, shape: Shape): void {
  // Everything that places a shape lands here, so this is where it learns what it belongs
  // to. A hovering ladder is an offer, promoted the same way (see `beginAttachSession`).
  if ((!ctl.attach || ctl.attach.hovering) && ctl.ladder) beginAttachSession(ctl);
  const placed = attachDraft(ctl, shape);
  // The placement is over: the session goes and the ladder offers for the next shape.
  // Nothing survives the commit to re-home what was just drawn ({@link AttachPhase}).
  if (ctl.attach && !ctl.attach.hovering && !ctl.attach.selection) endAttachSession(ctl);
  // Only strokes run together: everything else is one whole mark placed at once.
  const running = writes(ctl.tool) && shape.type === 'stroke';
  const home = running ? runHomeOps(ctl, placed.parentId ?? null) : { ops: [], undo: [] };
  if (!running) ctl.run = null;
  const op = putOf(ctl, placed, false);
  commit(ctl, [...home.ops, op]);
  // Undo hides it; redo shows it again. The re-home rides in the same entry: it happened
  // because of this stroke.
  record(ctl, [...home.undo, { id: placed.id, prev: { deleted: true }, next: { deleted: false } }]);
  if (running) noteRun(ctl, shape, placed.parentId ?? null);
}

/** The op that creates `placed` whole, shown or already erased. */
export function putOf(ctl: ControllerState, placed: Shape, deleted: boolean): PutOp {
  return {
    id: placed.id,
    stamp: ctl.clock.tick(),
    fields: {
      type: placed.type,
      transform: placed.transform,
      geometry: placed.geometry,
      style: placed.style,
      z: placed.z,
      parentId: placed.parentId,
      transformInheritance: placed.transformInheritance,
      anchors: normalizeAnchors(placed.anchors ?? null),
      pivot: placed.pivot ?? null,
      deleted,
    } satisfies ShapeFields,
  };
}

/**
 * Commit a stroke read as the shape it draws: the ink goes in erased and the reading in
 * its place, as two undoable actions, so one undo gives the stroke back and the next
 * removes it. Both land where the gesture's ladder says; the reading is one whole mark,
 * so no run continues through it.
 */
export function commitRead(ctl: ControllerState, ink: Shape, read: Shape): void {
  if ((!ctl.attach || ctl.attach.hovering) && ctl.ladder) beginAttachSession(ctl);
  const placedInk = attachDraft(ctl, ink);
  const placed = attachDraft(ctl, read);
  if (ctl.attach && !ctl.attach.hovering && !ctl.attach.selection) endAttachSession(ctl);
  ctl.run = null;
  commit(ctl, [putOf(ctl, placedInk, true), putOf(ctl, placed, false)]);
  record(ctl, [{ id: placedInk.id, prev: { deleted: true }, next: { deleted: false } }]);
  record(ctl, [
    { id: placedInk.id, prev: { deleted: false }, next: { deleted: true } },
    { id: placed.id, prev: { deleted: true }, next: { deleted: false } },
  ]);
}

export function deletePut(ctl: ControllerState, id: string, deleted: boolean): PutOp {
  return { id, stamp: ctl.clock.tick(), fields: { deleted } };
}

/** When a saved record was created, from whichever create-time field group carries a
 *  stamp: the order a load re-stamps in, so exported annotation ids survive the round trip. */
function createdAt(record: ShapeRecordSnapshot): Stamp {
  return record.stamps.type ?? record.stamps.geometry ?? record.stamps.z ?? { c: 0, a: '' };
}
