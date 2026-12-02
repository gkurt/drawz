import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { markOf } from '#src/mark.ts';
import type { ImageGeometry, Point, Shape } from '#src/model/shapes.ts';
import { applyTransform, pictureFrame } from '#src/render/geometry.ts';
import { pixelDiscs } from '#src/render/raster.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { sideMids } from './select.ts';

function solo(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

/** A 200x100 picture placed with its box at (100, 100). */
function picture(c: Controller): string {
  const id = c.addImage('data:image/png;base64,x', 200, 100, 200, 150);
  c.setTool('select');
  c.select(id);
  return id;
}

function shape(c: Controller, id: string): Shape {
  return c.scene.resolvedShape(id)!;
}

/** Where the whole picture's corners are on the page: what a crop must leave where it is. */
function wholeOnPage(c: Controller, id: string): Point[] {
  const s = shape(c, id);
  const blob = (s.geometry as ImageGeometry).blob;
  const { pose, full } = pictureFrame(s, blob ? { w: blob.w, h: blob.h } : null);
  return [
    applyTransform(pose, full.x, full.y),
    applyTransform(pose, full.x + full.w, full.y),
    applyTransform(pose, full.x + full.w, full.y + full.h),
    applyTransform(pose, full.x, full.y + full.h),
  ];
}

function near(a: Point[], b: Point[], eps = 1e-6): void {
  a.forEach((p, i) => {
    const q = b[i]!;
    assert.ok(Math.abs(p.x - q.x) < eps && Math.abs(p.y - q.y) < eps, JSON.stringify([i, p, q]));
  });
}

function drag(c: Controller, from: Point, to: Point): void {
  c.pointerDown(from);
  c.pointerMove({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  c.pointerMove(to);
  c.pointerUp(to);
}

/** The crop frame's side handle (top, right, bottom, left). */
function side(c: Controller, i: number): Point {
  return sideMids(c.liveLayer().selection!.corners)[i]!;
}

describe('cropping a picture', () => {
  it("is offered for one picture, and the bar's key opens and finishes it", () => {
    const c = solo();
    const id = picture(c);
    assert.ok(c.selectionActions().includes('crop'));
    assert.equal(c.selectionAction('crop'), true);
    assert.equal(c.isCropping(), true);
    assert.deepEqual(c.selectionActions(), ['crop-done']);
    const live = c.liveLayer();
    assert.ok(live.crop, 'the whole picture is on the live layer');
    assert.deepEqual(live.crop.kept, live.selection!.corners);
    assert.equal(live.selection!.handles && live.selection!.sides, true);
    assert.equal(live.selection!.spin, null, 'no turning while cropping');
    assert.equal(c.selectionAction('crop-done'), true);
    assert.equal(c.isCropping(), false);
    assert.equal(c.liveLayer().crop, null);
    assert.deepEqual(c.getSelectedIds(), [id], 'the picture stays held');
  });

  it('is not offered for a locked picture, or beside other marks', () => {
    const c = solo();
    const id = picture(c);
    c.addImage('data:image/png;base64,y', 50, 50, 600, 600);
    c.selectAll();
    assert.ok(!c.selectionActions().includes('crop'));
    c.select(id);
    c.setLocked(true);
    assert.ok(!c.selectionActions().includes('crop'));
    assert.equal(c.selectionAction('crop'), false);
  });

  it('opens on a second press on the picture', () => {
    const c = solo();
    const id = c.addImage('data:image/png;base64,x', 200, 100, 200, 150);
    c.setTool('select');
    const at = { x: 140, y: 120 };
    c.pointerDown(at, { taps: 1 });
    c.pointerUp(at);
    assert.equal(c.isCropping(), false);
    c.pointerDown(at, { taps: 2 });
    c.pointerUp(at);
    assert.equal(c.isCropping(), true);
    assert.deepEqual(c.getSelectedIds(), [id]);
    assert.deepEqual(shape(c, id).transform, [1, 0, 0, 1, 100, 100], 'nothing moved');
  });

  it('opens on a second press with the tool that placed it still in hand', () => {
    const c = solo();
    const id = picture(c);
    c.setTool('rect');
    c.select(id);
    c.pointerDown({ x: 140, y: 120 }, { taps: 2 });
    c.pointerUp({ x: 140, y: 120 });
    assert.equal(c.isCropping(), true);
  });

  it("rounds its handles with a rounded picture's corners, as the frame outside it does", () => {
    const c = solo();
    picture(c);
    c.setParam('radius', 30);
    const before = c.liveLayer().selection!.knobs;
    c.selectionAction('crop');
    const sel = c.liveLayer().selection!;
    assert.ok(sel.knobs && sel.line, 'the corner handles sit on the curve');
    near(sel.knobs, before!);
    // Kept 40 wide, the corners round by half of that, as the picture draws them.
    drag(c, side(c, 1), { x: 140, y: 150 });
    const [tl, tr] = c.liveLayer().selection!.knobs!;
    assert.ok(Math.abs(tr.x - tl.x - 40 * Math.SQRT1_2) < 1e-6, 'held to half the kept width');
  });

  it("keeps the picture's pixels where they are as an edge is pulled in", () => {
    const c = solo();
    const id = picture(c);
    c.selectionAction('crop');
    const whole = wholeOnPage(c, id);
    // The right side in by 50, the left in by 20: the box shrinks and moves, the picture does not.
    drag(c, side(c, 1), { x: 250, y: 150 });
    drag(c, side(c, 3), { x: 120, y: 150 });
    const s = shape(c, id);
    const g = s.geometry as ImageGeometry;
    assert.deepEqual([g.w, g.h], [130, 100]);
    assert.deepEqual(s.transform, [1, 0, 0, 1, 120, 100]);
    assert.deepEqual(g.crop, { x: 0.1, y: 0, w: 0.65, h: 1 });
    near(wholeOnPage(c, id), whole);
    assert.equal(c.isCropping(), true, 'a crop does not end the mode');
  });

  it('holds a crop inside the picture and keeps some of it', () => {
    const c = solo();
    const id = picture(c);
    c.selectionAction('crop');
    drag(c, side(c, 1), { x: 900, y: 150 });
    const whole = (shape(c, id).geometry as ImageGeometry).crop;
    assert.equal(whole, undefined, 'past the edge is the whole picture');
    drag(c, side(c, 1), { x: -500, y: 150 });
    const g = shape(c, id).geometry as ImageGeometry;
    assert.ok(g.w > 0 && g.w <= 8 + 1e-9, `kept ${g.w}`);
  });

  it('slides the picture under what is kept, inside its edges', () => {
    const c = solo();
    const id = picture(c);
    c.selectionAction('crop');
    drag(c, side(c, 1), { x: 200, y: 150 });
    const before = shape(c, id);
    // Dragging the picture right shows more of its left: it can go no further than its edge.
    drag(c, { x: 150, y: 150 }, { x: 170, y: 150 });
    let g = shape(c, id).geometry as ImageGeometry;
    assert.deepEqual(shape(c, id).transform, before.transform, 'the kept box stays');
    assert.deepEqual(g.crop, { x: 0, y: 0, w: 0.5, h: 1 }, "it was at the picture's left edge");
    drag(c, { x: 150, y: 150 }, { x: 110, y: 150 });
    g = shape(c, id).geometry as ImageGeometry;
    assert.deepEqual(g.crop, { x: 0.2, y: 0, w: 0.5, h: 1 });
    drag(c, { x: 150, y: 150 }, { x: -400, y: 150 });
    g = shape(c, id).geometry as ImageGeometry;
    assert.deepEqual(g.crop, { x: 0.5, y: 0, w: 0.5, h: 1 }, 'and no further than its right');
  });

  it('crops a turned picture in its own frame', () => {
    const c = solo();
    const id = picture(c);
    c.patchMark(id, { angle: 30 });
    c.select(id);
    c.selectionAction('crop');
    const whole = wholeOnPage(c, id);
    const turned = shape(c, id).transform;
    // The right side, pulled along the picture's own x axis.
    const from = side(c, 1);
    const along = { x: Math.cos(Math.PI / 6), y: Math.sin(Math.PI / 6) };
    drag(c, from, { x: from.x - along.x * 60, y: from.y - along.y * 60 });
    const s = shape(c, id);
    const g = s.geometry as ImageGeometry;
    assert.ok(Math.abs(g.w - 140) < 1e-6, `w ${g.w}`);
    assert.ok(Math.abs(g.crop!.w - 0.7) < 1e-9);
    assert.deepEqual(s.transform.slice(0, 4), turned.slice(0, 4), 'still turned the same way');
    near(wholeOnPage(c, id), whole);
  });

  it('undoes one drag at a time, back to the whole picture', () => {
    const c = solo();
    const id = picture(c);
    const placed = structuredClone(c.scene.get(id)!);
    c.selectionAction('crop');
    drag(c, side(c, 1), { x: 250, y: 150 });
    drag(c, side(c, 2), { x: 150, y: 170 });
    c.undo();
    assert.equal((shape(c, id).geometry as ImageGeometry).h, 100);
    assert.equal((shape(c, id).geometry as ImageGeometry).w, 150);
    c.undo();
    assert.deepEqual(c.scene.get(id)!.geometry, placed.geometry);
    assert.deepEqual(c.scene.get(id)!.transform, placed.transform);
  });

  it('puts a handle back on Escape and stays in crop mode', () => {
    const c = solo();
    const id = picture(c);
    c.selectionAction('crop');
    const from = side(c, 1);
    c.pointerDown(from);
    c.pointerMove({ x: 220, y: 150 });
    assert.equal(c.isTransforming(), true);
    assert.equal((shape(c, id).geometry as ImageGeometry).w, 120, 'previewed as it goes');
    c.cancelStroke();
    assert.equal((shape(c, id).geometry as ImageGeometry).w, 200);
    assert.equal(c.isCropping(), true);
    c.undo();
    assert.ok(!c.scene.get(id), 'nothing was recorded but the placing');
  });

  it('ends on a press off the picture, which then does what it would have', () => {
    const c = solo();
    const id = picture(c);
    const other = c.addImage('data:image/png;base64,y', 50, 50, 600, 600);
    c.select(id);
    c.selectionAction('crop');
    c.pointerDown({ x: 600, y: 600 });
    c.pointerUp({ x: 600, y: 600 });
    assert.equal(c.isCropping(), false);
    assert.deepEqual(c.getSelectedIds(), [other]);
  });

  it('ends when the tool changes or the selection goes', () => {
    const c = solo();
    const id = picture(c);
    c.selectionAction('crop');
    c.setTool('pen');
    assert.equal(c.isCropping(), false);
    c.setTool('select');
    c.select(id);
    c.selectionAction('crop');
    c.deselect();
    assert.equal(c.isCropping(), false);
  });

  it('crops a picture in a box the user drew to the picture itself', () => {
    const c = solo();
    const blob = { hash: 'h', w: 100, h: 100, type: 'image/png' };
    const id = c.addImage('data:image/png;base64,x', 200, 100, 200, 150, blob, true);
    c.setTool('select');
    c.select(id);
    c.selectionAction('crop');
    const kept = c.liveLayer().selection!.corners;
    // The square picture sits in the middle of the 200x100 box.
    assert.deepEqual(kept[0], { x: 150, y: 100 });
    assert.deepEqual(kept[2], { x: 250, y: 200 });
    const whole = wholeOnPage(c, id);
    drag(c, side(c, 1), { x: 230, y: 150 });
    const s = shape(c, id);
    const g = s.geometry as ImageGeometry;
    assert.equal(g.constrained, undefined, "the box is now the picture's own");
    assert.deepEqual([g.w, g.h], [80, 100]);
    assert.deepEqual(s.transform, [1, 0, 0, 1, 150, 100]);
    assert.deepEqual(g.crop, { x: 0, y: 0, w: 0.8, h: 1 });
    assert.deepEqual(g.blob, blob);
    near(wholeOnPage(c, id), whole);
  });

  it('reaches a peer as one op', () => {
    let b!: Controller;
    const a = new Controller({
      author: 'a',
      emitOps: (batch: OpBatch) => b.applyRemoteOps(batch),
      onChange: () => {},
    });
    b = new Controller({ author: 'b', emitOps: () => {}, onChange: () => {} });
    const id = picture(a);
    a.selectionAction('crop');
    drag(a, side(a, 1), { x: 250, y: 150 });
    assert.deepEqual(b.scene.get(id)!.geometry, a.scene.get(id)!.geometry);
  });

  it('travels in a mark and in a document', () => {
    const c = solo();
    const id = picture(c);
    c.selectionAction('crop');
    drag(c, side(c, 1), { x: 250, y: 150 });
    assert.deepEqual(markOf(shape(c, id)).crop, [0, 0, 0.75, 1]);
    // A mark changes the crop alone, held inside the picture; the box and the pixels stay.
    c.patchMark(id, { crop: [0.5, -1, 0.9, 1] });
    const g = c.scene.get(id)!.geometry as ImageGeometry;
    assert.deepEqual(g.crop, { x: 0.5, y: 0, w: 0.5, h: 1 });
    assert.equal(g.src, 'data:image/png;base64,x');
    assert.equal(g.w, 150);
    assert.ok('fault' in (c.patchMark(id, { crop: [0, 0, 0, 1] }) as object));
    c.patchMark(id, { crop: [0, 0, 1, 1] });
    assert.equal((c.scene.get(id)!.geometry as ImageGeometry).crop, undefined);
    c.patchMark(id, { crop: [0.25, 0.25, 0.5, 0.5] });
    const copy = solo();
    copy.loadDocument(c.toDocument());
    const loaded = copy.scene.get(id)!.geometry as ImageGeometry;
    assert.deepEqual(loaded.crop, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  });

  it('erases the pixels the box shows, not the ones it leaves out', () => {
    const c = solo();
    const id = picture(c);
    c.patchMark(id, { box: [100, 100, 100, 100], crop: [0.5, 0, 0.25, 0.5] });
    // A 400x200 picture: the box shows its 100x100 pixels from (200, 0), at one unit a pixel.
    const [disc] = pixelDiscs(shape(c, id), { w: 400, h: 200 }, [{ x: 150, y: 150 }], 10);
    assert.deepEqual(disc, { x: 250, y: 50, r: 10 });
  });
});
