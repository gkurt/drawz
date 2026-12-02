/**
 * ⌘ or Ctrl's pull on a mark being moved, resized or drawn (`snapping.ts`): onto the other
 * marks' edges, the elements the ladder offers, and the lines a surface hands over — and never
 * without the key.
 */
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { type AttachRung, Controller, type ControllerHooks } from '#src/controller.ts';
import { decompose } from '#src/model/matrix.ts';
import { bounds } from '#src/render/geometry.ts';

function solo(hooks: Partial<ControllerHooks> = {}): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, ...hooks });
}

/** A rect from `(x, y)` to `(x + 100, y + 60)`; returns its id. */
function rect(c: Controller, x: number, y: number): string {
  c.setTool('rect');
  c.pointerDown({ x, y });
  c.pointerMove({ x: x + 100, y: y + 60 });
  c.pointerUp({ x: x + 100, y: y + 60 });
  return c.scene.shapes().at(-1)!.id;
}

const box = (c: Controller, id: string) => bounds(c.shapesForRender().find((s) => s.id === id)!);

describe('⌘/Ctrl snapping a moved mark', () => {
  /** Move `id` by `(dx, 0)` from inside it, holding ⌘/Ctrl or not; returns its box at the end. */
  function move(c: Controller, id: string, dx: number, snap: boolean) {
    c.setTool('select');
    c.select(id);
    const b = box(c, id);
    const at = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    c.pointerDown(at);
    c.pointerMove({ x: at.x + dx, y: at.y }, { snap });
    const guides = c.liveLayer().guides ?? null;
    c.pointerUp({ x: at.x + dx, y: at.y }, { snap });
    return { box: box(c, id), guides };
  }

  it("lands an edge on another mark's edge within reach", () => {
    const c = solo();
    const a = rect(c, 100, 100);
    const b = rect(c, 300, 100);
    const was = box(c, b);
    const target = box(c, a).maxX;
    const gap = was.minX - target;
    const { box: got, guides } = move(c, b, -(gap - 3), true);
    assert.ok(Math.abs(got.minX - target) < 1e-9, `onto the other's edge: ${got.minX} vs ${target}`);
    assert.equal(guides?.x, target, 'and the guide says which line');
    assert.equal(c.liveLayer().guides ?? null, null, 'the guide goes with the gesture');
  });

  it('goes where the pointer says without ⌘/Ctrl', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    const b = rect(c, 300, 100);
    const was = box(c, b);
    const gap = was.minX - box(c, a).maxX;
    const { box: got, guides } = move(c, b, -(gap - 3), false);
    assert.ok(Math.abs(got.minX - (was.minX - gap + 3)) < 1e-9);
    assert.equal(guides, null);
  });

  it('leaves a line out of reach alone', () => {
    const c = solo();
    const a = rect(c, 100, 100);
    const b = rect(c, 300, 100);
    const was = box(c, b);
    const gap = was.minX - box(c, a).maxX;
    const { box: got } = move(c, b, -(gap - 20), true);
    assert.ok(Math.abs(got.minX - (was.minX - gap + 20)) < 1e-9);
  });

  it('reaches as far as a crop frame does, and further on a view narrower than the page', () => {
    const width = (scale: number) => {
      const c = solo({ snapLines: () => ({ verticals: [{ pos: 205, sign: -1 }], horizontals: [] }) });
      c.setViewScale(scale);
      c.setTool('rect');
      c.pointerDown({ x: 100, y: 100 });
      c.pointerMove({ x: 200, y: 160 }, { snap: true });
      c.pointerUp({ x: 200, y: 160 }, { snap: true });
      return (c.scene.shapes().at(-1)!.geometry as { w: number }).w;
    };
    assert.equal(width(1), 100, '5 is past the reach of 4');
    // Drawn at a quarter size, the hand's reaches grow four times over.
    assert.equal(width(0.25), 105, 'and caught when the view is small');
  });

  it('snaps a move held to an axis along that axis only', () => {
    const c = solo({ snapLines: () => ({ verticals: [], horizontals: [{ pos: 103, sign: 1 }] }) });
    const id = rect(c, 300, 100);
    c.setTool('select');
    c.select(id);
    const was = box(c, id);
    c.pointerDown({ x: 350, y: 130 });
    // Nearly across, so the lock holds it straight across; the line 3 below its top is not
    // on the way, so it is left alone.
    c.pointerMove({ x: 300, y: 132 }, { snap: true, aspect: true });
    c.pointerUp({ x: 300, y: 132 });
    assert.ok(Math.abs(box(c, id).minY - was.minY) < 1e-9, 'stayed on its row');
  });
});

