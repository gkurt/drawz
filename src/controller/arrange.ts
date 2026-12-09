/**
 * Arranging what is held, beyond the stack and the clipboard: lining it up, spacing it out,
 * flipping it, and locking it where it is. Each is one undoable action, and what is locked
 * or pinned by its ends sits each of them out.
 */
import { multiply, translation } from '#src/model/matrix.ts';
import type { Shape, Transform } from '#src/model/shapes.ts';
import { bounds } from '#src/render/geometry.ts';
import type { PutOp } from '#src/sync/ops.ts';
import { commit } from './commit.ts';
import { type HeldUnit, heldUnits } from './frames.ts';
import { record } from './history.ts';
import { selectedShapes } from './select.ts';
import type { ControllerState, FieldPatch } from './state.ts';

export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type Axis = 'x' | 'y';

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** One held thing and the shapes that move with it, or none where any of it is locked. */
function movers(ctl: ControllerState): { shapes: Shape[]; box: Box }[] {
  const out: { shapes: Shape[]; box: Box }[] = [];
  for (const unit of heldUnits(ctl, ctl.selectedIds)) {
    const shapes = shapesOf(ctl, unit);
    if (shapes.length === 0 || shapes.some((s) => s.locked)) continue;
    out.push({ shapes, box: union(shapes.map(bounds)) });
  }
  return out;
}

function shapesOf(ctl: ControllerState, unit: HeldUnit): Shape[] {
  const ids = unit.kind === 'frame' ? ctl.scene.shapesUnder(unit.id) : [unit.id];
  return ids.map((id) => ctl.scene.resolvedShape(id)).filter((s): s is Shape => !!s);
}

export function union(boxes: Box[]): Box {
  return {
    minX: Math.min(...boxes.map((b) => b.minX)),
    minY: Math.min(...boxes.map((b) => b.minY)),
    maxX: Math.max(...boxes.map((b) => b.maxX)),
    maxY: Math.max(...boxes.map((b) => b.maxY)),
  };
}

/** Put each shape at a new page transform, as one undo entry. */
function place(ctl: ControllerState, next: Map<string, Transform>): boolean {
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const [id, world] of next) {
    const was = ctl.scene.get(id)?.transform;
    if (!was) continue;
    const local = ctl.scene.toLocalTransform(id, world);
    ops.push({ id, stamp: ctl.clock.tick(), fields: { transform: local } });
    undo.push({ id, prev: { transform: was }, next: { transform: local } });
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
  ctl.hooks.onChange();
  return true;
}

function shift(next: Map<string, Transform>, shapes: Shape[], dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  for (const s of shapes) next.set(s.id, multiply(translation(dx, dy), s.transform));
}

/** Line the held things up on one edge or centre line of their combined box. A group held
 *  whole moves as one. Needs two things to line up. */
export function alignSelection(ctl: ControllerState, edge: AlignEdge): boolean {
  const all = movers(ctl);
  if (all.length < 2) return false;
  const box = union(all.map((m) => m.box));
  const next = new Map<string, Transform>();
  for (const m of all) {
    const b = m.box;
    const dx =
      edge === 'left'
        ? box.minX - b.minX
        : edge === 'right'
          ? box.maxX - b.maxX
          : edge === 'center'
            ? (box.minX + box.maxX - b.minX - b.maxX) / 2
            : 0;
    const dy =
      edge === 'top'
        ? box.minY - b.minY
        : edge === 'bottom'
          ? box.maxY - b.maxY
          : edge === 'middle'
            ? (box.minY + box.maxY - b.minY - b.maxY) / 2
            : 0;
    shift(next, m.shapes, dx, dy);
  }
  return place(ctl, next);
}

/** Space the held things evenly along an axis, the outermost two staying put: equal gaps
 *  between their boxes, not between their middles. Needs three. */
export function distributeSelection(ctl: ControllerState, axis: Axis): boolean {
  const all = movers(ctl);
  if (all.length < 3) return false;
  const lo = (b: Box) => (axis === 'x' ? b.minX : b.minY);
  const hi = (b: Box) => (axis === 'x' ? b.maxX : b.maxY);
  const sorted = [...all].sort((p, q) => lo(p.box) + hi(p.box) - lo(q.box) - hi(q.box));
  const first = sorted[0]!;
  const last = sorted.at(-1)!;
  const used = sorted.reduce((sum, m) => sum + hi(m.box) - lo(m.box), 0);
  const gap = (hi(last.box) - lo(first.box) - used) / (sorted.length - 1);
  const next = new Map<string, Transform>();
  let at = hi(first.box) + gap;
  for (const m of sorted.slice(1, -1)) {
    const d = at - lo(m.box);
    shift(next, m.shapes, axis === 'x' ? d : 0, axis === 'y' ? d : 0);
    at += hi(m.box) - lo(m.box) + gap;
  }
  return place(ctl, next);
}

/**
 * Mirror the held shapes across the middle of their combined box. Writing and a counter's
 * digit are not mirrored, which would make them unreadable; they move to where the mirror
 * puts them instead.
 */
export function flipSelection(ctl: ControllerState, axis: Axis): boolean {
  const shapes = movers(ctl).flatMap((m) => m.shapes);
  if (shapes.length === 0) return false;
  const box = union(shapes.map(bounds));
  const c = axis === 'x' ? box.minX + box.maxX : box.minY + box.maxY;
  const mirror: Transform = axis === 'x' ? [-1, 0, 0, 1, c, 0] : [1, 0, 0, -1, 0, c];
  const next = new Map<string, Transform>();
  for (const s of shapes) {
    if (s.type === 'text' || s.type === 'counter' || s.type === 'stamp') {
      const b = bounds(s);
      const mid = axis === 'x' ? b.minX + b.maxX : b.minY + b.maxY;
      const d = c - mid;
      next.set(s.id, multiply(translation(axis === 'x' ? d : 0, axis === 'y' ? d : 0), s.transform));
    } else {
      next.set(s.id, multiply(mirror, s.transform));
    }
  }
  return place(ctl, next);
}

/** Lock or unlock the held shapes, as one undo entry. A locked shape stays where it is: it
 *  can be selected, and restyled, but not moved, reshaped, swept up or erased. */
export function setLocked(ctl: ControllerState, locked: boolean): boolean {
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const s of selectedShapes(ctl)) {
    if (!!s.locked === locked) continue;
    ops.push({ id: s.id, stamp: ctl.clock.tick(), fields: { locked } });
    undo.push({ id: s.id, prev: { locked: !!s.locked }, next: { locked } });
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
  ctl.hooks.onChange();
  return true;
}

/** What the held things can be arranged by: how many move independently, and whether any
 *  of them is locked or free. */
export function arrangeOf(ctl: ControllerState): { movers: number; locked: boolean; unlocked: boolean } {
  const shapes = selectedShapes(ctl);
  return {
    movers: movers(ctl).length,
    locked: shapes.some((s) => s.locked),
    unlocked: shapes.some((s) => !s.locked),
  };
}
