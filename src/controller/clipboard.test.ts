//! Copy, paste and duplicate: what a copy carries, where it lands and what it costs to undo.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { draftFromMark, isFault, type MarkDraft } from '#src/mark.ts';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import type { CounterGeometry, Shape } from '#src/model/shapes.ts';
import { DEFAULT_STYLE } from '#src/model/shapes.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { COPY_NUDGE } from './clipboard.ts';

function solo(emitOps: (batch: OpBatch) => void = () => {}): Controller {
  return new Controller({ author: 'a', emitOps, onChange: () => {} });
}

/** Drag out a rectangle at (x,y), 100x60, and return it. The deselect is what keeps a
 *  press that lands on the last one's frame from moving it instead ({@link grabsSelection}). */
function rect(c: Controller, x = 100, y = 100): Shape {
  c.setTool('rect');
  c.deselect();
  c.pointerDown({ x, y });
  c.pointerMove({ x: x + 100, y: y + 60 });
  c.pointerUp({ x: x + 100, y: y + 60 });
  return c.scene.shapes().at(-1)!;
}

/** Where a shape's local origin sits in page space. */
function at(c: Controller, id: string): [number, number] {
  const t = c.scene.resolvedShape(id)!.transform;
  return [t[4], t[5]];
}

describe("the drawing's clipboard", () => {
  it('pastes a copy of what was copied, offset, held and ready to move', () => {
    const c = solo();
    const src = rect(c);
    c.setTool('select');
    c.select(src.id);
    assert.equal(c.copySelection(), 1);
    const [id] = c.paste();
    assert.ok(id && id !== src.id, 'a new shape, not the one copied');
    assert.deepEqual(at(c, id), [100 + COPY_NUDGE, 100 + COPY_NUDGE]);
    assert.deepEqual(c.getSelectedIds(), [id], 'the copy is what the next gesture acts on');
    assert.equal(c.getTool(), 'select');
    assert.equal(c.scene.shapes().length, 2);
  });

  it('walks each repeat further out, so a run of pastes stacks visibly', () => {
    const c = solo();
    c.setTool('select');
    c.select(rect(c).id);
    c.copySelection();
    const first = c.paste()[0]!;
    const second = c.paste()[0]!;
    assert.deepEqual(at(c, first), [100 + COPY_NUDGE, 100 + COPY_NUDGE]);
    assert.deepEqual(at(c, second), [100 + COPY_NUDGE * 2, 100 + COPY_NUDGE * 2]);
  });

  it('copies nothing when nothing is held, and leaves the clipboard as it was', () => {
    const c = solo();
    c.setTool('select');
    c.select(rect(c).id);
    c.copySelection();
    c.deselect();
    assert.equal(c.copySelection(), 0);
    assert.ok(c.canPaste());
    assert.equal(c.paste().length, 1, 'the earlier copy is still what pastes');
  });

  it('duplicates without touching the clipboard', () => {
    const c = solo();
    const first = rect(c, 100, 100);
    const second = rect(c, 400, 400);
    c.setTool('select');
    c.select(first.id);
    c.copySelection();
    c.select(second.id);
    const [dup] = c.duplicateSelection();
    assert.deepEqual(at(c, dup!), [400 + COPY_NUDGE, 400 + COPY_NUDGE]);
    const [pasted] = c.paste();
    assert.deepEqual(at(c, pasted!), [100 + COPY_NUDGE, 100 + COPY_NUDGE], 'the copy was still the first');
  });

  it('takes a whole paste back in one undo, and gives it back in one redo', () => {
    const c = solo();
    rect(c, 100, 100);
    rect(c, 400, 400);
    c.setTool('select');
    c.selectAll();
    c.copySelection();
    assert.equal(c.paste().length, 2);
    assert.equal(c.scene.shapes().length, 4);
    c.undo();
    assert.equal(c.scene.shapes().length, 2);
    c.redo();
    assert.equal(c.scene.shapes().length, 4);
  });

  it('puts the copies on top, in the order they were in', () => {
    const c = solo();
    const under = rect(c, 100, 100);
    const over = rect(c, 120, 120);
    c.setTool('select');
    c.selectAll();
    c.copySelection();
    const ids = c.paste();
    const painted = c.scene.shapes().map((s) => s.id);
    assert.deepEqual(painted, [under.id, over.id, ...ids], 'both copies above both originals');
  });

  it('numbers a duplicated counter next, never twice the same', () => {
    const c = solo();
    c.setTool('counter');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    const first = c.scene.shapes().at(-1)!;
    c.setTool('select');
    c.select(first.id);
    const [dup] = c.duplicateSelection();
    const n = (g: Shape) => (g.geometry as CounterGeometry).n;
    assert.equal(n(c.scene.get(first.id)!), 1);
    assert.equal(n(c.scene.get(dup!)!), 2);
  });

  it('a copy keeps the window its original was attached to', () => {
    const c = solo();
    const src = rect(c);
    const frame = c.addReferenceFrame({ w: 600, h: 600 }, { x: 0, y: 0 }, { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 });
    c.attachToReferenceFrame([src.id], frame, GROUP_INHERITANCE);
    c.setTool('select');
    c.select(src.id);
    const [dup] = c.duplicateSelection();
    assert.equal(c.scene.get(dup!)!.parentId, frame, 'the copy travels with the same window');
    // And it moves with it: the frame carries both.
    c.updateReferenceFrame(frame, { x: 50, y: 0, scaleX: 1, scaleY: 1, rotation: 0 });
    assert.deepEqual(at(c, dup!), [150 + COPY_NUDGE, 100 + COPY_NUDGE]);
  });

  it('a copy is not pinned where the original was: an anchored end would drag it back', () => {
    const c = solo();
    c.setTool('arrow');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 300 });
    c.pointerUp({ x: 300, y: 300 });
    const src = c.scene.shapes().at(-1)!;
    const el = c.addReferenceFrame({ w: 40, h: 40 }, { x: 0.5, y: 0.5 }, { x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0 });
    c.anchorEndpoint(src.id, 'a', el);
    c.setTool('select');
    c.select(src.id);
    const [dup] = c.duplicateSelection();
    assert.equal(c.scene.get(dup!)!.anchors, null);
    c.updateReferenceFrame(el, { x: 400, y: 400, scaleX: 1, scaleY: 1, rotation: 0 });
    assert.deepEqual(at(c, dup!), [COPY_NUDGE, COPY_NUDGE], 'the copy stayed where it was put');
  });

  it('sends the copies to a peer as one batch', () => {
    const batches: OpBatch[] = [];
    const c = solo((batch) => batches.push(batch));
    rect(c, 100, 100);
    rect(c, 400, 400);
    c.setTool('select');
    c.selectAll();
    c.copySelection();
    batches.length = 0;
    const ids = c.paste();
    assert.equal(batches.length, 1);
    assert.deepEqual(
      batches[0]!.map((op) => op.id),
      ids,
    );
  });
});

