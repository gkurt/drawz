import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { marks } from './cluster.ts';

function solo(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

function stroke(c: Controller, tool: 'pen' | 'highlighter', x0: number, x1: number, y: number): void {
  c.setTool(tool);
  c.pointerDown({ x: x0, y });
  for (let x = x0 + 5; x < x1; x += 5) c.pointerMove({ x, y: y + ((x / 5) % 2) * 6, p: 0.5 });
  c.pointerUp({ x: x1, y });
}

describe('marks', () => {
  it("the pen's strokes on one line run together into a word", () => {
    const c = solo();
    stroke(c, 'pen', 100, 130, 100);
    stroke(c, 'pen', 135, 165, 100);
    assert.equal(marks(c.scene).length, 1);
  });

  it("the highlighter's never do: a marker stroke is a mark of its own", () => {
    const c = solo();
    stroke(c, 'highlighter', 100, 130, 100);
    stroke(c, 'highlighter', 135, 165, 100);
    const found = marks(c.scene);
    assert.equal(found.length, 2);
    assert.ok(found.every((m) => !m.writing));
  });
});
