// Where a hold popover goes against a window of a known size.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { placementStyle, resolveSide, sameBox } from './popover-place.ts';

const VIEW = { w: 1200, h: 800 };
/** A properties panel's row, on the right-hand side of the window. */
const TRIGGER = { top: 300, bottom: 332, left: 1000, right: 1180 };

test('a popover opening leftward is pinned by its far edge, not shifted across', () => {
  const at = placementStyle(TRIGGER, 'left', null, VIEW);
  // `right` and not `left`: pinned by its near edge and shifted by `translate(-100%)`, it is
  // laid out in the room to the right of the trigger, so a row of swatches wraps to a width
  // nobody chose.
  assert.equal(at.right, VIEW.w - (TRIGGER.left - 8));
  assert.equal(at.left, undefined);
});

test('unmeasured, it centres on the trigger with a translate, never a transform', () => {
  // A popup transitioning its transform would animate the handover to the measured place.
  for (const side of ['top', 'bottom', 'left', 'right'] as const)
    assert.equal(placementStyle(TRIGGER, side, null, VIEW).transform, undefined);
  const at = placementStyle(TRIGGER, 'left', null, VIEW);
  assert.equal(at.top, 316);
  assert.equal(at.translate, '0 -50%');
});

test('measured, it is numbers on both axes and no transform at all', () => {
  const at = placementStyle(TRIGGER, 'left', { w: 292, h: 180 }, VIEW);
  // An ancestor transform is what makes a WebKit `backdrop-filter` child ignore its own corners.
  assert.equal(at.transform, undefined);
  assert.equal(at.translate, undefined);
  assert.equal(at.top, 316 - 90);
});

test("a spine lines its own top up with the trigger's", () => {
  // A colour picker of 380 above a ramp panel, with room above: nothing has to move.
  const low = { top: 500, bottom: 532, left: 1000, right: 1180 };
  assert.equal(placementStyle(low, 'left', { w: 292, h: 560, spineTop: 380 }, VIEW).top, 120);
});

test('near the top it is pushed down by exactly the overflow, and no further', () => {
  assert.equal(placementStyle(TRIGGER, 'left', { w: 292, h: 560, spineTop: 380 }, VIEW).top, 8);
});

test('near the bottom it is pushed up, spine or no spine', () => {
  const low = { top: 700, bottom: 732, left: 1000, right: 1180 };
  assert.equal(placementStyle(low, 'left', { w: 292, h: 400, spineTop: 100 }, VIEW).top, VIEW.h - 8 - 400);
});

test('a popover taller than the window keeps its spine aligned instead of pinning an edge', () => {
  // Nothing fits, so the choice is which end to lose: the one the trigger is opposite stays.
  assert.equal(placementStyle(TRIGGER, 'left', { w: 292, h: 900, spineTop: 700 }, VIEW).top, TRIGGER.top - 700);
});

test('above and below, the cross axis is the one that is centred', () => {
  const mid = { top: 300, bottom: 332, left: 500, right: 680 };
  const bottom = placementStyle(mid, 'bottom', { w: 292, h: 180 }, VIEW);
  assert.equal(bottom.top, mid.bottom + 8);
  assert.equal(bottom.left, 590 - 146);
  assert.equal(placementStyle(mid, 'top', { w: 292, h: 180 }, VIEW).bottom, VIEW.h - (mid.top - 8));
});

test('and a popover centred off the edge of the window is brought back onto it', () => {
  // Centred on a trigger 110px from the right edge, it would hang off by 44.
  assert.equal(placementStyle(TRIGGER, 'bottom', { w: 292, h: 180 }, VIEW).left, VIEW.w - 8 - 292);
});

test('the side is chosen by the room there is', () => {
  assert.equal(resolveSide(TRIGGER, 'right', 160, VIEW), 'left');
  assert.equal(resolveSide(TRIGGER, 'left', 160, VIEW), 'left');
});

test('sub-pixel jitter is not a move, so a still popover renders nothing', () => {
  assert.equal(sameBox(TRIGGER, { ...TRIGGER, top: 300.4, left: 1000.3 }), true);
});

test('a move of a pixel is a move, so a followed popover keeps up', () => {
  assert.equal(sameBox(TRIGGER, { ...TRIGGER, top: 301, bottom: 333 }), false);
  assert.equal(sameBox(TRIGGER, { ...TRIGGER, left: 999, right: 1179 }), false);
});
