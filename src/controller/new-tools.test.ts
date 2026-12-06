import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { exportAnnotations } from '#src/export.ts';
import {
  BRUSH_INK,
  cornerRadius,
  DEFAULT_INK,
  inkOf,
  type MagnifierGeometry,
  SPOTLIGHT_DIM,
  type TextGeometry,
  zoomOf,
} from '#src/model/shapes.ts';
import { paramOutline } from '#src/render/erase.ts';

function solo(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, selectionBar: true });
}

function drag(c: Controller, tool: Parameters<Controller['setTool']>[0], from: [number, number], to: [number, number]) {
  c.setTool(tool);
  c.pointerDown({ x: from[0], y: from[1] });
  c.pointerMove({ x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2 });
  c.pointerMove({ x: to[0], y: to[1] });
  c.pointerUp({ x: to[0], y: to[1] });
  return c.scene.shapes().at(-1)!;
}

/** Place with `tool` at `at`, past whatever was held: a tap past an open bar only closes it. */
function tap(c: Controller, tool: Parameters<Controller['setTool']>[0], at: [number, number]) {
  c.setTool(tool);
  c.deselect();
  c.pointerDown({ x: at[0], y: at[1] });
  c.pointerUp({ x: at[0], y: at[1] });
  return c.scene.shapes().at(-1)!;
}

const keys = (c: Controller) => c.selectionParams().map((p) => p.decl.key);

describe('the brush', () => {
  it("draws a stroke whose width follows the hand further than the pen's", () => {
    const c = solo();
    const pen = drag(c, 'pen', [20, 20], [120, 60]);
    const brush = drag(c, 'brush', [20, 100], [120, 140]);
    assert.equal(brush.type, 'stroke');
    assert.deepEqual(inkOf(brush.style), BRUSH_INK);
    assert.deepEqual(inkOf(pen.style), DEFAULT_INK);
    assert.ok(BRUSH_INK.pressure > DEFAULT_INK.pressure);
  });
});

describe('the stamp', () => {
  it('puts a tick down centred on a tap, held so the bar can change it', () => {
    const c = solo();
    const stamp = tap(c, 'stamp', [100, 100]);
    assert.equal(stamp.type, 'stamp');
    assert.deepEqual(c.getSelectedIds(), [stamp.id]);
    c.setParam('stamp', 'warning');
    assert.equal(c.scene.get(stamp.id)!.style.stamp, 'warning');
  });
});

describe('the spotlight', () => {
  it("is a dragged box washed in its own dim, not the pen's ink", () => {
    const c = solo();
    const spot = drag(c, 'spotlight', [20, 20], [220, 160]);
    assert.equal(spot.type, 'spotlight');
    assert.equal(spot.style.color, SPOTLIGHT_DIM);
  });

  it("rounds its corners, from the bar or from a corner's knobs", () => {
    const c = solo();
    const spot = drag(c, 'spotlight', [20, 20], [220, 160]);
    assert.ok(c.liveLayer().selection!.round, 'a box this size offers them');
    c.setParam('radius', 30);
    assert.equal(cornerRadius(c.scene.get(spot.id)!.style), 30);
    assert.ok(c.liveLayer().selection!.line, 'the frame follows the rounding');
  });
});

describe('the mosaic', () => {
  it("rounds its corners, from the bar or from a corner's knobs", () => {
    const c = solo();
    const mosaic = drag(c, 'mosaic', [20, 20], [220, 160]);
    assert.ok(keys(c).includes('radius'));
    assert.ok(c.liveLayer().selection!.round, 'a box this size offers them');
    c.setParam('radius', 30);
    assert.equal(cornerRadius(c.scene.get(mosaic.id)!.style), 30);
    assert.ok(c.liveLayer().selection!.line, 'the frame follows the rounding');
  });
});

