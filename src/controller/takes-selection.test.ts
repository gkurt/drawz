//! Which presses take hold of the selection: what chrome over the drawing lets through while
//! it would otherwise only dismiss itself.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';

/** A controller holding a 100x60 rectangle at (100,100), as placing it leaves it. */
function holding(): Controller {
  const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
  c.setTool('rect');
  c.pointerDown({ x: 100, y: 100 });
  c.pointerMove({ x: 200, y: 160 });
  c.pointerUp({ x: 200, y: 160 });
  c.setTool('select');
  return c;
}

describe('a press that takes the selection', () => {
  it('is one on a handle of its frame', () => {
    assert.equal(holding().takesSelectionAt({ x: 200, y: 160 }), true);
  });

  it('is one on the held ink, with a tool that grabs it', () => {
    assert.equal(holding().takesSelectionAt({ x: 150, y: 130 }), true);
  });

  it('is not one clear of it, which would put it away', () => {
    assert.equal(holding().takesSelectionAt({ x: 400, y: 400 }), false);
  });

  it('is not one anywhere with a pen in hand, whose press draws there', () => {
    const c = holding();
    c.setTool('pen');
    c.select(c.scene.shapes()[0]!.id);
    assert.equal(c.takesSelectionAt({ x: 150, y: 130 }), false);
    assert.equal(c.takesSelectionAt({ x: 200, y: 160 }), false);
  });

  it('is never one with nothing held', () => {
    const c = holding();
    c.deselect();
    assert.equal(c.takesSelectionAt({ x: 200, y: 160 }), false);
  });
});
