// The one control a ruler carries: the unit written at its zero, which says and changes it.
import { nextRulerUnit, type RulerGeometry, type RulerUnit, rulerUnit, type Shape } from '#src/model/shapes.ts';
import { pointInQuad } from '#src/render/geometry.ts';
import { offeredUnits, rulerFrame, rulerUnitTag } from '#src/render/ruler.ts';
import { commit } from './commit.ts';
import { record } from './history.ts';
import type { ControllerState } from './state.ts';

/** The ruler whose unit tag is under `pt`, topmost first, or `null`. A tag is a quad in the
 *  numbers' lane at the zero end, so this competes with nothing but the selection frame's
 *  ring — and beats it, being inside it. */
export function rulerUnitTagAt(ctl: ControllerState, pt: { x: number; y: number }): Shape | null {
  const rulers = ctl.scene.resolvedTransients();
  for (let i = rulers.length - 1; i >= 0; i--) {
    const shape = rulers[i]!;
    if (shape.type !== 'ruler') continue;
    const frame = rulerFrame(shape);
    if (!frame) continue;
    const tag = rulerUnitTag(frame);
    if (tag && pointInQuad(pt, tag.corners)) return shape;
  }
  return null;
}

/** The units a ruler on this surface can be marked in ({@link offeredUnits}): percent
 *  always, the pixel units only where the surface says what a pixel is worth. */
export function rulerUnits(ctl: ControllerState): RulerUnit[] {
  return offeredUnits(ctl.hooks.sourcePixels?.() ?? null);
}

/**
 * Walk this ruler's unit on, to the next one this surface can measure in. A property of the
 * one ruler: every new ruler opens in pixels, so the tag always says what a fresh
 * straightedge is counting. Undoable like any other edit, and — being an aid — never
 * emitted ({@link commit}).
 */
export function cycleRulerUnit(ctl: ControllerState, shape: Shape): void {
  const prev = shape.geometry as RulerGeometry;
  const unit = nextRulerUnit(rulerUnit(prev), rulerUnits(ctl));
  if (unit === rulerUnit(prev)) return;
  const next: RulerGeometry = { ...prev, unit };
  ctl.redoStack = [];
  commit(ctl, [{ id: shape.id, stamp: ctl.clock.tick(), fields: { geometry: next } }]);
  record(ctl, [{ id: shape.id, prev: { geometry: prev }, next: { geometry: next } }]);
}