describe('⌘/Ctrl snapping a resize', () => {
  /** Pull the bottom-right corner of the rect at (100,100) out to `(x, y)`; returns its width. */
  function pull(c: Controller, x: number, y: number, snap: boolean): number {
    const id = rect(c, 100, 100);
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x, y }, { snap });
    c.pointerUp({ x, y }, { snap });
    return 100 * decompose(c.scene.get(id)!.transform).scaleX;
  }

  const element = (w: number): AttachRung => ({
    target: null,
    kind: 'element',
    name: 'Button',
    rect: { x: 0, y: 0, w, h: 500 },
  });

  it('pulls the corner onto the edge of the element under it', () => {
    assert.ok(Math.abs(pull(solo({ ladderAt: () => [element(253)] }), 250, 170, true) - 153) < 1e-9);
  });

  it('pulls it onto a line the surface hands over', () => {
    const c = solo({ snapLines: () => ({ verticals: [{ pos: 253, sign: -1 }], horizontals: [] }) });
    assert.ok(Math.abs(pull(c, 250, 170, true) - 153) < 1e-9);
  });

  it('follows the pointer without ⌘/Ctrl', () => {
    assert.ok(Math.abs(pull(solo({ ladderAt: () => [element(253)] }), 250, 170, false) - 150) < 1e-9);
  });

  it('never pulls onto ink standing for a rung', () => {
    const mark: AttachRung = { ...element(253), kind: 'mark' };
    assert.ok(Math.abs(pull(solo({ ladderAt: () => [mark] }), 250, 170, true) - 150) < 1e-9);
  });
});

describe('⌘/Ctrl snapping a box being drawn', () => {
  it('lands the far corner on a line', () => {
    const c = solo({ snapLines: () => ({ verticals: [{ pos: 203, sign: -1 }], horizontals: [] }) });
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 160 }, { snap: true });
    assert.equal(c.liveLayer().guides?.x, 203, 'the guide shows while drawing');
    c.pointerUp({ x: 200, y: 160 }, { snap: true });
    const g = c.scene.shapes().at(-1)!.geometry as { w: number; h: number };
    assert.equal(g.w, 103);
    assert.equal(g.h, 60);
  });

  it('leaves an arrow alone, having no corner to snap', () => {
    const c = solo({ snapLines: () => ({ verticals: [{ pos: 203, sign: -1 }], horizontals: [] }) });
    c.setTool('arrow');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 100 }, { snap: true });
    c.pointerUp({ x: 200, y: 100 }, { snap: true });
    const g = c.scene.shapes().at(-1)!.geometry as { b: { x: number } };
    assert.ok(Math.abs(g.b.x - 200) < 1e-9);
  });
});

describe('the app saying how a mark snaps', () => {
  const line = { verticals: [{ pos: 203, sign: -1 }], horizontals: [] };
  /** The width of a rect drawn from (100, 100) to (200, 160) on a drawing of its own, with
   *  ⌘/Ctrl held or not. */
  function drawn(set: (c: Controller) => void, snap: boolean, hooks: Partial<ControllerHooks> = { snapLines: () => line }): number {
    const c = solo(hooks);
    set(c);
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 160 }, { snap });
    c.pointerUp({ x: 200, y: 160 }, { snap });
    return (c.scene.shapes().at(-1)!.geometry as { w: number }).w;
  }

  it('snaps without the key when always, and lets the key free it', () => {
    const always = (c: Controller) => c.setSnapping({ when: 'always' });
    assert.equal(drawn(always, false), 103);
    assert.equal(drawn(always, true), 100);
  });

  it('never snaps when never', () => {
    assert.equal(
      drawn((c) => c.setSnapping({ when: 'never' }), true),
      100,
    );
  });

  it('reaches as far as it is told', () => {
    const far = { snapLines: () => ({ verticals: [{ pos: 208, sign: -1 }], horizontals: [] }) };
    assert.equal(
      drawn(() => {}, true, far),
      100,
      '8 is past the reach of 4',
    );
    assert.equal(
      drawn((c) => c.setSnapping({ reach: 10 }), true, far),
      108,
    );
  });

  it('snaps onto the lines a surface found, unless lines are off', () => {
    const found = (c: Controller) => c.setPictureLines(() => line);
    assert.equal(drawn(found, true, {}), 103);
    assert.equal(
      drawn(
        (c) => {
          found(c);
          c.setSnapping({ lines: false });
        },
        true,
        {},
      ),
      100,
    );
  });

  it('leaves the other marks out when marks are off', () => {
    const c = solo();
    rect(c, 0, 0);
    c.setSnapping({ marks: false });
    c.setTool('rect');
    c.pointerDown({ x: 300, y: 300 });
    c.pointerMove({ x: 102, y: 362 }, { snap: true });
    c.pointerUp({ x: 102, y: 362 }, { snap: true });
    assert.equal((c.scene.shapes().at(-1)!.geometry as { w: number }).w, 198);
  });
});