describe("a style's copy", () => {
  it("carries a finish, its colour and its size, and takes off one the source doesn't wear", () => {
    const c = solo();
    const src = rect(c);
    const plain = rect(c, 300, 100);
    const dressed = rect(c, 500, 100);
    c.setTool('select');
    c.select(src.id);
    c.setParam('finish', 'shadow');
    c.setParam('finish-size', 9);
    c.copyStyle();
    c.select(plain.id);
    c.pasteStyle();
    const style = c.scene.get(plain.id)!.style;
    assert.deepEqual([style.finish, style.finishColor, style.finishSize], ['shadow', undefined, 9]);
    c.select(dressed.id);
    c.setParam('finish', 'sticker');
    c.setParam('finish-color', '#ff0000');
    c.select(plain.id);
    c.setParam('finish', 'none');
    c.copyStyle();
    c.select(dressed.id);
    c.pasteStyle();
    const after = c.scene.get(dressed.id)!.style;
    assert.deepEqual([after.finish, after.finishColor], ['none', undefined]);
  });
});

describe("a text's style", () => {
  it('carries its face, weight, alignment, plate and ground to another text', () => {
    const c = solo();
    const a = c.addText(50, 50, 20);
    c.setText(a, 'Alpha');
    const b = c.addText(300, 300, 20);
    c.setText(b, 'Beta');
    c.setTool('select');
    c.select(a);
    for (const [key, value] of [
      ['color', '#00ff00'],
      ['font', 'mono'],
      ['bold', true],
      ['align', 'center'],
      ['plate', 'pill'],
      ['secondary', '#0000ff'],
      ['text-size', 9],
    ] as const)
      c.setParam(key, value);

    c.copyStyle();
    c.select(b);
    const box = c.scene.get(b)!.geometry;
    c.pasteStyle();
    const style = c.scene.get(b)!.style;
    assert.deepEqual(
      [style.color, style.font, style.bold, style.align, style.plate, style.fill, style.fontSize],
      ['#00ff00', 'mono', true, 'center', 'pill', '#0000ff', 45],
    );
    assert.notDeepEqual(c.scene.get(b)!.geometry, box, 'the box closes round the new face');
    assert.equal((c.scene.get(b)!.geometry as { text: string }).text, 'Beta', 'the words stay its own');
    c.undo();
    assert.equal(c.scene.get(b)!.style.font, undefined, 'one step takes it back');
  });

  it("gives a box what of a text's look it has, and leaves what a shape is", () => {
    const c = solo();
    const a = c.addText(50, 50, 20);
    c.setText(a, 'Alpha');
    const box = rect(c, 300, 100);
    c.setTool('select');
    c.select(a);
    c.setParam('color', '#00ff00');
    c.setParam('text-size', 6);
    c.copyStyle();
    c.select(box.id);
    c.pasteStyle();
    const style = c.scene.get(box.id)!.style;
    assert.deepEqual([style.color, style.size], ['#00ff00', 6], "a text's size is a box's width");
    assert.equal(style.font, undefined, 'a face means nothing on a box');
  });
});

