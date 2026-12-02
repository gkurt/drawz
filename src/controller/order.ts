// Paint order: moving the selection up and down the stack.
import { generateKeyBetween } from 'fractional-indexing';
import { paintBand, type Shape } from '#src/model/shapes.ts';
import type { PutOp } from '#src/sync/ops.ts';
import { commit } from './commit.ts';
import { record } from './history.ts';
import { getSelectedIds } from './select.ts';
import type { ControllerState, FieldPatch } from './state.ts';

/** Where the selection is going. Forward and backward move it one place past the nearest
 *  shape it is behind or in front of; front and back take it the whole way. */
export type OrderMove = 'forward' | 'backward' | 'front' | 'back';

/**
 * Restack the selection as one undoable action, keeping its own order. The selection moves
 * as a block: forward puts it just above the nearest shape it is under, so one press is one
 * shape passed rather than a hop the eye cannot follow.
 *
 * Within its own {@link paintBand}, since `z` only orders inside one: a spotlight's dim lies
 * under every mark however far forward it is brought. Aids are left where they are —
 * a straightedge lies over the ink by being an aid, not by its place in the order.
 */
export function restack(ctl: ControllerState, move: OrderMove): boolean {
  const held = new Set(getSelectedIds(ctl));
  if (held.size === 0) return false;
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const band of [1, 2] as const) {
    const all = ctl.scene.shapes().filter((s) => paintBand(s) === band);
    const moving = all.filter((s) => held.has(s.id));
    const rest = all.filter((s) => !held.has(s.id));
    if (moving.length === 0 || rest.length === 0) continue;
    const [below, above] = gap(moving, rest, move);
    let low = below;
    for (const shape of moving) {
      low = generateKeyBetween(low, above);
      if (low === shape.z) continue;
      ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields: { z: low } });
      undo.push({ id: shape.id, prev: { z: shape.z }, next: { z: low } });
    }
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
  ctl.hooks.onChange();
  return true;
}

/** The two keys the moved block is placed between: `[below, above]`, either `null` for
 *  "nothing that way". Both lists are in paint order and neither is empty. */
function gap(moving: Shape[], rest: Shape[], move: OrderMove): [string | null, string | null] {
  const top = moving[moving.length - 1]!.z;
  const bottom = moving[0]!.z;
  if (move === 'front') return [rest[rest.length - 1]!.z, null];
  if (move === 'back') return [null, rest[0]!.z];
  if (move === 'forward') {
    const i = rest.findIndex((s) => s.z > top);
    if (i === -1) return [rest[rest.length - 1]!.z, null];
    return [rest[i]!.z, rest[i + 1]?.z ?? null];
  }
  let i = -1;
  for (let k = rest.length - 1; k >= 0; k--) {
    if (rest[k]!.z < bottom) {
      i = k;
      break;
    }
  }
  if (i === -1) return [null, rest[0]!.z];
  return [rest[i - 1]?.z ?? null, rest[i]!.z];
}
