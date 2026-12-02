import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { scaleTranslate } from '#src/index.ts';
import { ladderCorner, ladderMarks, ladderWindow, PEEK_DEPTH, peekStrength, rungIcon, rungsSwiped, SWIPE_STEP_PX } from './ladder.ts';

describe('the ladder panel', () => {
  it('keeps the current rung in the middle row, innermost first, blank past the ends', () => {
    const rows = ladderWindow(['screen', 'window', 'button'], 0);
    assert.equal(rows.length, PEEK_DEPTH * 2 + 1);
    assert.deepEqual(rows[PEEK_DEPTH], { rung: 'screen', offset: 0 });
    assert.equal(rows[0]?.rung, 'button');
    assert.equal(rows.at(-1)?.rung, null);
  });

  it('spends a whole step per rung, and gives rungs back on the way back', () => {
    assert.equal(rungsSwiped(100, 100 + SWIPE_STEP_PX - 1), 0);
    assert.equal(rungsSwiped(100, 100 + SWIPE_STEP_PX), 1);
    assert.equal(rungsSwiped(100, 100 - SWIPE_STEP_PX * 2), -2);
    assert.ok(Object.is(rungsSwiped(100, 99), 0));
    // A swipe out and back is a total: the same y always means the same rung.
    const out = SWIPE_STEP_PX * 3 + 5;
    assert.equal(rungsSwiped(100, 100 + out), 3);
    assert.equal(rungsSwiped(100, 100 + out - SWIPE_STEP_PX), 2);
  });

  it('fades the neighbours with distance, never as strong as the rung in effect, and nothing past the peek', () => {
    assert.equal(peekStrength(0), 1);
    assert.ok(peekStrength(1) <= 0.5);
    assert.ok(peekStrength(2) < peekStrength(1));
    assert.equal(peekStrength(-2), peekStrength(2));
    assert.equal(peekStrength(PEEK_DEPTH + 1), 0);
    assert.equal(peekStrength(-(PEEK_DEPTH + 1)), 0);
    // Whichever end the ladder is read from, the middle row is the full one.
    for (const index of [0, 2]) assert.equal(peekStrength(ladderWindow(['a', 'b', 'c'], index)[PEEK_DEPTH]!.offset), 1);
  });

  it('moves out of the pointer’s way and waits until it is well clear to come back', () => {
    const stage = { w: 800, h: 600 };
    assert.equal(ladderCorner({ x: 100, y: 520 }, stage, 'bottom'), 'top');
    assert.equal(ladderCorner({ x: 300, y: 380 }, stage, 'top'), 'top');
    assert.equal(ladderCorner({ x: 600, y: 100 }, stage, 'top'), 'bottom');
    assert.equal(ladderCorner(null, stage, 'top'), 'bottom');
    // A pointer at the top moves nothing: only the panel's own box is measured.
    assert.equal(ladderCorner({ x: 40, y: 40 }, stage, 'bottom'), 'bottom');
    // The first frame, before layout: nothing is in the way of a panel that isn't anywhere.
    assert.equal(ladderCorner({ x: 0, y: 0 }, { w: 0, h: 0 }, 'bottom'), 'bottom');
  });

  it('pictures a control by its role on any platform', () => {
    assert.equal(rungIcon({ kind: 'element', role: 'AXButton' }), 'button');
    assert.equal(rungIcon({ kind: 'element', role: 'button' }), 'button');
    assert.equal(rungIcon({ kind: 'element', role: 'textbox' }), 'text');
    assert.equal(rungIcon({ kind: 'element', role: 'AXGroup' }), 'element');
    assert.equal(rungIcon({ kind: 'window', role: 'button' }), 'window');
  });

  it('outlines a mark whether or not the rungs are shown, and a rung only while they are', () => {
    const v = scaleTranslate(2, 10, 0);
    const rung = { target: null, kind: 'window' as const, name: 'Report', rect: { x: 0, y: 0, w: 100, h: 50 } };
    const base = { rungs: [rung], index: 0, phase: 'hover' as const, startRung: null, mark: null, writing: null, panel: true };
    assert.equal(ladderMarks({ ...base, shown: false }, v).outline, null);
    assert.deepEqual(ladderMarks({ ...base, shown: true }, v).outline, { x: 10, y: 0, w: 200, h: 100 });
    const mark = { minX: 10, minY: 10, maxX: 20, maxY: 20 };
    assert.ok(ladderMarks({ ...base, shown: false, mark }, v).outline);
  });
});
