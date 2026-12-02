// The point a selection turns and scales about: moving it, and arming the ring around it.
import type { Point, Shape } from '#src/model/shapes.ts';
import { toLocal } from '#src/render/geometry.ts';
import type { PutOp } from '#src/sync/ops.ts';
import { commit } from './commit.ts';
import { record } from './history.ts';
import { near } from './select.ts';
import type { ControllerState } from './state.ts';

/** How far a grab on the pivot may travel and still count as a tap (logical). */
const TAP_SLOP = 3;

/** The pivot a group turns about, in frame-local space: the middle of the frame until it
 *  is moved. A group is a selection, not a document object, so its pivot lives with the
 *  frame and goes when the selection does. */
export function groupPivotLocal(gf: { w: number; h: number; pivot?: Point }): Point {
  return gf.pivot ?? { x: gf.w / 2, y: gf.h / 2 };
}

/** Take hold of the pivot dot. `shape` is the single selected shape, or null for a group. */
export function beginPivotDrag(ctl: ControllerState, shape: Shape | null, pt: Point): void {
  const stored = shape ? ctl.scene.get(shape.id) : null;
  const orig = shape ? (stored?.pivot ?? null) : (ctl.groupFrame?.pivot ?? null);
  ctl.pivotDrag = {
    id: shape?.id ?? null,
    grab: pt,
    moved: false,
    orig: orig ? { ...orig } : null,
  };
  ctl.hooks.onChange();
}

/** Put the pivot under the pointer, previewing locally; commits on release. */
export function updatePivotDrag(ctl: ControllerState, pt: Point): void {
  const drag = ctl.pivotDrag;
  if (!drag) return;
  // Until the pointer has travelled this is a tap in progress, and a tremor would move
  // the pivot instead of arming its ring.
  if (!drag.moved && near(pt, drag.grab, TAP_SLOP)) return;
  drag.moved = true;
  if (drag.id === null) {
    const gf = ctl.groupFrame;
    if (gf) gf.pivot = toLocal(gf.transform, pt.x, pt.y);
  } else {
    const shape = ctl.scene.resolvedShape(drag.id);
    if (shape) ctl.scene.applyPut(pivotPut(ctl, drag.id, toLocal(shape.transform, pt.x, pt.y)));
  }
  ctl.hooks.onChange();
}

/** Commit a finished pivot grab. A grab that never travelled is a tap, which puts the
 *  rotation ring up around the pivot, or takes it away again. */
export function finishPivotDrag(ctl: ControllerState): void {
  const drag = ctl.pivotDrag;
  ctl.pivotDrag = null;
  if (!drag) return;
  if (!drag.moved) {
    ctl.pivotArmed = !ctl.pivotArmed;
    ctl.hooks.onChange();
    return;
  }
  // A group's pivot is the frame's, which nothing on the wire or in history knows about.
  if (drag.id === null) {
    ctl.hooks.onChange();
    return;
  }
  const now = ctl.scene.get(drag.id)?.pivot ?? null;
  if (!now) {
    ctl.hooks.onChange();
    return;
  }
  commit(ctl, [pivotPut(ctl, drag.id, now)]);
  record(ctl, [{ id: drag.id, prev: { pivot: drag.orig }, next: { pivot: now } }]);
}

/** Put a dragged pivot back where it was, for a cancelled gesture. */
export function cancelPivotDrag(ctl: ControllerState): void {
  const drag = ctl.pivotDrag;
  ctl.pivotDrag = null;
  if (!drag || !drag.moved) return;
  if (drag.id === null) {
    if (ctl.groupFrame) {
      if (drag.orig) ctl.groupFrame.pivot = { ...drag.orig };
      else delete ctl.groupFrame.pivot;
    }
  } else {
    ctl.scene.applyPut(pivotPut(ctl, drag.id, drag.orig));
  }
  ctl.hooks.onChange();
}

function pivotPut(ctl: ControllerState, id: string, pivot: Point | null): PutOp {
  // Null rather than absent: a field left out of an op is one the merge does not touch.
  return { id, stamp: ctl.clock.tick(), fields: { pivot } };
}
