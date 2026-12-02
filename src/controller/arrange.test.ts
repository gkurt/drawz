//! Arranging what is held: nudging it, restacking it, grouping it, and the style clipboard.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import type { Shape } from '#src/model/shapes.ts';
import { bounds } from '#src/render/geometry.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { NUDGE_STEP, NUDGE_STRIDE } from './transform.ts';

function solo(emitOps: (batch: OpBatch) => void = () => {}): Controller {
  return new Controller({ author: 'a', emitOps, onChange: () => {} });
}

/** Drag out a shape at (x,y), 100x60, with the named tool, and return it. The deselect is
 *  what keeps a press landing on the last one's frame from moving it instead. */
function drag(c: Controller, tool: 'rect' | 'ellipse' | 'mosaic' | 'spotlight', x = 100, y = 100): Shape {
  c.setTool(tool);
  c.deselect();
  const before = new Set(c.scene.shapes().map((s) => s.id));
  c.pointerDown({ x, y });
  c.pointerMove({ x: x + 100, y: y + 60 });
  c.pointerUp({ x: x + 100, y: y + 60 });
  // Not simply the last in paint order: a redaction lands under everything already there.
  return c.scene.shapes().find((s) => !before.has(s.id))!;
}

const rect = (c: Controller, x = 100, y = 100) => drag(c, 'rect', x, y);

/** Where a shape's local origin sits in page space. */
function at(c: Controller, id: string): [number, number] {
  const t = c.scene.resolvedShape(id)!.transform;
  return [t[4], t[5]];
}

/** The ids in paint order. */
const order = (c: Controller) => c.scene.shapes().map((s) => s.id);

describe('nudging the selection', () => {
  it('moves it by a step, and by a stride with Shift', () => {
    const c = solo();
    const r = rect(c);
    c.setTool('select');
    c.select(r.id);
    assert.equal(c.nudgeSelection(NUDGE_STEP, 0), true);
    assert.deepEqual(at(c, r.id), [100 + NUDGE_STEP, 100]);
    c.nudgeSelection(0, NUDGE_STRIDE);
    assert.deepEqual(at(c, r.id), [100 + NUDGE_STEP, 100 + NUDGE_STRIDE]);
  });

  it('folds a run of presses into one undo, so a mark walked into place comes back whole', () => {
    const c = solo();
    const r = rect(c);
    c.setTool('select');
    c.select(r.id);
    for (let i = 0; i < 5; i++) c.nudgeSelection(1, 0);
    assert.deepEqual(at(c, r.id), [105, 100]);
    c.undo();
    assert.deepEqual(at(c, r.id), [100, 100], 'one undo, not five');
  });

  it('does nothing with nothing held, so the arrows stay the surface behind it', () => {
    const c = solo();
    rect(c);
    c.setTool('select');
    c.deselect();
    assert.equal(c.nudgeSelection(1, 0), false);
  });
});

describe('restacking the selection', () => {
  it('passes one shape at a time, and goes the whole way on demand', () => {
    const c = solo();
    const a = rect(c, 0, 0);
    const b = rect(c, 300, 0);
    const d = rect(c, 600, 0);
    assert.deepEqual(order(c), [a.id, b.id, d.id]);
    c.setTool('select');
    c.select(a.id);
    assert.equal(c.restack('forward'), true);
    assert.deepEqual(order(c), [b.id, a.id, d.id]);
    c.restack('front');
    assert.deepEqual(order(c), [b.id, d.id, a.id]);
    c.restack('back');
    assert.deepEqual(order(c), [a.id, b.id, d.id]);
  });

  it('is one undoable action, however many shapes moved', () => {
    const c = solo();
    const a = rect(c, 0, 0);
    const b = rect(c, 300, 0);
    c.setTool('select');
    c.select(a.id);
    c.restack('front');
    assert.deepEqual(order(c), [b.id, a.id]);
    c.undo();
    assert.deepEqual(order(c), [a.id, b.id]);
  });

  it('moves a mosaic through the ink like any mark, so it hides what it is brought over', () => {
    const c = solo();
    const ink = rect(c, 0, 0);
    const red = drag(c, 'mosaic', 0, 0);
    assert.deepEqual(order(c), [ink.id, red.id], 'placed over the ink');
    c.setTool('select');
    c.select(red.id);
    assert.equal(c.restack('back'), true);
    assert.deepEqual(order(c), [red.id, ink.id]);
  });

  it("keeps a spotlight's dim under the marks, however far forward it is brought", () => {
    const c = solo();
    const ink = rect(c, 0, 0);
    const spot = drag(c, 'spotlight', 0, 0);
    assert.deepEqual(order(c), [spot.id, ink.id], 'a dim paints below');
    c.setTool('select');
    c.select(spot.id);
    assert.equal(c.restack('front'), false, 'alone in its band, there is nowhere to go');
  });

  it('does nothing with nothing held', () => {
    const c = solo();
    rect(c);
    c.setTool('select');
    c.deselect();
    assert.equal(c.restack('front'), false);
  });
});

