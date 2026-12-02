// Stepping the size from the keyboard, on whatever the size control is pointed at.
import { MOSAIC_STRENGTH_MAX, MOSAIC_STRENGTH_MIN, mosaicOf, SIZE_MAX, SIZE_MIN } from '#src/model/shapes.ts';
import { selectionStyle, styleSelection } from './select.ts';
import type { ControllerState } from './state.ts';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Step the size by `delta`, on the same thing the size slider is pointed at: the selection
 * where there is one, the brush otherwise — and a redaction's coarseness where that is what
 * the slider has become, so the key and the control can't mean different things.
 */
export function stepSize(ctl: ControllerState, delta: number): boolean {
  const sel = selectionStyle(ctl);
  if (sel?.mosaicOnly && sel.mosaic) {
    const strength = clamp(sel.mosaic.strength.value + delta, MOSAIC_STRENGTH_MIN, MOSAIC_STRENGTH_MAX);
    if (strength === sel.mosaic.strength.value) return false;
    styleSelection(ctl, { mosaic: { strength } });
    return true;
  }
  if (sel) {
    const size = clamp(sel.size.value + delta, SIZE_MIN, SIZE_MAX);
    if (size === sel.size.value) return false;
    styleSelection(ctl, { size });
    return true;
  }
  if (ctl.tool === 'mosaic') {
    const now = mosaicOf(ctl.palette);
    const strength = clamp(now.strength + delta, MOSAIC_STRENGTH_MIN, MOSAIC_STRENGTH_MAX);
    if (strength === now.strength) return false;
    ctl.palette = { ...ctl.palette, mosaic: { ...now, strength } };
    ctl.hooks.onChange();
    return true;
  }
  const size = clamp(ctl.palette.size + delta, SIZE_MIN, SIZE_MAX);
  if (size === ctl.palette.size) return false;
  ctl.palette = { ...ctl.palette, size };
  ctl.hooks.onChange();
  return true;
}