const press = (c: Controller, from: { x: number; y: number }, to: { x: number; y: number }) => {
  c.pointerDown(from);
  c.pointerMove({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  c.pointerMove(to);
  c.pointerUp(to);
};

const near = (p: { x: number; y: number }, q: { x: number; y: number }, tol = 1e-6) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;

describe('the magnifier', () => {
  it('runs from the detail to the lens, and either moves alone when pressed', () => {
    const c = solo();
    const lens = drag(c, 'magnifier', [100, 100], [300, 50]);
    const g = lens.geometry as MagnifierGeometry;
    assert.deepEqual(
      [g.a, g.b],
      [
        { x: 100, y: 100 },
        { x: 300, y: 50 },
      ],
    );
    assert.ok(g.r > 0);
    const sel = c.liveLayer().selection!;
    assert.equal(sel.ends, null, 'framed as a box, not by its ends');
    assert.ok(sel.inner, 'with the detail framed inside it');
    press(c, { x: 310, y: 60 }, { x: 350, y: 90 });
    const moved = c.scene.get(lens.id)!.geometry as MagnifierGeometry;
    assert.deepEqual([moved.a, moved.b, moved.r], [g.a, { x: 340, y: 80 }, g.r]);
    press(c, { x: 100, y: 100 }, { x: 80, y: 120 });
    assert.deepEqual((c.scene.get(lens.id)!.geometry as MagnifierGeometry).a, { x: 80, y: 120 });
  });

  it('puts its lens beside a tap, off the point it shows', () => {
    const c = solo();
    const lens = tap(c, 'magnifier', [200, 200]);
    const g = lens.geometry as MagnifierGeometry;
    assert.ok(Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) > g.r);
  });
});

describe("the magnifier's handles", () => {
  it("size the lens from a corner as a box's do, the corner across holding still", () => {
    const c = solo();
    const lens = drag(c, 'magnifier', [100, 100], [400, 300]);
    const g = lens.geometry as MagnifierGeometry;
    const sel = c.liveLayer().selection!;
    assert.ok(near(sel.corners[2], { x: 400 + g.r, y: 300 + g.r }), "the lens's own box");
    // A round lens wears its corner's knob on its rim, as a rounded box does.
    const knob = sel.knobs![2];
    assert.ok(near(knob, { x: 400 + g.r * Math.SQRT1_2, y: 300 + g.r * Math.SQRT1_2 }), 'on the rim');
    press(c, knob, { x: knob.x + 40, y: knob.y + 20 });
    const sized = c.scene.get(lens.id)!.geometry as MagnifierGeometry;
    assert.deepEqual([sized.r, sized.ry, sized.b], [g.r + 20, g.r + 10, { x: 420, y: 310 }]);
    c.undo();
    assert.deepEqual(c.scene.get(lens.id)!.geometry, g);
  });

  it('stretch it one way from a side', () => {
    const c = solo();
    const lens = drag(c, 'magnifier', [100, 100], [400, 300]);
    const g = lens.geometry as MagnifierGeometry;
    const [tl, tr] = c.liveLayer().selection!.corners;
    const side = { x: tr.x, y: (tl.y + c.liveLayer().selection!.corners[2].y) / 2 };
    press(c, side, { x: side.x + 30, y: side.y });
    const sized = c.scene.get(lens.id)!.geometry as MagnifierGeometry;
    assert.deepEqual([sized.r, sized.ry, sized.b], [g.r + 15, g.r, { x: 415, y: 300 }]);
  });

  it('set the zoom from a corner of the detail, the corner across holding still', () => {
    const c = solo();
    const lens = drag(c, 'magnifier', [100, 100], [400, 300]);
    const r = (lens.geometry as MagnifierGeometry).r;
    const z = zoomOf(lens.style);
    const detail = c.liveLayer().selection!.inner!.corners;
    assert.ok(near(detail[2], { x: 100 + r / z, y: 100 + r / z }));
    // A quarter of the lens across, which is a zoom of 4.
    const to = { x: detail[0].x + r / 2, y: detail[0].y + r / 2 };
    press(c, detail[2], to);
    assert.equal(zoomOf(c.scene.get(lens.id)!.style), 4);
    const a = (c.scene.get(lens.id)!.geometry as MagnifierGeometry).a;
    assert.ok(near(a, { x: detail[0].x + r / 4, y: detail[0].y + r / 4 }), 'its far corner held');
  });

  it("round a rectangular lens's corners, its detail's with them", () => {
    const c = solo();
    drag(c, 'magnifier', [100, 100], [400, 300]);
    c.setParam('lens-shape', 'rect');
    assert.ok(c.liveLayer().selection!.round, "a rectangle offers its corners' knobs");
    c.setParam('radius', 20);
    const sel = c.liveLayer().selection!;
    assert.ok(sel.line && sel.inner!.line, 'both frames follow the rounding');
    assert.ok(!near(sel.knobs![0], sel.corners[0]), 'its corner knobs on the rounding');
  });

  it('may wear no rim', () => {
    const c = solo();
    const lens = drag(c, 'magnifier', [100, 100], [400, 300]);
    c.setParam('width', 0);
    assert.equal(c.scene.get(lens.id)!.style.size, 0);
  });
});

describe("a corner's rounding knobs", () => {
  it('round a rectangle by as far as the pointer goes into it from the corner', () => {
    const c = solo();
    const box = drag(c, 'rect', [100, 100], [300, 260]);
    c.pointerMove({ x: 110, y: 110 });
    const round = c.liveLayer().selection!.round!;
    assert.equal(round.corner, 0, 'on the corner nearest the pointer');
    const after = round.tips[1];
    assert.ok(near(after, { x: 118, y: 100 }), "a fixed way along the line from the corner's knob");
    press(c, after, { x: after.x + 30, y: after.y + 40 });
    assert.equal(cornerRadius(c.scene.get(box.id)!.style), 49, "70 along the diagonal's two axes");
    c.pointerMove({ x: 110, y: 110 });
    const out = c.liveLayer().selection!.round!.tips[1];
    press(c, out, { x: out.x - 50, y: out.y - 50 });
    assert.equal(cornerRadius(c.scene.get(box.id)!.style), 0, 'out past the corner is square');
    c.undo();
    c.undo();
    assert.equal(cornerRadius(c.scene.get(box.id)!.style), 0);
  });

  it('move to whichever corner the pointer is nearest', () => {
    const c = solo();
    drag(c, 'rect', [100, 100], [300, 260]);
    c.pointerMove({ x: 290, y: 250 });
    assert.equal(c.liveLayer().selection!.round!.corner, 2);
  });

  it("put a rounded box's corner knob on its rounding, and it resizes from there", () => {
    const c = solo();
    const box = drag(c, 'rect', [100, 100], [300, 260]);
    c.setParam('radius', 40);
    const sel = c.liveLayer().selection!;
    const inset = 40 * (1 - Math.SQRT1_2);
    assert.ok(near(sel.knobs![0], { x: 100 + inset, y: 100 + inset }));
    press(c, sel.knobs![0], { x: sel.knobs![0].x + 10, y: sel.knobs![0].y + 10 });
    const corner = c.liveLayer().selection!.corners[0];
    assert.ok(near(corner, { x: 110, y: 110 }, 1e-6), 'the corner moved by what the pointer did');
    assert.ok(c.scene.get(box.id));
  });

  it('stay off a box too small to hold them clear of its corners', () => {
    const c = solo();
    drag(c, 'rect', [100, 100], [140, 130]);
    assert.equal(c.liveLayer().selection!.round, null);
  });

  it("keep a box's corners round when it is stretched after rounding", () => {
    const c = solo();
    const box = drag(c, 'rect', [100, 100], [200, 200]);
    c.setParam('radius', 20);
    press(c, { x: 200, y: 150 }, { x: 400, y: 150 });
    const stretched = c.scene.get(box.id)!;
    assert.notEqual(stretched.transform[0], 1, 'stretched by its transform');
    const walk = paramOutline(stretched)!;
    assert.ok(near(walk.pts[0]!, { x: 120, y: 100 }), "the corner's curve ends a radius along the top");
    const inset = 20 * (1 - Math.SQRT1_2);
    assert.ok(near(c.liveLayer().selection!.knobs![0], { x: 100 + inset, y: 100 + inset }), 'its knob on a circle');
  });

  it("round a box past a pill into an ellipse, and pull an ellipse's corner back square", () => {
    const c = solo();
    const box = drag(c, 'rect', [100, 100], [300, 200]);
    c.pointerMove({ x: 110, y: 110 });
    const square = c.liveLayer().selection!.round!.tips[1];
    press(c, square, { x: 200, y: 180 });
    const oval = c.scene.get(box.id)!;
    assert.equal(oval.type, 'ellipse');
    assert.equal(oval.style.radius, undefined, 'an ellipse keeps no radius');
    c.pointerMove({ x: 110, y: 110 });
    const sel = c.liveLayer().selection!;
    assert.ok(sel.line && sel.knobs && sel.round, "an ellipse wears a rounded box's knobs");
    const tip = sel.round.tips[1];
    press(c, tip, { x: tip.x - 70, y: tip.y - 70 });
    assert.equal(c.scene.get(box.id)!.type, 'rect');
    assert.equal(cornerRadius(c.scene.get(box.id)!.style), 0);
    c.undo();
    assert.equal(c.scene.get(box.id)!.type, 'ellipse');
    c.undo();
    assert.equal(c.scene.get(box.id)!.type, 'rect');
  });

  it('round a spotlight into an ellipse by its style', () => {
    const c = solo();
    const spot = drag(c, 'spotlight', [100, 100], [300, 200]);
    c.pointerMove({ x: 110, y: 110 });
    press(c, c.liveLayer().selection!.round!.tips[1], { x: 200, y: 180 });
    const now = c.scene.get(spot.id)!;
    assert.deepEqual([now.type, now.style.spot], ['spotlight', 'ellipse']);
  });
});

describe('the callout', () => {
  it('is text in a bubble whose tail takes a drag', () => {
    const c = solo();
    const note = tap(c, 'callout', [300, 300]);
    assert.equal(note.type, 'text');
    assert.equal(note.style.plate, 'bubble');
    c.setText(note.id, 'look');
    c.select(note.id);
    const tip = c.liveLayer().selection!.tail;
    assert.ok(tip, 'the tail tip is on the frame');
    c.pointerDown(tip);
    c.pointerMove({ x: tip.x + 30, y: tip.y + 40 });
    c.pointerUp({ x: tip.x + 30, y: tip.y + 40 });
    const tail = (c.scene.get(note.id)!.geometry as TextGeometry).tail!;
    const was = (note.geometry as TextGeometry).tail!;
    assert.deepEqual([tail.x - was.x, tail.y - was.y], [30, 40]);
    c.undo();
    assert.deepEqual((c.scene.get(note.id)!.geometry as TextGeometry).tail, was);
  });

  it('is what plain text becomes on a bubble', () => {
    const c = solo();
    const note = tap(c, 'text', [300, 300]);
    c.setText(note.id, 'plain');
    c.select(note.id);
    c.setParam('plate', 'bubble');
    assert.ok((c.scene.get(note.id)!.geometry as TextGeometry).tail, 'given a tail to point');
  });
});

describe('the new tools in the annotation export', () => {
  it('each says what it is', () => {
    const c = solo();
    tap(c, 'stamp', [100, 100]);
    drag(c, 'spotlight', [20, 20], [220, 160]);
    drag(c, 'magnifier', [400, 400], [600, 300]);
    const note = tap(c, 'callout', [700, 100]);
    c.setText(note.id, 'here');
    const types = exportAnnotations(c.scene).annotations.map((a) => a.type);
    assert.deepEqual(types, ['stamp', 'spotlight', 'magnifier', 'text']);
    const text = exportAnnotations(c.scene).annotations.at(-1)!;
    assert.ok('tail' in text && text.tail !== undefined, "a callout's text says where it points");
  });
});