describe('grouping', () => {
  it('makes the marks one, so taking hold of either takes both', () => {
    const c = solo();
    const a = rect(c, 0, 0);
    const b = rect(c, 300, 0);
    c.setTool('select');
    c.selectAll();
    assert.ok(c.groupSelection());
    c.deselect();
    // A press on one member's outline, and up without moving: what a click selects.
    c.pointerDown({ x: 50, y: 0 });
    c.pointerUp({ x: 50, y: 0 });
    assert.deepEqual([...c.getSelectedIds()].sort(), [a.id, b.id].sort());
  });

  it('gives them back one at a time when ungrouped, and leaves them where they are', () => {
    const c = solo();
    const a = rect(c, 0, 0);
    const b = rect(c, 300, 0);
    c.setTool('select');
    c.selectAll();
    c.groupSelection();
    assert.equal(c.ungroupSelection(), true);
    assert.deepEqual(at(c, a.id), [0, 0]);
    assert.deepEqual(at(c, b.id), [300, 0]);
    c.deselect();
    c.pointerDown({ x: 50, y: 0 });
    c.pointerUp({ x: 50, y: 0 });
    assert.deepEqual(c.getSelectedIds(), [a.id]);
  });

  it('needs two to be a group, and ungroups nothing that was never grouped', () => {
    const c = solo();
    const a = rect(c, 0, 0);
    c.setTool('select');
    c.select(a.id);
    assert.equal(c.groupSelection(), null);
    assert.equal(c.ungroupSelection(), false);
  });
});

describe('the style clipboard', () => {
  it("carries the look alone: the copy's colour, not its place or its shape", () => {
    const c = solo();
    c.setStyle({ color: '#ff0000', size: 9 });
    const a = rect(c, 0, 0);
    c.setStyle({ color: '#0000ff', size: 3 });
    const b = drag(c, 'ellipse', 300, 0);
    c.setTool('select');
    c.select(a.id);
    assert.equal(c.copyStyle(), true);
    c.select(b.id);
    assert.equal(c.canPasteStyle(), true);
    assert.equal(c.pasteStyle(), true);
    const after = c.scene.resolvedShape(b.id)!;
    assert.equal(after.style.color, '#ff0000');
    assert.equal(after.style.size, 9);
    assert.equal(after.type, 'ellipse', 'the shape is its own');
    assert.deepEqual(at(c, b.id), [300, 0], 'and so is its place');
  });

  it('has nothing to paste until something is copied', () => {
    const c = solo();
    const a = rect(c);
    c.setTool('select');
    c.select(a.id);
    assert.equal(c.canPasteStyle(), false);
    assert.equal(c.pasteStyle(), false);
  });
});

describe('pasting in place', () => {
  it('lands on top of the original, not offset from it', () => {
    const c = solo();
    const a = rect(c, 40, 50);
    c.setTool('select');
    c.select(a.id);
    c.copySelection();
    const [id] = c.pasteInPlace();
    assert.ok(id && id !== a.id);
    assert.deepEqual(at(c, id), [40, 50]);
  });
});

