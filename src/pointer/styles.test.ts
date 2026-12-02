/**
 * drawzee's own pointers as the engine keeps them (`styles.ts`): enough history for what each
 * draws, painting on while something still moves, and the gesture marks only where asked.
 */
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { PointerHistory } from './history.ts';
import { plainPointer } from './style.ts';
import { builtinPointerStyle, pointerStyles } from './styles.ts';

function moved(): PointerHistory {
  const h = new PointerHistory();
  h.push({ at: 0, kind: 'move', x: 10, y: 10 });
  return h;
}

describe("drawzee's pointers", () => {
  it('keeps what each draws, and the plain dot for kinds it does not know', () => {
    assert.ok(builtinPointerStyle('laser').keepSecs >= 0.59, 'a tap pulse after a quarter-second press');
    assert.ok(builtinPointerStyle('arrowhead').keepSecs >= 0.65, 'a scroll burst and its gap');
    assert.equal(builtinPointerStyle('laser').id, 'laser');
    assert.deepEqual(
      { id: builtinPointerStyle('ring').id, keep: builtinPointerStyle('ring').keepSecs },
      { id: 'ring', keep: plainPointer('ring').keepSecs },
    );
    assert.equal(builtinPointerStyle(null).id, '');
  });

  it('paints the laser on while a streak is still fading, and stops after', () => {
    const h = moved();
    h.push({ at: 1, kind: 'down', x: 10, y: 10, button: 'primary' });
    h.push({ at: 1.1, kind: 'up', x: 12, y: 10, button: 'primary' });
    const laser = builtinPointerStyle('laser');
    assert.equal(laser.animating(h, 1.3), true);
    assert.equal(laser.animating(h, 2), false);
    assert.equal(builtinPointerStyle('aim').animating(h, 1.3), false, 'a still dot');
  });

  it('turns the arrowhead after a move for an ease, then rests', () => {
    const h = moved();
    const dart = builtinPointerStyle('arrowhead');
    assert.equal(dart.animating(h, 0.3), true);
    assert.equal(dart.animating(h, 1), false);
  });

  it('draws the marks only where asked, and paints on while a ripple lives', () => {
    const h = moved();
    h.push({ at: 1, kind: 'down', x: 10, y: 10, button: 'primary' });
    assert.equal(builtinPointerStyle('aim').marks, false);
    const marked = pointerStyles({ marks: true });
    assert.equal(marked('aim').marks, true);
    assert.equal(marked('aim').animating(h, 5), true, 'a press held is a mark held');
    assert.ok(marked('ring').keepSecs >= 0.72, "an app's kind keeps its marks' history too");
    const some = pointerStyles({ marks: (kind) => kind === 'arrowhead' });
    assert.deepEqual([some('arrowhead').marks, some('laser').marks], [true, false]);
  });

  it("is a controller's own with no pointerStyle of the app's", () => {
    const sent: { kind: string; marks?: boolean }[] = [];
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
    c.setPointer('laser');
    c.pointerMove({ x: 10, y: 10 });
    for (const p of c.liveLayer().pointers ?? []) sent.push({ kind: p.kind, marks: p.marks });
    assert.deepEqual(sent, [{ kind: 'laser', marks: false }]);
  });
});
