/**
 * The drawing's ground (`../model/ground.ts`): read over the app's default, changed as one
 * undoable action. A change the user makes again within moments (a colour dragged across
 * the wheel) folds into the one before, as a style edit does.
 */
import type { SceneDocument } from '#src/model/document.ts';
import { type Ground, GROUND_FIELD_KEYS, GROUND_ID, type GroundFields, groundOf } from '#src/model/ground.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { commit } from './commit.ts';
import { recordOrFold } from './history.ts';
import type { ControllerState } from './state.ts';

/** The ground now: the stored fields over the app's default. */
export function groundNow(ctl: ControllerState): Ground {
  return groundOf(ctl.scene.groundFields(), ctl.groundDefault);
}

/** Change the fields `change` names, as one undoable action. False when nothing changed. */
export function setGround(ctl: ControllerState, change: GroundFields): boolean {
  const was = groundNow(ctl);
  const next = groundOf(change, was);
  const prev: GroundFields = {};
  const wrote: GroundFields = {};
  for (const key of GROUND_FIELD_KEYS) {
    if (change[key] === undefined || JSON.stringify(next[key]) === JSON.stringify(was[key])) continue;
    Object.assign(prev, { [key]: was[key] });
    Object.assign(wrote, { [key]: next[key] });
  }
  if (Object.keys(wrote).length === 0) return false;
  commit(ctl, [{ kind: 'ground', id: GROUND_ID, stamp: ctl.clock.tick(), fields: wrote }]);
  recordOrFold(ctl, [{ kind: 'ground', id: GROUND_ID, prev, next: wrote }], `ground:${Object.keys(wrote).sort().join(',')}`);
  return true;
}

/** The ground of a document being loaded, re-stamped, or the default back where it has
 *  none: a ground left from the drawing it replaces would not be the document's. */
export function loadGroundOps(ctl: ControllerState, doc: SceneDocument): OpBatch {
  const stored = doc.ground?.fields;
  if (!stored && !ctl.scene.groundFields()) return [];
  const base = ctl.groundDefault;
  const fields: GroundFields = { ...base, ...stored };
  return [{ kind: 'ground', id: GROUND_ID, stamp: ctl.clock.tick(), fields }];
}