describe('Alt-dragging a selection', () => {
  it('leaves the original behind and moves the copy', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    c.setTool('select');
    c.select(a.id);
    c.pointerDown({ x: 130, y: 100 }, { duplicate: true });
    c.pointerMove({ x: 230, y: 100 });
    c.pointerUp({ x: 230, y: 100 });
    assert.equal(c.scene.shapes().length, 2);
    assert.deepEqual(at(c, a.id), [100, 100], 'the original has not moved');
    const copy = c.getSelectedIds()[0]!;
    assert.notEqual(copy, a.id);
    assert.deepEqual(at(c, copy), [200, 100]);
  });

  it("is one action to take back: the copy's birth and its move undo together", () => {
    const c = solo();
    const a = rect(c, 100, 100);
    c.setTool('select');
    c.select(a.id);
    c.pointerDown({ x: 130, y: 100 }, { duplicate: true });
    c.pointerMove({ x: 230, y: 100 });
    c.pointerUp({ x: 230, y: 100 });
    c.undo();
    assert.deepEqual(
      c.scene.shapes().map((s) => s.id),
      [a.id],
    );
    assert.deepEqual(at(c, a.id), [100, 100]);
  });

  it('drops the copies when the drag is cancelled', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    c.setTool('select');
    c.select(a.id);
    c.pointerDown({ x: 130, y: 100 }, { duplicate: true });
    c.pointerMove({ x: 230, y: 100 });
    c.cancelStroke();
    assert.deepEqual(
      c.scene.shapes().map((s) => s.id),
      [a.id],
    );
    assert.deepEqual(at(c, a.id), [100, 100]);
  });
});

/** The page box of a shape, rounded. */
function box(c: Controller, id: string): [number, number, number, number] {
  const b = bounds(c.scene.resolvedShape(id)!);
  return [b.minX, b.minY, b.maxX, b.maxY].map(Math.round) as [number, number, number, number];
}

function holdAll(c: Controller) {
  c.setTool('select');
  c.selectAll();
}

describe('lining up and spacing out', () => {
  it('aligns the held things on an edge of their combined box', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    const b = rect(c, 300, 180);
    holdAll(c);
    assert.ok(c.alignSelection('left'));
    assert.equal(box(c, a.id)[0], box(c, b.id)[0], 'both start where the leftmost did');
    assert.ok(c.alignSelection('bottom'));
    assert.equal(box(c, a.id)[3], box(c, b.id)[3]);
    c.undo();
    assert.notEqual(box(c, a.id)[3], box(c, b.id)[3], 'each is one undo');
  });

  it('spaces three out evenly between the outer two', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    const b = rect(c, 230, 100);
    const d = rect(c, 500, 100);
    holdAll(c);
    const ends = [box(c, a.id), box(c, d.id)];
    assert.ok(c.distributeSelection('x'));
    const [, , aRight] = box(c, a.id);
    const [bLeft, , bRight] = box(c, b.id);
    const [dLeft] = box(c, d.id);
    assert.equal(bLeft - aRight, dLeft - bRight, 'equal gaps');
    assert.deepEqual([box(c, a.id), box(c, d.id)], ends, 'the outer two stay');
  });

  it('needs two to align and three to distribute', () => {
    const c = solo();
    rect(c, 100, 100);
    holdAll(c);
    assert.equal(c.alignSelection('left'), false);
    rect(c, 300, 100);
    holdAll(c);
    assert.equal(c.distributeSelection('x'), false);
  });
});

describe('flipping', () => {
  it('mirrors a mark across the middle of what is held', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    const b = rect(c, 300, 100);
    holdAll(c);
    const before = [box(c, a.id), box(c, b.id)];
    assert.ok(c.flipSelection('x'));
    assert.deepEqual(box(c, a.id), before[1], 'the left one is where the right one was');
    assert.deepEqual(box(c, b.id), before[0]);
  });
});

describe('locking', () => {
  it('holds a mark still: no move, no sweep, no delete, until unlocked', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    c.setTool('select');
    c.select(a.id);
    assert.ok(c.setLocked(true));
    c.pointerDown({ x: 150, y: 130 });
    c.pointerMove({ x: 250, y: 230 });
    c.pointerUp({ x: 250, y: 230 });
    assert.deepEqual(at(c, a.id), [100, 100], 'a drag does not move it');
    c.deselect();
    assert.equal(c.selectAll(), false, 'nothing to take hold of');
    c.select(a.id);
    assert.equal(c.deleteSelection(), false);
    assert.ok(c.selectionActions().includes('unlock'));
    assert.ok(!c.selectionActions().includes('delete'));
    assert.equal(c.liveLayer().selection!.handles, false, 'and wears no handles');
    assert.ok(c.setLocked(false));
    assert.ok(c.deleteSelection());
  });
});
