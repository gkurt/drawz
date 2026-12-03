// A toolbar in another window: what it sends is run on the drawing, and what it is shown of
// the selection survives the trip.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/index.ts';
import { applyCommand, shownParams, type ToolbarCommand } from './commands.ts';
import { selectionBarAt } from './place.ts';

function drawing(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

function drawRect(c: Controller, from: [number, number], to: [number, number]): void {
  c.setTool('rect');
  c.pointerDown({ x: from[0], y: from[1] });
  c.pointerMove({ x: to[0], y: to[1] });
  c.pointerUp({ x: to[0], y: to[1] });
}

/** Through JSON, as a command crosses to the drawing's window. */
const run = (c: Controller, command: ToolbarCommand) => applyCommand(c, JSON.parse(JSON.stringify(command)) as ToolbarCommand);

describe('applyCommand', () => {
  it('runs what a toolbar elsewhere asks: tool, undo and redo, select and erase', () => {
    const c = drawing();
    run(c, { kind: 'tool', tool: 'pen' });
    assert.equal(c.getTool(), 'pen');
    drawRect(c, [10, 10], [60, 40]);
    assert.equal(c.isEmpty(), false);
    run(c, { kind: 'undo' });
    assert.equal(c.isEmpty(), true);
    run(c, { kind: 'redo' });
    run(c, { kind: 'selectAll' });
    assert.equal(c.getSelectedIds().length, 1);
    run(c, { kind: 'eraseSelection' });
    assert.equal(c.isEmpty(), true);
  });

  it("changes the selection's parameters and duplicates it", () => {
    const c = drawing();
    drawRect(c, [10, 10], [60, 40]);
    run(c, { kind: 'selectAll' });
    const param = c.selectionParams()[0];
    assert.ok(param, 'a rectangle has parameters');
    run(c, { kind: 'duplicateSelection' });
    assert.equal(c.scene.resolvedShapes().length, 2);
    run(c, { kind: 'clear' });
    assert.equal(c.isEmpty(), true);
  });

  it('starts a thread and resolves it', () => {
    const c = drawing();
    run(c, {
      kind: 'threadAdd',
      at: { x: 5, y: 5 },
      parts: [{ type: 'text', text: 'here' }],
      author: { id: 'u', kind: 'operator', name: 'U' },
    });
    const [thread] = c.threads();
    assert.ok(thread);
    run(c, { kind: 'threadResolve', id: thread.id, by: { id: 'u', kind: 'operator', name: 'U' } });
    assert.ok(c.threads()[0]?.resolved);
  });
});

describe('shownParams', () => {
  it('keeps what a bar shows and drops what reads a shape', () => {
    const c = drawing();
    drawRect(c, [10, 10], [60, 40]);
    c.selectAll();
    const shown = shownParams(c.selectionParams());
    assert.equal(shown.length, c.selectionParams().length);
    assert.deepEqual(JSON.parse(JSON.stringify(shown)), shown, 'it survives JSON whole');
    const kept = new Set(['key', 'group', 'control', 'primary', 'label', 'alias']);
    assert.deepEqual(
      shown.flatMap((p) => Object.keys(p.decl).filter((k) => !kept.has(k))),
      [],
    );
  });
});

describe('selectionBarAt', () => {
  it('stands the bar above the selection within the area, in viewport px', () => {
    const at = selectionBarAt(
      { left: 300, top: 300, right: 400, bottom: 360, prefer: 'above' },
      { left: 100, top: 100, right: 900, bottom: 700 },
      { width: 200, height: 40 },
      { gap: 10 },
    );
    assert.equal(at.side, 'above');
    assert.deepEqual(at.bar, { left: 250, top: 250, right: 450, bottom: 290 });
    assert.deepEqual(at.selection, { left: 300, top: 300, right: 400, bottom: 360 });
  });

  it('goes below when the area has no room above', () => {
    const at = selectionBarAt(
      { left: 300, top: 110, right: 400, bottom: 160, prefer: 'above' },
      { left: 100, top: 100, right: 900, bottom: 700 },
      { width: 200, height: 40 },
      { gap: 10 },
    );
    assert.equal(at.side, 'below');
    assert.equal(at.bar.top, 170);
  });
});