describe('a drawing put into another', () => {
  it("adds the other drawing's marks centred where it lands, held, as one undo", () => {
    const other = solo();
    rect(other, 0, 0);
    rect(other, 200, 100);
    const doc = other.toDocument();
    const c = new Controller({ author: 'b', emitOps: () => {}, onChange: () => {} });
    const mine = rect(c, 500, 500);
    const ids = c.insertDocument(doc, { x: 1000, y: 1000 });
    assert.equal(ids.length, 2);
    assert.deepEqual(c.getSelectedIds(), ids);
    assert.ok(c.scene.get(mine.id), 'what was there stays');
    // The two rectangles span (0,0)-(300,160): its middle lands on the point, their spacing kept.
    assert.deepEqual(at(c, ids[0]!), [1000 - 150, 1000 - 80]);
    assert.deepEqual(at(c, ids[1]!), [1000 + 50, 1000 + 20]);
    c.undo();
    assert.deepEqual(
      c.scene.shapes().map((s) => s.id),
      [mine.id],
    );
  });

  it('puts nothing down for a drawing with no marks', () => {
    const c = solo();
    assert.deepEqual(c.insertDocument(solo().toDocument(), { x: 0, y: 0 }), []);
  });
});

describe('marks put down in groups', () => {
  const box = (x: number): MarkDraft => {
    const d = draftFromMark({ kind: 'rect', box: [x, 0, 10, 10] }, { ...DEFAULT_STYLE });
    assert.ok(!isFault(d));
    return d;
  };

  it('groups each group, nested as given, and one undo takes back the lot', () => {
    const c = solo();
    const ids = c.insertMarks([box(0), { group: [box(20), { group: [box(40), box(60)] }] }, { group: [box(80)] }], { x: 0, y: 0 });
    assert.equal(ids.length, 5);
    const home = (id: string) => c.scene.bindingOf(id)?.id ?? null;
    const [loose, outer, inner1, inner2, single] = ids as [string, string, string, string, string];
    assert.equal(home(loose), null);
    assert.equal(home(single), null, 'a group of one is no group');
    assert.ok(home(outer));
    assert.ok(home(inner1) && home(inner1) === home(inner2));
    assert.notEqual(home(inner1), home(outer));
    assert.equal(c.scene.frameParentOf(home(inner1)!)?.id, home(outer), 'the inner group sits in the outer one');
    assert.deepEqual(c.getSelectedIds(), ids);
    c.undo();
    assert.equal(c.scene.shapes().length, 0);
  });
});
