import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { type AttachRung, Controller, type ControllerHooks } from './controller.ts';
import { LINE_SLACK, RUN_REACH, UNDERLINE_DROP, writingZone } from './controller/ladder.ts';
import { exportAnnotations } from './export.ts';
import { ANCHOR_INHERITANCE, GROUP_INHERITANCE } from './model/frames.ts';
import { decompose } from './model/matrix.ts';
import { BONE } from './model/palette.ts';
import {
  backgroundOf,
  DEFAULT_STYLE,
  fromStrokePoints,
  LOGICAL_WIDTH,
  markersOf,
  rulerUnit,
  type StrokeGeometry,
  strokeLength,
  toStrokePoints,
} from './model/shapes.ts';
import type {
  CounterGeometry,
  ImageGeometry,
  MosaicStyle,
  Point,
  RulerGeometry,
  SegmentGeometry,
  Shape,
  TextGeometry,
  Transform,
} from './model/shapes.ts';
import { applyTransform, bounds, hitTest, obbCorners, pagePoints, pictureBox, pictureLayout } from './render/geometry.ts';
import { fontSizeOf, textPageSize } from './render/measure.ts';
import { RULER_PLACED_DEPTH, rulerFrame, rulerMetrics, rulerUnitTag } from './render/ruler.ts';
import { viewportForRect } from './render/viewport.ts';
import type { OpBatch, Provisional, StrokeProvisional, TransformPreview } from './sync/ops.ts';

function solo(hooks: Partial<ControllerHooks> = {}): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, ...hooks });
}

/** Wire two controllers as peers: each one's committed ops feed the other. */
function pair() {
  let a!: Controller;
  let b!: Controller;
  a = new Controller({
    author: 'a',
    emitOps: (batch: OpBatch) => b.applyRemoteOps(batch),
    onChange: () => {},
  });
  b = new Controller({
    author: 'b',
    emitOps: (batch: OpBatch) => a.applyRemoteOps(batch),
    onChange: () => {},
  });
  return { a, b };
}

/** Put the rotation ring up: a tap on the pivot dot arms it ({@link finishPivotDrag}). */
function armPivot(c: Controller) {
  showPivot(c);
  const p = c.liveLayer().selection!.pivot!;
  c.pointerMove(p);
  c.pointerDown(p);
  c.pointerUp(p);
}

/** Rest the pointer on the rotation arc, which brings the pivot dot out to be grabbed. */
function showPivot(c: Controller) {
  c.pointerMove(onRing(c));
}

/** The middle of the drawn arc: where rotation is taken hold of. */
function onRing(c: Controller): Point {
  const sel = c.liveLayer().selection!;
  const { r, at } = sel.spin!;
  return { x: sel.pivot!.x + Math.cos(at) * r, y: sel.pivot!.y + Math.sin(at) * r };
}

/** What a press at `pt` would take hold of on the current frame, without pressing: the
 *  hover and the press are the one hit test, so what lights is what would be grabbed. */
function controlUnder(c: Controller, pt: Point): string | null {
  c.pointerMove(pt);
  return c.liveLayer().selection?.hot ?? null;
}

/** Run `body` with the clock well past every duration the controller waits on. */
function atTheEnd<T>(body: () => T): T {
  const real = performance.now.bind(performance);
  performance.now = () => real() + 60_000;
  try {
    return body();
  } finally {
    performance.now = real;
  }
}

/** An angle folded into (-pi, pi], for comparing two of them. */
function wrap(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function drawStroke(c: Controller) {
  c.setTool('pen');
  // A placement selects what it placed, handles and all; these fixtures draw one mark on
  // top of another, where a press would otherwise land on the last one's corner.
  c.deselect();
  c.pointerDown({ x: 10, y: 10 });
  c.pointerMove({ x: 20, y: 20 });
  c.pointerUp({ x: 30, y: 30 });
}

describe('Controller collaboration', () => {
  it('relays a committed stroke to the peer', () => {
    const { a, b } = pair();
    drawStroke(a);
    assert.equal(a.scene.shapes().length, 1);
    assert.equal(b.scene.shapes().length, 1);
    assert.equal(a.scene.shapes()[0]!.id, b.scene.shapes()[0]!.id);
  });

  it('undoes a stroke after undoing its erasure', () => {
    const c = solo();
    drawStroke(c);
    const id = c.scene.shapes()[0]!.id;
    c.erase([id]);
    c.undo();
    assert.equal(c.scene.shapes().length, 1);
    // The erase's undo wrote the field last, but that write was this author's own.
    c.undo();
    assert.equal(c.scene.shapes().length, 0);
  });

  it('undo/redo on one peer propagates to the other', () => {
    const { a, b } = pair();
    drawStroke(a);
    a.undo();
    assert.equal(a.scene.shapes().length, 0);
    assert.equal(b.scene.shapes().length, 0);
    a.redo();
    assert.equal(a.scene.shapes().length, 1);
    assert.equal(b.scene.shapes().length, 1);
  });

  it('both peers drawing at once converge to both shapes', () => {
    const { a, b } = pair();
    drawStroke(a);
    drawStroke(b);
    assert.equal(a.scene.shapes().length, 2);
    assert.equal(b.scene.shapes().length, 2);
    assert.deepEqual(
      a.scene
        .shapes()
        .map((s) => s.id)
        .sort(),
      b.scene
        .shapes()
        .map((s) => s.id)
        .sort(),
    );
  });

  it('a rebuilt surface keeps minting fresh ids after a backlog replay', () => {
    // A surface rebuild starts a new Controller with the SAME author and seq back at 0, then
    // hydrates from the log. The next stroke must not reuse an id the replay restored.
    const log: OpBatch[] = [];
    const before = new Controller({
      author: 'a',
      emitOps: (batch: OpBatch) => log.push(batch),
      onChange: () => {},
    });
    drawStroke(before);
    drawStroke(before);

    const after = new Controller({
      author: 'a',
      emitOps: (batch: OpBatch) => log.push(batch),
      onChange: () => {},
    });
    for (const batch of log.slice()) after.applyRemoteOps(batch);
    assert.equal(after.scene.shapes().length, 2, 'replay restored both shapes');

    drawStroke(after);
    const ids = after.scene.shapes().map((s) => s.id);
    assert.equal(after.scene.shapes().length, 3, 'the new stroke is a third shape, not an overwrite');
    assert.equal(new Set(ids).size, 3, 'all ids are distinct');
  });

  it("a peer's ids never advance this author's counter", () => {
    const c = solo();
    c.applyRemoteOps([{ id: 'b:7', stamp: c.tick(), fields: {} }]);
    drawStroke(c);
    assert.ok(
      c.scene.shapes().some((s) => s.id === 'a:1'),
      "own numbering is untouched by another author's ids",
    );
  });

  it('the laser is a pointer: it streams presses, never a trail, and fades locally', () => {
    const sent: { x: number; y: number; kind: string; down: boolean }[] = [];
    const c = new Controller({
      author: 'a',
      emitOps: () => {},
      emitCursor: (x, y, opts) => sent.push({ x, y, kind: opts.kind, down: opts.down }),
      onChange: () => {},
      // A trail that fades after the release, as the surface says this one does.
      pointerStyle: (kind) => ({
        id: kind ?? '',
        keepSecs: 2,
        animating: (history, secs) => kind === 'laser' && history.presses(0, secs).length > 0,
      }),
    });
    c.setPointer('laser');
    c.setStyle({ color: '#2E7DEE' });
    c.pointerDown({ x: 0, y: 0, p: 0.4 });
    c.pointerMove({ x: 10, y: 0, p: 0.8 });

    // What goes on the wire is the pointer, not the comet. A peer derives the trail.
    assert.deepEqual(
      sent.map((s) => `${s.kind}${s.down ? '+' : '-'}`),
      ['laser+', 'laser+'],
      'the press is announced on its own edge, not with the next move',
    );

    // The layer carries the pointer and its history, never a drawing.
    const own = c.liveLayer().pointers?.at(-1);
    assert.ok(own, "the user's own laser is on the layer while it is out");
    assert.equal(own.kind, 'laser');
    assert.equal(own.color, '#2E7DEE', 'the laser takes the selected colour');
    assert.equal(own.history.presses(0, own.atSecs).length, 1, 'and the drag it is in the middle of is in its history');

    // Release stops the trail growing but keeps it lit to fade out locally. Nothing about the fade is streamed.
    c.pointerUp({ x: 10, y: 0, p: 0 });
    assert.equal(sent.at(-1)!.down, false, 'the release is announced too');
    assert.equal(c.liveLayer().pointers?.length, 1, 'still drawn while its streak fades');
    assert.equal(c.advanceTransient(), true, 'still animating while the trail fades');
  });

  /** A hovering laser has laid no press down, but the pointer itself is still on screen. */
  it('shows a hovering laser with no press in its history', () => {
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
    c.setPointer('laser');
    c.pointerMove({ x: 0, y: 0 });
    c.pointerMove({ x: 40, y: 40 });
    const own = c.liveLayer().pointers?.at(-1);
    assert.ok(own);
    assert.equal(own.history.presses(0, own.atSecs).length, 0, 'a trail is a drag');
    assert.equal(c.advanceTransient(), false, 'and nothing is animating');
  });

  it('keeps the pointer when a tool is picked up, and stands the tool down when it is', () => {
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
    c.setTool('pen');
    c.setPointer('arrowhead');
    assert.equal(c.getTool(), 'none', 'reaching for a pointer puts the pen down');

    c.setTool('pen');
    assert.equal(c.getPointer(), 'arrowhead', 'and reaching back for the pen keeps the pointer');

    // A press with a tool in hand is ink, not a click somebody watching should see.
    c.pointerDown({ x: 0, y: 0, p: 0.5 });
    c.pointerMove({ x: 10, y: 10, p: 0.5 });
    c.pointerUp({ x: 10, y: 10, p: 0.5 });
    assert.equal(c.scene.shapes().length, 1, 'the pen drew');
    const own = c.liveLayer().pointers?.at(-1);
    assert.equal(own?.kind, 'arrowhead', 'and this hand is still drawn as an arrowhead');
    assert.equal(own.history.presses(0, own.atSecs).length, 0, 'which recorded no press of its own');
  });

  it("takes a peer's pointer as a pointer and a history, never as a drawing", () => {
    const c = solo();
    // The level, not the edge, which is what makes a dropped sample cost one frame.
    c.applyRemoteCursor('b', 0, 0, { kind: 'laser', down: true });
    c.applyRemoteCursor('b', 10, 0, { kind: 'laser', down: true, pressure: 0.9 });
    const peer = c.liveLayer().pointers?.[0];
    assert.ok(peer, "the peer's pointer is drawn");
    assert.equal(peer.kind, 'laser');
    const press = peer.history.presses(0, peer.atSecs)[0];
    assert.ok(press, 'the press edge was derived from the level');
    assert.equal(press.until, null, 'and it is still held');
    // Pressure rides in as an event parameter, whether or not this pointer reads it.
    assert.equal(peer.history.at(peer.atSecs)?.pressure, 0.9);

    // A peer that names no pointer is drawn as the one the surface says stands for none.
    c.applyRemoteCursor('c', 5, 5);
    assert.ok(
      c.liveLayer().pointers?.find((p) => p.kind === ''),
      'the plain dot, with no style',
    );
    const styled = new Controller({
      author: 'a',
      emitOps: () => {},
      onChange: () => {},
      pointerStyle: (kind) => ({ id: kind ?? 'dot', keepSecs: 1, animating: () => false }),
    });
    styled.applyRemoteCursor('c', 5, 5);
    assert.equal(styled.liveLayer().pointers?.[0]?.kind, 'dot', "the surface's, with one");
  });

  const counterNums = (c: Controller) =>
    c.scene
      .shapes()
      .filter((s) => s.type === 'counter')
      .map((s) => (s.geometry as CounterGeometry).n)
      .sort((x, y) => x - y);

  it('counter places auto-incrementing badges and clear resets numbering', () => {
    const { a, b } = pair();
    a.setTool('counter');
    a.pointerDown({ x: 100, y: 100 });
    a.pointerDown({ x: 200, y: 100 });
    assert.deepEqual(counterNums(a), [1, 2], 'each placement increments');
    // The peer converges to both badges.
    assert.equal(b.scene.shapes().filter((s) => s.type === 'counter').length, 2);
    a.clear();
    a.setTool('counter');
    a.pointerDown({ x: 100, y: 100 });
    assert.deepEqual(counterNums(a), [1], 'clear resets the counter to 1');
  });

  it('deleting a counter renumbers the ones after it (and undo restores)', () => {
    const c = solo();
    c.setTool('counter');
    c.pointerDown({ x: 0, y: 0 }); // 1
    c.pointerDown({ x: 50, y: 0 }); // 2
    c.pointerDown({ x: 100, y: 0 }); // 3
    const ids = c.scene.shapes().map((s) => s.id);
    c.erase([ids[1]!]); // delete #2
    assert.deepEqual(counterNums(c), [1, 2], '3 became 2 after deleting 2');
    // Placing another continues the (now contiguous) sequence.
    c.pointerDown({ x: 150, y: 0 });
    assert.deepEqual(counterNums(c), [1, 2, 3], 'next placement is 3, not 4');
    c.undo(); // undo the placement
    c.undo(); // undo the delete → counter restored AND survivors renumbered back
    assert.deepEqual(counterNums(c), [1, 2, 3], 'undo restores the deleted counter and numbering');
  });

  it('the none tool draws nothing', () => {
    const c = solo();
    c.setTool('none');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 20, y: 20 });
    c.pointerUp({ x: 40, y: 40 });
    assert.equal(c.scene.shapes().length, 0, 'no shape is created');
  });

  it('select tool moves a shape and undo restores it', () => {
    const c = solo();
    const id = c.addImage('data:x', 100, 100, 500, 500); // transform x/y = 450
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 480, y: 480 }); // inside, clear of the pivot dot → move
    c.pointerMove({ x: 530, y: 450 });
    c.pointerUp({ x: 530, y: 450 });
    let t = decompose(c.scene.get(id)!.transform);
    assert.ok(t.x === 500 && t.y === 420, 'moved by the pointer delta');
    c.undo();
    t = decompose(c.scene.get(id)!.transform);
    assert.ok(t.x === 450 && t.y === 450, 'undo restores the original transform');
    c.redo();
    assert.equal(decompose(c.scene.get(id)!.transform).x, 500, 'redo re-applies the move');
  });

  it('deselect drops the selection and the gesture in hand', () => {
    const c = solo();
    const id = c.addImage('data:x', 100, 100, 500, 500);
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 480, y: 480 }); // inside, clear of the pivot dot → a move is now in hand
    c.pointerMove({ x: 530, y: 450 });
    assert.ok(c.isTransforming(), 'a gesture is in flight');
    // What leaving the surface calls: the session is over, so the frame and its handles
    // can't stay painted over a picture nobody can touch.
    c.deselect();
    assert.deepEqual(c.getSelectedIds(), [], 'nothing stays selected');
    assert.ok(!c.isTransforming(), 'and no gesture is left holding it');
  });

  it('select tool resizes an image uniformly (aspect-locked) from a corner', () => {
    const c = solo();
    const id = c.addImage('data:x', 100, 100, 100, 100); // box (50,50)-(150,150)
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 150, y: 150 }); // grab BR corner
    c.pointerMove({ x: 250, y: 250 }); // drag out to double it
    c.pointerUp({ x: 250, y: 250 });
    const t = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(t.scaleX - 2) < 1e-6 && Math.abs(t.scaleY - 2) < 1e-6, 'scaled ×2 uniformly');
    assert.ok(Math.abs(t.x - 50) < 1e-6 && Math.abs(t.y - 50) < 1e-6, 'the opposite (TL) corner stays pinned');
  });

  it('select tool rotates about the shape center', () => {
    const c = solo();
    const id = c.addImage('data:x', 100, 100, 100, 100); // center (100,100), the pivot
    c.setTool('select');
    c.select(id);
    // The arc sits off the box's long side; sweeping a quarter turn from there is +90°.
    c.pointerDown(onRing(c));
    c.pointerMove({ x: 100, y: 184 });
    c.pointerUp({ x: 184, y: 100 });
    const s = c.scene.get(id)!;
    assert.ok(Math.abs(decompose(s.transform).rotation - Math.PI / 2) < 1e-6, 'rotated ~90°');
    const cs = obbCorners(s);
    const cx = (cs[0].x + cs[2].x) / 2;
    const cy = (cs[0].y + cs[2].y) / 2;
    assert.ok(Math.abs(cx - 100) < 1e-6 && Math.abs(cy - 100) < 1e-6, 'center stays pinned');
  });

  it('clear erases everything as one undoable action', () => {
    const { a, b } = pair();
    drawStroke(a);
    drawStroke(a);
    a.clear();
    assert.equal(b.scene.shapes().length, 0);
    a.undo();
    assert.equal(a.scene.shapes().length, 2);
    assert.equal(b.scene.shapes().length, 2);
  });
});

describe('selection style inspector', () => {
  it("reflects the selected shape's style (determinate, single select)", () => {
    const c = solo();
    drawStroke(c);
    const id = c.scene.shapes()[0]!.id;
    c.setTool('select');
    c.select(id);
    const sel = c.selectionStyle();
    assert.ok(sel);
    assert.equal(sel.color.value, '#C8102E');
    assert.equal(sel.color.mixed, false);
    assert.equal(sel.size.value, 4);
  });

  it("summarizes a mosaic's options one by one, over the mosaics alone", () => {
    const c = solo();
    // Two mosaics that agree on the effect and disagree on the strength, and a stroke clear of both.
    const mosaicAt = (x: number, opts: Partial<MosaicStyle>) => {
      c.setTool('mosaic');
      c.setStyle({ mosaic: { effect: 'blur', strength: 4, ...opts } });
      c.pointerDown({ x, y: 0 });
      c.pointerMove({ x: x + 50, y: 50 });
      c.pointerUp({ x: x + 50, y: 50 });
    };
    mosaicAt(0, {});
    // Clear of the first one's corner handles, which a placement leaves live.
    mosaicAt(100, { strength: 9, scrim: 0.5 });
    c.setTool('pen');
    c.pointerDown({ x: 300, y: 300 });
    c.pointerMove({ x: 340, y: 340 });
    c.pointerUp({ x: 340, y: 340 });
    // Every marquee starts on empty canvas: a press on a shape grabs it instead.
    const marquee = (x0: number, y0: number, x1: number, y1: number) => {
      c.setTool('select');
      c.select(null);
      c.pointerDown({ x: x0, y: y0 });
      c.pointerMove({ x: x1, y: y1 });
      c.pointerUp({ x: x1, y: y1 });
      return c.selectionStyle()!;
    };

    const both = marquee(150, 150, 0, 0);
    assert.equal(both.mosaic?.effect.mixed, false, 'they agree on the effect');
    assert.equal(both.mosaic?.strength.mixed, true, 'and disagree on the strength');
    assert.equal(both.mosaic?.scrim.mixed, true);
    assert.equal(both.mosaicOnly, true);

    // With the stroke in the selection the options still summarize over the mosaics only,
    // but the selection is no longer mosaics alone, which the Size and Opacity controls read.
    const withInk = marquee(400, 0, 0, 400);
    assert.equal(withInk.mosaic?.effect.value, 'blur');
    assert.equal(withInk.mosaicOnly, false);

    // And a selection with no mosaic in it has nothing to say about any of them.
    const inkOnly = marquee(250, 250, 400, 400);
    assert.equal(inkOnly.mosaic, null);
    assert.equal(inkOnly.mosaicOnly, false);
  });

  it('keeps ink and ground apart: one brush colour each, neither touching the other', () => {
    const c = solo();
    // Setting either palette must leave the other where it was: the reason `background` exists.
    c.setStyle({ color: '#cc2222' });
    c.setStyle({ background: '#0a0b0c' });
    assert.equal(c.getStyle().color, '#cc2222');
    assert.equal(backgroundOf(c.getStyle()), '#0a0b0c');
    c.setStyle({ background: '#ffffff' });
    assert.equal(c.getStyle().color, '#cc2222', 'picking a ground moved the ink');

    // A shape freezes both, and the inspector answers for both.
    c.setTool('mosaic');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 50, y: 50 });
    c.pointerUp({ x: 50, y: 50 });
    const mos = c.scene.shapes()[0]!;
    assert.equal(mos.style.color, '#cc2222');
    assert.equal(backgroundOf(mos.style), '#ffffff');
    c.setTool('select');
    c.select(mos.id);
    const sel = c.selectionStyle()!;
    assert.equal(sel.color.value, '#cc2222');
    assert.equal(sel.background.value, '#ffffff');

    // And the inspector edits them apart too.
    c.styleSelection({ background: '#fef3c7' });
    assert.equal(backgroundOf(c.scene.get(mos.id)!.style), '#fef3c7');
    assert.equal(c.scene.get(mos.id)!.style.color, '#cc2222', 'a ground edit moved the ink');
  });

  it('answers Bone for a shape that never named a background', () => {
    const c = solo();
    drawStroke(c);
    const id = c.scene.shapes()[0]!.id;
    // A stroke drawn before the field existed still has a ground to report.
    const bare = { ...c.scene.get(id)!.style };
    delete bare.background;
    assert.equal(backgroundOf(bare), BONE);
    c.setTool('select');
    c.select(id);
    assert.equal(c.selectionStyle()!.background.value, DEFAULT_STYLE.background);
  });

  it('styleSelection writes a scrim to the mosaics and to nothing else', () => {
    const c = solo();
    c.setTool('mosaic');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 50, y: 50 });
    c.pointerUp({ x: 50, y: 50 });
    c.setTool('pen');
    c.pointerDown({ x: 300, y: 300 });
    c.pointerMove({ x: 340, y: 340 });
    c.pointerUp({ x: 340, y: 340 });
    const [mos, stroke] = c.scene.shapes().map((sh) => sh.id) as [string, string];
    c.setTool('select');
    c.pointerDown({ x: 400, y: 0 });
    c.pointerMove({ x: 0, y: 400 });
    c.pointerUp({ x: 0, y: 400 });
    c.styleSelection({ mosaic: { scrim: 0.75 } });
    assert.equal(c.scene.get(mos)!.style.mosaic?.scrim, 0.75);
    assert.equal(c.scene.get(stroke)!.style.mosaic, undefined, 'a stroke gained mosaic options');
  });

  it('is null when nothing is selected', () => {
    const c = solo();
    assert.equal(c.selectionStyle(), null);
    drawStroke(c);
    assert.equal(c.selectionStyle(), null, 'a stroke leaves nothing selected');
    c.setTool('select');
    c.pointerDown({ x: 15, y: 15 });
    c.pointerUp({ x: 15, y: 15 });
    assert.notEqual(c.selectionStyle(), null, 'the stroke, taken hold of');
    c.deselect();
    assert.equal(c.selectionStyle(), null);
  });

  it('styleSelection restyles the selection as one undoable action', () => {
    const c = solo();
    drawStroke(c);
    const id = c.scene.shapes()[0]!.id;
    c.setTool('select');
    c.select(id);
    // A translucent colour is one value: the opacity travels in it.
    c.styleSelection({ color: '#2e7dee80', size: 8 });
    const s = c.scene.get(id)!;
    assert.equal(s.style.color, '#2e7dee80');
    assert.equal(s.style.size, 8);
    c.undo();
    const u = c.scene.get(id)!;
    assert.equal(u.style.color, '#C8102E');
    assert.equal(u.style.size, 4);
  });

  it('propagates a restyle to the peer', () => {
    const { a, b } = pair();
    drawStroke(a);
    const id = a.scene.shapes()[0]!.id;
    a.setTool('select');
    a.select(id);
    a.styleSelection({ color: '#22B573' });
    assert.equal(b.scene.get(id)!.style.color, '#22B573');
  });

  it('leaves the global brush untouched (separate from selection state)', () => {
    const c = solo();
    drawStroke(c);
    const id = c.scene.shapes()[0]!.id;
    c.setTool('select');
    c.select(id);
    c.styleSelection({ color: '#2E7DEE' });
    // A fresh stroke (pen tool → drops the selection) keeps the default brush color.
    drawStroke(c);
    const fresh = c.scene.shapes().find((s) => s.id !== id)!;
    assert.equal(fresh.style.color, '#C8102E');
  });

  it('coalesces a rapid slider drag into one undo entry', () => {
    const c = solo();
    drawStroke(c);
    const id = c.scene.shapes()[0]!.id;
    c.setTool('select');
    c.select(id);
    // Three restyles in immediate succession (as dragging a bar would) fold into one.
    c.styleSelection({ color: '#c8102ee6' });
    c.styleSelection({ color: '#c8102eb3' });
    c.styleSelection({ color: '#c8102e80' });
    assert.equal(c.scene.get(id)!.style.color, '#c8102e80');
    c.undo();
    assert.equal(c.scene.get(id)!.style.color, '#C8102E', 'one undo reverts the whole drag');
  });

  it("maps the size control to a text node's font size", () => {
    const c = solo();
    const id = c.addText(50, 50); // default palette size 4 → fontSize 20
    c.setTool('select');
    c.select(id);
    assert.equal(c.selectionStyle()!.size.value, 4);
    c.styleSelection({ size: 6 });
    const t = c.scene.get(id)!;
    assert.equal(t.style.fontSize, 6 * 5);
    assert.equal(c.selectionStyle()!.size.value, 6);
  });
});

describe('arrow end and bend drags', () => {
  /** A diagonal arrow from (100,100) to (300,200), left selected. */
  function selectedArrow(c: Controller): string {
    c.setTool('arrow');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 200 });
    c.pointerUp({ x: 300, y: 200 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setTool('select');
    c.select(id);
    return id;
  }

  const span = (c: Controller, id: string) => pagePoints(c.scene.resolvedShape(id)!).map((p) => [Math.round(p.x), Math.round(p.y)]);

  const frame = (c: Controller) => c.liveLayer().selection!;

  it('offers a handle on each end instead of a box, and no scale or rotate', () => {
    const c = solo();
    selectedArrow(c);
    const sel = frame(c);
    assert.deepEqual(sel.ends!.span, [
      { x: 100, y: 100 },
      { x: 300, y: 200 },
    ]);
    assert.deepEqual([sel.ends!.a, sel.ends!.b], [true, true], 'both ends are draggable');
    assert.equal(sel.pivot, null, 'an arrow has no pivot to turn about');
    assert.equal(sel.handles, false, "and doesn't scale from corners");
    assert.equal(sel.ends!.curve, null, 'a fresh arrow is straight');
    assert.deepEqual(sel.ends!.bend, { x: 200, y: 150 }, 'the bend handle waits at the midpoint');
  });

  it('drags one end and leaves the other where it was (one undoable action)', () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 300, y: 200 }); // grab end b
    c.pointerMove({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.deepEqual(
      span(c, id),
      [
        [100, 100],
        [400, 400],
      ],
      'only the head moved',
    );
    c.undo();
    assert.deepEqual(
      span(c, id),
      [
        [100, 100],
        [300, 200],
      ],
      'undo restores the span',
    );
    c.redo();
    assert.deepEqual(
      span(c, id),
      [
        [100, 100],
        [400, 400],
      ],
      'redo re-applies it',
    );
  });

  it('grabs the nearer end, and leaves the arrow alone when neither is near', () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 104, y: 104 }); // near end a
    c.pointerMove({ x: 0, y: 0 });
    c.pointerUp({ x: 0, y: 0 });
    assert.deepEqual(
      span(c, id),
      [
        [0, 0],
        [300, 200],
      ],
      'the tail moved',
    );
    // A grab on the arrow clear of every handle moves the whole thing. (The midpoint is the
    // bend handle, so this takes a point a quarter along.)
    c.pointerDown({ x: 75, y: 50 });
    c.pointerMove({ x: 85, y: 50 });
    c.pointerUp({ x: 85, y: 50 });
    assert.deepEqual(
      span(c, id),
      [
        [10, 0],
        [310, 200],
      ],
      'both ends moved together',
    );
  });

  it("keeps the arrow's transform, so a moved arrow's ends still land under the pointer", () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 150, y: 125 }); // on the arrow, clear of every handle → move
    c.pointerMove({ x: 200, y: 125 });
    c.pointerUp({ x: 200, y: 125 }); // span is now (150,100)-(350,200)
    c.pointerDown({ x: 350, y: 200 }); // grab the head at its new place
    c.pointerMove({ x: 350, y: 400 });
    c.pointerUp({ x: 350, y: 400 });
    assert.deepEqual(
      span(c, id),
      [
        [150, 100],
        [350, 400],
      ],
      'the end follows the pointer',
    );
    assert.notDeepEqual(c.scene.get(id)!.transform, [1, 0, 0, 1, 0, 0], "the move's transform stayed");
  });

  it('Escape puts a dragged end back where it was grabbed', () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 300, y: 200 });
    c.pointerMove({ x: 400, y: 400 });
    assert.equal(c.isTransforming(), true, 'the drag is in flight');
    c.cancelStroke(); // what Escape calls
    assert.deepEqual(
      span(c, id),
      [
        [100, 100],
        [300, 200],
      ],
      'reverted',
    );
    assert.equal(c.isTransforming(), false);
    // The aborted drag left no undo entry.
    c.undo();
    assert.equal(c.scene.resolvedShape(id), null);
  });

  it("puts the delete handle off the span's midpoint, clear of both ends", () => {
    const c = solo();
    const id = selectedArrow(c);
    const { del, ends } = frame(c);
    assert.ok(del, 'the Select tool offers a delete handle');
    const from = (p: { x: number; y: number }) => Math.hypot(del.x - p.x, del.y - p.y);
    assert.ok(from(ends!.span[0]) > 20 && from(ends!.span[1]) > 20, 'not under an end handle');
    c.pointerDown(del);
    c.pointerUp(del);
    assert.equal(c.scene.resolvedShape(id), null, 'the handle erased the arrow');
  });

  it('offers no handle on an end a reference frame pins', () => {
    const c = solo();
    const id = selectedArrow(c);
    const el = c.addReferenceFrame({ w: 100, h: 60 }, { x: 0.5, y: 0.5 }, { x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0 });
    c.anchorEndpoint(id, 'a', el);
    const sel = frame(c);
    assert.deepEqual([sel.ends!.a, sel.ends!.b], [false, true], 'only the free end drags');
    // Grabbing the pinned end does nothing to it; the free end still drags.
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(span(c, id)[0], [100, 100], 'the pinned end stayed put');
    c.select(id);
    c.pointerDown({ x: 300, y: 200 });
    c.pointerMove({ x: 320, y: 220 });
    c.pointerUp({ x: 320, y: 220 });
    assert.deepEqual(
      span(c, id),
      [
        [100, 100],
        [320, 220],
      ],
      'the free end still moved',
    );
  });

  it('streams the dragged span to peers and commits it on release', () => {
    const frames: TransformPreview[] = [];
    let peer!: Controller;
    const c = new Controller({
      author: 'a',
      emitOps: (batch: OpBatch) => peer.applyRemoteOps(batch),
      emitTransform: (f) => {
        frames.push(f);
        peer.applyRemoteTransform(f);
      },
      onChange: () => {},
    });
    peer = new Controller({ author: 'b', emitOps: (batch: OpBatch) => c.applyRemoteOps(batch), onChange: () => {} });
    const id = selectedArrow(c);
    const rendered = () => pagePoints(peer.shapesForRender().find((s) => s.id === id)!).map((p) => [Math.round(p.x), Math.round(p.y)]);
    c.pointerDown({ x: 300, y: 200 });
    c.pointerMove({ x: 400, y: 400 });
    assert.deepEqual(frames.at(-1)!.entries[0]!.geometry, { a: { x: 100, y: 100 }, b: { x: 400, y: 400 } });
    assert.deepEqual(
      rendered(),
      [
        [100, 100],
        [400, 400],
      ],
      'the peer previews the drag',
    );
    assert.deepEqual(
      span(peer, id),
      [
        [100, 100],
        [300, 200],
      ],
      'its committed span is untouched',
    );
    c.pointerUp({ x: 400, y: 400 });
    assert.equal(frames.at(-1)!.done, true, 'release emits a done frame');
    assert.deepEqual(
      span(peer, id),
      [
        [100, 100],
        [400, 400],
      ],
      'and the committed span catches up',
    );
  });

  it('bends the arrow through the pointer, and the handle follows the bow', () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 200, y: 150 }); // the bend handle, at the midpoint
    c.pointerMove({ x: 200, y: 60 });
    c.pointerUp({ x: 200, y: 60 });
    const g = c.scene.get(id)!.geometry as SegmentGeometry;
    assert.ok(g.curve, 'the arrow carries a curve now');
    assert.deepEqual(
      span(c, id),
      [
        [100, 100],
        [300, 200],
      ],
      "the ends didn't move",
    );
    // The curve is stored relative to the ends, so the handle is exactly where it was dropped.
    assert.deepEqual(frame(c).ends!.bend, { x: 200, y: 60 });
    assert.equal(hitTest(c.scene.resolvedShape(id)!, 200, 60, 2), true, 'the ink bows through it');
    assert.equal(hitTest(c.scene.resolvedShape(id)!, 200, 150, 2), false, 'and not along the chord');
  });

  it('carries the bow when an end moves, since the curve is relative to both', () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 200, y: 150 });
    c.pointerMove({ x: 200, y: 100 }); // bow half the chord's normal
    c.pointerUp({ x: 200, y: 100 });
    const before = (c.scene.get(id)!.geometry as SegmentGeometry).curve!;
    // Double the arrow's length by dragging the head out along its own direction.
    c.pointerDown({ x: 300, y: 200 });
    c.pointerMove({ x: 500, y: 300 });
    c.pointerUp({ x: 500, y: 300 });
    const after = (c.scene.get(id)!.geometry as SegmentGeometry).curve!;
    assert.deepEqual(after, before, 'the same relative curve');
    // Which means the bow scaled with the arrow rather than staying put.
    assert.deepEqual(frame(c).ends!.bend, { x: 300, y: 100 });
  });

  it('straightens the arrow when the bend comes back to the chord', () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 200, y: 150 });
    c.pointerMove({ x: 240, y: 100 });
    c.pointerUp({ x: 240, y: 100 });
    assert.ok((c.scene.get(id)!.geometry as SegmentGeometry).curve, 'bent');
    c.pointerDown(frame(c).ends!.bend!);
    c.pointerMove({ x: 201, y: 151 }); // back onto the chord
    c.pointerUp({ x: 201, y: 151 });
    const g = c.scene.get(id)!.geometry as SegmentGeometry;
    assert.equal('curve' in g, false, 'straight again, with no curve left behind');
  });

  it('keeps the delete handle on the far side of the bow', () => {
    const c = solo();
    selectedArrow(c);
    const side = (sel: ReturnType<typeof frame>) => {
      const [a, b] = sel.ends!.span;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Which side of the chord the point is on, by the sign of the cross product.
      const cross = (p: { x: number; y: number }) => Math.sign((b.x - a.x) * (p.y - mid.y) - (b.y - a.y) * (p.x - mid.x));
      return [cross(sel.del!), cross(sel.ends!.bend!)];
    };
    c.pointerDown({ x: 200, y: 150 });
    c.pointerMove({ x: 260, y: 60 }); // bow up-screen, where delete used to sit
    c.pointerUp({ x: 260, y: 60 });
    const [del, bend] = side(frame(c));
    assert.notEqual(del, 0);
    assert.equal(del === bend, false, 'delete moved to the other side');
  });

  it('bends a connector whose ends are pinned to reference frames', () => {
    const c = solo();
    const id = selectedArrow(c);
    const el = c.addReferenceFrame({ w: 40, h: 40 }, { x: 0.5, y: 0.5 }, { x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0 });
    c.anchorEndpoint(id, 'a', el);
    c.select(id);
    // Move the element: the pinned end follows, so the chord (and the handle) shifts.
    c.updateReferenceFrame(el, { x: 100, y: 200, scaleX: 1, scaleY: 1, rotation: 0 });
    const bend = frame(c).ends!.bend;
    assert.deepEqual(bend, { x: 200, y: 200 }, 'the handle sits on the resolved chord');
    c.pointerDown(bend);
    c.pointerMove({ x: 200, y: 120 });
    c.pointerUp({ x: 200, y: 120 });
    assert.deepEqual(frame(c).ends!.bend, { x: 200, y: 120 }, 'the bow went where it was put');
    assert.deepEqual(
      span(c, id),
      [
        [100, 200],
        [300, 200],
      ],
      'the anchored end still places itself',
    );
  });

  const markers = (c: Controller, id: string) => markersOf(c.scene.get(id)!.style);

  it('wears a head at its tip and nothing else until asked', () => {
    const c = solo();
    const id = selectedArrow(c);
    assert.deepEqual(markers(c, id), { a: 'none', b: 'arrow', mid: 'none' });
    assert.equal(c.scene.get(id)!.style.markers, undefined, 'which is the absence of the field');
  });

  it('draws a line as an arrow wearing nothing', () => {
    const c = solo();
    c.setTool('line');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 200 });
    c.pointerUp({ x: 300, y: 200 });
    const shape = c.scene.shapes().at(-1)!;
    assert.equal(shape.type, 'arrow', 'one segment type');
    assert.deepEqual(markersOf(shape.style), { a: 'none', b: 'none', mid: 'none' });
  });

  it("adopts an older document's line as that same bare arrow", () => {
    const c = solo();
    // What a saved drawing (or a peer on an older build) sends.
    c.applyRemoteOps([
      {
        id: 'old:1',
        stamp: { c: 1, a: 'old' },
        fields: {
          type: 'line' as unknown as 'arrow',
          transform: [1, 0, 0, 1, 0, 0],
          geometry: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
          style: { color: '#000', size: 2 },
          z: 'a0',
          parentId: null,
          transformInheritance: GROUP_INHERITANCE,
          deleted: false,
        },
      },
    ]);
    const shape = c.scene.get('old:1')!;
    assert.equal(shape.type, 'arrow');
    assert.deepEqual(markersOf(shape.style), { a: 'none', b: 'none', mid: 'none' });
  });

  it("leaves the arrow's ends and bow alone — a marker is style, not geometry", () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 200, y: 150 });
    c.pointerMove({ x: 200, y: 60 });
    c.pointerUp({ x: 200, y: 60 }); // bend it
    const before = c.scene.get(id)!.geometry as SegmentGeometry;
    c.setParam('start', 'bar');
    assert.equal(markers(c, id).a, 'bar');
    assert.deepEqual(c.scene.get(id)!.geometry, before, "the geometry wasn't touched");
  });

  it("measures a curved arrow's reach by the bow, not the chord", () => {
    const c = solo();
    const id = selectedArrow(c);
    c.pointerDown({ x: 200, y: 150 });
    c.pointerMove({ x: 200, y: 40 });
    c.pointerUp({ x: 200, y: 40 });
    const b = bounds(c.scene.resolvedShape(id)!);
    assert.ok(b.minY < 60, `the bow is inside the bounds (minY ${b.minY})`);
    // So a marquee that only crosses the bow still selects it.
    c.select(null);
    c.pointerDown({ x: 150, y: 20 });
    c.pointerMove({ x: 260, y: 55 });
    c.pointerUp({ x: 260, y: 55 });
    assert.deepEqual(c.getSelectedIds(), [id], 'the marquee caught it by its bow');
  });

  it('takes an arrow by the ink, not by the empty half of its box', () => {
    const c = solo();
    const id = selectedArrow(c);
    const pts = pagePoints(c.scene.resolvedShape(id)!);
    const a = pts[0]!;
    const b = pts[1]!;
    // The corner of the box the arrow runs away from: a hover there offers nothing, so
    // neither may a sweep over it.
    const away = { x: a.x, y: b.y };
    c.select(null);
    c.pointerDown({ x: away.x - 20, y: away.y - 20 });
    c.pointerMove({ x: away.x + 20, y: away.y + 20 });
    assert.equal(c.liveLayer().hover!.length, 0, 'nothing of the arrow is in there');
    c.pointerUp({ x: away.x + 20, y: away.y + 20 });
    assert.deepEqual(c.getSelectedIds(), []);
    // Over the line itself it is taken.
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    c.pointerDown({ x: mid.x - 40, y: mid.y - 40 });
    c.pointerMove({ x: mid.x + 40, y: mid.y + 40 });
    c.pointerUp({ x: mid.x + 40, y: mid.y + 40 });
    assert.deepEqual(c.getSelectedIds(), [id]);
  });
});

describe('multi selection', () => {
  /** Two images with known page bounds: A = [50,50]–[150,150], B = [350,350]–[450,450]. */
  function twoImages(c: Controller): [string, string] {
    return [
      c.addImage('a', 100, 100, 100, 100), // center (100,100) → box (50,50)-(150,150)
      c.addImage('b', 100, 100, 400, 400), // center (400,400) → box (350,350)-(450,450)
    ];
  }

  /** Both images selected by a sweep over the page; the group frame is [50,50]-[450,450]. */
  function bothSelected(c: Controller): [string, string] {
    const ids = twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 });
    return ids;
  }

  it("turns and alt-resizes a group about a pivot dragged off the frame's middle", () => {
    const c = solo();
    const [a] = bothSelected(c);
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 250, y: 250 }, "the frame's middle");
    // Drag it onto the frame's top-left corner. A group's pivot is the frame's, so it is
    // held nowhere but here — no shape carries it.
    armPivot(c);
    c.pointerDown({ x: 250, y: 250 });
    c.pointerMove({ x: 50, y: 50 });
    c.pointerUp({ x: 50, y: 50 });
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 50, y: 50 });
    assert.equal(c.scene.get(a)!.pivot, null, 'and nothing was written to the shapes');

    // A quarter turn about that corner, not about the middle: A's centre (100,100) lands
    // at (0,100) rather than orbiting (250,250).
    c.pointerDown(onRing(c));
    const p = c.liveLayer().selection!.pivot!;
    const spin = c.liveLayer().selection!.spin!;
    const q = {
      x: p.x + Math.cos(spin.at + Math.PI / 2) * spin.r,
      y: p.y + Math.sin(spin.at + Math.PI / 2) * spin.r,
    };
    c.pointerMove(q);
    c.pointerUp(q);
    const box = obbCorners(c.scene.resolvedShape(a)!);
    const mid = { x: (box[0].x + box[2].x) / 2, y: (box[0].y + box[2].y) / 2 };
    assert.ok(Math.abs(mid.x - 0) < 1e-6 && Math.abs(mid.y - 100) < 1e-6, 'A orbits the corner');
  });

  it("holds a group's pivot through an alt-resize, and drops it with the selection", () => {
    const c = solo();
    const [a] = bothSelected(c);
    armPivot(c);
    c.pointerDown({ x: 250, y: 250 });
    c.pointerMove({ x: 50, y: 50 }); // the frame's top-left
    c.pointerUp({ x: 50, y: 50 });
    // Grab the bottom-right corner and pull it out with Alt: the pivot is the top-left,
    // which is where a plain resize would hold anyway, so the frame doubles about it.
    c.pointerDown({ x: 450, y: 450 });
    c.pointerMove({ x: 850, y: 850 }, { fromPivot: true });
    assert.deepEqual(c.liveLayer().selection!.pinned, { x: 50, y: 50 }, 'pinned to the pivot');
    c.pointerUp({ x: 850, y: 850 });
    const da = decompose(c.scene.get(a)!.transform);
    assert.ok(Math.abs(da.scaleX - 2) < 1e-6, 'A scaled x2');
    assert.ok(Math.abs(da.x - 50) < 1e-6 && Math.abs(da.y - 50) < 1e-6, 'about the top-left');
    // The pivot belongs to this selection and goes when it does.
    c.select(a);
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 900, y: 900 });
    c.pointerUp({ x: 900, y: 900 });
    assert.equal(c.getSelectedIds().length, 2, 'both again');
    const frame = c.liveLayer().selection!;
    const mid = {
      x: (frame.corners[0].x + frame.corners[2].x) / 2,
      y: (frame.corners[0].y + frame.corners[2].y) / 2,
    };
    assert.deepEqual(frame.pivot, mid, 'a fresh selection starts at the middle again');
  });

  it("keeps the posed frame and its pivot when the gesture's own ops come back round", () => {
    const c = solo();
    const ids = bothSelected(c);
    armPivot(c);
    c.pointerDown({ x: 250, y: 250 });
    c.pointerMove({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    // Turn the group about that pivot, then let the commit echo back through the sync
    // path the way a peer's relay returns it.
    const spin = c.liveLayer().selection!.spin!;
    const on = (t: number) => ({
      x: 100 + Math.cos(spin.at + t) * spin.r,
      y: 100 + Math.sin(spin.at + t) * spin.r,
    });
    c.pointerDown(on(0));
    c.pointerMove(on(0.6));
    c.pointerUp(on(0.6));
    const posed = c.liveLayer().selection!.corners.map((p) => ({ ...p }));
    assert.ok(Math.abs(posed[0]!.y - posed[1]!.y) > 1, 'the frame is off-axis');
    c.applyRemoteOps(
      ids.map((id) => ({
        id,
        stamp: { c: 9_999, a: 'a' },
        fields: { transform: [...c.scene.get(id)!.transform] as Transform },
      })),
    );
    assert.deepEqual(c.liveLayer().selection!.corners, posed, 'the frame stands as posed');
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 100, y: 100 }, 'and so does the pivot');
    // A peer moving one of them is a different matter: the box no longer holds it.
    c.applyRemoteOps([{ id: ids[0], stamp: { c: 10_000, a: 'b' }, fields: { transform: [1, 0, 0, 1, 700, 700] } }]);
    assert.notDeepEqual(c.liveLayer().selection!.corners, posed, 'so the frame is rebuilt');
  });

  it('keeps the posed frame through anything that leaves the ink where it is', () => {
    const c = solo();
    const ids = bothSelected(c);
    // Hang the ink off a window, the way an attachment does, then pose the group.
    const pose = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 };
    const frame = c.addReferenceFrame({ w: 600, h: 600 }, { x: 0, y: 0 }, pose);
    c.attachToReferenceFrame(ids, frame, GROUP_INHERITANCE);
    armPivot(c);
    c.pointerDown({ x: 250, y: 250 });
    c.pointerMove({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    const spin = c.liveLayer().selection!.spin!;
    const on = (t: number) => ({
      x: 100 + Math.cos(spin.at + t) * spin.r,
      y: 100 + Math.sin(spin.at + t) * spin.r,
    });
    c.pointerDown(on(0));
    c.pointerMove(on(0.6));
    c.pointerUp(on(0.6));
    const posed = c.liveLayer().selection!.corners.map((p) => ({ ...p }));
    assert.ok(Math.abs(posed[0]!.y - posed[1]!.y) > 1, 'the frame is off-axis');
    // Whatever tracks the targets restates them several times a second. None of it moves the ink,
    // so none of it may cost the user the box they just posed.
    c.previewFramePoses([{ frameId: frame, pose }]);
    c.previewFrameOrphans([]);
    c.showOrphans(true);
    assert.deepEqual(c.liveLayer().selection!.corners, posed, 'the frame stands as posed');
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 100, y: 100 }, 'and so does the pivot');
    // The window actually moving is the ink moving: the box no longer describes it.
    c.previewFramePoses([{ frameId: frame, pose: { ...pose, x: 120 } }]);
    assert.notDeepEqual(c.liveLayer().selection!.corners, posed, 'so it is rebuilt upright');
  });

  it("carries a group's pivot with the frame, and puts it back on Escape", () => {
    const c = solo();
    bothSelected(c);
    armPivot(c);
    c.pointerDown({ x: 250, y: 250 });
    c.pointerMove({ x: 150, y: 150 });
    c.pointerUp({ x: 150, y: 150 });
    // Slide the whole group: the pivot is the frame's own, so it travels with it.
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 100 });
    c.pointerUp({ x: 200, y: 100 });
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 250, y: 150 }, 'moved with the frame');
    // A pivot drag abandoned mid-flight leaves it where it was.
    c.pointerDown({ x: 250, y: 150 });
    c.pointerMove({ x: 400, y: 300 });
    c.cancelStroke();
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 250, y: 150 }, 'put back');
  });

  it('marquee selects every shape whose bounds intersect the drag', () => {
    const c = solo();
    const [a, b] = twoImages(c);
    c.setTool('select');
    // Drag a band over the whole page.
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
  });

  it('outlines what the sweep is about to take, the way a hover does', () => {
    const c = solo();
    const [a, b] = twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 200, y: 200 });
    assert.equal(c.liveLayer().hover!.length, 1, 'A is under the sweep, B is not');
    c.pointerMove({ x: 500, y: 500 });
    assert.equal(c.liveLayer().hover!.length, 2);
    c.pointerUp({ x: 500, y: 500 });
    // Taken, so the frame says so and the pending outlines go.
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
    assert.equal(c.liveLayer().hover!.length, 0);
  });

  it('marquee selects only the shapes it actually reaches', () => {
    const c = solo();
    const [a] = twoImages(c);
    c.setTool('select');
    // A band that covers A but stops well short of B.
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 200, y: 200 });
    c.pointerUp({ x: 200, y: 200 });
    assert.deepEqual(c.getSelectedIds(), [a]);
  });

  it('puts the selection away when the hand is emptied', () => {
    const c = solo();
    const [a] = twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(c.getSelectedIds(), [a]);
    // Nothing can act on a frame with no tool in hand, so none is left painted.
    c.setTool('none');
    assert.deepEqual(c.getSelectedIds(), []);
    assert.equal(c.liveLayer().selection, null);
  });

  it('a bare tap on empty space clears the selection', () => {
    const c = solo();
    twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 });
    assert.equal(c.getSelectedIds().length, 2);
    // Down+up on empty space with no drag → deselect.
    c.pointerDown({ x: 480, y: 480 });
    c.pointerUp({ x: 480, y: 480 });
    assert.equal(c.getSelectedIds().length, 0);
  });

  it("a selecting press is the Select tool's whatever is in hand", () => {
    const c = solo();
    const [a, b] = twoImages(c);
    c.setTool('rect');
    c.select(a);
    // A tap where nothing may be drawn puts the selection away and draws nothing.
    c.pointerDown({ x: 480, y: 480 }, { selecting: true });
    c.pointerUp({ x: 480, y: 480 });
    assert.deepEqual(c.getSelectedIds(), []);
    // A drag there sweeps a marquee rather than a box.
    c.pointerDown({ x: 0, y: 0 }, { selecting: true });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
    assert.equal(c.getTool(), 'rect');
    assert.equal(c.scene.shapes().filter((s) => s.type === 'rect').length, 0);
  });

  it('shift-tap toggles a shape in and out of the selection', () => {
    const c = solo();
    const [a, b] = twoImages(c);
    c.setTool('select');
    c.select(a);
    // Shift-tap B → both selected, from the press.
    c.pointerDown({ x: 400, y: 400 }, { additive: true });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
    c.pointerUp({ x: 400, y: 400 });
    // Shift-tap B again → back to just A, on the release: the press might have been a drag.
    c.pointerDown({ x: 400, y: 400 }, { additive: true });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort(), 'still held while pressed');
    c.pointerMove({ x: 401, y: 401 });
    c.pointerUp({ x: 401, y: 401 });
    assert.deepEqual(c.getSelectedIds(), [a], 'a tremor is still a tap');
    assert.equal(decompose(c.scene.get(b)!.transform).x, 350, 'and moved nothing');
  });

  it('shift-drag on held ink moves the selection and keeps it', () => {
    const c = solo();
    const [a, b] = bothSelected(c);
    c.pointerDown({ x: 400, y: 400 }, { additive: true });
    c.pointerMove({ x: 450, y: 420 });
    c.pointerUp({ x: 450, y: 420 });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
    assert.equal(decompose(c.scene.get(a)!.transform).x, 100, 'both moved');
    assert.equal(decompose(c.scene.get(b)!.transform).x, 350 + 50);
  });

  it('shift-drag on ink not held adds it and moves the lot', () => {
    const c = solo();
    const [a, b] = twoImages(c);
    c.setTool('select');
    c.select(a);
    c.pointerDown({ x: 400, y: 400 }, { additive: true });
    c.pointerMove({ x: 450, y: 400 });
    c.pointerUp({ x: 450, y: 400 });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
    assert.equal(decompose(c.scene.get(a)!.transform).x, 100);
    assert.equal(decompose(c.scene.get(b)!.transform).x, 400);
  });

  it('shift-drag inside the frame, clear of ink, moves the selection', () => {
    const c = solo();
    const [a, b] = bothSelected(c);
    c.pointerDown({ x: 250, y: 250 }, { additive: true });
    c.pointerMove({ x: 300, y: 250 });
    c.pointerUp({ x: 300, y: 250 });
    assert.deepEqual(c.getSelectedIds().sort(), [a, b].sort());
    assert.equal(decompose(c.scene.get(a)!.transform).x, 100);
  });

  it('dragging inside the frame moves the whole group as one undoable action', () => {
    const c = solo();
    const [a, b] = twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 }); // both selected
    // Grab inside the combined frame (on A) and drag by (+50,+20).
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 150, y: 120 });
    c.pointerUp({ x: 150, y: 120 });
    assert.equal(decompose(c.scene.get(a)!.transform).x, 100); // 50 + 50
    assert.equal(decompose(c.scene.get(a)!.transform).y, 70); // 50 + 20
    assert.equal(decompose(c.scene.get(b)!.transform).x, 400); // 350 + 50
    assert.equal(decompose(c.scene.get(b)!.transform).y, 370); // 350 + 20
    // One undo restores both.
    c.undo();
    assert.equal(decompose(c.scene.get(a)!.transform).x, 50);
    assert.equal(decompose(c.scene.get(b)!.transform).x, 350);
  });

  it('holds what a drag is moving until the release, and nothing after', () => {
    const c = solo();
    const [a] = twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 150, y: 120 });
    assert.deepEqual(c.heldIds(), [a], 'the image under the press, not its neighbour');
    assert.equal(decompose(c.scene.get(a)!.transform).x, 100, 'in the scene while it moves');
    c.pointerUp({ x: 150, y: 120 });
    assert.deepEqual(c.heldIds(), []);
  });

  it('the delete handle erases the whole selection at once', () => {
    const c = solo();
    twoImages(c);
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 }); // both selected
    // The multi-frame delete handle sits above the top-right corner (450, 50-26).
    c.pointerDown({ x: 450, y: 24 });
    assert.equal(c.scene.shapes().length, 0, 'both erased');
    assert.equal(c.getSelectedIds().length, 0);
    c.undo();
    assert.equal(c.scene.shapes().length, 2, 'one undo restores both');
  });

  it('the inspector reports mixed when the selection disagrees, and restyles all', () => {
    const c = solo();
    const [a] = twoImages(c);
    c.setTool('select');
    c.select(a);
    c.styleSelection({ color: '#111111' }); // recolor A only
    // Select both — A is black, B is the default brush color → mixed.
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 });
    assert.equal(c.getSelectedIds().length, 2);
    assert.equal(c.selectionStyle()!.color.mixed, true);
    // Picking a color applies to both and clears the mixed flag.
    c.styleSelection({ color: '#2E7DEE' });
    const sel = c.selectionStyle()!;
    assert.equal(sel.color.mixed, false);
    assert.equal(sel.color.value, '#2E7DEE');
  });

  it('rotating the group spins every member about the group center (one undo)', () => {
    const c = solo();
    const [a, b] = twoImages(c); // AABB [50,50]-[450,450], center (250,250)
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 }); // both selected
    // Take hold of the arc off the frame's long side and sweep 90° about center.
    c.pointerDown(onRing(c));
    c.pointerMove({ x: 250, y: 484 });
    c.pointerUp({ x: 250, y: 484 });
    assert.ok(Math.abs(decompose(c.scene.get(a)!.transform).rotation - Math.PI / 2) < 1e-6);
    assert.ok(Math.abs(decompose(c.scene.get(b)!.transform).rotation - Math.PI / 2) < 1e-6);
    // A (center (100,100)) rotates about (250,250) → (400,100).
    const ac = obbCorners(c.scene.get(a)!);
    const acx = (ac[0].x + ac[2].x) / 2;
    const acy = (ac[0].y + ac[2].y) / 2;
    assert.ok(Math.abs(acx - 400) < 1e-6 && Math.abs(acy - 100) < 1e-6, 'A orbits the group center');
    // One undo restores both to unrotated.
    c.undo();
    assert.ok(Math.abs(decompose(c.scene.get(a)!.transform).rotation) < 1e-6);
    assert.ok(Math.abs(decompose(c.scene.get(b)!.transform).rotation) < 1e-6);
  });

  it('resizing the group scales every member about the fixed corner (one undo)', () => {
    const c = solo();
    const [a, b] = twoImages(c); // AABB [50,50]-[450,450]
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 }); // both selected
    // Grab the BR corner (450,450) and drag to (850,850) → ×2 about the TL corner (50,50).
    c.pointerDown({ x: 450, y: 450 });
    c.pointerMove({ x: 850, y: 850 });
    c.pointerUp({ x: 850, y: 850 });
    const da = decompose(c.scene.get(a)!.transform);
    const db = decompose(c.scene.get(b)!.transform);
    assert.ok(Math.abs(da.scaleX - 2) < 1e-6 && Math.abs(da.scaleY - 2) < 1e-6, 'A scaled ×2');
    assert.ok(Math.abs(db.scaleX - 2) < 1e-6 && Math.abs(db.scaleY - 2) < 1e-6, 'B scaled ×2');
    assert.ok(da.x === 50 && da.y === 50, "the pinned corner keeps A's origin");
    assert.ok(db.x === 650 && db.y === 650, 'B scales away from the pinned corner');
    c.undo();
    assert.ok(Math.abs(decompose(c.scene.get(a)!.transform).scaleX - 1) < 1e-6, 'undo restores scale');
    assert.equal(decompose(c.scene.get(b)!.transform).x, 350, 'undo restores position');
  });

  it("Escape after rotating keeps the selection's rotated frame (no upright snap)", () => {
    const c = solo();
    const [a, b] = twoImages(c); // square AABB [50,50]-[450,450], center (250,250)
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 }); // both selected
    // Rotate the group 45° about its center: arm the pivot, then take hold of the ring.
    armPivot(c);
    const rot = onRing(c);
    c.pointerDown(rot);
    c.pointerMove({ x: 250 + 70.71, y: 250 - 70.71 }); // −45° dir from center → +45° sweep
    c.pointerUp({ x: 250 + 70.71, y: 250 - 70.71 });
    const framed = c.liveLayer().selection!.corners.map((p) => ({ ...p }));
    // Sanity: the frame really is off-axis now (top edge not horizontal).
    assert.ok(Math.abs(framed[0]!.y - framed[1]!.y) > 1, 'frame is rotated off-axis');
    const aRot = [...c.scene.get(a)!.transform];
    const bRot = [...c.scene.get(b)!.transform];
    // Begin another transform (a move), then Escape.
    c.pointerDown({ x: 250, y: 250 });
    c.pointerMove({ x: 280, y: 260 });
    c.cancelStroke();
    // Shapes revert to their pre-move (still-rotated) state — not further.
    assert.deepEqual([...c.scene.get(a)!.transform], aRot);
    assert.deepEqual([...c.scene.get(b)!.transform], bRot);
    // The selection frame stays the rotated box; it doesn't snap to an upright AABB.
    const after = c.liveLayer().selection!.corners;
    for (let i = 0; i < 4; i++)
      assert.ok(Math.abs(after[i]!.x - framed[i]!.x) < 1e-6 && Math.abs(after[i]!.y - framed[i]!.y) < 1e-6, `frame corner ${i} preserved`);
  });

  it('a multi-selection restyle propagates to the peer as one batch', () => {
    const { a, b } = pair();
    const ia = a.addImage('a', 100, 100, 100, 100);
    const ib = a.addImage('b', 100, 100, 400, 400);
    a.setTool('select');
    a.pointerDown({ x: 0, y: 0 });
    a.pointerMove({ x: 500, y: 500 });
    a.pointerUp({ x: 500, y: 500 });
    a.styleSelection({ color: '#22B573' });
    assert.equal(b.scene.get(ia)!.style.color, '#22B573');
    assert.equal(b.scene.get(ib)!.style.color, '#22B573');
  });
});

describe('resize modifiers, and the point a gesture is pinned to', () => {
  /** Drag out a rectangle: box (100,100)-(200,160) → w=100, h=60 at origin (100,100). */
  function rect(c: Controller): string {
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 160 });
    c.pointerUp({ x: 200, y: 160 });
    return c.scene.shapes().at(-1)!.id;
  }

  it('a rect resizes freely (non-uniform) by default', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    // Grab BR (200,160), widen x only → fx=2, fy=1.
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 300, y: 160 });
    c.pointerUp({ x: 300, y: 160 });
    const d = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 2) < 1e-6 && Math.abs(d.scaleY - 1) < 1e-6, 'x scaled, y unchanged');
  });

  it("Shift locks a rect's aspect ratio while resizing", () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    // Same widen-x drag, but Shift held → both axes follow the larger factor (×2).
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 300, y: 160 }, { aspect: true });
    c.pointerUp({ x: 300, y: 160 });
    const d = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 2) < 1e-6 && Math.abs(d.scaleY - 2) < 1e-6, 'aspect locked to ×2');
  });

  it('Alt pins a resize to the pivot, growing the box both ways at once', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    // Local (50,30) is the box's middle; it starts at page (150,130).
    const middle = () => applyTransform(c.scene.get(id)!.transform, 50, 30);
    assert.deepEqual(middle(), { x: 150, y: 130 });
    // Grab BR (200,160) and pull x out by 50 with Alt down: the corner reaches the
    // pointer measured from the middle, so the box grows 50 the other way too.
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 250, y: 160 }, { fromPivot: true });
    c.pointerUp({ x: 250, y: 160 });
    const d = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 2) < 1e-6 && Math.abs(d.scaleY - 1) < 1e-6, 'x doubled about the middle');
    const after = middle();
    assert.ok(Math.abs(after.x - 150) < 1e-6 && Math.abs(after.y - 130) < 1e-6, 'and the middle is what held still');
  });

  it('shows the point a resize is pinned to, and moves it under Alt', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    assert.equal(c.liveLayer().selection?.pinned, null, 'nothing is pinned between gestures');
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 220, y: 170 });
    assert.deepEqual(c.liveLayer().selection?.pinned, { x: 100, y: 100 }, 'the opposite corner');
    c.pointerMove({ x: 220, y: 170 }, { fromPivot: true });
    assert.deepEqual(c.liveLayer().selection?.pinned, { x: 150, y: 130 }, 'the pivot, under Alt');
    c.pointerUp({ x: 220, y: 170 });
    assert.equal(c.liveLayer().selection?.pinned, null, 'and nothing once the hand is off');
  });

  it('shows the centre a rotation turns about', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    armPivot(c);
    c.pointerDown(onRing(c));
    c.pointerMove({ x: 260, y: 130 });
    const pinned = c.liveLayer().selection!.pinned!;
    assert.ok(Math.abs(pinned.x - 150) < 1e-6 && Math.abs(pinned.y - 130) < 1e-6, "the box's centre");
    c.pointerUp({ x: 260, y: 130 });
  });

  it('reaches a corner over less ground for a mouse than for a fingertip', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    // Beyond the handle as drawn, inside the reach a hand that wanders is given.
    const near = { x: 209, y: 169 };
    const drag = (by?: 'touch') => {
      c.select(id);
      c.pointerDown(near, by ? { by } : undefined);
      c.pointerMove({ x: 260, y: 169 });
      c.pointerUp({ x: 260, y: 169 });
      return decompose(c.scene.get(id)!.transform).scaleX;
    };
    assert.equal(drag(), 1, 'a mouse lands where it is put, so it missed the corner');
    assert.ok(drag('touch') > 1, 'a fingertip covers the handle it is aiming at');
  });

  it('puts no rotation handle off the box, and reaches rotation through the ring', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const sel = c.liveLayer().selection!;
    assert.deepEqual(sel.pivot, { x: 150, y: 130 }, "the pivot sits at the box's middle");
    const ring = sel.spin!;
    assert.ok(ring.r > 0, 'the ring is there from the start');
    assert.equal(ring.full, false, 'but only an arc of it, until the pivot is picked');
    // The box is wider than it is tall, so the arc sits off its long side.
    assert.ok(Math.abs(wrap(ring.at)) < 1e-9, "aimed along the frame's long axis");
    // Off the ring is nothing to grab: rotation lives on it and nowhere else, so a press
    // out past it sweeps a marquee instead of turning anything.
    const above = { x: 150 + ring.r + 40, y: 130 };
    c.pointerDown(above);
    c.pointerMove({ x: above.x + 5, y: above.y + 5 });
    c.pointerUp({ x: above.x + 5, y: above.y + 5 });
    assert.equal(decompose(c.scene.get(id)!.transform).rotation, 0, 'nothing turned');
    // Round the back of the ring is nothing to grab either, until the pivot is picked.
    c.select(id);
    const behind = { x: 150 - ring.r, y: 130 };
    assert.equal(controlUnder(c, behind), null, 'the far side of the ring is not drawn');
    armPivot(c);
    assert.equal(c.liveLayer().selection!.spin!.full, true, 'picking the pivot opens it out');
    assert.equal(controlUnder(c, behind), 'rotate', 'and the whole circle answers');
    armPivot(c);
    assert.equal(c.liveLayer().selection!.spin!.full, false, 'a second pick closes it again');
  });

  it('brings the rest of the ring up under the hand, and takes it back down', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const ring = c.liveLayer().selection!.spin!;
    assert.equal(ring.reveal, 0, 'only the arc, until something asks for the rest');
    const arc = onRing(c);
    // A hand resting on the arc: the reveal starts, but on the clock rather than at once.
    c.pointerMove(arc);
    assert.equal(c.liveLayer().selection!.hot, 'rotate');
    assert.equal(c.advanceTransient(), true, 'the surface keeps painting while it comes up');
    assert.ok(c.liveLayer().selection!.spin!.reveal < 1, 'part way, not all the way');
    atTheEnd(() => {
      assert.equal(c.liveLayer().selection!.spin!.reveal, 1, 'and eventually the whole ring');
      assert.equal(c.advanceTransient(), false, 'then nothing is animating');
    });
    // The hand moves off: back down, and still not grabbable round the back.
    c.pointerMove({ x: 400, y: 400 });
    assert.equal(c.advanceTransient(), true, 'and back down on the clock');
    atTheEnd(() => assert.equal(c.liveLayer().selection!.spin!.reveal, 0));
    assert.equal(c.liveLayer().selection!.spin!.full, false, 'a hover never arms it');
  });

  it("swells the arc's waist under the hand on the same clock as the reveal", () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const swell = () => c.liveLayer().selection!.grown.rotate ?? 0;
    assert.equal(swell(), 0, 'thin, until something rests on it');
    c.pointerMove(onRing(c));
    const part = swell();
    assert.ok(part > 0 && part < 1, 'growing, not grown');
    atTheEnd(() => assert.equal(swell(), 1, 'and then grown'));
    c.pointerMove({ x: 400, y: 400 });
    assert.ok(swell() > 0, 'and back down on the clock too');
    atTheEnd(() => assert.equal(swell(), 0));
  });

  it('hands the growth over as the pointer crosses from one control to the next', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const corners = c.liveLayer().selection!.corners;
    c.pointerMove(corners[0]);
    atTheEnd(() => assert.equal(c.liveLayer().selection!.grown.corner0, 1));
    c.pointerMove(corners[1]);
    const sel = c.liveLayer().selection!;
    assert.equal(sel.hot, 'corner1', 'the new one is what a press would take');
    assert.ok((sel.grown.corner0 ?? 0) > 0, 'the one just left is still on its way down');
    assert.ok((sel.grown.corner1 ?? 0) < 1, 'and the new one still on its way up');
    atTheEnd(() => {
      const done = c.liveLayer().selection!.grown;
      assert.equal(done.corner0 ?? 0, 0);
      assert.equal(done.corner1, 1);
    });
  });

  it("holds a square's arc against one side as it turns, its two axes being equal", () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 200 });
    c.pointerUp({ x: 200, y: 200 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setTool('select');
    c.select(id);
    const p = c.liveLayer().selection!.pivot!;
    const { r, at } = c.liveLayer().selection!.spin!;
    const wrap = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
    const offsets: number[] = [];
    c.pointerDown({ x: p.x + Math.cos(at) * r, y: p.y + Math.sin(at) * r });
    for (let deg = 1; deg <= 90; deg++) {
      const to = at + (deg * Math.PI) / 180;
      const q = { x: p.x + Math.cos(to) * r, y: p.y + Math.sin(to) * r };
      c.pointerMove(q);
      const spin = c.liveLayer().selection!.spin!;
      offsets.push(wrap(spin.at - decompose(c.scene.get(id)!.transform).rotation));
    }
    c.cancelStroke();
    const spread = Math.max(...offsets) - Math.min(...offsets);
    // Free of a tolerance the two sides come out equal by a hair either way as the box
    // turns, and the arc flips a quarter turn between the frames.
    assert.ok(spread < 1e-6, `the arc stayed on one side, spread ${spread}`);
  });

  it('leaves the arc thin when the pivot is picked, though the ring comes up', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    armPivot(c);
    // The tick is what aims the fades; the paint only reads them.
    c.advanceTransient();
    atTheEnd(() => {
      const sel = c.liveLayer().selection!;
      assert.equal(sel.spin!.reveal, 1, 'the whole circle shows');
      assert.equal(sel.grown.rotate ?? 0, 0, 'but nothing is under the hand to swell for');
    });
  });

  it('holds a move to the compass while Shift is held, and lets go when it is not', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const at = () => {
      const { x, y } = decompose(c.scene.get(id)!.transform);
      return { x, y };
    };
    const start = at();
    c.pointerDown({ x: 150, y: 130 });
    c.pointerMove({ x: 250, y: 140 }, { aspect: true });
    assert.deepEqual(at(), { x: start.x + 100, y: start.y }, 'nearly across is straight across');
    c.pointerMove({ x: 190, y: 172 }, { aspect: true });
    const diag = at();
    assert.ok(Math.abs(diag.x - start.x - 41) < 1e-9 && Math.abs(diag.y - start.y - 41) < 1e-9, 'nearly diagonal is diagonal');
    c.pointerMove({ x: 250, y: 140 });
    assert.deepEqual(at(), { x: start.x + 100, y: start.y + 10 }, 'free of Shift the pointer leads');
    c.pointerUp({ x: 250, y: 140 });
  });

  it('snaps a turn to the angle grid while Shift is held, and lets go when it is not', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const turn = (deg: number, snap: boolean) => {
      const sel = c.liveLayer().selection!;
      const p = sel.pivot!;
      const { r, at } = sel.spin!;
      c.pointerDown({ x: p.x + Math.cos(at) * r, y: p.y + Math.sin(at) * r });
      const to = at + (deg * Math.PI) / 180;
      const q = { x: p.x + Math.cos(to) * r, y: p.y + Math.sin(to) * r };
      c.pointerMove(q, { aspect: snap, fromPivot: false });
      c.pointerUp(q);
      return (decompose(c.scene.get(id)!.transform).rotation * 180) / Math.PI;
    };
    assert.ok(Math.abs(turn(22, true) - 15) < 1e-6, 'a 22 degree sweep lands on 15');
    // The shape's own angle is what is rounded, not the sweep: on a step already, a nudge
    // stays on it rather than adding one.
    assert.ok(Math.abs(turn(4, true) - 15) < 1e-6, 'a nudge stays on the step it is on');
    assert.ok(Math.abs(turn(-8, true)) < 1e-6, 'and gives up the step over half a step back');
    assert.ok(Math.abs(turn(7, false) - 7) < 1e-6, 'free of Shift the sweep is the answer');
  });

  it('keeps the pivot hidden until the hand has been on the arc', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const pivotOut = () => c.liveLayer().selection!.pivotGrab;
    assert.equal(pivotOut(), false, 'a fresh selection shows no dot');
    showPivot(c);
    assert.equal(pivotOut(), true, 'resting on the arc brings it out');
    c.pointerMove({ x: 400, y: 400 });
    assert.equal(pivotOut(), true, 'and it stays out off the arc, to be reached');
    // A move is the next thing the hand did, so the dot goes back.
    c.pointerDown({ x: 110, y: 110 });
    c.pointerUp({ x: 110, y: 110 });
    assert.equal(pivotOut(), false, 'a press on anything else puts it away');
    // A tap on the arc is the last handle used, and the dot stays for it.
    const arc = onRing(c);
    c.pointerDown(arc);
    c.pointerUp(arc);
    c.pointerMove({ x: 400, y: 400 });
    assert.equal(pivotOut(), true, 'a turn leaves it out');
    c.select(id);
    assert.equal(pivotOut(), false, 'a new selection starts without it');
  });

  it('turns a shape with a placing tool in hand, the dot taking the press it invites', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    const middle = c.liveLayer().selection!.pivot!;
    // Back to the tool that placed it: the frame carries over, handles and all.
    c.setTool('rect');
    const sel = c.liveLayer().selection!;
    assert.deepEqual(sel.pivot, middle, 'the pivot is still kept');
    assert.equal(sel.pivotGrab, false, 'but its dot waits for the arc');
    showPivot(c);
    assert.equal(c.liveLayer().selection!.pivotGrab, true, 'and a dot on screen answers a press');
    assert.equal(sel.del, null, "but deleting stays the Select tool's");
    assert.ok(sel.spin, 'the arc is still there to turn by');
    // A press dead centre takes the pivot; the shape stays where it was put.
    c.pointerDown(middle);
    c.pointerMove({ x: middle.x + 40, y: middle.y });
    c.pointerUp({ x: middle.x + 40, y: middle.y });
    assert.deepEqual(c.scene.get(id)!.pivot, { x: 90, y: 30 }, 'the pivot moved');
    assert.equal(decompose(c.scene.get(id)!.transform).x, 100, 'the shape did not');
    // Clear of the dot the press still moves the shape.
    const off = { x: middle.x + 30, y: middle.y };
    c.pointerDown(off);
    c.pointerMove({ x: off.x + 40, y: off.y });
    c.pointerUp({ x: off.x + 40, y: off.y });
    assert.equal(decompose(c.scene.get(id)!.transform).x, 140, 'the shape was moved');
    // And the arc turns it, the way the rotate handle used to under any placing tool.
    c.pointerDown(onRing(c));
    const p = c.liveLayer().selection!.pivot!;
    const s = c.liveLayer().selection!.spin!;
    const q = { x: p.x + Math.cos(s.at + Math.PI / 2) * s.r, y: p.y + Math.sin(s.at + Math.PI / 2) * s.r };
    c.pointerMove(q);
    c.pointerUp(q);
    const turned = decompose(c.scene.get(id)!.transform).rotation;
    assert.ok(Math.abs(turned - Math.PI / 2) < 1e-6, 'a quarter turn');
  });

  it('keeps the arc a readable length however big the ring gets', () => {
    const c = solo();
    const small = rect(c);
    c.setTool('select');
    c.select(small);
    const near = c.liveLayer().selection!.spin!;
    // The same shape with its pivot dragged far out: a much bigger circle, but the arc on
    // it stays about as long rather than sweeping the same angle.
    armPivot(c);
    c.pointerDown({ x: 150, y: 130 });
    c.pointerMove({ x: 700, y: 130 });
    c.pointerUp({ x: 700, y: 130 });
    const far = c.liveLayer().selection!.spin!;
    assert.ok(far.r > near.r * 3, 'the ring grew with the pivot');
    assert.ok(far.half < near.half, 'so its arc covers less of the circle');
    const lengths = [near.r * near.half * 2, far.r * far.half * 2];
    assert.ok(Math.abs(lengths[0]! - lengths[1]!) < 1, 'and runs about the same length');
    // It also swung round to the side of the shape the pivot is now farthest from.
    assert.ok(Math.abs(wrap(far.at - Math.PI)) < 1e-6, 'aimed back at the shape');
  });

  it('puts the arc where the ring comes closest to the shape', () => {
    const c = solo();
    // A wide box, 100x60 at (100,100): its corners are what the ring's radius is set by.
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    armPivot(c);
    // Pivot down into the box's lower left: the farthest corner is then the top right,
    // and the arc belongs out past it rather than off the middle of the box.
    c.pointerDown({ x: 150, y: 130 });
    c.pointerMove({ x: 120, y: 150 });
    c.pointerUp({ x: 120, y: 150 });
    const spin = c.liveLayer().selection!.spin!;
    const corner = { x: 200, y: 100 };
    const toCorner = Math.atan2(corner.y - 120 - 30, corner.x - 120);
    assert.ok(Math.abs(wrap(spin.at - toCorner)) < 0.25, 'aimed at the far corner');
    // And the ring passes a constant offset outside that corner, its closest approach.
    const gap = spin.r - Math.hypot(corner.x - 120, corner.y - 150);
    assert.ok(Math.abs(gap - 20) < 1e-6, 'the ring clears the shape by the same margin');
    for (const p of obbCorners(c.scene.resolvedShape(id)!))
      assert.ok(spin.r - Math.hypot(p.x - 120, p.y - 150) >= 20 - 1e-9, 'and no corner is nearer');
  });

  it('turns a shape about a pivot dragged off its middle, and remembers it', () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    // Arm it so the ring is up for the turn below, then drag it onto the box's TL corner.
    armPivot(c);
    c.pointerDown({ x: 150, y: 130 });
    c.pointerMove({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(c.scene.get(id)!.pivot, { x: 0, y: 0 }, "stored in the shape's own space");
    assert.deepEqual(c.liveLayer().selection!.pivot, { x: 100, y: 100 });
    // A quarter turn about that corner puts BR (200,160) where BL was, not about the middle.
    c.pointerDown(onRing(c));
    c.pointerMove({ x: 100 + 200, y: 100 });
    c.pointerUp({ x: 100 + 200, y: 100 });
    const turned = obbCorners(c.scene.resolvedShape(id)!);
    assert.ok(Math.abs(turned[0].x - 100) < 1e-6 && Math.abs(turned[0].y - 100) < 1e-6, 'the pivot corner held still');
    c.undo();
    c.undo();
    assert.equal(c.scene.get(id)!.pivot, null, 'undo takes the moved pivot back off');
  });

  it("Alt resizes about a moved pivot, not the box's middle", () => {
    const c = solo();
    const id = rect(c);
    c.setTool('select');
    c.select(id);
    armPivot(c);
    c.pointerDown({ x: 150, y: 130 });
    c.pointerMove({ x: 100, y: 100 }); // pivot onto TL
    c.pointerUp({ x: 100, y: 100 });
    // Grab BR and pull x out with Alt: TL is the pivot, so this is the plain resize.
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 300, y: 160 }, { fromPivot: true });
    assert.deepEqual(c.liveLayer().selection!.pinned, { x: 100, y: 100 }, 'pinned to the pivot');
    c.pointerUp({ x: 300, y: 160 });
    const d = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 2) < 1e-6 && Math.abs(d.x - 100) < 1e-6, 'TL held, x doubled');
  });

  it('Select all takes every shape the surface is showing', () => {
    const c = solo();
    rect(c);
    c.deselect(); // clear of the first box's frame, so the second is drawn rather than resized
    c.setTool('rect');
    c.pointerDown({ x: 400, y: 400 });
    c.pointerMove({ x: 500, y: 460 });
    c.pointerUp({ x: 500, y: 460 });
    c.setTool('select');
    c.deselect();
    assert.equal(c.selectAll(), true);
    assert.equal(c.getSelectedIds().length, 2, 'both, framed as a group');
    assert.ok(c.liveLayer().selection!.outlines.length === 2);
    // It reaches for the tool that can act on what it took.
    c.setTool('pen');
    c.deselect();
    assert.equal(c.selectAll(), true);
    assert.equal(c.getTool(), 'select', 'the Select tool comes with it');
    assert.equal(c.getSelectedIds().length, 2);
    // Even from an empty hand, which would otherwise paint no frame at all.
    c.setTool('none');
    assert.equal(c.selectAll(), true);
    assert.equal(c.getTool(), 'select');
    // An empty page has nothing to take, and the chord goes back to whatever else wants it.
    c.clear();
    c.setTool('pen');
    assert.equal(c.selectAll(), false);
    assert.equal(c.getTool(), 'pen', 'and the tool is left alone');
  });

  it("Shift locks a group resize's aspect ratio", () => {
    const c = solo();
    const a = c.addImage('a', 100, 100, 100, 100); // box (50,50)-(150,150)
    c.addImage('b', 100, 100, 400, 400); // box (350,350)-(450,450) → AABB [50,50]-[450,450]
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 }); // both selected
    // Grab BR (450,450), drag to (850,650) — free would be fx=2, fy=1.5; Shift → ×2.
    c.pointerDown({ x: 450, y: 450 });
    c.pointerMove({ x: 850, y: 650 }, { aspect: true });
    c.pointerUp({ x: 850, y: 650 });
    const da = decompose(c.scene.get(a)!.transform);
    assert.ok(Math.abs(da.scaleX - 2) < 1e-6 && Math.abs(da.scaleY - 2) < 1e-6, 'group aspect locked to ×2');
  });

  it('Shift locks the ratio as of when it was pressed, not the grab-time ratio', () => {
    const c = solo();
    const id = rect(c); // box w=100, h=60
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 200, y: 160 }); // grab BR
    // Free-resize into a wide box: ×3 on x, ×1 on y (displayed 300×60).
    c.pointerMove({ x: 400, y: 160 });
    const mid = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(mid.scaleX - 3) < 1e-6 && Math.abs(mid.scaleY - 1) < 1e-6, 'free so far');
    // Now hold Shift and drag further: it must preserve the *current* 3:1 factor ratio
    // (not snap back to the box's native 100:60), scaling uniformly from here.
    c.pointerMove({ x: 400, y: 220 }, { aspect: true }); // free would be (3, 2) → g=2
    c.pointerUp({ x: 400, y: 220 });
    const d = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 6) < 1e-6 && Math.abs(d.scaleY - 2) < 1e-6, 'kept the 3:1 press-time ratio');
  });

  it('Escape aborts a transform and reverts to the pre-drag state', () => {
    const c = solo();
    const id = c.addImage('a', 100, 100, 100, 100); // origin (50,50)
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 80, y: 80 }); // grab inside, clear of the pivot dot → move
    c.pointerMove({ x: 180, y: 80 }); // dragged +100 in x
    assert.equal(decompose(c.scene.get(id)!.transform).x, 150, 'previewing the move');
    assert.equal(c.isTransforming(), true);
    c.cancelStroke(); // what Escape calls
    assert.equal(c.isTransforming(), false);
    assert.equal(decompose(c.scene.get(id)!.transform).x, 50, 'reverted to the original position');
    // A trailing pointerUp must not re-commit the abandoned gesture.
    c.pointerUp({ x: 180, y: 80 });
    assert.equal(decompose(c.scene.get(id)!.transform).x, 50);
    c.undo(); // only the addImage remains undoable — not a phantom move
    assert.equal(c.scene.shapes().length, 0);
  });
});

describe('a counter is a badge, not a box', () => {
  /** A badge of radius 20, placed centred on (100,100): box (80,80)-(120,120). */
  function counter(c: Controller): string {
    c.setStyle({ size: 20 });
    c.setTool('counter');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    return c.scene.shapes().at(-1)!.id;
  }

  it('shows no turning arc and no pivot dot, a circle having no angle to be put at', () => {
    const c = solo();
    const id = counter(c);
    c.setTool('select');
    c.select(id);
    const sel = c.liveLayer().selection!;
    assert.equal(sel.spin, null, 'no arc to turn it by');
    assert.ok(sel.pivot, 'it still scales about its middle');
    assert.equal(sel.pivotGrab, false, 'but no dot answers a press');
    assert.equal(controlUnder(c, { x: 100, y: 100 }), null, 'and none lights under the pointer');
    // So a press dead centre moves the badge, the way a press anywhere else on it does.
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 140, y: 100 });
    c.pointerUp({ x: 140, y: 100 });
    assert.equal(decompose(c.scene.get(id)!.transform).x, 120, 'the badge moved');
    assert.equal(c.scene.get(id)!.pivot ?? null, null, 'and no pivot was stored');
  });

  it('snaps its size under Shift, a badge having no ratio to lock', () => {
    const c = solo();
    const id = counter(c);
    c.setTool('select');
    c.select(id);
    // Grab BR (120,120), 40 from the corner it holds, and pull it to 66 out: ×1.65.
    const drag = (snap: boolean) => {
      c.pointerDown({ x: 120, y: 120 });
      c.pointerMove({ x: 146, y: 146 }, { aspect: snap });
      c.pointerUp({ x: 146, y: 146 }, { aspect: snap });
      return decompose(c.scene.get(id)!.transform);
    };
    const free = drag(false);
    assert.ok(Math.abs(free.scaleX - 1.65) < 1e-6, `free, it follows the pointer: ${free.scaleX}`);
    c.undo();
    const snapped = drag(true);
    assert.ok(Math.abs(snapped.scaleX - 1.75) < 1e-6, `snapped to a quarter: ${snapped.scaleX}`);
    assert.ok(Math.abs(snapped.scaleY - snapped.scaleX) < 1e-6, 'and stayed a circle');
  });
});

describe('live transform preview', () => {
  const originX = (c: Controller, id: string) => decompose(c.shapesForRender().find((s) => s.id === id)!.transform).x;

  it('emits a preview stream while dragging and a done frame on release', () => {
    const frames: TransformPreview[] = [];
    const c = new Controller({ author: 'a', emitOps: () => {}, emitTransform: (f) => frames.push(f), onChange: () => {} });
    const id = c.addImage('a', 100, 100, 100, 100);
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 80, y: 80 }); // clear of the pivot dot at the box's middle
    c.pointerMove({ x: 130, y: 80 });
    c.pointerMove({ x: 180, y: 80 });
    assert.ok(frames.length >= 2, 'a frame per move');
    assert.equal(
      frames.every((f) => !f.done || f === frames.at(-1)),
      true,
    );
    assert.equal(frames.at(-1)!.done ?? false, false, "moves aren't done frames");
    assert.equal(frames[0]!.entries[0]!.id, id);
    c.pointerUp({ x: 180, y: 80 });
    assert.equal(frames.at(-1)!.done, true, 'release emits a done frame');
  });

  it("overrides the rendered transform for a peer's preview, leaving the scene committed", () => {
    const c = solo();
    const id = c.addImage('a', 100, 100, 100, 100); // committed origin x=50
    c.applyRemoteTransform({ author: 'b', entries: [{ id, transform: [1, 0, 0, 1, 200, 50] }] });
    assert.equal(originX(c, id), 200, "render shows the peer's live transform");
    assert.equal(decompose(c.scene.get(id)!.transform).x, 50, 'committed scene is untouched');
    c.applyRemoteTransform({ author: 'b', entries: [], done: true });
    assert.equal(originX(c, id), 50, 'done drops the preview');
  });

  it('a committed remote op supersedes a stale preview (lost done frame)', () => {
    const c = solo();
    const id = c.addImage('a', 100, 100, 100, 100);
    c.applyRemoteTransform({ author: 'b', entries: [{ id, transform: [1, 0, 0, 1, 200, 50] }] });
    // The commit arrives; no done frame. The committed transform must win.
    c.applyRemoteOps([{ id, stamp: c.tick(), fields: { transform: [1, 0, 0, 1, 300, 50] } }]);
    assert.equal(originX(c, id), 300, 'render follows the committed op, not the stale preview');
  });
});

describe('reference frames', () => {
  const SIZE = { w: 200, h: 100 };
  const PIVOT = { x: 0.5, y: 0.5 };
  const POSE = { x: 500, y: 300, scaleX: 1, scaleY: 1, rotation: 0 };
  /** An image whose page box is (50,50)-(150,150) — its transform is translation(50,50). */
  const image = (c: Controller) => c.addImage('img', 100, 100, 100, 100);
  const stored = (c: Controller, id: string) => [...c.scene.get(id)!.transform];
  const world = (c: Controller, id: string) => [...c.scene.resolvedShape(id)!.transform];
  const rendered = (c: Controller, id: string) => [...c.shapesForRender().find((s) => s.id === id)!.transform];

  it("attach preserves the shape's visible transform and stores it frame-local", () => {
    const c = solo();
    const id = image(c);
    const before = world(c, id);
    const corners = obbCorners(c.scene.resolvedShape(id)!).map((p) => ({ ...p }));
    const f = c.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    c.attachToReferenceFrame([id], f, GROUP_INHERITANCE);

    assert.equal(c.scene.get(id)!.parentId, f, 'the binding is stored');
    assert.deepEqual(c.scene.get(id)!.transformInheritance, GROUP_INHERITANCE);
    // Stored transform is now frame-local: the ×2 frame means a ×0.5 local scale to
    // keep the same page size.
    assert.deepEqual(stored(c, id), [0.5, 0, 0, 0.5, -125, -75]);
    // Nothing visibly moved.
    assert.deepEqual(world(c, id), before);
    assert.deepEqual(obbCorners(c.scene.resolvedShape(id)!), corners);
  });

  it('a translation-only frame moves its child without rotating or resizing it', () => {
    const c = solo();
    const id = image(c);
    const f = c.addReferenceFrame(SIZE, PIVOT, POSE);
    c.attachToReferenceFrame([id], f, ANCHOR_INHERITANCE);
    c.updateReferenceFrame(f, { x: 600, y: 350, scaleX: 3, scaleY: 0.5, rotation: 1.2 });

    const d = decompose(c.scene.resolvedShape(id)!.transform);
    assert.ok(Math.abs(d.x - 150) < 1e-9 && Math.abs(d.y - 100) < 1e-9, 'follows the pose delta');
    assert.ok(Math.abs(d.scaleX - 1) < 1e-9 && Math.abs(d.scaleY - 1) < 1e-9, 'no scale inherited');
    assert.ok(Math.abs(d.rotation) < 1e-9, 'no rotation inherited');
  });

  it('a full-inheritance frame moves, rotates, and scales its child', () => {
    const c = solo();
    const id = image(c);
    const f = c.addReferenceFrame(SIZE, PIVOT, POSE);
    c.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    c.updateReferenceFrame(f, { ...POSE, scaleX: 2, scaleY: 2, rotation: Math.PI / 2 });

    const d = decompose(c.scene.resolvedShape(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 2) < 1e-9 && Math.abs(d.scaleY - 2) < 1e-9, 'scale inherited');
    assert.ok(Math.abs(d.rotation - Math.PI / 2) < 1e-9, 'rotation inherited');
    assert.ok(Math.abs(d.x - 1000) < 1e-9 && Math.abs(d.y + 600) < 1e-9, 'orbits the frame pivot');
  });

  it('attach and detach are one undoable action each and converge on a peer', () => {
    const { a, b } = pair();
    const one = a.addImage('one', 100, 100, 100, 100);
    const two = a.addImage('two', 100, 100, 400, 400);
    const localBefore = [stored(a, one), stored(a, two)];
    const f = a.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    assert.equal(b.scene.getFrame(f)?.pose.scaleX, 2, 'the frame reached the peer');

    a.attachToReferenceFrame([one, two], f, GROUP_INHERITANCE);
    for (const id of [one, two]) {
      assert.equal(b.scene.get(id)!.parentId, f, 'the peer sees the binding');
      assert.deepEqual(world(b, id), world(a, id), 'and resolves it identically');
    }

    a.undo(); // one action covers both shapes
    for (const [i, id] of [one, two].entries()) {
      assert.equal(a.scene.get(id)!.parentId, null);
      assert.deepEqual(stored(a, id), localBefore[i]);
      assert.equal(b.scene.get(id)!.parentId, null, 'undo propagated');
    }
    a.redo();
    assert.equal(a.scene.get(one)!.parentId, f);
    assert.equal(b.scene.get(two)!.parentId, f);

    const attachedLocal = stored(a, one);
    const attachedWorld = world(a, one);
    a.detachFromReferenceFrame([one, two]);
    assert.equal(a.scene.get(one)!.parentId, null);
    assert.deepEqual(stored(a, one), attachedWorld, 'the world transform is baked in');
    assert.deepEqual(world(b, one), attachedWorld, 'nothing moved on the peer');
    a.undo();
    assert.equal(a.scene.get(one)!.parentId, f, 'one undo restores the binding');
    assert.deepEqual(stored(a, one), attachedLocal, '…and the exact prior local transform');
    assert.deepEqual(world(b, one), attachedWorld);
  });

  it('moving an attached child commits a frame-local transform and syncs its world one', () => {
    const { a, b } = pair();
    const id = image(a);
    const f = a.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    a.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    a.setTool('select');
    // A bare tap must hit the child at its *page* position (50,50)-(150,150), which
    // only works if hit-testing resolves through the frame.
    a.pointerDown({ x: 100, y: 100 });
    assert.deepEqual(a.getSelectedIds(), [id], 'hit-tested at its world position');
    a.pointerMove({ x: 200, y: 150 });
    a.pointerUp({ x: 200, y: 150 });

    // Page-space: moved by exactly the pointer delta.
    assert.deepEqual(world(a, id), [1, 0, 0, 1, 150, 100]);
    // Stored: the same move expressed in the ×2 frame, i.e. half the page delta.
    assert.deepEqual(stored(a, id), [0.5, 0, 0, 0.5, -75, -50]);
    assert.equal(a.scene.get(id)!.parentId, f, 'the binding survives the gesture');
    assert.deepEqual(world(b, id), world(a, id), 'the peer renders it identically');

    a.undo();
    assert.deepEqual(stored(a, id), [0.5, 0, 0, 0.5, -125, -75], 'undo restores the local transform');
    assert.equal(a.scene.get(id)!.parentId, f);
  });

  it('resizing an attached child keeps the peer in agreement', () => {
    const { a, b } = pair();
    const id = image(a);
    const f = a.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    a.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    a.setTool('select');
    a.select(id);
    // Grab the page-space BR corner (150,150) and drag to (250,250) → ×2 about (50,50).
    a.pointerDown({ x: 150, y: 150 });
    a.pointerMove({ x: 250, y: 250 });
    a.pointerUp({ x: 250, y: 250 });

    const d = decompose(c2t(world(a, id)));
    assert.ok(Math.abs(d.scaleX - 2) < 1e-9 && Math.abs(d.scaleY - 2) < 1e-9, '×2 in page space');
    assert.ok(d.x === 50 && d.y === 50, 'the pinned corner holds');
    // Stored local scale is 0.5 × 2 = 1 (the frame already supplies the other ×2).
    const local = decompose(c2t(stored(a, id)));
    assert.ok(Math.abs(local.scaleX - 1) < 1e-9, "the frame's scale is not double-counted");
    assert.deepEqual(world(b, id), world(a, id));
  });

  it('Escape during an attached-child transform restores its local and world transforms', () => {
    const c = solo();
    const id = image(c);
    const f = c.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    c.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    const localBefore = stored(c, id);
    const worldBefore = world(c, id);
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 80, y: 80 }); // clear of the pivot dot at the box's middle
    c.pointerMove({ x: 240, y: 80 });
    assert.notDeepEqual(world(c, id), worldBefore, 'previewing the move');
    c.cancelStroke();
    assert.deepEqual(stored(c, id), localBefore, 'stored transform reverted');
    assert.deepEqual(world(c, id), worldBefore, 'and so did the visible one');
    assert.equal(c.scene.get(id)!.parentId, f);
  });

  it('a remote preview stays page-space and leaves the committed local transform alone', () => {
    const c = solo();
    const id = image(c);
    const f = c.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    c.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    const localBefore = stored(c, id);
    const resolved = world(c, id);

    c.applyRemoteTransform({ author: 'b', entries: [{ id, transform: [1, 0, 0, 1, 900, 900] }] });
    // Substituted as-is — never composed through the frame a second time.
    assert.deepEqual(rendered(c, id), [1, 0, 0, 1, 900, 900]);
    assert.deepEqual(stored(c, id), localBefore, 'the committed local transform is untouched');
    c.applyRemoteTransform({ author: 'b', entries: [], done: true });
    assert.deepEqual(rendered(c, id), resolved, 'done falls back to the resolved transform');
  });

  it('deleting a frame preserves child geometry and syncs the tombstone', () => {
    const { a, b } = pair();
    const id = image(a);
    const f = a.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2, rotation: 0.4 });
    a.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    const before = world(a, id);

    a.deleteReferenceFrame(f);
    assert.equal(a.scene.getFrame(f), null);
    assert.equal(b.scene.getFrame(f), null, 'the tombstone reached the peer');
    assert.equal(a.scene.get(id)!.parentId, null, 'no dangling child');
    assert.deepEqual(stored(a, id), before, 'world geometry baked into the stored transform');
    assert.deepEqual(world(b, id), before, 'nothing moved on the peer');
  });

  it('erases and marquee-selects an attached child by its world position', () => {
    const c = solo();
    const id = image(c);
    const f = c.addReferenceFrame(SIZE, PIVOT, { ...POSE, scaleX: 2, scaleY: 2 });
    c.attachToReferenceFrame([id], f, GROUP_INHERITANCE);

    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 300, y: 300 });
    c.pointerUp({ x: 300, y: 300 });
    assert.deepEqual(c.getSelectedIds(), [id], 'marquee covers the page box, not the local one');

    c.setTool('deleter');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    assert.equal(c.scene.shapes().length, 0, 'the deleter hits it where it is drawn');
  });

  it('rejects unknown ids without partially attaching, and stays out of undo', () => {
    const c = solo();
    const id = image(c);
    const f = c.addReferenceFrame(SIZE, PIVOT, POSE);
    // Creating/re-posing a frame is environmental — the only undoable action so far is
    // the addImage.
    c.updateReferenceFrame(f, { ...POSE, x: 520 });
    c.undo();
    assert.equal(c.scene.shapes().length, 0, 'undo went straight to the drawing action');
    c.redo();

    assert.throws(() => c.attachToReferenceFrame([id], 'nope', GROUP_INHERITANCE), RangeError);
    assert.throws(() => c.attachToReferenceFrame([id, 'ghost'], f, GROUP_INHERITANCE), RangeError);
    assert.equal(c.scene.get(id)!.parentId, null, 'the valid shape was not attached');
    assert.throws(() => c.updateReferenceFrame('nope', POSE), RangeError);
    assert.throws(() => c.deleteReferenceFrame('nope'), RangeError);
    assert.throws(() => c.detachFromReferenceFrame([id, 'ghost']), RangeError);
  });

  it('new shapes stay top-level after a frame is created', () => {
    const c = solo();
    c.addReferenceFrame(SIZE, PIVOT, POSE);
    drawStroke(c);
    const shape = c.scene.shapes().at(-1)!;
    assert.equal(shape.parentId, null, 'drawing tools never auto-attach');
  });
});

describe('endpoint anchors (connectors)', () => {
  /** Two 100×60 "elements", center-pivoted: left at (200,200), right at (600,400). */
  const ELEMENT = { w: 100, h: 60 };
  const CENTER = { x: 0.5, y: 0.5 };
  const at = (x: number, y: number) => ({ x, y, scaleX: 1, scaleY: 1, rotation: 0 });

  /** An arrow from the left element's right edge to the right element's left edge. */
  function drawArrow(c: Controller): string {
    c.setTool('arrow');
    c.pointerDown({ x: 250, y: 200 });
    c.pointerMove({ x: 550, y: 400 });
    c.pointerUp({ x: 550, y: 400 });
    return c.scene.shapes().at(-1)!.id;
  }

  const span = (c: Controller, id: string) => pagePoints(c.scene.resolvedShape(id)!).map((p) => [Math.round(p.x), Math.round(p.y)]);

  /** An arrow with both ends pinned, plus the two frames it spans. */
  function wired(c: Controller) {
    const id = drawArrow(c);
    const left = c.addReferenceFrame(ELEMENT, CENTER, at(200, 200));
    const right = c.addReferenceFrame(ELEMENT, CENTER, at(600, 400));
    c.anchorEndpoint(id, 'a', left);
    c.anchorEndpoint(id, 'b', right);
    return { id, left, right };
  }

  it('pins each end to its own frame without moving the arrow', () => {
    const c = solo();
    const { id, left, right } = wired(c);
    assert.deepEqual(
      span(c, id),
      [
        [250, 200],
        [550, 400],
      ],
      'geometry is preserved',
    );
    // Each end records the spot it grabbed on its own element: the left element's
    // right-middle and the right element's left-middle, in base-box coordinates.
    const anchors = c.scene.get(id)!.anchors!;
    assert.deepEqual(anchors.a, { frameId: left, at: { x: 100, y: 30 } });
    assert.deepEqual(anchors.b, { frameId: right, at: { x: 0, y: 30 } });
  });

  it('moves only the end whose element moved', () => {
    const c = solo();
    const { id, left, right } = wired(c);
    c.updateReferenceFrame(left, at(300, 200));
    assert.deepEqual(
      span(c, id),
      [
        [350, 200],
        [550, 400],
      ],
      'the tail follows, the head stays',
    );
    c.updateReferenceFrame(right, at(600, 500));
    assert.deepEqual(
      span(c, id),
      [
        [350, 200],
        [550, 500],
      ],
      'now the head follows too',
    );
  });

  it('keeps a pinned end on the same spot as its element resizes and rotates', () => {
    const c = solo();
    const { id, left } = wired(c);
    // ×2 about the element's center: its right edge moves out to x=300, and the pinned
    // end goes with it — translation-only inheritance would have left it behind.
    c.updateReferenceFrame(left, { ...at(200, 200), scaleX: 2, scaleY: 2 });
    assert.deepEqual(span(c, id)[0], [300, 200], 'tracks the resized edge');
    // 90° about the center: the right-middle becomes the bottom-middle.
    c.updateReferenceFrame(left, { ...at(200, 200), rotation: Math.PI / 2 });
    assert.deepEqual(span(c, id)[0], [200, 250], 'tracks the rotated edge');
  });

  it("leaves a half-anchored connector's free end alone", () => {
    const c = solo();
    const id = drawArrow(c);
    const left = c.addReferenceFrame(ELEMENT, CENTER, at(200, 200));
    c.anchorEndpoint(id, 'a', left);
    c.updateReferenceFrame(left, at(400, 300));
    assert.deepEqual(
      span(c, id),
      [
        [450, 300],
        [550, 400],
      ],
      'only the pinned end moved',
    );
  });

  it('explicitly-placed anchors resolve to the named base-box point', () => {
    const c = solo();
    const id = drawArrow(c);
    const left = c.addReferenceFrame(ELEMENT, CENTER, at(200, 200));
    // The element's top-left corner, whatever the arrow's current geometry says.
    c.anchorEndpoint(id, 'a', left, { x: 0, y: 0 });
    assert.deepEqual(span(c, id)[0], [150, 170]);
  });

  it("bakes a connector's span when the frame it points at is deleted", () => {
    const c = solo();
    const { id, left } = wired(c);
    c.updateReferenceFrame(left, at(300, 200)); // tail now at (350,200)
    c.deleteReferenceFrame(left);
    assert.equal(c.scene.shapes().length, 1, 'the connector is still visible');
    assert.deepEqual(
      span(c, id),
      [
        [350, 200],
        [550, 400],
      ],
      'it stays exactly where it was',
    );
    assert.equal(c.scene.get(id)!.anchors!.a, null, 'the dead anchor is gone');
    assert.ok(c.scene.get(id)!.anchors!.b, 'the anchor on the other frame survives');
    // Selection/hit-testing still finds it along that span.
    c.setTool('select');
    c.pointerDown({ x: 450, y: 300 });
    assert.deepEqual(c.getSelectedIds(), [id]);
  });

  it('excludes an anchored connector from transform gestures', () => {
    const c = solo();
    const { id } = wired(c);
    c.setTool('select');
    c.select(id);
    const before = span(c, id);
    // No resize/rotate handles: the ends are defined by their anchors.
    const selection = c.liveLayer().selection!;
    assert.equal(selection.pivot, null);
    assert.equal(selection.handles, false);
    // And a drag on the connector moves nothing. (Not its midpoint, which bends it.)
    c.pointerDown({ x: 325, y: 250 });
    c.pointerMove({ x: 425, y: 330 });
    assert.equal(c.isTransforming(), false, 'no gesture starts');
    c.pointerUp({ x: 500, y: 380 });
    assert.deepEqual(span(c, id), before, "the connector didn't budge");
  });

  it('still moves the unanchored members of a mixed selection', () => {
    const c = solo();
    const { id } = wired(c);
    const img = c.addImage('img', 100, 100, 800, 700); // origin (750,650)
    const connectorSpan = span(c, id);
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 800, y: 700 }, { additive: true }); // both selected
    assert.equal(c.getSelectedIds().length, 2);
    c.pointerDown({ x: 800, y: 700 });
    c.pointerMove({ x: 850, y: 700 });
    c.pointerUp({ x: 850, y: 700 });
    assert.equal(decompose(c.scene.get(img)!.transform).x, 800, 'the image moved +50');
    assert.deepEqual(span(c, id), connectorSpan, 'the connector stayed pinned');
  });

  it('anchor and detach are one undoable action each and converge on a peer', () => {
    const { a, b } = pair();
    const id = drawArrow(a);
    const left = a.addReferenceFrame(ELEMENT, CENTER, at(200, 200));
    a.anchorEndpoint(id, 'a', left);
    assert.deepEqual(b.scene.get(id)!.anchors!.a, { frameId: left, at: { x: 100, y: 30 } });
    a.updateReferenceFrame(left, at(300, 200));
    assert.deepEqual(span(b, id), span(a, id), 'the peer resolves the same span');
    assert.deepEqual(span(b, id)[0], [350, 200]);

    a.undo(); // un-pins in one step
    assert.equal(a.scene.get(id)!.anchors, null);
    assert.equal(b.scene.get(id)!.anchors, null, 'undo propagated');
    assert.deepEqual(span(a, id)[0], [250, 200], 'back to where it was drawn');
    a.redo();
    assert.deepEqual(span(a, id)[0], [350, 200], 'redo re-pins and re-resolves');

    a.detachEndpoint(id, 'a');
    assert.equal(a.scene.get(id)!.anchors, null, 'the last anchor clears the field');
    assert.deepEqual(span(a, id)[0], [350, 200], 'detach leaves it where it was drawn');
    a.updateReferenceFrame(left, at(200, 200));
    assert.deepEqual(span(a, id)[0], [350, 200], 'and it no longer follows');
    assert.deepEqual(span(b, id), span(a, id));
  });

  it('keeps endpoint anchors and whole-shape attachment mutually exclusive', () => {
    const c = solo();
    const { id, left } = wired(c);
    assert.throws(() => c.attachToReferenceFrame([id], left, GROUP_INHERITANCE), RangeError);

    // The reverse direction bakes instead of throwing: anchoring an attached shape
    // drops the whole-shape binding, keeping exactly one thing placing the shape. The first
    // arrow is put away: a press on held ink moves it, whatever tool is in hand.
    c.deselect();
    const other = drawArrow(c);
    c.attachToReferenceFrame([other], left, GROUP_INHERITANCE);
    assert.equal(c.scene.get(other)!.parentId, left);
    c.anchorEndpoint(other, 'b', left);
    assert.equal(c.scene.get(other)!.parentId, null, 'the parent binding was baked away');
    assert.deepEqual(span(c, other)[1], [550, 400], 'with no visible movement');
  });

  it('rejects anchors on a shape that has no endpoints', () => {
    const c = solo();
    const img = c.addImage('img', 100, 100, 100, 100);
    const frame = c.addReferenceFrame(ELEMENT, CENTER, at(200, 200));
    assert.throws(() => c.anchorEndpoint(img, 'a', frame), RangeError);
    const id = drawArrow(c);
    assert.throws(() => c.anchorEndpoint(id, 'a', 'ghost'), RangeError);
    assert.throws(() => c.anchorEndpoint('ghost', 'a', frame), RangeError);
    assert.equal(c.scene.get(id)!.anchors, null, 'nothing was written');
  });
});

/** Widen a copied transform array back to the tuple `decompose` expects. */
function c2t(m: number[]): Transform {
  return [m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!];
}

describe('live stroke frames', () => {
  type Frame = Provisional;
  type StrokeFrame = StrokeProvisional;

  /** A drawer whose live frames reach `b` as they would over the wire: through JSON. */
  function wired() {
    const frames: StrokeFrame[] = [];
    const b = solo({ author: 'b' });
    const a = new Controller({
      author: 'a',
      emitOps: () => {},
      emitProvisional: (f: Frame) => {
        if (f.kind === 'shape') return;
        const sent = JSON.parse(JSON.stringify(f)) as StrokeFrame;
        frames.push(sent);
        b.applyRemoteProvisional(sent);
      },
      onChange: () => {},
    });
    a.setTool('pen');
    return { a, b, frames };
  }

  const trailOf = (c: Controller, id: string) => {
    const points = c.liveLayer().provisional?.find((p) => p.id === id)?.points;
    return points && fromStrokePoints(points);
  };
  const xy = (...pts: [number, number][]) => toStrokePoints(pts.map(([x, y]) => ({ x, y })));

  it('sends the trail whole once, then only what each move added', () => {
    const { a, b, frames } = wired();
    a.pointerDown({ x: 10, y: 10 });
    for (let i = 1; i <= 40; i++) a.pointerMove({ x: 10 + i * 3, y: 10 + (i % 5) });
    assert.equal(frames[0]!.from, undefined, 'the first frame is the whole trail');
    assert.ok(frames.slice(1).every((f) => f.from !== undefined && strokeLength(f.points) === 1));
    assert.deepEqual(
      trailOf(b, frames[0]!.id)!.map((p) => p.x),
      Array.from({ length: 41 }, (_, i) => 10 + i * 3),
      'the peer holds every point, in order',
    );
  });

  it('starts the next stroke whole again', () => {
    const { a, frames } = wired();
    a.pointerDown({ x: 10, y: 10 });
    a.pointerMove({ x: 50, y: 10 });
    a.pointerMove({ x: 90, y: 10 });
    a.pointerUp({ x: 90, y: 10 });
    const before = frames.length;
    a.pointerDown({ x: 10, y: 60 });
    a.pointerMove({ x: 50, y: 60 });
    assert.equal(frames[before]!.from, undefined);
    assert.equal(strokeLength(frames[before]!.points), 2);
  });

  it('shows nothing of a stroke whose start it missed, and is not thrown by a repeat', () => {
    const b = solo({ author: 'b' });
    const style = { id: 's1', author: 'a', color: '#f00', size: 4 };
    b.applyRemoteProvisional({ ...style, from: 3, points: xy([4, 4]) });
    assert.equal(trailOf(b, 's1'), undefined, 'joined mid-stroke: waits for the commit');
    b.applyRemoteProvisional({
      ...style,
      points: xy([0, 0], [1, 1]),
    });
    b.applyRemoteProvisional({ ...style, from: 2, points: xy([2, 2]) });
    b.applyRemoteProvisional({ ...style, from: 2, points: xy([2, 2]) });
    b.applyRemoteProvisional({ ...style, from: 3, points: xy([3, 3]) });
    assert.deepEqual(
      trailOf(b, 's1')!.map((p) => p.x),
      [0, 1, 2, 3],
    );
    b.applyRemoteProvisional({ ...style, points: xy(), done: true });
    assert.equal(trailOf(b, 's1'), undefined);
  });
});

describe('live drag-shape preview', () => {
  it('streams the whole draft shape while dragging and a done frame on release', () => {
    const frames: Provisional[] = [];
    const c = new Controller({
      author: 'a',
      emitOps: () => {},
      emitProvisional: (f) => frames.push(f),
      onChange: () => {},
    });
    c.setTool('arrow');
    c.pointerDown({ x: 10, y: 10 });
    c.pointerMove({ x: 40, y: 10 });
    c.pointerMove({ x: 80, y: 10 });
    const shapeFrames = frames.filter((f) => f.kind === 'shape');
    assert.ok(shapeFrames.length >= 2, 'a shape frame per move');
    assert.equal(
      shapeFrames.every((f) => !f.done),
      true,
      "moves aren't done frames",
    );
    assert.equal(shapeFrames[0]!.shape.type, 'arrow');
    c.pointerUp({ x: 80, y: 10 });
    const last = frames.filter((f) => f.kind === 'shape').at(-1)!;
    assert.equal(last.done, true, 'release emits a done frame');
  });

  it('shows and streams nothing until the gesture would place something, for every drag tool', () => {
    for (const tool of ['arrow', 'line', 'rect', 'ellipse', 'mosaic'] as const) {
      const frames: Provisional[] = [];
      const c = new Controller({
        author: 'a',
        emitOps: () => {},
        emitProvisional: (f) => frames.push(f),
        onChange: () => {},
      });
      // A mosaic's draft paints with the scene, under the ink, not on the live layer.
      const painted = () => (tool === 'mosaic' ? c.shapesForRender().length > 0 : !!c.liveLayer().draft);
      c.setTool(tool);
      c.pointerDown({ x: 10, y: 10 });
      assert.equal(painted(), false, `${tool}: a press alone draws nothing`);
      // A wobble inside the tap threshold is still a tap.
      c.pointerMove({ x: 11, y: 10 });
      assert.equal(painted(), false, `${tool}: and neither does a wobble`);
      assert.equal(frames.length, 0, `${tool}: peers are shown nothing either`);
      c.pointerMove({ x: 60, y: 40 });
      assert.equal(painted(), true, `${tool}: a real drag draws`);
      assert.ok(frames.length > 0, `${tool}: and reaches peers`);
      // The tap that never grew leaves nothing behind, and retracts nothing it never sent.
      const bare = new Controller({
        author: 'a',
        emitOps: () => {},
        emitProvisional: (f) => frames.push(f),
        onChange: () => {},
      });
      const before = frames.length;
      bare.setTool(tool);
      bare.pointerDown({ x: 10, y: 10 });
      bare.pointerUp({ x: 10, y: 10 });
      assert.equal(bare.scene.shapes().length, 0, `${tool}: a tap places nothing`);
      assert.equal(frames.length, before, `${tool}: and says nothing to peers`);
    }
  });

  it("renders a peer's live draft, dropping it on the done frame", () => {
    const c = solo();
    const draft: Shape = {
      id: 'b-1',
      type: 'ellipse',
      transform: [1, 0, 0, 1, 20, 20],
      geometry: { w: 60, h: 40 },
      style: { color: '#fff', size: 4 },
      z: 'a0',
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
    };
    c.applyRemoteProvisional({ kind: 'shape', author: 'b', shape: draft });
    assert.equal(c.liveLayer().drafts?.length, 1, 'peer draft is previewed');
    assert.equal(c.liveLayer().drafts?.[0]!.id, 'b-1');
    c.applyRemoteProvisional({ kind: 'shape', author: 'b', shape: draft, done: true });
    assert.equal(c.liveLayer().drafts?.length ?? 0, 0, 'done drops the preview');
  });

  it('previews a mosaic draft with the scene, over the ink it hides, not on the live layer', () => {
    const c = solo();
    drawStroke(c);
    c.setTool('mosaic');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 100, y: 100 });
    // Painted with the page, which holds the stroke it pixelates; on the layer above it
    // would have nothing under it but the picture.
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['stroke', 'mosaic'],
    );
    assert.equal(c.liveLayer().draft, null, 'not also on the layer above');
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['stroke', 'mosaic'],
      'commit keeps the order',
    );
  });

  it('previews a magnifier draft with the scene, so its lens enlarges the ink under it', () => {
    const c = solo();
    drawStroke(c);
    c.setTool('magnifier');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 200, y: 200 });
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['stroke', 'magnifier'],
    );
    assert.equal(c.liveLayer().draft, null, 'not also on the layer above');
  });

  it('previews a spotlight draft with the scene, so its dim lies under the ink', () => {
    const c = solo();
    drawStroke(c);
    c.setTool('spotlight');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 100, y: 100 });
    // On the layer above, the first spotlight's dim lay over every mark until it was placed.
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['spotlight', 'stroke'],
    );
    assert.equal(c.liveLayer().draft, null, 'not also on the layer above');
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['spotlight', 'stroke'],
      'nor moved by placing it',
    );
  });

  it("previews a peer's mosaic draft the same way", () => {
    const c = solo();
    drawStroke(c);
    const draft: Shape = {
      id: 'b-3',
      type: 'mosaic',
      transform: [1, 0, 0, 1, 0, 0],
      geometry: { w: 50, h: 50 },
      style: { color: '#fff', size: 4 },
      // Newest z: painted over the stroke.
      z: 'a9',
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
    };
    c.applyRemoteProvisional({ kind: 'shape', author: 'b', shape: draft });
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['stroke', 'mosaic'],
    );
    assert.equal(c.liveLayer().drafts?.length ?? 0, 0, 'not on the layer above');
    c.applyRemoteProvisional({ kind: 'shape', author: 'b', shape: draft, done: true });
    assert.deepEqual(
      c.shapesForRender().map((s) => s.type),
      ['stroke'],
      'done drops it',
    );
  });

  it('a committed remote op supersedes a stale draft preview (lost done frame)', () => {
    const c = solo();
    const draft: Shape = {
      id: 'b-2',
      type: 'rect',
      transform: [1, 0, 0, 1, 0, 0],
      geometry: { w: 30, h: 30 },
      style: { color: '#fff', size: 4 },
      z: 'a0',
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
    };
    c.applyRemoteProvisional({ kind: 'shape', author: 'b', shape: draft });
    c.applyRemoteOps([{ id: 'b-2', stamp: c.tick(), fields: { geometry: draft.geometry } }]);
    assert.equal(c.liveLayer().drafts?.length ?? 0, 0, 'the committed op drops the stale preview');
  });
});

describe('the shape a drag is making, under Shift', () => {
  /** The box of the last shape placed. */
  function box(c: Controller): { w: number; h: number } {
    return c.scene.shapes().at(-1)!.geometry as { w: number; h: number };
  }

  it('draws a perfect circle with Shift held from the press, whichever way the hand went', () => {
    const c = solo();
    c.setTool('ellipse');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 160 }, { aspect: true });
    const draft = c.liveLayer().draft!.geometry as { w: number; h: number };
    assert.deepEqual(draft, { w: 200, h: 200 }, 'the draft is already the circle');
    c.pointerUp({ x: 300, y: 160 }, { aspect: true });
    assert.deepEqual(box(c), { w: 200, h: 200 }, 'and what commits is what was shown');
  });

  it('squares a box drawn back up and to the left about where the press landed', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 300, y: 300 });
    c.pointerMove({ x: 200, y: 260 }, { aspect: true });
    c.pointerUp({ x: 200, y: 260 }, { aspect: true });
    const shape = c.scene.shapes().at(-1)!;
    assert.deepEqual(shape.geometry, { w: 100, h: 100 });
    const d = decompose(shape.transform);
    assert.equal(d.x, 200, 'the corner the hand is on stays under it');
    assert.equal(d.y, 200);
  });

  it('Shift held from the press draws a square, having no ratio to keep yet', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 160 }, { aspect: true });
    c.pointerUp({ x: 300, y: 160 }, { aspect: true });
    assert.deepEqual(box(c), { w: 200, h: 200 });
  });

  it('Shift pressed mid-drag keeps the ratio the box had just before it', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 200 }); // 200x100, free
    c.pointerMove({ x: 400, y: 220 }, { aspect: true }); // free 300x120, 2:1 kept
    c.pointerUp({ x: 400, y: 220 }, { aspect: true });
    assert.deepEqual(box(c), { w: 300, h: 150 });
  });

  it('lets the ratio go when Shift does', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 200 });
    c.pointerMove({ x: 400, y: 220 }, { aspect: true });
    c.pointerMove({ x: 400, y: 220 });
    c.pointerUp({ x: 400, y: 220 });
    assert.deepEqual(box(c), { w: 300, h: 120 }, 'back to where the pointer actually is');
  });

  it('lands a segment on the angle grid under Shift, since it has no box to keep', () => {
    const c = solo();
    c.setTool('arrow');
    c.pointerDown({ x: 100, y: 100 });
    // 20 degrees off horizontal, held: the 15 degree step, at the length the hand drew.
    const len = 200;
    const off = { x: 100 + Math.cos(0.35) * len, y: 100 + Math.sin(0.35) * len };
    c.pointerMove(off, { aspect: true });
    c.pointerUp(off, { aspect: true });
    const g = c.scene.shapes().at(-1)!.geometry as { a: Point; b: Point };
    const angle = Math.atan2(g.b.y - g.a.y, g.b.x - g.a.x);
    assert.ok(Math.abs(angle - Math.PI / 12) < 1e-6, `snapped to 15 degrees, got ${angle}`);
    assert.ok(Math.abs(Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) - len) < 1e-6, 'at its own length');
  });
});

describe('Controller documents', () => {
  it('saves and reloads a drawing, preserving creation order across the round trip', () => {
    const c = solo();
    drawStroke(c);
    c.setTool('rect');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 200 });
    c.pointerUp({ x: 200, y: 200 });
    const before = exportAnnotations(c.scene);
    const doc = c.toDocument({ savedAt: '2026-07-28T00:00:00Z' });

    const fresh = solo();
    fresh.loadDocument(doc);
    assert.deepEqual(
      fresh.scene.shapes().map((s) => s.id),
      c.scene.shapes().map((s) => s.id),
    );
    // Annotation ids are derived from creation order, so they must not shuffle.
    assert.deepEqual(exportAnnotations(fresh.scene), before);
  });

  it("keeps a tombstone's slot, so an erase still leaves a gap after a reload", () => {
    const c = solo();
    drawStroke(c);
    const erased = c.scene.shapes()[0]!.id;
    drawStroke(c);
    c.erase([erased]);

    const fresh = solo();
    fresh.loadDocument(c.toDocument());
    assert.deepEqual(
      exportAnnotations(fresh.scene).annotations.map((a) => a.id),
      ['a2'],
      'the erased shape still owns a1',
    );
  });

  it('streams the load to a peer, replacing what it had', () => {
    const c = solo();
    drawStroke(c);
    const doc = c.toDocument();

    const { a, b } = pair();
    drawStroke(b); // the peer is mid-drawing when the load lands
    a.loadDocument(doc);
    assert.deepEqual(
      b.scene.shapes().map((s) => s.id),
      c.scene.shapes().map((s) => s.id),
      'the peer converged on the loaded document',
    );
  });

  it('re-stamps on load, so a peer that has drawn more recently still converges', () => {
    const { a, b } = pair();
    const doc = (() => {
      const scratch = solo();
      drawStroke(scratch);
      return scratch.toDocument();
    })();
    // Run the peer's clock far ahead of the document's stamps.
    for (let i = 0; i < 20; i += 1) drawStroke(b);
    a.loadDocument(doc);
    assert.equal(b.scene.shapes().length, 1, 'stale document stamps did not lose the merge');
  });

  it('does not mint an id the loaded drawing already uses', () => {
    const c = solo();
    drawStroke(c);
    drawStroke(c);
    const doc = c.toDocument();

    const fresh = solo(); // same author, counter at zero
    fresh.loadDocument(doc);
    drawStroke(fresh);
    assert.equal(fresh.scene.shapes().length, 3, 'the new stroke did not overwrite a loaded one');
  });

  it('drops undo history on load', () => {
    const c = solo();
    drawStroke(c);
    assert.equal(c.canUndo(), true);
    c.loadDocument(c.toDocument());
    assert.equal(c.canUndo(), false);
    assert.equal(c.canRedo(), false);
  });

  it('loading an empty document clears the drawing', () => {
    const c = solo();
    drawStroke(c);
    c.loadDocument(solo().toDocument());
    assert.deepEqual(c.scene.shapes(), []);
  });
});

/** A controller with a toolbar that reads Undo and Redo only when told, as the palette does. */
function withToolbar() {
  const bar = { undo: false, redo: false };
  const c: Controller = solo({
    onChange: () => {
      bar.undo = c.canUndo();
      bar.redo = c.canRedo();
    },
  });
  return { c, bar };
}

describe('the toolbar hears every change to Undo and Redo', () => {
  it('offers Undo after a stroke drawn over an undo', () => {
    const { c, bar } = withToolbar();
    drawStroke(c);
    assert.deepEqual(bar, { undo: true, redo: false });
    c.undo();
    assert.deepEqual(bar, { undo: false, redo: true });
    drawStroke(c);
    assert.deepEqual(bar, { undo: true, redo: false });
  });

  it('offers Redo after a redo is undone again', () => {
    const { c, bar } = withToolbar();
    drawStroke(c);
    c.undo();
    c.redo();
    assert.deepEqual(bar, { undo: true, redo: false });
    c.undo();
    assert.deepEqual(bar, { undo: false, redo: true });
  });

  it('keeps Redo through a press that commits nothing', () => {
    const { c, bar } = withToolbar();
    drawStroke(c);
    drawStroke(c);
    c.undo();
    assert.equal(bar.redo, true);
    c.setTool('select');
    c.pointerDown({ x: 500, y: 500 });
    c.pointerUp({ x: 500, y: 500 });
    assert.equal(bar.redo, true, 'a tap that only selects leaves the undone stroke to redo');
    c.redo();
    assert.equal(c.scene.shapes().length, 2, 'and Redo still brings it back');
  });

  it('withdraws Redo once a press commits', () => {
    const { c, bar } = withToolbar();
    const id = c.addImage('data:x', 100, 100, 500, 500);
    drawStroke(c);
    c.undo();
    assert.equal(bar.redo, true);
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 480, y: 480 });
    c.pointerMove({ x: 530, y: 450 });
    assert.equal(bar.redo, true, 'not while the move is still in hand');
    c.pointerUp({ x: 530, y: 450 });
    assert.equal(bar.redo, false, 'the move is an action of its own');
  });
});

describe('Controller.recordEdit', () => {
  /** A colour the app keeps, beside the drawing, and edits through the drawing's history. */
  function fill(c: Controller, first: string) {
    const kept = { colour: first };
    const set = (colour: string, fold?: string) => {
      const was = kept.colour;
      kept.colour = colour;
      c.recordEdit({ undo: () => (kept.colour = was), redo: () => (kept.colour = colour) }, fold);
    };
    return { kept, set };
  }

  it("walks back through the app's edits and the drawing's in the order they were made", () => {
    const { c, bar } = withToolbar();
    const { kept, set } = fill(c, 'white');
    set('navy');
    assert.equal(bar.undo, true, 'the edit is an action to undo');
    drawStroke(c);
    set('cream');
    c.undo();
    assert.equal(kept.colour, 'navy');
    assert.equal(c.scene.shapes().length, 1, 'the stroke stays while the later edit is undone');
    c.undo();
    assert.equal(c.scene.shapes().length, 0);
    assert.equal(kept.colour, 'navy');
    c.undo();
    assert.equal(kept.colour, 'white');
    assert.equal(bar.undo, false);
    c.redo();
    c.redo();
    c.redo();
    assert.equal(kept.colour, 'cream');
    assert.equal(c.scene.shapes().length, 1);
  });

  it('is one action for a run of edits under one fold', () => {
    const { c } = withToolbar();
    const { kept, set } = fill(c, 'white');
    set('navy', 'fill');
    set('slate', 'fill');
    set('cream', 'fill');
    c.undo();
    assert.equal(kept.colour, 'white', 'back to before the first');
    assert.equal(c.canUndo(), false);
    c.redo();
    assert.equal(kept.colour, 'cream', 'and on to the last');
  });

  it('withdraws Redo, as any action does', () => {
    const { c, bar } = withToolbar();
    const { set } = fill(c, 'white');
    drawStroke(c);
    c.undo();
    set('navy');
    assert.equal(bar.redo, false);
  });
});

describe('Controller undo is per-drawer', () => {
  it("undo reverts my stroke, not the peer's", () => {
    const { a, b } = pair();
    drawStroke(a);
    drawStroke(b);
    assert.equal(a.scene.shapes().length, 2);
    a.undo();
    assert.deepEqual(
      a.scene.shapes().map((s) => s.id),
      b.scene.shapes().map((s) => s.id),
      'both ends agree',
    );
    assert.equal(a.scene.shapes().length, 1, 'only my stroke went away');
    assert.equal(a.scene.shapes()[0]!.id.startsWith('b'), true, "the peer's stroke survived");
  });

  it('undo leaves alone a field the peer has changed since', () => {
    const { a, b } = pair();
    a.setTool('rect');
    a.pointerDown({ x: 10, y: 10 });
    a.pointerMove({ x: 90, y: 90 });
    a.pointerUp({ x: 90, y: 90 });
    const id = a.scene.shapes()[0]!.id;

    // A restyles it, then B restyles it on top.
    a.setTool('select');
    a.select(id);
    a.styleSelection({ color: '#111111' });
    b.setTool('select');
    b.select(id);
    b.styleSelection({ color: '#222222' });
    assert.equal(a.scene.get(id)!.style.color, '#222222');

    // A undoing its own restyle must not resurrect the color B replaced it with.
    a.undo();
    assert.equal(a.scene.get(id)!.style.color, '#222222', "the peer's newer edit stands");
    assert.equal(b.scene.get(id)!.style.color, '#222222', 'and both ends still agree');
  });

  it('still reverts the fields the peer did not touch', () => {
    const { a, b } = pair();
    a.setTool('rect');
    a.pointerDown({ x: 10, y: 10 });
    a.pointerMove({ x: 90, y: 90 });
    a.pointerUp({ x: 90, y: 90 });
    const first = a.scene.shapes()[0]!.id;
    a.setTool('rect');
    a.pointerDown({ x: 200, y: 200 });
    a.pointerMove({ x: 260, y: 260 });
    a.pointerUp({ x: 260, y: 260 });
    const second = a.scene.shapes()[1]!.id;

    // One action of A's erases both; B then revives the first one.
    a.setTool('select');
    a.select(first);
    a.erase([first, second]);
    b.applyRemoteOps([{ id: first, stamp: b.tick(), fields: { deleted: false } }]);
    // (the peer's revival reaches A through the pair wiring on its next commit)
    a.applyRemoteOps([{ id: first, stamp: a.tick(), fields: { deleted: false } }]);

    a.undo();
    assert.deepEqual(
      a.scene
        .shapes()
        .map((s) => s.id)
        .sort(),
      [first, second].sort(),
      'the shape the peer revived stays, and my other erase is undone',
    );
  });

  it('undo then redo round-trips when nobody else is editing', () => {
    const c = solo();
    drawStroke(c);
    drawStroke(c);
    c.undo();
    assert.equal(c.scene.shapes().length, 1);
    c.redo();
    assert.equal(c.scene.shapes().length, 2);
    c.undo();
    c.undo();
    assert.equal(c.scene.shapes().length, 0);
    c.redo();
    c.redo();
    assert.equal(c.scene.shapes().length, 2, 'the whole stack replays');
  });
});

/** A display with one window and one button inside it, in logical page coordinates. */
function ladder(): AttachRung[] {
  return [
    { target: null, kind: 'screen', name: 'Screen', rect: { x: 0, y: 0, w: 1000, h: 800 } },
    {
      target: { kind: 'window', id: 'window:1' },
      kind: 'window',
      name: 'Safari — Wikipedia',
      rect: { x: 100, y: 100, w: 400, h: 300 },
    },
    {
      target: { kind: 'element', id: 'window:1#0/1' },
      kind: 'element',
      name: 'Save',
      rect: { x: 120, y: 120, w: 60, h: 30 },
    },
  ];
}

/** The same shape of ladder over a second window: what the far end of an arrow drawn from
 *  one app to another resolves to. */
function otherLadder(): AttachRung[] {
  return [
    ladder()[0]!,
    {
      target: { kind: 'window', id: 'window:2' },
      kind: 'window',
      name: 'Notes — Untitled',
      rect: { x: 600, y: 500, w: 400, h: 300 },
    },
    {
      target: { kind: 'element', id: 'window:2#0/1' },
      kind: 'element',
      name: 'Done',
      rect: { x: 620, y: 520, w: 60, h: 30 },
    },
  ];
}

/** A screen, window, control ladder naming one specific control. */
function controlLadder(window: string, element: string, x: number): AttachRung[] {
  return [
    ladder()[0]!,
    {
      target: { kind: 'window', id: window },
      kind: 'window',
      name: window,
      rect: { x: 100, y: 100, w: 400, h: 300 },
    },
    {
      target: { kind: 'element', id: element },
      kind: 'element',
      name: element,
      rect: { x, y: 120, w: 60, h: 30 },
    },
  ];
}

/** Draw an arrow from the control `from` names to the one `to` names (or onto the bare screen). */
function drawArrowBetween(c: Controller, from: AttachRung[], to: AttachRung[] | null) {
  c.setTool('arrow');
  c.setAttachLadder(from);
  c.pointerDown({ x: 130, y: 130 });
  c.setAttachLadder(to ?? [ladder()[0]!]);
  c.pointerMove({ x: 700, y: 600 });
  c.pointerUp({ x: 700, y: 600 });
  return c.scene.shapes().at(-1)!;
}

/** Draw a rectangle inside the window/button area of {@link ladder}. */
function drawRect(c: Controller, rungs: AttachRung[] | null = ladder()) {
  c.setTool('rect');
  c.deselect();
  c.setAttachLadder(rungs);
  c.pointerDown({ x: 130, y: 130 });
  // Far smaller than the button it starts on, so it resembles nothing on the ladder and every
  // rung rule gives the same answer; most tests using this fixture are about something else.
  c.pointerMove({ x: 141, y: 136 });
  c.pointerUp({ x: 141, y: 136 });
  return c.scene.shapes()[c.scene.shapes().length - 1]!;
}

/** The world's first word on a frame, agreeing with the ladder rect it was anchored to.
 *  Every test about a frame moving has to get past this: the first word about a minted
 *  frame is a correction, not motion (see `Controller.correctAnchor`). */
function confirmAnchor(c: Controller, frameId: string) {
  c.previewFramePoses([{ frameId, pose: { ...c.scene.getFrame(frameId)!.pose } }]);
}

describe('attachment ladder', () => {
  it('attaches a new shape to the window under its origin, not the screen or the control', () => {
    const c = solo();
    const shape = drawRect(c);
    const frame = c.scene.getFrame(shape.parentId!);
    assert.deepEqual(frame?.target, { kind: 'window', id: 'window:1' });
  });

  it('leaves the shape exactly where it was drawn', () => {
    const c = solo();
    const shape = drawRect(c);
    const b = bounds(c.scene.resolvedShape(shape.id)!);
    assert.ok(Math.abs(b.minX - 130) < 1e-9 && Math.abs(b.minY - 130) < 1e-9);
  });

  it("follows the target's position but keeps its own size", () => {
    const c = solo();
    const shape = drawRect(c);
    const frameId = shape.parentId!;
    confirmAnchor(c, frameId);
    const before = bounds(c.scene.resolvedShape(shape.id)!);
    // The window moved 50 right and 20 down, and grew.
    c.previewFramePoses([{ frameId, pose: { x: 150, y: 120, scaleX: 2, scaleY: 2, rotation: 0 } }]);
    const after = bounds(c.scene.resolvedShape(shape.id)!);
    assert.ok(Math.abs(after.minX - (before.minX + 50)) < 1e-9);
    assert.ok(Math.abs(after.minY - (before.minY + 20)) < 1e-9);
    assert.ok(Math.abs(after.maxX - after.minX - (before.maxX - before.minX)) < 1e-9);
  });

  it('shares one frame between every shape drawn on the same window', () => {
    const c = solo();
    const first = drawRect(c);
    const second = drawRect(c);
    assert.equal(first.parentId, second.parentId);
    assert.equal(c.scene.frames().length, 1);
  });

  it('stays top-level on the screen rung', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder([ladder()[0]!]);
    c.pointerDown({ x: 10, y: 10 });
    c.pointerMove({ x: 40, y: 40 });
    c.pointerUp({ x: 40, y: 40 });
    assert.equal(c.scene.shapes()[0]!.parentId, null);
    assert.equal(c.scene.frames().length, 0);
  });

  it('draws unattached where the app offers no targets', () => {
    const c = solo();
    const shape = drawRect(c, null);
    assert.equal(shape.parentId, null);
    assert.equal(c.attachState(), null);
  });

  it('walks inward on a positive step and outward on a negative one', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    assert.equal(c.attachState()!.index, 1);
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.index, 2);
    c.stepAttachRung(-1);
    c.stepAttachRung(-1);
    assert.equal(c.attachState()!.index, 0);
  });

  it('clamps at both ends rather than wrapping', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.stepAttachRung(-5);
    assert.equal(c.attachState()!.index, 0);
    c.stepAttachRung(9);
    assert.equal(c.attachState()!.index, 2);
  });

  it('lands on the corrected ladder when the press was answered from a stale tree', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 135, y: 133 });
    // A moment in: the surface learns another window was in front at the press.
    c.correctAttachLadder(otherLadder(), { x: 130, y: 130 });
    assert.equal(c.attachState()!.rungs[1]!.target!.id, 'window:2');
    c.pointerMove({ x: 141, y: 136 });
    c.pointerUp({ x: 141, y: 136 });
    const shape = c.scene.shapes().at(-1)!;
    assert.equal(c.scene.getFrame(shape.parentId!)?.target?.id.startsWith('window:2'), true);
  });

  it('attaches to the rung chosen mid-gesture', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.stepAttachRung(1);
    c.pointerMove({ x: 160, y: 145 });
    c.pointerUp({ x: 160, y: 145 });
    const shape = c.scene.shapes()[0]!;
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
  });

  it('belongs to where it started, not to what the drag ended over', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    // Dragged onto the bare screen: a live gesture ignores the ladder under the pointer.
    c.setAttachLadder([ladder()[0]!]);
    c.pointerMove({ x: 700, y: 600 });
    c.pointerUp({ x: 700, y: 600 });
    const shape = c.scene.shapes()[0]!;
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, {
      kind: 'window',
      id: 'window:1',
    });
  });

  it('is done with a shape the moment it commits: the wheel walks the next one', () => {
    const c = solo();
    const shape = drawRect(c);
    // Straight back to an offer: a placement's answer is settled while it is being made, and
    // ink that re-homed itself after the user had moved on was the reason to end this.
    assert.equal(c.attachState()!.phase, 'hover');
    c.stepAttachRung(1);
    assert.deepEqual(
      c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target,
      { kind: 'window', id: 'window:1' },
      'the committed shape keeps the rung it was drawn on',
    );
    // The step went to the next shape instead, which is the whole of what it now means.
    assert.equal(c.attachState()!.index, 2);
    const second = drawRect(c);
    assert.deepEqual(c.scene.getFrame(second.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
    // And one undo per shape, since nothing re-attached anything.
    c.undo();
    c.undo();
    assert.equal(c.scene.shapes().length, 0);
    assert.equal(c.canUndo(), false);
  });

  it('asks for no more frames once the shape is placed', async () => {
    const c = solo();
    drawRect(c);
    // Nothing about the ladder expires on a clock except the linger, so an idle surface stops repainting.
    assert.equal(c.advanceTransient(), false);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(c.advanceTransient(), false);
    assert.equal(c.attachState()!.phase, 'hover', 'the offer is still up for the next shape');
  });

  it('falls back to an offer after a gesture that placed nothing', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.pointerUp({ x: 130, y: 130 });
    assert.equal(c.scene.shapes().length, 0);
    // Nothing was placed and the tool is still up, so the ladder goes on offering.
    assert.equal(c.attachState()!.phase, 'hover');
  });

  it('reports only the targets something is still bound to', () => {
    const c = solo();
    const shape = drawRect(c);
    assert.deepEqual(
      c.boundTargets().map((b) => b.target.id),
      ['window:1'],
    );
    c.erase([shape.id]);
    assert.deepEqual(c.boundTargets(), []);
  });

  it('offers a rung before anything is drawn, on the same default', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    const state = c.attachState()!;
    assert.equal(state.phase, 'hover');
    assert.equal(state.index, 1, 'the window under the pointer');
    assert.equal(c.scene.shapes().length, 0, 'nothing was drawn to find that out');
  });

  it('starts a shape on the rung chosen before the gesture', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    // The wheel, before a stroke exists: this is the whole point of the hovering ladder.
    c.stepAttachRung(1);
    c.pointerDown({ x: 130, y: 130 });
    assert.equal(c.attachState()!.phase, 'drawing');
    c.pointerMove({ x: 160, y: 145 });
    c.pointerUp({ x: 160, y: 145 });
    const shape = c.scene.shapes()[0]!;
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
  });

  it('offers nothing for a tool that places nothing', () => {
    const c = solo();
    c.setTool('deleter');
    c.setAttachLadder(ladder());
    assert.equal(c.attachState(), null);
    // Picking a tool that does place something makes the offer, with no pointer event.
    c.setTool('rect');
    assert.equal(c.attachState()!.phase, 'hover');
    c.setTool('select');
    assert.equal(c.attachState(), null);
  });

  it('keeps a chosen rung as the pointer moves within the same ladder', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(-1);
    c.setAttachLadder(ladder());
    assert.equal(c.attachState()!.index, 0, 'still the screen');
  });

  /** A control nested two deep, so a sibling's closest common ancestor is not the window. */
  function deepLadder(which: 'save' | 'cancel'): AttachRung[] {
    const [screen, window] = ladder();
    return [
      screen!,
      window!,
      {
        target: { kind: 'element', id: 'window:1#0' },
        kind: 'element',
        name: 'Toolbar',
        rect: { x: 110, y: 110, w: 380, h: 50 },
      },
      which === 'save'
        ? {
            target: { kind: 'element', id: 'window:1#0/1' },
            kind: 'element',
            name: 'Save',
            rect: { x: 120, y: 120, w: 60, h: 30 },
          }
        : {
            target: { kind: 'element', id: 'window:1#0/2' },
            kind: 'element',
            name: 'Cancel',
            rect: { x: 200, y: 120, w: 60, h: 30 },
          },
    ];
  }

  it('keeps the depth it was told to use as the pointer moves onto a sibling', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'));
    c.stepAttachRung(2);
    assert.equal(c.attachState()!.index, 3, 'the button, chosen with the wheel');
    // The button is gone, but "a control this fine" was said as much as "that control", so
    // the answer is the sibling at the same depth, not the shared toolbar.
    c.setAttachLadder(deepLadder('cancel'));
    const state = c.attachState()!;
    assert.equal(state.index, 3);
    assert.equal(state.rungs[state.index]!.name, 'Cancel');
  });

  it('goes no deeper than a plainer ladder reaches, and never shallower than the ancestor', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'));
    c.stepAttachRung(2);
    // Two rungs deep is all there is, so a three-deep answer lands on the deepest thing here.
    c.setAttachLadder(ladder());
    assert.equal(c.attachState()!.index, 2, 'the control, one short of the depth asked for');
    // And a ladder with nothing but the screen leaves nothing of the choice but the screen.
    c.setAttachLadder([ladder()[0]!]);
    assert.equal(c.attachState()!.index, 0);
  });

  it('comes back to the depth it was told to use after passing over something plainer', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'));
    c.stepAttachRung(2);
    const named = () => c.attachState()!.rungs[c.attachState()!.index]!.name;
    assert.equal(named(), 'Save');
    // Nothing three deep here, so the answer gives ground to the toolbar: the deepest thing
    // on this ladder, not a decision to annotate toolbars.
    const shallow = deepLadder('save').slice(0, 3);
    c.setAttachLadder(shallow);
    assert.equal(named(), 'Toolbar');
    // The toolbar is on this ladder too, so identity alone would pin the answer there for
    // good. The depth asked for is reachable again.
    c.setAttachLadder(deepLadder('cancel'));
    assert.equal(named(), 'Cancel');
    // …and it keeps coming back, however many times the pointer crosses plainer ground.
    c.setAttachLadder(shallow);
    c.setAttachLadder(deepLadder('save'));
    assert.equal(named(), 'Save');
  });

  it('follows the chosen rung deeper when a reshaped tree moves it', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'));
    c.stepAttachRung(2);
    // The same button one rung further down (a wrapper node appeared). The thing moved, not
    // the intention, so the answer follows it.
    const [screen, window, toolbar, save] = deepLadder('save');
    const wrapped = [
      screen!,
      window!,
      { ...toolbar!, target: { kind: 'element' as const, id: 'window:1#0x' }, name: 'Group' },
      toolbar!,
      save!,
    ];
    c.setAttachLadder(wrapped);
    assert.equal(c.attachState()!.rungs[c.attachState()!.index]!.name, 'Save');
    assert.equal(c.attachState()!.index, 4);
    // The depth it carries from here on is that one.
    const sibling = [...wrapped.slice(0, 4), deepLadder('cancel')[3]!];
    c.setAttachLadder(sibling);
    assert.equal(c.attachState()!.rungs[c.attachState()!.index]!.name, 'Cancel');
  });

  it("carries a chosen window's depth into the next window", () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1);
    c.stepAttachRung(-1);
    assert.equal(c.attachState()!.index, 1, 'the window, said rather than guessed');
    const other: AttachRung[] = [
      ladder()[0]!,
      {
        target: { kind: 'window', id: 'window:2' },
        kind: 'window',
        name: 'Mail',
        rect: { x: 600, y: 100, w: 300, h: 300 },
      },
    ];
    c.setAttachLadder(other);
    // "A window" is what was asked for and this ladder has one; dropping to the screen would
    // answer a question nobody asked.
    assert.equal(c.attachState()!.rungs[c.attachState()!.index]!.name, 'Mail');
  });

  it('keeps the screen when the screen is what was chosen', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(-1);
    c.setAttachLadder(deepLadder('save'));
    assert.equal(c.attachState()!.index, 0, 'depth 0 is the screen wherever the pointer goes');
  });

  it('follows the default into the next window while nobody has chosen a rung', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'));
    assert.equal(c.attachState()!.index, 1, 'the default window, untouched');
    const other: AttachRung[] = [
      ladder()[0]!,
      {
        target: { kind: 'window', id: 'window:2' },
        kind: 'window',
        name: 'Mail',
        rect: { x: 600, y: 100, w: 300, h: 300 },
      },
    ];
    c.setAttachLadder(other);
    // An offer that was only a guess takes the new ladder's guess: the common ancestor rule is for answers.
    assert.equal(c.attachState()!.index, 1, 'the window under the pointer now');
  });

  /** Run the clock forward for one call: the linger and the leave grace close on
   *  `performance.now()`, and nothing else can close them. */
  function later<T>(body: () => T): T {
    const real = performance.now.bind(performance);
    // Comfortably past every one of them, whatever they are tuned to.
    performance.now = () => real() + 60_000;
    try {
      return body();
    } finally {
      performance.now = real;
    }
  }

  /** Take the ladder off screen: run the linger out, which is the only clock left. */
  const afterLinger = (c: Controller) => later(() => c.advanceTransient());

  /** The rung a ladder defaults to: its innermost window. */
  const defaultIndex = (rungs: AttachRung[]) => rungs.reduce((best, r, i) => (r.kind === 'window' ? i : best), 0);

  it('keeps the chosen rung for the next shape, and the one after that', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(-1);
    for (const nth of ['first', 'second', 'third']) {
      // Each placement selects what it placed; these three land on top of one another.
      c.deselect();
      c.pointerDown({ x: 130, y: 130 });
      c.pointerMove({ x: 160, y: 145 });
      c.pointerUp({ x: 160, y: 145 });
      const shape = c.scene.shapes().at(-1)!;
      assert.equal(shape.parentId, null, `the ${nth} shape is on the screen rung`);
      afterLinger(c);
      // Annotating one thing is a handful of shapes, so the answer outlives each of them.
      assert.equal(c.attachState()!.index, 0, `still offered after the ${nth}`);
    }
  });

  it('keeps it across a change of shape tool, and forgets it when the tool stops drawing', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1);
    c.setTool('ellipse');
    assert.equal(c.attachState()!.index, 2, 'still the control: the user is still drawing');
    // Select, the hand and the erasing tools are the user putting the tool down, which makes the
    // next shape a fresh question.
    c.setTool('select');
    c.setTool('rect');
    assert.equal(c.attachState()!.index, 1, 'back to the default window');
  });

  it('stays on what was chosen while the pointer is just outside it', () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(deepLadder('save'), { x: 130, y: 130 });
    c.stepAttachRung(2);
    const chosen = () => c.attachState()!.rungs[c.attachState()!.index]!.name;
    assert.equal(chosen(), 'Save');
    // Underlining: the line goes just below the text, outside its box, where the ladder no
    // longer holds the button. The answer has to survive it.
    const outside = [ladder()[0]!, ladder()[1]!, deepLadder('save')[2]!];
    c.setAttachLadder(outside, { x: 150, y: 154 });
    assert.equal(chosen(), 'Save', '4px under it is still about it');
    // A flick right across the screen is forgiven too, but only for a moment.
    c.setAttachLadder([ladder()[0]!], { x: 900, y: 700 });
    assert.equal(chosen(), 'Save', 'and a moment away is still about it');
    later(() => c.setAttachLadder([ladder()[0]!], { x: 900, y: 700 }));
    assert.equal(chosen(), 'Screen', '…but not for good');
  });

  it('takes the ladder under the pointer when the wheel is rolled during that grace', () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(deepLadder('save'), { x: 130, y: 130 });
    c.stepAttachRung(2);
    const chosen = () => c.attachState()!.rungs[c.attachState()!.index]!.name;
    assert.equal(chosen(), 'Save');
    // Far outside it, so only the time grace is holding the answer on.
    const bare = [ladder()[0]!, ladder()[1]!];
    c.setAttachLadder(bare, { x: 460, y: 380 });
    assert.equal(chosen(), 'Save', 'the grace is holding');
    // A roll is a new decision about where the pointer is now: the held-back ladder is taken
    // and the step goes from what the answer shares with it.
    c.stepAttachRung(-1);
    assert.equal(chosen(), 'Screen', 'one step out from the window they now share');
    assert.deepEqual(
      c.attachState()!.rungs.map((r) => r.name),
      bare.map((r) => r.name),
      'and the ladder is the one under the pointer',
    );
  });

  it('hides the ladder for a rung nobody chose, and shows it again on a step', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    // The default window under the pointer: true but not worth a panel following the pointer.
    assert.equal(c.attachState()!.shown, false);
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.shown, true, 'a rung the user chose');
    c.stepAttachRung(-1);
    assert.equal(c.attachState()!.shown, true, '…and one they have just moved back');
    // The wheel is still live while it is hidden — that is the only way back to it.
    later(() => {
      c.advanceTransient();
      assert.equal(c.attachState()!.shown, false, 'the linger runs out');
    });
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.shown, true);
  });

  it('shows the ladder even where the roll has nowhere to go', () => {
    const c = solo();
    c.setTool('rect');
    // Screen and window only, so the rect's default rung is also the innermost one.
    c.setAttachLadder(ladder().slice(0, 2));
    assert.equal(c.attachState()!.shown, false, 'the plain default says nothing');
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.index, 1, 'clamped — there is nothing deeper');
    // Silence here reads as a wheel that isn't wired up: it moved nothing, but it answered.
    assert.equal(c.attachState()!.shown, true);
  });

  it('hands the ladder back to the guessing when asked', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1);
    const chosen = c.attachState()!;
    assert.deepEqual(chosen.rungs[chosen.index]!.target, { kind: 'element', id: 'window:1#0/1' });
    c.resetAttachRung();
    const reset = c.attachState()!;
    assert.deepEqual(reset.rungs[reset.index]!.target, { kind: 'window', id: 'window:1' });
    assert.equal(reset.shown, true, 'worth seeing that it happened');
    // Gone for good, not just off this ladder, or the choice would carry onto the next shape.
    const shape = drawRect(c);
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, { kind: 'window', id: 'window:1' });
  });

  it("lets the mark's own fit answer again after a reset", () => {
    const c = solo({ markFits: true });
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(-1); // out to the screen — a standing answer, which suppresses the fit
    c.pointerDown({ x: 120, y: 120 });
    c.pointerMove({ x: 180, y: 150 });
    assert.equal(c.attachState()!.index, 0, 'the choice stands while it stands');
    c.resetAttachRung();
    // The mark is exactly the button's box, and with nothing chosen the geometry speaks straight away.
    const after = c.attachState()!;
    assert.deepEqual(after.rungs[after.index]!.target, { kind: 'element', id: 'window:1#0/1' });
  });

  it('names no rung while the ladder is on the one it would have picked', () => {
    // The rule, for every tool and every hand: a rung nobody chose is drawn and not named.
    // Its outline says which thing it is; a panel spelling out the guess is chrome that
    // follows the pointer. Regressed once by a pen's offer, which flashed "Screen" between
    // a Highlighter's hover and the reader's answer.
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    const offer = c.attachState()!;
    assert.equal(offer.index, defaultIndex(offer.rungs), 'on the rung nobody chose');
    assert.equal(offer.shown, true, 'a hovering pen is shown the outline');
    assert.equal(offer.panel, false, 'and no rungs beside it');
    // Worked for, and it is named: a step, then the linger after a reset puts the guess back.
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.panel, true, 'a rung they chose');
    c.resetAttachRung();
    assert.equal(c.attachState()!.panel, true, 'and the guess taking it back, briefly');
    later(() => {
      c.advanceTransient();
      assert.equal(c.attachState()!.panel, false, 'once the linger runs out');
    });
  });

  it("names no rung the mark's own fit picked, however deep it went", () => {
    // The fit re-aims a live gesture at whatever it best fits ({@link fitAttachToMark}), so
    // an ellipse drawn round a button attaches to the button — a guess, like the tool's
    // default, and so drawn and not named. Measuring the panel against the default alone let
    // this one through: the user saw the deep element's panel flash mid-drag.
    const c = solo({ markFits: true });
    c.setTool('ellipse');
    c.setAttachLadder(ladder(), { x: 120, y: 120 }, { by: 'pen' });
    c.pointerDown({ x: 120, y: 120 });
    c.pointerMove({ x: 180, y: 150 });
    const fitted = c.attachState()!;
    assert.equal(fitted.rungs[fitted.index]!.name, 'Save', 'the fit went to the control');
    assert.equal(fitted.shown, true, 'outlined, because a control is a claim to check');
    assert.equal(fitted.panel, false, 'and not named');
    // Grown past the button it is about the window again, which is quiet either way.
    c.pointerMove({ x: 400, y: 320 });
    const grown = c.attachState()!;
    assert.equal(grown.rungs[grown.index]!.kind, 'window');
    assert.equal(grown.panel, false);
    c.pointerUp({ x: 400, y: 320 });
  });

  it('names no rung for a tool whose guess is an element either', () => {
    // A depth-first tool guesses a control rather than the window ({@link DEPTH_FIRST_TOOLS}),
    // and the same rule covers it: the border round the control is the answer, and nobody
    // asked the ladder to say it twice.
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    const offer = c.attachState()!;
    assert.equal(offer.rungs[offer.index]!.kind, 'element', 'the guess is a control');
    assert.equal(offer.shown, true);
    assert.equal(offer.panel, false);
    c.stepAttachRung(-1);
    assert.equal(c.attachState()!.panel, true, 'out to the window is a decision');
  });

  it('says nothing at all for the source, which is where it said "Screen"', () => {
    // Guessing off means the answer is the source, and the source is called "Screen". A
    // hovering pen used to be shown it: a border round the whole screen with "Screen" named
    // beside it, which is what flashed before a Highlighter's reader answered. The source
    // needs no frame, so an unchosen one says nothing.
    const c = solo();
    c.setTool('highlighter');
    c.setAttachAuto(false);
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    const offer = c.attachState()!;
    assert.equal(offer.rungs[offer.index]!.name, 'Screen');
    assert.equal(offer.shown, false, 'no border round the whole screen');
    assert.equal(offer.panel, false, 'and nothing naming it');
    // Chosen, it is confirmed like any other rung: they stepped out there on purpose. Not
    // with the Highlighter, which answers to no wheel ({@link choosesRung}).
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    c.stepAttachRung(-1);
    const chosen = c.attachState()!;
    assert.equal(chosen.rungs[chosen.index]!.name, 'Screen');
    assert.equal(chosen.shown, true);
    assert.equal(chosen.panel, true);
  });

  it('shows a control the user has not chosen, because a control is a claim', () => {
    const c = solo();
    // The rung that stays quiet is the window, not the tool's default: an arrow's default is a
    // control, and one nobody can see is one nobody can correct.
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    const offer = c.attachState()!;
    assert.equal(offer.index, offer.rungs.length - 1, 'on a rung nobody chose');
    assert.equal(offer.shown, true);
    // And the end being aimed, which is the rung that moves while the pointer does.
    c.pointerDown({ x: 130, y: 130 });
    c.setAttachLadder(ladder());
    c.pointerMove({ x: 200, y: 200 });
    assert.equal(c.attachState()!.shown, true);
    // Wheel out to the window and it goes quiet again.
    c.stepAttachRung(-1);
    later(() => {
      c.advanceTransient();
      assert.equal(c.attachState()!.shown, false);
    });
  });

  it('shows the ladder to a pen that is only hovering, and not to a mouse', () => {
    const c = solo();
    c.setTool('pen');
    // A mouse over the default window: true, and not worth a panel following it around.
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'mouse' });
    assert.equal(c.attachState()!.shown, false);
    // A pen in the air has no wheel, and a panel put up only once the tip lands would offer
    // a choice about a stroke already under way.
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    const state = c.attachState()!;
    assert.equal(state.phase, 'hover');
    assert.equal(state.index, defaultIndex(state.rungs), 'on a rung nobody chose, at that');
    assert.equal(state.shown, true);
    // Swiped in the air, the pen lands on what was chosen.
    c.stepAttachRung(1);
    c.pointerDown({ x: 130, y: 130 }, { by: 'pen' });
    c.pointerMove({ x: 160, y: 145 });
    c.pointerUp({ x: 160, y: 145 });
    const shape = c.scene.shapes().at(-1)!;
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
    // A wheel says the instrument is a mouse again. (Through Select, past the linger; neither is about the instrument.)
    c.setTool('select');
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'mouse' });
    afterLinger(c);
    assert.equal(c.attachState()!.shown, false);
  });

  it("takes a pen's offer down once the pen goes quiet", () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    assert.equal(c.attachState()!.shown, true);
    // It comes down on a clock: a stylus lifted away stops reporting, with no "left the canvas" event.
    assert.equal(c.advanceTransient(), true, 'and the loop stays alive to take it down');
    afterLinger(c);
    assert.equal(c.attachState()!.shown, false, 'quiet for long enough');
    assert.equal(c.advanceTransient(), false, '…and then the surface goes idle');
    // The pen coming back is all it takes.
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    assert.equal(c.attachState()!.shown, true);
  });

  it('holds the ladder up while a finger is working the panel', () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'pen' });
    afterLinger(c);
    assert.equal(c.attachState()!.shown, false, 'the pen has gone quiet');
    // The hand reaching for the panel is often what took the pen out of range, so touching
    // the panel is reason enough to keep it.
    const before = c.attachState()!.index;
    c.keepAttachLadder();
    assert.equal(c.attachState()!.shown, true);
    assert.equal(c.attachState()!.index, before);
    afterLinger(c);
    assert.equal(c.attachState()!.shown, false, 'and it lets go on its own once the hand does');
  });

  it("stays quiet through a pen's stroke on the default rung, and takes a step mid-stroke", () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 });
    // A mouse drawing on the default rung gets no panel: it was offered one while hovering.
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 140, y: 140 });
    assert.equal(c.attachState()!.phase, 'drawing');
    assert.equal(c.attachState()!.shown, false);
    c.pointerUp({ x: 140, y: 140 });
    afterLinger(c);
    // Nor does a pen: the quiet rung is the quiet rung whatever is drawing on it.
    c.pointerDown({ x: 130, y: 130 }, { by: 'pen' });
    c.pointerMove({ x: 140, y: 140 });
    const pen = c.attachState()!;
    assert.equal(pen.phase, 'drawing');
    assert.equal(pen.index, defaultIndex(pen.rungs), 'on a rung nobody chose');
    assert.equal(pen.shown, false);
    // The other hand swipes it while the pen is down, and the stroke commits where the swipe left it.
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.shown, true, 'a rung somebody chose is worth confirming');
    c.pointerMove({ x: 150, y: 145 });
    c.pointerUp({ x: 150, y: 145 });
    const shape = c.scene.shapes().at(-1)!;
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
  });

  it("keeps a finger's ladder quiet while it draws on the rung nobody chose", () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'touch' });
    // A panel following every stroke is permanent chrome on a tablet, where every stroke
    // lands on the window the ink was drawn over anyway.
    c.pointerDown({ x: 130, y: 130 }, { by: 'touch' });
    c.pointerMove({ x: 140, y: 140 });
    assert.equal(c.attachState()!.shown, false);
    c.pointerUp({ x: 140, y: 140 });
    afterLinger(c);
    const after = c.attachState()!;
    assert.equal(after.phase, 'hover');
    assert.equal(after.shown, false);
  });

  it('shows a finger the rung it walked to, mid-stroke', () => {
    const c = solo();
    c.setTool('pen');
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'touch' });
    c.pointerDown({ x: 130, y: 130 }, { by: 'touch' });
    c.pointerMove({ x: 140, y: 140 });
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.shown, true, 'off the quiet rung, so say where the ink is going');
  });

  it('does not keep the surface repainting just to hold an offer', () => {
    const c = solo();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    assert.equal(c.advanceTransient(), false);
  });

  /** Take hold of the drawn rectangle with Select: one press, which also puts its attachment on the wheel. */
  function hold(c: Controller, at = { x: 140, y: 135 }) {
    c.setTool('select');
    c.setAttachLadder(ladder(), at);
    c.pointerDown(at);
  }

  it('re-homes ink already drawn onto the rung the wheel walks to', () => {
    const c = solo();
    const shape = drawRect(c);
    afterLinger(c);
    hold(c);
    const state = c.attachState()!;
    assert.equal(state.phase, 'selection');
    assert.equal(state.index, 1, 'the ladder opens where the ink already is');
    // Nothing has changed yet, so there is nothing to confirm.
    assert.equal(state.shown, false);
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.shown, true, 'the wheel moved it, so say so');
    const before = bounds(c.scene.resolvedShape(shape.id)!);
    assert.deepEqual(
      c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target,
      { kind: 'window', id: 'window:1' },
      'a step only chooses; the release is what moves it',
    );
    c.pointerUp({ x: 140, y: 135 });
    assert.deepEqual(c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
    const after = bounds(c.scene.resolvedShape(shape.id)!);
    assert.ok(Math.abs(after.minX - before.minX) < 1e-9 && Math.abs(after.minY - before.minY) < 1e-9);
  });

  it('keeps the ladder off held ink until the wheel changes the answer', () => {
    const c = solo();
    const shape = drawRect(c);
    afterLinger(c);
    hold(c);
    assert.equal(c.attachState()!.shown, false, 'a hold on its own confirms nothing');
    c.pointerMove({ x: 200, y: 195 });
    assert.equal(c.attachState()!.shown, false, 'and neither does moving it');
    c.pointerUp({ x: 200, y: 195 });
    assert.deepEqual(
      c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target,
      { kind: 'window', id: 'window:1' },
      'so a move re-homes nothing',
    );
  });

  it('lets the wheel re-home ink the hand is already moving', () => {
    const c = solo();
    const shape = drawRect(c);
    afterLinger(c);
    hold(c);
    c.pointerMove({ x: 200, y: 195 });
    c.stepAttachRung(1);
    assert.equal(c.attachState()!.shown, true, 'the wheel is the user asking');
    c.pointerUp({ x: 200, y: 195 });
    assert.deepEqual(c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
  });

  it('says what held ink belongs to, including ink that belongs to the screen', () => {
    const c = solo();
    // Drawn on the bare screen, so it is top-level: an answer, not the absence of one.
    const shape = drawRect(c, [ladder()[0]!]);
    assert.equal(c.scene.get(shape.id)!.parentId, null);
    afterLinger(c);
    hold(c);
    const state = c.attachState()!;
    assert.equal(state.index, 0, 'the screen rung, where the ink already is');
    assert.equal(state.shown, false, 'which is not news until the wheel moves it');
  });

  it('opens on the control it belongs to even when the ink is nowhere near it', () => {
    // An underline: both the press and the ink are outside the control, so only the
    // control's own middle can answer "what is this attached to?" in ladder form.
    const inSave = (x: number, y: number) => x >= 120 && x <= 180 && y >= 120 && y <= 150;
    const c = solo({
      ladderAt: (x, y) => (inSave(x, y) ? deepLadder('save') : [ladder()[0]!, ladder()[1]!]),
    });
    // Drawn on the button, wheeled onto it, then dragged clear: only the wheel changes attachment.
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'), { x: 130, y: 130 });
    c.stepAttachRung(3);
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 170, y: 140 });
    c.pointerUp({ x: 170, y: 140 });
    const shape = c.scene.shapes().at(-1)!;
    afterLinger(c);
    hold(c, { x: 145, y: 135 }); // inside the ink, clear of both the pivot dot and a corner
    c.pointerMove({ x: 145, y: 215 });
    c.pointerUp({ x: 145, y: 215 });
    assert.deepEqual(c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'element',
      id: 'window:1#0/1',
    });
    const b = bounds(c.scene.resolvedShape(shape.id)!);
    assert.ok(b.minY > 150, 'the ink is below the button now');
    // Held again from where it is: the ladder there stops at the window, and the panel still says the button.
    hold(c, { x: 145, y: 215 });
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]!.name, 'Save');
  });

  it('ignores the ladder under the grab when it opens on held ink', () => {
    // Ink attached to the button, taken hold of at its own edge, outside the button. The
    // press-point ladder stops at the window, so the session can't be built on it.
    const c = solo({ ladderAt: () => deepLadder('save') });
    c.setTool('rect');
    c.setAttachLadder(deepLadder('save'), { x: 130, y: 130 });
    c.stepAttachRung(3);
    c.pointerDown({ x: 125, y: 125 });
    c.pointerMove({ x: 175, y: 148 });
    c.pointerUp({ x: 175, y: 148 });
    afterLinger(c);
    c.setTool('select');
    // The press-point ladder knows nothing about the button.
    c.setAttachLadder([ladder()[0]!, ladder()[1]!], { x: 175, y: 148 });
    c.pointerDown({ x: 141, y: 136 }); // inside the ink, clear of both the pivot dot and a corner
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]!.name, 'Save');
    c.pointerUp({ x: 141, y: 136 });
  });

  it('holds the outline still while ink is dragged, and moves it only on a roll', () => {
    const c = solo();
    const shape = drawRect(c);
    afterLinger(c);
    const other: AttachRung[] = [
      ladder()[0]!,
      {
        target: { kind: 'window', id: 'window:2' },
        kind: 'window',
        name: 'Mail',
        rect: { x: 600, y: 100, w: 300, h: 300 },
      },
    ];
    const named = () => c.attachState()!.rungs[c.attachState()!.index]!.name;
    hold(c);
    assert.equal(named(), 'Safari — Wikipedia', 'the window the ink is on');
    // Dragged across to another window: this rung is a fact about ink already drawn, so
    // nothing but the ladder itself may change it.
    c.setAttachLadder(other, { x: 700, y: 200 });
    c.pointerMove({ x: 700, y: 200 });
    later(() => c.setAttachLadder(other, { x: 700, y: 200 }));
    assert.equal(named(), 'Safari — Wikipedia', 'still the window the ink belongs to');
    c.pointerUp({ x: 700, y: 200 });
    assert.deepEqual(c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'window',
      id: 'window:1',
    });
    // A roll is a change, acting on the ladder under the pointer now, entered at the depth
    // the ink's attachment stands for. The release still applies what the panel said.
    hold(c, { x: 700, y: 200 });
    c.setAttachLadder(other, { x: 700, y: 200 });
    c.stepAttachRung(1);
    assert.equal(named(), 'Mail', 'the window under the pointer, at the depth held ink was on');
    c.pointerUp({ x: 700, y: 200 });
    assert.deepEqual(c.scene.getFrame(c.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'window',
      id: 'window:2',
    });
  });

  it('is one undoable action, and only happens where the wheel was rolled', () => {
    const { a, b } = pair();
    const shape = drawRect(a);
    afterLinger(a);
    // Held and let go of without a roll: an attachment nobody changed must not change.
    hold(a);
    a.pointerUp({ x: 140, y: 135 });
    assert.deepEqual(a.scene.getFrame(a.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'window',
      id: 'window:1',
    });
    // The wheel after the release reaches nothing: Select offers no ladder of its own.
    assert.equal(a.attachState(), null);
    a.stepAttachRung(1);
    assert.deepEqual(a.scene.getFrame(a.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'window',
      id: 'window:1',
    });
    // A roll that did move it is one entry, on both ends.
    hold(a);
    a.stepAttachRung(1);
    a.pointerUp({ x: 140, y: 135 });
    const moved = a.scene.get(shape.id)!.parentId;
    assert.deepEqual(b.scene.get(shape.id)!.parentId, moved, 'the peer followed');
    a.undo();
    assert.deepEqual(a.scene.getFrame(a.scene.get(shape.id)!.parentId!)?.target, {
      kind: 'window',
      id: 'window:1',
    });
    assert.deepEqual(b.scene.get(shape.id)!.parentId, a.scene.get(shape.id)!.parentId);
  });

  it('leaves an arrow pinned by its ends alone', () => {
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 300, y: 300 });
    c.pointerUp({ x: 300, y: 300 });
    const arrow = c.scene.shapes().at(-1)!;
    assert.ok(arrow.anchors, 'its ends are pinned, which is its attachment');
    afterLinger(c);
    hold(c, { x: 200, y: 200 });
    if (c.attachState()) c.stepAttachRung(1);
    c.pointerUp({ x: 200, y: 200 });
    // A whole-shape binding on top of endpoint anchors would fight them, so the roll passes it over.
    assert.equal(c.scene.get(arrow.id)!.parentId, null);
    assert.ok(c.scene.get(arrow.id)!.anchors, 'and its ends are untouched');
  });

  it('clips ink to the visible part of what it is attached to', () => {
    const c = solo();
    const shape = drawRect(c);
    const frameId = shape.parentId!;
    const pose = { x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0 };
    assert.equal(c.clipOf(c.scene.resolvedShape(shape.id)!), null, 'nothing covers it');
    const visible = [{ x: 100, y: 100, w: 400, h: 150 }];
    c.previewFramePoses([{ frameId, pose, clip: visible }]);
    assert.deepEqual(c.clipOf(c.scene.resolvedShape(shape.id)!), visible);
    // Covered outright is an empty list, distinct from "unclipped".
    c.previewFramePoses([{ frameId, pose, clip: [] }]);
    assert.deepEqual(c.clipOf(c.scene.resolvedShape(shape.id)!), []);
    // And a pose with nothing said about occlusion clips nothing again.
    c.previewFramePoses([{ frameId, pose }]);
    assert.equal(c.clipOf(c.scene.resolvedShape(shape.id)!), null);
  });

  describe("an arrow is clipped by its ends' closest common ancestor", () => {
    const pose = { x: 120, y: 120, scaleX: 1, scaleY: 1, rotation: 0 };
    const visible = [{ x: 100, y: 100, w: 400, h: 150 }];
    /** Tell the controller both of an arrow's ends are half covered. */
    function cover(c: Controller, arrow: { anchors?: { a?: { frameId: string } | null; b?: { frameId: string } | null } | null }) {
      const ids = [arrow.anchors?.a?.frameId, arrow.anchors?.b?.frameId].filter((id): id is string => !!id);
      c.previewFramePoses(ids.map((frameId) => ({ frameId, pose, clip: visible })));
    }

    it('hides with the window when both ends are controls inside it', () => {
      const c = solo();
      const arrow = drawArrowBetween(c, controlLadder('window:1', 'window:1#0/1', 120), controlLadder('window:1', 'window:1#0/2', 200));
      assert.notEqual(arrow.anchors!.a!.frameId, arrow.anchors!.b!.frameId, 'two controls');
      cover(c, arrow);
      assert.deepEqual(c.clipOf(c.scene.resolvedShape(arrow.id)!), visible);
    });

    it('stays whole when its ends are in two different windows', () => {
      const c = solo();
      // Neither window's occlusion speaks for an arrow that joins them.
      const arrow = drawArrowBetween(c, controlLadder('window:1', 'window:1#0/1', 120), controlLadder('window:2', 'window:2#0/1', 620));
      cover(c, arrow);
      assert.equal(c.clipOf(c.scene.resolvedShape(arrow.id)!), null);
    });

    it('stays whole when one end was left on the screen', () => {
      const c = solo();
      const arrow = drawArrowBetween(c, controlLadder('window:1', 'window:1#0/1', 120), null);
      assert.equal(arrow.anchors!.b, null, 'the far end pins to nothing');
      cover(c, arrow);
      assert.equal(c.clipOf(c.scene.resolvedShape(arrow.id)!), null);
    });
  });

  describe('ink anchored against a stale ladder', () => {
    /** The window rung says (100,100); the world says somewhere else (a scroll, a collapsing
     *  sidebar), which prompts no re-walk. */
    function firstWord(c: Controller, frameId: string, x: number, y: number) {
      c.previewFramePoses([{ frameId, pose: { x, y, scaleX: 1, scaleY: 1, rotation: 0 } }]);
    }

    it("re-anchors on the world's first word instead of dragging the ink with it", () => {
      const c = solo();
      const shape = drawRect(c);
      const frameId = shape.parentId!;
      const drawn = bounds(c.scene.resolvedShape(shape.id)!);
      // The ladder was 40px behind: the stroke was drawn against the live picture and is
      // already in the right place.
      firstWord(c, frameId, 100, 60);
      const after = bounds(c.scene.resolvedShape(shape.id)!);
      // The regression this exists for: applied as motion, the mark ends up 40px off the thing
      // it was drawn on and tracks it from there forever.
      assert.deepEqual(after, drawn, 'not one mark moved');
      // The frame now describes where the target is, in the document, so the correction survives a reload.
      const frame = c.scene.getFrame(frameId)!;
      assert.equal(frame.pose.y, 60);
      assert.equal(frame.pose.scaleY, 1, 'the true size became the base, not a scale on it');
    });

    it('treats every word after the first as the motion it is', () => {
      const c = solo();
      const shape = drawRect(c);
      const frameId = shape.parentId!;
      const drawn = bounds(c.scene.resolvedShape(shape.id)!);
      firstWord(c, frameId, 100, 60);
      // The target now genuinely scrolls another 40px. This one must carry the ink.
      firstWord(c, frameId, 100, 20);
      const after = bounds(c.scene.resolvedShape(shape.id)!);
      assert.equal(after.minY, drawn.minY - 40, 'the ink went with it');
    });

    it('writes nothing when the ladder was right', () => {
      const { a, b } = pair();
      const shape = drawRect(a);
      const frameId = shape.parentId!;
      const before = b.scene.getFrame(frameId)!.pose;
      // The ordinary case must cost nothing: no op per first pose per frame.
      firstWord(a, frameId, 100, 100);
      assert.deepEqual(b.scene.getFrame(frameId)!.pose, before, 'no correction was sent');
    });

    it('corrects a frame it minted, and never one it was sent', () => {
      const { a, b } = pair();
      const shape = drawRect(a);
      const frameId = shape.parentId!;
      const drawn = bounds(b.scene.resolvedShape(shape.id)!);
      // `b` did not guess at the frame, so the same first word is motion to `b`: two surfaces
      // on one document must not both rewrite the same ink against each other's correction.
      firstWord(b, frameId, 100, 60);
      assert.equal(bounds(b.scene.resolvedShape(shape.id)!).minY, drawn.minY - 40);
    });

    it('carries a pinned arrow end onto the corrected frame', () => {
      const c = solo();
      const arrow = drawArrowBetween(c, ladder(), null);
      const frameId = c.scene.get(arrow.id)!.anchors!.a!.frameId;
      const drawn = bounds(c.scene.resolvedShape(arrow.id)!);
      firstWord(c, frameId, 100, 60);
      // An endpoint anchor names a spot in the frame's base box, so a corrected base moves it too.
      assert.deepEqual(bounds(c.scene.resolvedShape(arrow.id)!), drawn, 'the head stayed put');
    });
  });

  it('commits a settled pose as an ordinary op, so a peer and a save agree', () => {
    const { a, b } = pair();
    const shape = drawRect(a);
    const frameId = shape.parentId!;
    confirmAnchor(a, frameId);
    a.previewFramePoses([{ frameId, pose: { x: 150, y: 120, scaleX: 1, scaleY: 1, rotation: 0 } }]);
    // The preview is local: nothing was sent, so the peer still has the old pose.
    assert.equal(b.scene.getFrame(frameId)!.pose.x, 100);
    a.settleFramePoses();
    assert.equal(b.scene.getFrame(frameId)!.pose.x, 150);
  });
});

describe('orphaned ink', () => {
  /** Ink on the window, with that window reported gone. */
  function orphan(c: Controller) {
    const shape = drawRect(c);
    c.previewFrameOrphans([shape.parentId!]);
    return shape;
  }

  it('stops painting ink whose target is gone', () => {
    const c = solo();
    const shape = orphan(c);
    assert.deepEqual(
      c.shapesForRender().map((s) => s.id),
      [],
    );
    // Still the user's drawing: it is in the document, and it is counted.
    assert.equal(c.hasShapes(), true);
    assert.deepEqual(c.orphanedShapeIds(), [shape.id]);
  });

  it('puts it out of reach of the eraser and the marquee while it is hidden', () => {
    const c = solo();
    const shape = orphan(c);
    c.setTool('eraser');
    c.pointerDown({ x: 145, y: 137 });
    c.pointerUp({ x: 145, y: 137 });
    assert.equal(c.scene.get(shape.id)!.deleted, false, 'nothing to rub out');
    c.setTool('select');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 900, y: 700 });
    c.pointerUp({ x: 900, y: 700 });
    assert.deepEqual(c.getSelectedIds(), []);
  });

  it('shows it again on request, and hides it again after', () => {
    const c = solo();
    const shape = orphan(c);
    c.showOrphans(true);
    assert.deepEqual(
      c.shapesForRender().map((s) => s.id),
      [shape.id],
    );
    c.showOrphans(false);
    assert.deepEqual(
      c.shapesForRender().map((s) => s.id),
      [],
    );
  });

  it('paints it again by itself when its target comes back', () => {
    const c = solo();
    const shape = orphan(c);
    c.previewFrameOrphans([]);
    assert.deepEqual(
      c.shapesForRender().map((s) => s.id),
      [shape.id],
    );
  });

  it('flattens it where it last was', () => {
    const c = solo();
    const shape = orphan(c);
    const where = bounds(c.scene.resolvedShape(shape.id)!);
    c.flattenOrphans();
    assert.equal(c.scene.get(shape.id)!.parentId, null, 'it follows nothing now');
    assert.deepEqual(c.orphanedShapeIds(), []);
    const after = bounds(c.scene.resolvedShape(shape.id)!);
    assert.ok(Math.abs(after.minX - where.minX) < 1e-9 && Math.abs(after.minY - where.minY) < 1e-9);
    assert.deepEqual(
      c.shapesForRender().map((s) => s.id),
      [shape.id],
    );
  });

  it('removes it all at once, undoably', () => {
    const c = solo();
    const shape = orphan(c);
    c.removeOrphans();
    assert.equal(c.hasShapes(), false);
    c.undo();
    assert.equal(c.scene.get(shape.id)!.deleted, false);
  });

  it('keeps an arrow whose other end is still there', () => {
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.setAttachLadder(ladder());
    c.pointerMove({ x: 200, y: 200 });
    // An arrow starts on the deepest rung, so it is the second end that is wheeled out.
    c.stepAttachRung(-1);
    c.pointerUp({ x: 200, y: 200 });
    const arrow = c.scene.shapes()[0]!;
    const [a, b] = [arrow.anchors!.a!.frameId, arrow.anchors!.b!.frameId];
    assert.notEqual(a, b, 'two ends on two different rungs');
    c.previewFrameOrphans([a]);
    assert.deepEqual(c.orphanedShapeIds(), [], 'half of what it says is still true');
    c.previewFrameOrphans([a, b]);
    assert.deepEqual(c.orphanedShapeIds(), [arrow.id]);
  });

  it('counts ink behind another window separately, and never as an orphan', () => {
    const c = solo();
    const shape = drawRect(c);
    const frameId = shape.parentId!;
    const pose = { x: 100, y: 100, scaleX: 1, scaleY: 1, rotation: 0 };
    // Partly showing is not hidden: only a target covered outright is.
    c.previewFramePoses([{ frameId, pose, clip: [{ x: 100, y: 100, w: 400, h: 150 }] }]);
    assert.deepEqual(c.coveredShapeIds(), []);
    c.previewFramePoses([{ frameId, pose, clip: [] }]);
    assert.deepEqual(c.coveredShapeIds(), [shape.id]);
    assert.deepEqual(c.orphanedShapeIds(), [], 'covered is not gone');
    // Once its window has gone it is an orphan only: the menu reports the two side by side.
    c.previewFrameOrphans([frameId]);
    assert.deepEqual(c.orphanedShapeIds(), [shape.id]);
    assert.deepEqual(c.coveredShapeIds(), []);
  });

  it('drops hidden ink from the selection', () => {
    const c = solo();
    const shape = orphan(c);
    c.previewFrameOrphans([]);
    c.select(shape.id);
    assert.deepEqual(c.getSelectedIds(), [shape.id]);
    c.previewFrameOrphans([shape.parentId!]);
    assert.deepEqual(c.getSelectedIds(), []);
  });
});

describe("an arrow's two ends", () => {
  /** Drag an arrow from inside the button to a point on the bare screen. */
  function drawArrow(c: Controller) {
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.setAttachLadder([ladder()[0]!]);
    c.pointerMove({ x: 700, y: 600 });
    c.pointerUp({ x: 700, y: 600 });
    return c.scene.shapes()[0]!;
  }

  it('pins each end to the rung its own point was on', () => {
    const c = solo();
    const arrow = drawArrow(c);
    const frame = c.scene.getFrame(arrow.anchors!.a!.frameId);
    // An arrow points *at* something, so it starts on the deepest rung the ladder has.
    assert.deepEqual(frame?.target, { kind: 'element', id: 'window:1#0/1' });
    assert.equal(arrow.anchors!.b, null);
  });

  it("keeps the first end's rung while the second is still being aimed", () => {
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.setAttachLadder([ladder()[0]!]);
    c.pointerMove({ x: 700, y: 600 });
    const state = c.attachState()!;
    assert.deepEqual(state.startRung!.target, { kind: 'element', id: 'window:1#0/1' });
    assert.equal(state.rungs[state.index]!.target, null);
  });

  it('aims the second end at the depth the first was settled at', () => {
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    // Over a different window's button. With nothing carried this used to fall back to the
    // window default, and the far end of every control-to-control arrow had to be wheeled down by hand.
    c.setAttachLadder(otherLadder());
    c.pointerMove({ x: 700, y: 600 });
    const state = c.attachState()!;
    assert.deepEqual(state.rungs[state.index]!.target, { kind: 'element', id: 'window:2#0/1' });
  });

  it('lands the second end as deep as a plainer ladder goes, never off the end', () => {
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    // The bare screen and one window: two rungs where the first end had three.
    c.setAttachLadder(ladder().slice(0, 2));
    c.pointerMove({ x: 700, y: 600 });
    const state = c.attachState()!;
    assert.deepEqual(state.rungs[state.index]!.target, { kind: 'window', id: 'window:1' });
  });

  it('stops following the first end once the second has been wheeled', () => {
    const c = solo();
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.setAttachLadder(otherLadder());
    c.pointerMove({ x: 700, y: 600 });
    c.stepAttachRung(-1);
    assert.deepEqual(c.attachState()!.rungs[c.attachState()!.index]!.target, {
      kind: 'window',
      id: 'window:2',
    });
    // The answer it walked to carries on, rather than the first end's depth pulling it back.
    c.setAttachLadder(otherLadder());
    c.pointerMove({ x: 710, y: 610 });
    assert.deepEqual(c.attachState()!.rungs[c.attachState()!.index]!.target, {
      kind: 'window',
      id: 'window:2',
    });
  });

  it('moves the pinned end with its target and leaves the free end alone', () => {
    const c = solo();
    const arrow = drawArrow(c);
    const frameId = arrow.anchors!.a!.frameId;
    confirmAnchor(c, frameId);
    const [a0, b0] = pagePoints(c.scene.resolvedShape(arrow.id)!);
    // The button's own box is where it was ({x: 120}); this slides it 100 to the right.
    c.previewFramePoses([{ frameId, pose: { x: 220, y: 120, scaleX: 1, scaleY: 1, rotation: 0 } }]);
    const [a1, b1] = pagePoints(c.scene.resolvedShape(arrow.id)!);
    assert.ok(Math.abs(a1!.x - (a0!.x + 100)) < 1e-9);
    assert.ok(Math.abs(b1!.x - b0!.x) < 1e-9 && Math.abs(b1!.y - b0!.y) < 1e-9);
  });

  it('tracks a resize of the thing an end is pinned to', () => {
    const c = solo();
    const arrow = drawArrow(c);
    const frameId = arrow.anchors!.a!.frameId;
    confirmAnchor(c, frameId);
    const [a0] = pagePoints(c.scene.resolvedShape(arrow.id)!);
    c.previewFramePoses([{ frameId, pose: { x: 120, y: 120, scaleX: 2, scaleY: 2, rotation: 0 } }]);
    const [a1] = pagePoints(c.scene.resolvedShape(arrow.id)!);
    // The end was 10 into a 60-wide button; at double width it is 20 in.
    assert.ok(Math.abs(a1!.x - (a0!.x + 10)) < 1e-9);
  });

  it("settles both of an arrow's ends on the release, and the wheel then leaves them alone", () => {
    const c = solo();
    // The second end is aimed while the gesture is live, and the release is the last word on it.
    c.setTool('arrow');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 130, y: 130 });
    c.setAttachLadder(ladder());
    c.pointerMove({ x: 300, y: 300 });
    c.stepAttachRung(-1);
    c.pointerUp({ x: 300, y: 300 });
    const arrow = c.scene.shapes()[0]!;
    assert.deepEqual(
      c.scene.getFrame(arrow.anchors!.b!.frameId)?.target,
      { kind: 'window', id: 'window:1' },
      'the end that was being aimed',
    );
    assert.deepEqual(
      c.scene.getFrame(arrow.anchors!.a!.frameId)?.target,
      { kind: 'element', id: 'window:1#0/1' },
      'and the first end keeps the rung it started on',
    );
    // A roll afterwards is about the next shape, not this one.
    c.stepAttachRung(1);
    const after = c.scene.get(arrow.id)!;
    assert.deepEqual(c.scene.getFrame(after.anchors!.b!.frameId)?.target, {
      kind: 'window',
      id: 'window:1',
    });
  });
});

describe('which rung a tool starts on', () => {
  /** The rung a tool attaches to with nobody having said anything. */
  function startsOn(tool: 'pen' | 'highlighter' | 'arrow' | 'line' | 'rect' | 'text' | 'counter') {
    const c = solo();
    c.setTool(tool);
    c.setAttachLadder(ladder());
    // Text is placed by the app rather than by the gesture, and takes the offer standing.
    if (tool === 'text') {
      c.addText(130, 130);
    } else {
      c.pointerDown({ x: 130, y: 130 });
      // Small enough to resemble nothing on the ladder, so this measures the tool's default (see `drawRect`).
      c.pointerMove({ x: 141, y: 136 });
      c.pointerUp({ x: 141, y: 136 });
    }
    const shape = c.scene.shapes().at(-1)!;
    // An arrow says where it is with its anchors; everything else with its parent frame.
    const frameId = shape.anchors?.a?.frameId ?? shape.parentId;
    return frameId ? c.scene.getFrame(frameId)?.target : null;
  }

  it('aims at the control for the tools that mark one out', () => {
    const control = { kind: 'element', id: 'window:1#0/1' };
    // A highlighter runs over a word, an arrow points at one thing, a counter numbers controls.
    assert.deepEqual(startsOn('highlighter'), control);
    assert.deepEqual(startsOn('arrow'), control);
    assert.deepEqual(startsOn('line'), control);
    assert.deepEqual(startsOn('counter'), control);
  });

  it('stays on the window for the tools drawn over an area', () => {
    const window = { kind: 'window', id: 'window:1' };
    assert.deepEqual(startsOn('pen'), window);
    assert.deepEqual(startsOn('rect'), window);
    assert.deepEqual(startsOn('text'), window);
  });
});

describe('with nothing guessed, the source is the answer', () => {
  const BUTTON = { kind: 'element', id: 'window:1#0/1' };

  function noGuessing(): Controller {
    const c = solo({ markFits: true });
    c.setAttachAuto(false);
    return c;
  }

  /** What one mark drawn between two page points ended up bound to. */
  function boundTo(c: Controller, tool: 'rect' | 'highlighter', a: [number, number], b: [number, number]) {
    c.setTool(tool);
    c.setAttachLadder(ladder());
    c.pointerDown({ x: a[0], y: a[1] });
    c.pointerMove({ x: b[0], y: b[1] });
    c.pointerUp({ x: b[0], y: b[1] });
    const shape = c.scene.shapes().at(-1)!;
    return shape.parentId ? (c.scene.getFrame(shape.parentId)?.target ?? null) : null;
  }

  it('leaves ink on the picture even where a tool would have aimed at a control', () => {
    // A highlighter is a depth-first tool: with guessing on this run lands on the button.
    assert.equal(boundTo(noGuessing(), 'highlighter', [130, 130], [180, 140]), null);
  });

  it('leaves ink on the picture even where the mark fits a control exactly', () => {
    // The same box that `a mark chooses its own rung` proves lands on the button.
    assert.equal(boundTo(noGuessing(), 'rect', [120, 120], [180, 150]), null);
  });

  it('still attaches where the user walked the ladder to say so', () => {
    const c = noGuessing();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    // Two rolls inward from the source. Nothing about the switch narrows what the wheel can reach.
    c.stepAttachRung(1);
    c.stepAttachRung(1);
    assert.deepEqual(boundTo(c, 'rect', [130, 130], [141, 136]), BUTTON);
  });

  it('keeps a chosen rung against a mark that fits something else', () => {
    const c = noGuessing();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1);
    c.stepAttachRung(1);
    // A box around the whole window would fit the window; the answer stands anyway.
    assert.deepEqual(boundTo(c, 'rect', [110, 110], [480, 380]), BUTTON);
  });

  it('gives the wheel back to the source when the choice is reset', () => {
    const c = noGuessing();
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1);
    c.resetAttachRung();
    assert.equal(boundTo(c, 'rect', [130, 130], [141, 136]), null);
  });

  it('says nothing on screen until a rung is chosen', () => {
    const c = noGuessing();
    c.setTool('rect');
    // With guessing on the window is the quiet rung, and here it is the source: silent either way.
    c.setAttachLadder(ladder(), { x: 130, y: 130 }, { by: 'mouse' });
    assert.equal(c.attachState()?.shown, false);
    // A rung the user walked to is a claim, so it is worth drawing.
    c.stepAttachRung(1);
    assert.equal(c.attachState()?.shown, true);
    assert.equal(c.attachState()?.rungs[c.attachState()!.index]?.kind, 'window');
  });

  it('turns back on without a trace, so the switch is only ever a default', () => {
    const c = noGuessing();
    c.setAttachAuto(true);
    assert.deepEqual(boundTo(c, 'rect', [120, 120], [180, 150]), BUTTON);
  });
});

describe('a mark chooses its own rung', () => {
  const WINDOW = { kind: 'window', id: 'window:1' };
  const BUTTON = { kind: 'element', id: 'window:1#0/1' };
  // `ladder()`: screen 1000x800, window:1 at (100,100) 400x300, its Save button at (120,120) 60x30.

  /** Draw one mark between two page points and hand back what it attached to. */
  function markOn(c: Controller, tool: 'rect' | 'highlighter' | 'pen', [ax, ay]: [number, number], [bx, by]: [number, number]) {
    c.setTool(tool);
    c.setAttachLadder(ladder());
    c.pointerDown({ x: ax, y: ay });
    c.pointerMove({ x: (ax + bx) / 2, y: (ay + by) / 2 });
    c.pointerMove({ x: bx, y: by });
    c.pointerUp({ x: bx, y: by });
    const shape = c.scene.shapes().at(-1)!;
    return shape.parentId ? (c.scene.getFrame(shape.parentId)?.target ?? null) : null;
  }

  it('goes deeper than the default for a mark the size of a control', () => {
    // A box drawn around the Save button is about the button, however the gesture began.
    assert.deepEqual(markOn(solo({ markFits: true }), 'rect', [120, 120], [180, 150]), BUTTON);
  });

  it('goes shallower than the default for a mark the size of a window', () => {
    // A sweep across the whole window that merely started on a button is not about that button.
    assert.deepEqual(markOn(solo({ markFits: true }), 'highlighter', [130, 130], [480, 380]), WINDOW);
  });

  it('reads an underline as being about the thing it runs under, not over', () => {
    // A pen line 3 below the button, the same length: an underline shares no area with the
    // button, so only measuring along its own axis finds what it is about.
    assert.deepEqual(markOn(solo({ markFits: true }), 'pen', [120, 153], [180, 153]), BUTTON);
  });

  it('reads a bar down a margin the same way', () => {
    // Vertical, 8 to the left of the button and exactly as tall.
    assert.deepEqual(markOn(solo({ markFits: true }), 'pen', [112, 120], [112, 150]), BUTTON);
  });

  it('measures a line against its own length, so a long one is about something big', () => {
    // A rule right across the window: the same shape of mark, a different answer because of what it spans.
    assert.deepEqual(markOn(solo({ markFits: true }), 'pen', [110, 300], [490, 300]), WINDOW);
  });

  it('keeps the old answer for a line that is beside nothing in particular', () => {
    // Short, and 100 clear of the button: too far and too small, so the point-based default answers.
    assert.deepEqual(markOn(solo({ markFits: true }), 'pen', [300, 250], [340, 250]), WINDOW);
  });

  it('keeps the old answer where the mark resembles nothing', () => {
    // A small mark on no control: no rung fits it, so the point-based default answers.
    assert.deepEqual(markOn(solo({ markFits: true }), 'rect', [300, 250], [312, 258]), WINDOW);
  });

  it('never overrules a rung the user chose', () => {
    const c = solo({ markFits: true });
    c.setTool('rect');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1); // down onto the button, before a stroke exists
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 480, y: 380 });
    c.pointerUp({ x: 480, y: 380 });
    const shape = c.scene.shapes().at(-1)!;
    // Window-sized, so the fit would say "window" — but the wheel already said otherwise.
    assert.deepEqual(c.scene.getFrame(shape.parentId!)?.target, BUTTON);
  });

  it("leaves an arrow's two ends to answer for themselves", () => {
    const c = solo({ markFits: true });
    // A box from an arrow's tail to its tip is mostly gap; segments keep the per-end rule.
    const arrow = drawArrowBetween(c, controlLadder('window:1', 'window:1#0/1', 120), controlLadder('window:2', 'window:2#0/1', 620));
    assert.equal(arrow.parentId, null, 'pinned by its ends, not bound as a whole');
    assert.deepEqual(c.scene.getFrame(arrow.anchors!.a!.frameId)?.target, BUTTON);
  });

  it('changes nothing at all while it is switched off', () => {
    // With the gate off every path is the one that was here before the rule. Pinned to
    // `false` rather than the constant, so this tests the gate whichever way it is set.
    assert.deepEqual(markOn(solo({ markFits: false }), 'rect', [120, 120], [180, 150]), WINDOW);
  });
});

describe('strokes drawn one after another are one mark', () => {
  const WINDOW = { kind: 'window', id: 'window:1' };
  const BUTTON = { kind: 'element', id: 'window:1#0/1' };

  /** One pen stroke without touching the tool: picking a tool up ends a run. */
  function stroke(c: Controller, [ax, ay]: [number, number], [bx, by]: [number, number]) {
    c.setAttachLadder(ladder());
    c.pointerDown({ x: ax, y: ay });
    c.pointerMove({ x: (ax + bx) / 2, y: (ay + by) / 2 });
    c.pointerMove({ x: bx, y: by });
    c.pointerUp({ x: bx, y: by });
  }

  /** What each shape in the scene ended up attached to, in the order they were drawn. */
  function homes(c: Controller) {
    return c.scene.shapes().map((s) => (s.parentId ? (c.scene.getFrame(s.parentId)?.target ?? null) : null));
  }

  /** An underline under the Save button, then a second dash carrying it across the window.
   *  Alone the first is about the button; the pair is a rule about the window. */
  function underlineTwice(c: Controller) {
    c.setTool('pen');
    stroke(c, [120, 153], [180, 153]);
    return () => stroke(c, [190, 153], [480, 153]);
  }

  it('underlines the writing a stroke joins rather than boxing the rung', () => {
    const c = solo({ markFits: true });
    underlineTwice(c);
    // Before the press: hovering within reach of the first dash offers to join it.
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    const offer = c.attachState()!;
    assert.ok(offer.writing, 'the offer is about the ink already down');
    assert.equal(offer.mark, null, 'writing is underlined, never boxed');
    assert.equal(offer.shown, false, 'the underline says it; the panel would only repeat it');
    assert.ok(Math.abs(offer.writing.minX - 120) < 1);
    assert.ok(Math.abs(offer.writing.maxX - (180 + RUN_REACH)) < 1, 'and runs on to where the next stroke would still join it');
    // Far from it, the offer is the plain rung again.
    c.setAttachLadder(ladder(), { x: 400, y: 350 });
    assert.equal(c.attachState()!.writing, null);
    // During the second dash the group grows with the ink in hand. Surfaces re-resolve the
    // ladder under the press before it lands.
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    c.pointerDown({ x: 190, y: 153 });
    c.pointerMove({ x: 300, y: 153 });
    const drawing = c.attachState()!;
    assert.ok(drawing.writing && drawing.writing.maxX >= 300, 'the group widened to the stroke so far');
    c.pointerUp({ x: 480, y: 153 });
  });

  it('underlines the writing under a hovering pen whatever rung is chosen', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [120, 153], [180, 153]);
    // Long after the run has closed, and out on the screen rung: the ink is still a group
    // a stroke here would join, which is a fact about the ink and not about the ladder.
    const real = performance.now.bind(performance);
    performance.now = () => real() + 60_000;
    try {
      c.setAttachLadder(ladder(), { x: 190, y: 153 });
      c.stepAttachRung(-5);
      const state = c.attachState()!;
      assert.equal(state.index, 0, 'the source rung, nowhere near the ink');
      assert.ok(state.writing, 'and the writing is underlined all the same');
    } finally {
      performance.now = real;
    }
  });

  it('goes quiet on a mark rung once the step has been confirmed', () => {
    const c = solo({ markFits: true });
    underlineTwice(c);
    c.setTool('rect');
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    c.stepAttachRung(5);
    const stepped = c.attachState()!;
    assert.equal(stepped.rungs[stepped.index]!.kind, 'mark');
    assert.ok(stepped.shown, 'the step itself is worth confirming');
    const real = performance.now.bind(performance);
    performance.now = () => real() + 60_000;
    try {
      const settled = c.attachState()!;
      assert.ok(settled.mark, 'the ink it joins is boxed');
      assert.equal(settled.shown, false, 'and the box is the whole of the answer');
    } finally {
      performance.now = real;
    }
  });

  it('keeps the underline up while the panel is quiet, which is what lets it be quiet', () => {
    const c = solo({ markFits: true });
    underlineTwice(c);
    // Straight on into the second dash: the run is open, so the ladder lands on the mark
    // rung unasked and the panel has nothing to add. A surface that hid the underline with
    // the panel would leave the cluster saying nothing at all.
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    c.pointerDown({ x: 190, y: 153 });
    c.pointerMove({ x: 300, y: 153 });
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]!.kind, 'mark', 'continuing the run unasked');
    assert.equal(state.shown, false, 'so the panel stays out of the corner');
    assert.ok(state.writing, 'and the underline is the whole of the feedback');
    c.pointerUp({ x: 480, y: 153 });
  });

  it('underlines nothing for a tool that would not join the writing', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [120, 153], [180, 153]);
    c.setTool('rect');
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    c.stepAttachRung(5);
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]!.kind, 'mark', 'a rect can still hang off the ink');
    assert.equal(state.writing, null, 'but it does not grow the word');
    assert.ok(state.mark, 'so the mark is boxed, the way any other rung is');
  });

  it('hangs the ink nearby below the ladder, the run in progress as the default', () => {
    const c = solo({ markFits: true });
    underlineTwice(c);
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    const state = c.attachState()!;
    assert.equal(state.rungs.length, 4, 'screen, window, button, and the mark');
    assert.equal(state.rungs[3]!.kind, 'mark');
    assert.equal(state.index, 3, 'a stroke here continues the run unasked');
    // Nowhere near any ink there is nothing to hang.
    c.setAttachLadder(ladder(), { x: 400, y: 350 });
    assert.equal(c.attachState()!.rungs.length, 3);
  });

  it('walking off the offered mark leaves the stroke on its own', () => {
    const c = solo({ markFits: true });
    const second = underlineTwice(c);
    assert.deepEqual(homes(c), [BUTTON], 'alone, the first dash is about the button');
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    // Outward twice: past the button to the window, which is what the wheel means by "not that ink".
    c.stepAttachRung(-1);
    c.stepAttachRung(-1);
    assert.equal(c.attachState()!.rungs[c.attachState()!.index]!.name, 'Safari — Wikipedia');
    second();
    assert.deepEqual(homes(c), [BUTTON, WINDOW], 'the first dash was not re-homed with it');
  });

  it('joins ink drawn a while ago when the wheel walks onto it', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [120, 153], [180, 153]);
    // Long after the run has closed the dash is still nearby ink, offered but not the default.
    const real = performance.now.bind(performance);
    performance.now = () => real() + 60_000;
    try {
      c.setAttachLadder(ladder(), { x: 190, y: 153 });
      let state = c.attachState()!;
      assert.equal(state.rungs[3]!.kind, 'mark');
      assert.equal(state.index, 1, 'the window: the run is long over');
      c.stepAttachRung(1);
      c.stepAttachRung(1);
      state = c.attachState()!;
      assert.equal(state.rungs[state.index]!.kind, 'mark');
      assert.ok(state.writing, 'and the underline is under the ink');
      stroke(c, [190, 153], [480, 153]);
      assert.deepEqual(homes(c), [WINDOW, WINDOW], 'the pair is one rule across the window');
    } finally {
      performance.now = real;
    }
  });

  it('keeps a frame coming while the run it offers is open', () => {
    const c = solo({ markFits: true });
    underlineTwice(c);
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    assert.ok(c.advanceTransient(), 'the outline lapses on the clock, so the loop stays awake');
  });

  it('reads the whole mark, not the stroke in hand', () => {
    const c = solo({ markFits: true });
    underlineTwice(c)();
    assert.deepEqual(homes(c), [WINDOW, WINDOW]);
  });

  it('takes the ink already drawn with it when the answer changes', () => {
    // The first stroke had already committed to the button. A mark cannot end up half on a
    // control and half on the window; it would tear as soon as the control moved.
    const c = solo({ markFits: true });
    const rest = underlineTwice(c);
    assert.deepEqual(homes(c), [BUTTON], 'the first stroke is about the button on its own');
    rest();
    assert.deepEqual(homes(c), [WINDOW, WINDOW]);
  });

  it('undoes the re-homing along with the stroke that caused it', () => {
    const c = solo({ markFits: true });
    underlineTwice(c)();
    c.undo();
    // One undo, not two: the move happened because of that stroke.
    assert.deepEqual(homes(c), [BUTTON]);
  });

  it('starts a new mark for a stroke drawn somewhere else', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [120, 153], [180, 153]);
    stroke(c, [300, 250], [340, 250]); // 120 clear of the first — a different mark
    assert.deepEqual(homes(c), [BUTTON, WINDOW]);
  });

  it('starts a new mark after a trip to the palette', () => {
    const c = solo({ markFits: true });
    const rest = underlineTwice(c);
    c.setTool('pen'); // the same tool, but reached for again
    rest();
    assert.deepEqual(homes(c), [BUTTON, WINDOW]);
  });

  it('leaves a run alone once the user has answered with the wheel', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1); // down onto the button, and it stays there
    stroke(c, [120, 153], [180, 153]);
    stroke(c, [190, 153], [480, 153]);
    assert.deepEqual(homes(c), [BUTTON, BUTTON]);
  });

  it('still groups the strokes drawn onto a rung the user chose', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    c.setAttachLadder(ladder());
    c.stepAttachRung(1); // the button, before any ink
    stroke(c, [120, 153], [150, 153]);
    // The surface re-resolves the ladder under each press, mark rungs and all: the carried
    // choice re-records itself on that ladder, which must not read as walking off the mark.
    c.setAttachLadder(ladder(), { x: 160, y: 153 });
    stroke(c, [160, 153], [180, 153]);
    // Both on the button, and offered as one mark rather than two strokes.
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    let state = c.attachState()!;
    assert.equal(state.rungs.filter((r) => r.kind === 'mark').length, 1);
    assert.equal(state.rungs[3]!.name, 'Drawing, 2 marks');
    assert.equal(state.index, 2, 'the button the wheel chose, not the mark');
    // A third stroke continues the mark on the button, and the outline says so.
    c.pointerDown({ x: 190, y: 153 });
    c.pointerMove({ x: 300, y: 153 });
    state = c.attachState()!;
    assert.ok(state.writing && Math.abs(state.writing.minX - 120) < 1 && state.writing.maxX >= 300);
    c.pointerUp({ x: 300, y: 153 });
    assert.deepEqual(homes(c), [BUTTON, BUTTON, BUTTON]);
  });

  it('offers no rung for the ink the hand is holding', () => {
    const c = solo({ markFits: true });
    c.setTool('rect');
    c.setAttachLadder(ladder(), { x: 130, y: 130 });
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 190, y: 160 });
    c.pointerUp({ x: 190, y: 160 });
    const id = c.scene.shapes().at(-1)!.id;
    // Free of the hand, the rect is a mark like any other: something to draw onto.
    c.setAttachLadder(ladder(), { x: 195, y: 165 });
    assert.ok(
      c.attachState()!.rungs.some((r) => r.mark?.ids.includes(id)),
      'the ink is on the ladder while nobody is holding it',
    );
    // Taken hold of with the same tool still in hand and moved: it is what the wheel would
    // be re-homing, so it must not also be a place to re-home it to. Clear of the pivot
    // dot, which is what a press dead centre takes.
    c.pointerDown({ x: 160, y: 135 });
    c.pointerMove({ x: 170, y: 140 });
    c.setAttachLadder(ladder(), { x: 170, y: 140 });
    c.stepAttachRung(-1);
    const state = c.attachState()!;
    assert.ok(!state.rungs.some((r) => r.mark?.ids.includes(id)), 'and off it while it moves');
    assert.ok(state.shown, 'the wheel still walks the rest of the ladder');
  });

  it('grows a group rightwards along its line, never downwards', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [120, 153], [180, 153]);
    // Well inside RUN_REACH, but under the ink rather than after it: a second thought, not
    // the rest of a word.
    stroke(c, [120, 190], [180, 190]);
    c.setAttachLadder(ladder(), { x: 190, y: 190 });
    const under = c.attachState()!.rungs.filter((r) => r.kind === 'mark');
    assert.equal(under.length, 1, 'only the ink on this line is offered');
    assert.equal(under[0]!.mark!.ids.length, 1);
    // Beside it on the same line, it is the rest of the mark.
    stroke(c, [200, 190], [240, 190]);
    c.setAttachLadder(ladder(), { x: 250, y: 190 });
    const beside = c.attachState()!.rungs.filter((r) => r.kind === 'mark');
    assert.equal(beside.length, 1);
    assert.equal(beside[0]!.mark!.ids.length, 2, 'the pair on one line is one group');
  });

  it('gives above the line, and barely anything below it', () => {
    const box = { minX: 0, minY: 0, maxX: 100, maxY: 40 };
    const zone = writingZone(box, 40);
    assert.equal(zone.maxX, 100 + RUN_REACH, "a word's gap to the right");
    assert.ok(Math.abs(zone.minY + 40 * LINE_SLACK) < 1e-9, "the line's own give above");
    // Under a line of writing is where the next thing goes, so the floor is the underline
    // and only just past it, whatever the give above comes to.
    const line = box.maxY + UNDERLINE_DROP;
    assert.ok(zone.maxY > line, 'ink landing on the line still reaches in');
    assert.ok(zone.maxY < line + UNDERLINE_DROP, 'ink wholly under it does not');
    // A share of a big drawing's height is a band deeper than the drawing, and every stroke
    // that joined from below deepened it again.
    const tall = writingZone({ ...box, maxY: 900 }, 900);
    assert.equal(tall.minY, -RUN_REACH, 'capped above, never proportional');
    assert.ok(tall.maxY < 900 + 2 * UNDERLINE_DROP, 'and the floor does not move at all');
  });

  it('joins a letter written before the word it belongs to', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [155, 153], [180, 153]);
    // Added to the left afterwards. A group grows from its left end, so which of them was
    // drawn first says nothing about whether they are one.
    stroke(c, [120, 153], [150, 153]);
    assert.deepEqual(homes(c), [BUTTON, BUTTON], 'both on the same thing, so both can be one mark');
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    const found = c.attachState()!.rungs.filter((r) => r.kind === 'mark');
    assert.equal(found.length, 1);
    assert.equal(found[0]!.mark!.ids.length, 2);
  });

  it('offers a word as one mark, not the letters under the pen', () => {
    const c = solo({ markFits: true });
    c.setTool('pen');
    stroke(c, [100, 153], [120, 153]);
    stroke(c, [140, 153], [160, 153]);
    stroke(c, [180, 153], [200, 153]);
    // Hovering past the last letter: the first is well out of reach of the pen, and in.
    c.setAttachLadder(ladder(), { x: 205, y: 153 });
    const marks = c.attachState()!.rungs.filter((r) => r.kind === 'mark');
    assert.equal(marks.length, 1);
    assert.equal(marks[0]!.mark!.ids.length, 3);
    assert.ok(Math.abs(marks[0]!.rect.x - 100) < 1);
  });

  it('walks off one run and begins another', () => {
    const c = solo({ markFits: true });
    const second = underlineTwice(c);
    c.setAttachLadder(ladder(), { x: 190, y: 153 });
    c.stepAttachRung(-1);
    c.stepAttachRung(-1); // the window: not that ink
    second();
    assert.deepEqual(homes(c), [BUTTON, WINDOW]);
    // The declined mark is the first dash alone; the next stroke carries on from the second.
    stroke(c, [350, 153], [390, 153]);
    assert.deepEqual(homes(c), [BUTTON, WINDOW, WINDOW]);
    c.setAttachLadder(ladder(), { x: 400, y: 153 });
    const state = c.attachState()!;
    assert.equal(state.index, 1, 'the window the wheel chose carries');
    const open = state.rungs.find((r) => r.mark?.open);
    assert.ok(open, 'the second dash and this stroke are the open run');
    assert.deepEqual(
      [...open.mark!.ids].sort(),
      c.scene
        .shapes()
        .slice(1)
        .map((s) => s.id)
        .sort(),
    );
  });

  it('changes nothing at all while the fit is switched off', () => {
    const c = solo({ markFits: false });
    underlineTwice(c)();
    assert.deepEqual(homes(c), [WINDOW, WINDOW], "the pen's default, both times");
  });
});

/**
 * Holding the pen still to have a mark read as the shape it draws. The hold is a pause no
 * event reports, so the gesture lives in the frame loop and these cases run the clock by hand.
 */
describe('snapping a held stroke', () => {
  /** Run one call as if the pen had been still for `ms`. */
  function held<T>(ms: number, body: () => T): T {
    const real = performance.now.bind(performance);
    performance.now = () => real() + ms;
    try {
      return body();
    } finally {
      performance.now = real;
    }
  }

  /** Draw a box with a hand's wobble on it, without lifting. */
  function boxTo(c: Controller): void {
    c.setTool('pen');
    const corners = [
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 260 },
      { x: 100, y: 260 },
      { x: 100, y: 100 },
    ];
    c.pointerDown(corners[0]!);
    for (let i = 1; i < corners.length; i += 1) {
      const from = corners[i - 1]!;
      const to = corners[i]!;
      for (let s = 1; s <= 6; s += 1) {
        const t = s / 6;
        c.pointerMove({
          x: from.x + (to.x - from.x) * t + Math.sin(i * 7 + s) * 1.5,
          y: from.y + (to.y - from.y) * t + Math.cos(i * 5 + s) * 1.5,
        });
      }
    }
  }

  it('commits the shape the stroke draws, not the stroke', () => {
    const c = solo();
    boxTo(c);
    assert.equal(c.liveLayer().draft!.type, 'stroke', 'freehand while the pen moves');
    held(1000, () => c.advanceTransient());
    assert.equal(c.liveLayer().draft!.type, 'rect', 'and tidied under the held pen');
    c.pointerUp({ x: 100, y: 100 });
    const shapes = c.scene.shapes();
    assert.equal(shapes.length, 1);
    assert.equal(shapes[0]!.type, 'rect');
    const g = shapes[0]!.geometry as { w: number; h: number };
    assert.ok(Math.abs(g.w - 200) < 12 && Math.abs(g.h - 160) < 12, 'the box it was drawn in');
  });

  it('leaves a stroke alone when the pen never stops', () => {
    const c = solo();
    boxTo(c);
    c.advanceTransient();
    c.pointerUp({ x: 100, y: 100 });
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it('is undone back to the stroke, and the stroke undone away', () => {
    const c = solo();
    boxTo(c);
    held(1000, () => c.advanceTransient());
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['rect'],
    );
    c.undo();
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['stroke'],
      'the ink as drawn',
    );
    c.undo();
    assert.deepEqual(c.scene.shapes(), [], 'and then nothing');
    c.redo();
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['stroke'],
    );
    c.redo();
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['rect'],
    );
  });

  it('pins both ends of a read arrow to the rung the stroke was drawn on', () => {
    // A shaft across the Save button and a barb off its tip, drawn on `ladder()`.
    const c = solo({ markFits: false });
    c.setTool('pen');
    c.setAttachLadder(ladder());
    c.pointerDown({ x: 110, y: 135 });
    for (let i = 1; i <= 20; i += 1) c.pointerMove({ x: 110 + i * 10, y: 135 + Math.sin(i) * 1.5 });
    for (let i = 1; i <= 6; i += 1) c.pointerMove({ x: 310 - i * 5.3, y: 135 - i * 3.7 });
    held(1000, () => c.advanceTransient());
    assert.equal(c.liveLayer().draft!.type, 'arrow', 'read as an arrow under the held pen');
    c.pointerUp({ x: 278, y: 113 });
    const shape = c.scene.shapes()[0]!;
    assert.equal(shape.type, 'arrow');
    const anchors = shape.anchors!;
    assert.ok(anchors.a && anchors.b, 'an end pinned to nothing would stay behind when the window moves');
    assert.equal(anchors.a.frameId, anchors.b.frameId, 'one stroke, one thing it is about');
    assert.deepEqual(c.scene.getFrame(anchors.a.frameId)!.target, { kind: 'window', id: 'window:1' });
  });

  /** The shaft and barb of "pins both ends of a read arrow", drawn from `from` rightwards. */
  function arrowFrom(c: Controller, from: { x: number; y: number }): void {
    c.setTool('pen');
    c.setAttachLadder(ladder());
    c.pointerDown(from);
    for (let i = 1; i <= 20; i += 1) c.pointerMove({ x: from.x + i * 10, y: from.y + Math.sin(i) * 1.5 });
    for (let i = 1; i <= 6; i += 1) c.pointerMove({ x: from.x + 200 - i * 5.3, y: from.y - i * 3.7 });
  }

  it("aims a read arrow's far end where it points, and the wheel chooses for it", () => {
    // Drawn on `ladder()`, the tip lands in the other window; its ladder is asked for there.
    const asked: { x: number; y: number }[] = [];
    const c = solo({
      markFits: false,
      ladderAt: (x, y) => {
        asked.push({ x, y });
        return otherLadder();
      },
    });
    arrowFrom(c, { x: 610, y: 535 });
    held(1000, () => c.advanceTransient());
    assert.equal(c.liveLayer().draft!.type, 'arrow');
    assert.equal(asked.length, 1);
    assert.ok(Math.abs(asked[0]!.x - 810) < 15 && Math.abs(asked[0]!.y - 535) < 15, 'asked at the tip');
    const state = c.attachState()!;
    assert.deepEqual(state.startRung!.target, { kind: 'window', id: 'window:1' }, "the first end keeps the stroke's answer");
    assert.deepEqual(state.rungs[state.index]!.target, { kind: 'window', id: 'window:2' }, 'the far end at the same depth');
    // The pointer resting on the barb says nothing about where the arrow points.
    c.setAttachLadder(ladder());
    assert.deepEqual(c.attachState()!.rungs[c.attachState()!.index]!.target, { kind: 'window', id: 'window:2' });
    c.stepAttachRung(1);
    c.pointerUp({ x: 778, y: 513 });
    const shape = c.scene.shapes()[0]!;
    assert.equal(shape.type, 'arrow');
    assert.deepEqual(c.scene.getFrame(shape.anchors!.a!.frameId)!.target, { kind: 'window', id: 'window:1' });
    assert.deepEqual(c.scene.getFrame(shape.anchors!.b!.frameId)!.target, { kind: 'element', id: 'window:2#0/1' });
  });

  it("gives a read arrow's stroke its one answer back when the pen moves on", () => {
    const c = solo({ markFits: false, ladderAt: () => otherLadder() });
    arrowFrom(c, { x: 610, y: 535 });
    held(1000, () => c.advanceTransient());
    c.stepAttachRung(1);
    c.pointerMove({ x: 700, y: 600 });
    assert.equal(c.liveLayer().draft!.type, 'stroke');
    const state = c.attachState()!;
    assert.equal(state.startRung, null);
    assert.deepEqual(state.rungs[state.index]!.target, { kind: 'window', id: 'window:1' });
    c.pointerUp({ x: 700, y: 600 });
    const shape = c.scene.shapes()[0]!;
    assert.equal(shape.type, 'stroke');
    assert.deepEqual(c.scene.getFrame(shape.parentId!)!.target, { kind: 'window', id: 'window:1' });
  });

  it('withdraws the reading when the pen moves on', () => {
    const c = solo();
    boxTo(c);
    held(1000, () => c.advanceTransient());
    assert.equal(c.liveLayer().draft!.type, 'rect');
    c.pointerMove({ x: 180, y: 180 });
    assert.equal(c.liveLayer().draft!.type, 'stroke', 'still drawing after all');
    c.pointerUp({ x: 190, y: 190 });
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it('says nothing about a mark that is only itself, and stops asking', () => {
    const c = solo();
    c.setTool('pen');
    c.pointerDown({ x: 0, y: 0 });
    for (let i = 1; i <= 20; i += 1) c.pointerMove({ x: i * 4, y: Math.sin(i) * 30 + (i % 3) * 12 });

    assert.equal(
      held(1000, () => c.advanceTransient()),
      false,
      'the loop can go back to sleep',
    );
    c.pointerUp({ x: 84, y: 0 });
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it('keeps the frame loop awake while a stroke is waiting on its hold', () => {
    const c = solo();
    c.setTool('pen');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 40, y: 0 });
    assert.equal(c.advanceTransient(), true, 'nobody else will report a pause');
  });

  it('draws a line as an arrow wearing nothing', () => {
    const c = solo();
    c.setTool('pen');
    c.pointerDown({ x: 40, y: 40 });
    for (let i = 1; i <= 12; i += 1) c.pointerMove({ x: 40 + i * 20, y: 40 + Math.sin(i) * 1.2 });
    held(1000, () => c.advanceTransient());
    c.pointerUp({ x: 280, y: 40 });
    const shape = c.scene.shapes()[0]!;
    assert.equal(shape.type, 'arrow');
    assert.deepEqual(markersOf(shape.style), { a: 'none', b: 'none', mid: 'none' });
  });

  it("ends the peers' live trail even though what commits is not a stroke", () => {
    const seen: unknown[] = [];
    const c = solo({ emitProvisional: (p) => seen.push(p) });
    boxTo(c);
    held(1000, () => c.advanceTransient());
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual((seen.at(-1) as { points: unknown; done: boolean }).points, { xy: [] });
    assert.equal((seen.at(-1) as { done: boolean }).done, true);
  });

  /** A pen on glass never stops reporting, and the gesture was written for a mouse, which does. */
  describe('a hand that cannot hold perfectly still', () => {
    /** The same box, finished on an exact point: the tolerance is measured from where the
     *  pen last travelled to. The extra pair runs along an edge the box already has. */
    function boxOnto(c: Controller, at: Point): void {
      boxTo(c);
      c.pointerMove({ x: at.x + 40, y: at.y });
      c.pointerMove(at);
    }

    /** Samples from a pen resting on the surface: same place, never the same number. */
    function tremble(c: Controller, at: Point, amount: number, n: number, pressure?: number): void {
      for (let i = 1; i <= n; i += 1) {
        c.pointerMove({
          x: at.x + Math.sin(i * 2.3) * amount,
          y: at.y + Math.cos(i * 3.7) * amount,
          ...(pressure === undefined ? {} : { p: pressure }),
        });
      }
    }

    it('keeps the reading while the pen only shakes where it stands', () => {
      const c = solo();
      boxOnto(c, { x: 100, y: 100 });
      held(1000, () => c.advanceTransient());
      assert.equal(c.liveLayer().draft!.type, 'rect');
      tremble(c, { x: 100, y: 100 }, 1.2, 12);
      assert.equal(c.liveLayer().draft!.type, 'rect', 'a tremor is not the user drawing on');
      c.pointerUp({ x: 100, y: 100 });
      assert.equal(c.scene.shapes()[0]!.type, 'rect');
    });

    /** A firm nib flexes and a pressed fingertip spreads; both report a wider wander. */
    it('gives a heavy hand more room than a light one', () => {
      const light = solo();
      boxOnto(light, { x: 100, y: 100 });
      held(1000, () => light.advanceTransient());
      tremble(light, { x: 100, y: 100 }, 3.5, 6, 0.1);
      assert.equal(light.liveLayer().draft!.type, 'stroke', 'that much, pressed that lightly, is a move');

      const heavy = solo();
      boxOnto(heavy, { x: 100, y: 100 });
      held(1000, () => heavy.advanceTransient());
      tremble(heavy, { x: 100, y: 100 }, 3.5, 6, 1);
      assert.equal(heavy.liveLayer().draft!.type, 'rect', '…and the same wander leant on is not');
    });

    /** The reading is of the stroke as it stood when the pen stopped: a second of tremor is
     *  real path length in one spot. */
    it('reads the drawing without the pause on the end of it', () => {
      const c = solo();
      c.setTool('pen');
      c.pointerDown({ x: 40, y: 40 });
      for (let i = 1; i <= 12; i += 1) c.pointerMove({ x: 40 + i * 20, y: 40 + Math.sin(i) * 1.2 });
      tremble(c, { x: 280, y: 40 }, 1.7, 40);
      held(1000, () => c.advanceTransient());
      c.pointerUp({ x: 280, y: 40 });
      assert.equal(c.scene.shapes()[0]!.type, 'arrow', 'the line, not the line and its knot');
    });

    /** Nothing can see a lift coming: coming off the surface drags the contact point, which
     *  used to withdraw the very reading the user was lifting to keep. */
    it('keeps a hold the lift itself broke', () => {
      const c = solo();
      boxOnto(c, { x: 100, y: 100 });
      tremble(c, { x: 100, y: 100 }, 1.2, 8);
      // No frame runs while the pen is down; the pen slid on its way off the glass.
      c.pointerMove({ x: 106, y: 104 });
      held(1000, () => c.pointerUp({ x: 106, y: 104 }));
      assert.equal(c.scene.shapes()[0]!.type, 'rect');
    });

    /** A pen resting on the glass samples the whole time: its hold has to be found among the
     *  samples, unlike a mouse's silence. */
    function resting(c: Controller, at: Point, from: number, to: number, amount: number, p: number): void {
      const real = performance.now.bind(performance);
      try {
        for (let i = 0; i <= 24; i += 1) {
          const t = from + ((to - from) * i) / 24;
          performance.now = () => real() + t;
          c.pointerMove({
            x: at.x + Math.sin(i * 2.3) * amount,
            y: at.y + Math.cos(i * 3.7) * amount,
            p,
          });
        }
      } finally {
        performance.now = real;
      }
    }

    /** The drag is dropped, not tolerated: it sits inside the window being measured and caps
     *  how far back that window reaches, however wide the tolerance. */
    it('keeps a hold the pen dragged well clear of on its way off the glass', () => {
      const c = solo();
      boxOnto(c, { x: 100, y: 100 });
      resting(c, { x: 100, y: 100 }, 40, 780, 1.2, 0.5);
      held(820, () => {
        // Contact breaking: fifteen units over four samples, far outside any hold tolerance.
        for (const to of [
          { x: 104, y: 102 },
          { x: 108, y: 105 },
          { x: 111, y: 108 },
          { x: 113, y: 110 },
        ])
          c.pointerMove({ ...to, p: 0.1 });

        c.pointerUp({ x: 113, y: 110 });
      });
      assert.equal(c.scene.shapes()[0]!.type, 'rect');
    });

    /** The pen has to have been leaving: a stroke still travelling at the release is the user drawing on. */
    it('does not read a stroke that was still being drawn at the release', () => {
      const c = solo();
      boxOnto(c, { x: 100, y: 100 });
      resting(c, { x: 100, y: 100 }, 40, 780, 1.2, 0.5);
      held(820, () => {
        for (let i = 1; i <= 6; i += 1) c.pointerMove({ x: 100 + i * 14, y: 100 + i * 6 });
        c.pointerUp({ x: 184, y: 136 });
      });
      assert.equal(c.scene.shapes()[0]!.type, 'stroke');
    });

    /** Pressure collapses as the pen leaves, so reading the tolerance off the release hands
     *  the lift the tightest tolerance at the moment it needs the loosest. */
    it('measures the lift against the hand that was holding, not the one letting go', () => {
      const c = solo();
      boxOnto(c, { x: 100, y: 100 });
      resting(c, { x: 100, y: 100 }, 40, 780, 1.8, 1);
      held(820, () => {
        // Contact fading with barely any movement: the pressure is gone, the hand is not.
        c.pointerMove({ x: 100.5, y: 100.5, p: 0.02 });
        c.pointerUp({ x: 100.5, y: 100.5, p: 0 });
      });
      assert.equal(c.scene.shapes()[0]!.type, 'rect', "a firm hand's wander is still a hold");
    });

    it('still leaves a stroke alone when the pen is simply lifted', () => {
      const c = solo();
      boxTo(c);
      c.pointerUp({ x: 100, y: 100 });
      assert.equal(c.scene.shapes()[0]!.type, 'stroke');
    });
  });

  /** A reading says it in the document's own words: an angle is a rotation about the box's
   *  centre, a bow is the `curve` the bend handle writes. */
  describe('builds what it read the way the drag tools build it', () => {
    it('turns a tilted figure about its own centre, with no scale or shear', () => {
      const c = solo();
      c.setTool('pen');
      // Drawn on the grid, so this is about the transform and not about rounding onto it.
      const TURN = Math.PI / 6;
      const turn = (p: Point): Point => ({
        x: 200 + (p.x - 200) * Math.cos(TURN) - (p.y - 150) * Math.sin(TURN),
        y: 150 + (p.x - 200) * Math.sin(TURN) + (p.y - 150) * Math.cos(TURN),
      });
      const corners = [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 200 },
        { x: 100, y: 200 },
      ].map(turn);
      c.pointerDown(corners[0]!);
      for (let i = 1; i <= corners.length; i += 1) {
        const from = corners[i - 1]!;
        const to = corners[i % corners.length]!;
        for (let s = 1; s <= 6; s += 1) {
          const t = s / 6;
          c.pointerMove({
            x: from.x + (to.x - from.x) * t + Math.sin(i * 7 + s) * 1.5,
            y: from.y + (to.y - from.y) * t + Math.cos(i * 5 + s) * 1.5,
          });
        }
      }
      held(1000, () => c.advanceTransient());
      c.pointerUp(corners[0]!);

      const shape = c.scene.shapes()[0]!;
      assert.equal(shape.type, 'rect');
      const at = decompose(shape.transform);
      assert.ok(Math.abs(at.rotation - TURN) < 0.08, `turned by ${at.rotation}`);
      assert.ok(Math.abs(at.scaleX - 1) < 1e-9 && Math.abs(at.scaleY - 1) < 1e-9, 'never scaled');
      // …and it stands where it was drawn: the centre of the box the transform places.
      const g = shape.geometry as { w: number; h: number };
      const middle = applyTransform(shape.transform, g.w / 2, g.h / 2);
      assert.ok(Math.hypot(middle.x - 200, middle.y - 150) < 12, 'centred where it was drawn');
      assert.ok(Math.abs(g.w - 200) < 20 && Math.abs(g.h - 100) < 20, 'the box that was drawn');
    });

    it('stores a bowed stroke as a curved arrow, not as a chord', () => {
      const c = solo();
      c.setTool('pen');
      c.pointerDown({ x: 40, y: 200 });
      for (let i = 1; i <= 22; i += 1) {
        const t = Math.PI + (i / 21) * Math.PI * 0.6;
        c.pointerMove({ x: 160 + Math.cos(t) * 120, y: 200 + Math.sin(t) * 120 });
      }
      held(1000, () => c.advanceTransient());
      c.pointerUp({ x: 160 + Math.cos(Math.PI * 1.6) * 120, y: 200 + Math.sin(Math.PI * 1.6) * 120 });
      const shape = c.scene.shapes()[0]!;
      assert.equal(shape.type, 'arrow');
      const g = shape.geometry as SegmentGeometry;
      assert.ok(g.curve, 'carries the bow');
      assert.ok(Math.abs(g.curve.u) > 0.05, `and a real one (${g.curve.u})`);
    });
  });
});

describe('reading handwriting', () => {
  /** Fake the clock forward, so a hold can be tested without one. */
  function still<T>(ms: number, body: () => T): T {
    const real = performance.now.bind(performance);
    performance.now = () => real() + ms;
    try {
      return body();
    } finally {
      performance.now = real;
    }
  }

  /** A wobble that reads as no shape at all. The tool is picked up by the caller: doing it
   *  here would end the run between two strokes of the same mark. */
  function scrawl(c: Controller, atY = 0): void {
    c.pointerDown({ x: 0, y: atY });
    for (let i = 1; i <= 20; i += 1) c.pointerMove({ x: i * 4, y: Math.sin(i) * 30 + (i % 3) * 12 + atY });
  }

  /** Hold the pen still on an unrecognizable mark, then lift. */
  function writeWord(c: Controller, atY = 0): void {
    scrawl(c, atY);
    still(1000, () => c.advanceTransient());
    c.pointerUp({ x: 84, y: atY });
  }

  /** Let a resolved hook's `.then` run. */
  const settle = () => new Promise((r) => setTimeout(r, 0));

  function reader(answer: string | null) {
    const asked: string[][] = [];
    const read = async (ink: { id: string }[]) => {
      asked.push(ink.map((shape) => shape.id));
      return answer;
    };
    return { asked, read };
  }

  /** A short unreadable mark no taller than a written word: what separates one line of
   *  writing from the next is measured against it. */
  function jot(c: Controller, atX: number, atY: number): void {
    c.pointerDown({ x: atX, y: atY });
    for (let i = 1; i <= 20; i += 1) c.pointerMove({ x: atX + i * 3, y: atY + Math.sin(i * 1.7) * 9 + (i % 4) * 3 });
  }

  /**
   * A run is held together by nearness in every direction (a mark); a word by nearness along
   * a line (writing). Ink below a word is one mark with it and not part of the sentence.
   */
  it('reads the line the pen was held on, not what is under it', async () => {
    const { asked, read } = reader('hi');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    jot(c, 0, 0);
    c.pointerUp({ x: 60, y: 6 });
    jot(c, 0, 60);
    still(1000, () => c.advanceTransient());
    c.pointerUp({ x: 60, y: 66 });
    const ids = c.scene.shapes().map((shape) => shape.id);
    assert.equal(ids.length, 2, 'both marks are on the screen');
    assert.equal(asked.length, 1, 'and the hold asked about one of them');
    assert.deepEqual(asked[0], [ids[1]], 'the one the pen was held on');
    await settle();
  });

  /** The letters of one word are on one line by construction, so they are asked about together. */
  it('reads a whole line of marks as one word', async () => {
    const { asked, read } = reader('hi');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    jot(c, 0, 0);
    c.pointerUp({ x: 60, y: 6 });
    jot(c, 70, 4);
    still(1000, () => c.advanceTransient());
    c.pointerUp({ x: 130, y: 10 });
    assert.equal(asked[0]?.length, 2, 'both, because they sit on the same line');
    await settle();
  });

  /** The run must not end at every stroke when the ladder is not allowed to guess what ink
   *  belongs to. With that off, as some surfaces default to, each letter would be asked
   *  about alone. */
  it('reads the whole word with the attachment guess turned off', async () => {
    const { asked, read } = reader('hi');
    const c = solo({ readHandwriting: read });
    c.setAttachAuto(false);
    c.setTool('pen');
    jot(c, 0, 0);
    c.pointerUp({ x: 60, y: 6 });
    jot(c, 70, 4);
    still(1000, () => c.advanceTransient());
    c.pointerUp({ x: 130, y: 10 });
    assert.equal(asked[0]?.length, 2, 'both letters, guess or no guess');
    await settle();
  });

  it('puts the word where the ink was, and takes the ink away', async () => {
    const { asked, read } = reader('hello');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    writeWord(c);
    assert.equal(asked.length, 1, 'asked once, about the committed stroke');
    await settle();
    const live = c.scene.shapes().filter((s) => !s.deleted);
    assert.equal(live.length, 1);
    assert.equal(live[0]!.type, 'text');
    assert.equal((live[0]!.geometry as { text: string }).text, 'hello');
  });

  it("sets the word in the ink's own colour, at the ink's own size", async () => {
    const { read } = reader('hi');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    c.setStyle({ color: '#ff0000' });
    writeWord(c);
    await settle();
    const word = c.scene.shapes().find((s) => !s.deleted)!;
    assert.equal(word.style.color, '#ff0000');
    assert.equal(word.style.finish, 'outline', 'outlined, as typed text is');
    const box = bounds(word);
    assert.ok(word.style.fontSize! > 20, 'a word written this big is set this big');
    assert.ok(Math.abs(box.minX) < 1 && box.maxX - box.minX > 60, 'standing where it was');
  });

  it('is one action: undo brings the ink back and takes the word away', async () => {
    const { read } = reader('hello');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    writeWord(c);
    await settle();
    c.undo();
    const live = c.scene.shapes().filter((s) => !s.deleted);
    assert.equal(live.length, 1);
    assert.equal(live[0]!.type, 'stroke', 'the mark, exactly as it was drawn');
  });

  it('reads a mark drawn in several strokes as one word', async () => {
    const { asked, read } = reader('ttt');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    writeWord(c);
    writeWord(c, 10);
    assert.equal(asked.length, 2);
    assert.equal(asked[1]!.length, 2, 'the second ask is about both strokes');
    await settle();
    const live = c.scene.shapes().filter((s) => !s.deleted);
    assert.equal(live.length, 1, 'one word, not a word per stroke');
    assert.equal(live[0]!.type, 'text');
  });

  it('says nothing about a mark the geometry already read', () => {
    const { asked, read } = reader('O');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    c.pointerDown({ x: 100, y: 100 });
    for (const to of [
      { x: 300, y: 102 },
      { x: 298, y: 260 },
      { x: 101, y: 258 },
      { x: 100, y: 100 },
    ])
      for (let i = 1; i <= 8; i += 1) c.pointerMove(to);

    still(1000, () => c.advanceTransient());
    c.pointerUp({ x: 100, y: 100 });
    assert.equal(c.scene.shapes()[0]!.type, 'rect', 'the hold found a shape');
    assert.equal(asked.length, 0);
  });

  it('says nothing about a stroke the pen never stopped on', () => {
    const { asked, read } = reader('hello');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    scrawl(c);
    c.advanceTransient();
    c.pointerUp({ x: 84, y: 0 });
    assert.equal(asked.length, 0);
  });

  it('leaves the ink alone when the reading is of nothing', async () => {
    const { read } = reader(null);
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    writeWord(c);
    await settle();
    assert.equal(c.scene.shapes().filter((s) => !s.deleted)[0]!.type, 'stroke');
  });

  it('shows the word under the pen still held, and the lift commits it', async () => {
    const { asked, read } = reader('hello');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    scrawl(c);
    c.pointerUp({ x: 84, y: 0 });
    scrawl(c, 4); // the same word, one more stroke
    still(1000, () => c.advanceTransient());
    assert.equal(asked.length, 1, 'asked at the hold');
    assert.equal(asked[0]!.length, 2, 'about the run and the stroke in hand');
    await settle();
    assert.equal(c.scene.shapes().length, 1, 'nothing committed yet: the word is a preview');
    assert.equal(c.liveLayer().draft?.type, 'text', 'shown under the pen');
    assert.equal(c.shapesForRender().length, 0, 'over ink that is not painted meanwhile');
    c.pointerUp({ x: 84, y: 4 });
    const live = c.scene.shapes().filter((s) => !s.deleted);
    assert.equal(live.length, 1);
    assert.equal(live[0]!.type, 'text', 'the lift landed the word');
    assert.equal(asked.length, 1, 'and asked nothing more');
    c.undo();
    assert.equal(c.scene.shapes().filter((s) => !s.deleted).length, 2, 'undo: both strokes back');
    c.undo();
    assert.equal(c.scene.shapes().filter((s) => !s.deleted).length, 1, 'again: the held stroke goes');
  });

  it('withdraws the word when the pen moves on, like a snapped shape', async () => {
    const { asked, read } = reader('hello');
    const c = solo({ readHandwriting: read });
    c.setTool('pen');
    scrawl(c);
    c.pointerUp({ x: 84, y: 0 });
    scrawl(c, 4);
    still(1000, () => c.advanceTransient());
    await settle();
    assert.equal(c.liveLayer().draft?.type, 'text');
    c.pointerMove({ x: 120, y: 40 });
    assert.equal(c.liveLayer().draft?.type, 'stroke', 'the ink in hand is back');
    assert.equal(c.shapesForRender().length, 1, "and so is the run's");
    c.pointerMove({ x: 160, y: 0 });
    c.pointerUp({ x: 160, y: 0 });
    const live = c.scene.shapes().filter((s) => !s.deleted);
    assert.deepEqual(
      live.map((s) => s.type),
      ['stroke', 'stroke'],
    );
    assert.equal(asked.length, 1);
  });

  it("drops the hold's answer when the pen has moved on before it came", async () => {
    let answer!: (text: string | null) => void;
    const c = solo({ readHandwriting: () => new Promise<string | null>((r) => (answer = r)) });
    c.setTool('pen');
    scrawl(c);
    still(1000, () => c.advanceTransient());
    c.pointerMove({ x: 120, y: 40 });
    answer('hello');
    await settle();
    assert.equal(c.liveLayer().draft?.type, 'stroke');
    c.pointerUp({ x: 120, y: 40 });
    assert.equal(c.scene.shapes().filter((s) => !s.deleted)[0]!.type, 'stroke');
  });

  it('drops an answer about ink that has gone', async () => {
    let answer!: (text: string | null) => void;
    const c = solo({
      readHandwriting: () => new Promise<string | null>((r) => (answer = r)),
    });
    c.setTool('pen');
    writeWord(c);
    c.undo();
    answer('hello');
    await settle();
    assert.equal(c.scene.shapes().filter((s) => !s.deleted).length, 0, 'nothing put back');
  });
});

describe('what a placement leaves selected', () => {
  it('selects the shape a tool just placed, with its transform frame live', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    const id = c.scene.shapes().at(-1)!.id;
    assert.deepEqual(c.getSelectedIds(), [id]);
    // Still the Rect tool, and the frame is on screen with handles that take a press.
    assert.equal(c.getTool(), 'rect');
    const sel = c.liveLayer().selection;
    assert.ok(sel, 'the frame outlives the tool that placed the shape');
    assert.equal(sel.handles, true);
  });

  it('resizes what it placed without a trip to the Select tool', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    const id = c.scene.shapes().at(-1)!.id;
    // The bottom-right corner, pulled out.
    c.pointerDown({ x: 120, y: 90 });
    c.pointerMove({ x: 220, y: 190 });
    c.pointerUp({ x: 220, y: 190 });
    assert.equal(c.scene.shapes().length, 1, 'no second rectangle was drawn');
    const box = bounds(c.scene.resolvedShape(id)!);
    assert.ok(box.maxX > 200 && box.maxY > 180, 'the corner took the press');
  });

  it('offers no delete handle to a tool that is not Select', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    assert.equal(c.liveLayer().selection!.del, null);
    c.setTool('select');
    assert.ok(c.liveLayer().selection!.del, 'the Select tool has one');
  });

  it('leaves a freehand stroke unselected, so the next stroke draws', () => {
    const c = solo();
    c.setTool('pen');
    c.pointerDown({ x: 10, y: 10 });
    c.pointerMove({ x: 20, y: 20 });
    c.pointerUp({ x: 30, y: 30 });
    assert.deepEqual(c.getSelectedIds(), [], 'drawing is a run of strokes, not a placement');
    assert.equal(c.liveLayer().selection, null, 'and no frame stands over the ink');
    // A second stroke from the first one's corner is ink, not a resize.
    c.pointerDown({ x: 10, y: 10 });
    c.pointerMove({ x: 14, y: 40 });
    c.pointerUp({ x: 16, y: 60 });
    assert.equal(c.scene.shapes().length, 2);
  });

  it('gives a freehand tool an outline and nothing to grab on a carried-over selection', () => {
    const c = solo();
    // A rectangle lands selected; reaching for the pen carries that frame over.
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    assert.equal(c.getSelectedIds().length, 1);
    c.setTool('pen');
    const frame = c.liveLayer().selection!;
    assert.equal(frame.handles, false);
    assert.equal(frame.pivot, null);
    assert.equal(frame.del, null);
  });

  it('selects only what it placed, never the mark it landed in', () => {
    const c = solo();
    // Two strokes, one mark.
    c.setTool('pen');
    c.pointerDown({ x: 10, y: 10 });
    c.pointerMove({ x: 20, y: 20 });
    c.pointerUp({ x: 30, y: 30 });
    c.pointerDown({ x: 40, y: 10 });
    c.pointerMove({ x: 45, y: 20 });
    c.pointerUp({ x: 50, y: 30 });
    // An arrow drawn across the ink: its own ends, not a box round the neighbourhood.
    c.setTool('arrow');
    c.pointerDown({ x: 12, y: 12 });
    c.pointerMove({ x: 48, y: 28 });
    c.pointerUp({ x: 48, y: 28 });
    const arrow = c.scene.shapes().at(-1)!.id;
    assert.deepEqual(c.getSelectedIds(), [arrow]);
  });

  it('puts the frame away when a drawing tool presses anywhere else', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    c.pointerDown({ x: 400, y: 400 });
    assert.deepEqual(c.getSelectedIds(), []);
    c.pointerMove({ x: 460, y: 450 });
    c.pointerUp({ x: 460, y: 450 });
    assert.equal(c.scene.shapes().length, 2);
  });
});

describe('held ink answers a press with any tool', () => {
  /** A rectangle from (20,20) to (120,90), left selected as a placement is. */
  function placed(c: Controller): string {
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    return c.scene.shapes().at(-1)!.id;
  }

  it('moves what is held rather than drawing over it', () => {
    const c = solo();
    const id = placed(c);
    // A press inside the frame, well clear of every handle and of the pivot dot.
    c.pointerDown({ x: 70, y: 35 });
    c.pointerMove({ x: 170, y: 135 });
    c.pointerUp({ x: 170, y: 135 });
    assert.equal(c.scene.shapes().length, 1, 'no second rectangle was drawn');
    const box = bounds(c.scene.resolvedShape(id)!);
    assert.ok(Math.abs(box.minX - 120) < 1 && Math.abs(box.minY - 120) < 1, 'it moved with the press');
    assert.deepEqual(c.getSelectedIds(), [id], 'and is still held');
  });

  it('keeps the selection across a tool change', () => {
    const c = solo();
    const id = placed(c);
    c.setTool('select');
    c.setTool('ellipse');
    assert.deepEqual(c.getSelectedIds(), [id], "the frame is the next tool's to grab too");
  });

  it('lets a press elsewhere put it away and leave nothing behind', () => {
    const c = solo();
    placed(c);
    c.pointerDown({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.deepEqual(c.getSelectedIds(), [], 'the press is the selection ending');
    assert.equal(c.scene.shapes().length, 1, 'and a tap draws nothing');
  });

  it('still places a counter on the press that put a selection away', () => {
    const c = solo();
    placed(c);
    c.setTool('counter');
    c.pointerDown({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.equal(c.scene.shapes().length, 2, 'a tool whose whole gesture is the tap acts on it');
    assert.equal(c.scene.shapes().at(-1)!.type, 'counter');
  });

  describe('with a selection bar', () => {
    /** Where the bar stands, through a viewport one unit to a pixel; `null` while it is shut. */
    const bar = (c: Controller) => c.selectionBarPlace(viewportForRect({ left: 0, top: 0, width: LOGICAL_WIDTH }));
    const counters = (c: Controller) => c.scene.shapes().filter((s) => s.type === 'counter').length;
    const tapAt = (c: Controller, x: number, y: number) => {
      c.pointerDown({ x, y });
      c.pointerUp({ x, y });
    };

    it('holds what a tap placed without opening its bar, so the next tap places the next', () => {
      const c = solo({ selectionBar: true });
      c.setTool('counter');
      tapAt(c, 100, 100);
      assert.equal(c.getSelectedIds().length, 1, 'the counter is held');
      assert.equal(bar(c), null, 'but its bar is not open');
      tapAt(c, 300, 100);
      assert.equal(counters(c), 2, 'a run is a tap each');
    });

    it('opens the bar of what a tap placed when it is pressed again', () => {
      const c = solo({ selectionBar: true });
      c.setTool('counter');
      tapAt(c, 100, 100);
      tapAt(c, 100, 100);
      assert.equal(counters(c), 1, 'the press took the counter rather than placing another');
      assert.notEqual(bar(c), null);
    });

    it('only puts away a selection whose bar is open, placing nothing', () => {
      const c = solo({ selectionBar: true });
      placed(c);
      assert.notEqual(bar(c), null);
      c.setTool('counter');
      tapAt(c, 400, 400);
      assert.deepEqual(c.getSelectedIds(), [], 'the bar is closed');
      assert.equal(counters(c), 0, 'and nothing was placed');
      tapAt(c, 400, 400);
      assert.equal(counters(c), 1, 'the next tap places');
    });
  });

  it('lights the control under the pointer, and the one the hand is dragging', () => {
    const c = solo();
    placed(c);
    // The bottom-right corner of the box (20,20)-(120,90): third in TL, TR, BR, BL order.
    c.pointerMove({ x: 120, y: 90 });
    assert.equal(c.liveLayer().selection!.hot, 'corner2');
    assert.equal(c.liveLayer().selection!.held, false);
    c.pointerDown({ x: 120, y: 90 });
    c.pointerMove({ x: 160, y: 130 });
    assert.equal(c.liveLayer().selection!.hot, 'corner2', 'the corner being pulled');
    assert.equal(c.liveLayer().selection!.held, true);
    c.pointerUp({ x: 160, y: 130 });
    c.pointerMove({ x: 300, y: 300 });
    assert.equal(c.liveLayer().selection!.hot, null, 'and nothing is lit off the frame');
  });

  it('pulls one side along one axis by its pill', () => {
    const c = solo();
    const id = placed(c);
    // The right side's middle of the box (20,20)-(120,90): second in top, right, bottom, left.
    c.pointerMove({ x: 120, y: 55 });
    assert.equal(c.liveLayer().selection!.sides, true, 'a box this size wears side pills');
    assert.equal(c.liveLayer().selection!.hot, 'side1');
    c.pointerDown({ x: 120, y: 55 });
    c.pointerMove({ x: 170, y: 80 });
    c.pointerUp({ x: 170, y: 80 });
    const box = bounds(c.scene.resolvedShape(id)!);
    assert.ok(Math.abs(box.maxX - 170) < 1, 'the side followed the pointer across');
    assert.ok(Math.abs(box.minY - 20) < 1 && Math.abs(box.maxY - 90) < 1, 'and not down');
    assert.ok(Math.abs(box.minX - 20) < 1, 'the opposite side held still');
  });

  it('says what the pointer is: the tool in hand, or the control under it', () => {
    const c = solo();
    c.setTool('pen');
    assert.deepEqual(c.cursor(2), {
      kind: 'brush',
      diameter: c.getStyle().size * 2,
      color: c.getStyle().color,
      marker: false,
    });
    placed(c);
    assert.deepEqual(c.cursor(1), { kind: 'place', tool: 'rect' });
    c.pointerMove({ x: 120, y: 55 });
    const side = c.cursor(1);
    assert.equal(side.kind, 'resize');
    assert.ok(side.kind === 'resize' && Math.abs(side.angle) < 1e-9, 'the right side pulls right');
    c.pointerMove({ x: 120, y: 90 });
    const corner = c.cursor(1);
    assert.ok(corner.kind === 'resize' && corner.angle > 0 && corner.angle < Math.PI / 2, 'down and right');
    c.setTool('select');
    c.pointerMove({ x: 400, y: 400 });
    assert.deepEqual(c.cursor(1), { kind: 'arrow' });
  });

  it('wears no side pills on a box too short for them', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 20, y: 20 });
    c.pointerMove({ x: 50, y: 40 });
    c.pointerUp({ x: 50, y: 40 });
    assert.equal(c.liveLayer().selection!.sides, false);
  });

  it('lights nothing for a tool that cannot grab the frame', () => {
    const c = solo();
    placed(c);
    c.setTool('pen');
    c.pointerMove({ x: 120, y: 90 });
    assert.equal(c.liveLayer().selection!.hot, null, "the pen's frame is an outline");
  });

  it('draws when a freehand tool marks over what is held', () => {
    const c = solo();
    placed(c);
    c.setTool('pen');
    c.pointerDown({ x: 70, y: 55 });
    c.pointerMove({ x: 80, y: 65 });
    c.pointerUp({ x: 90, y: 75 });
    assert.equal(c.scene.shapes().length, 2, "the pen's frame is an outline and nothing more");
    assert.deepEqual(c.getSelectedIds(), []);
  });
});

describe('a view narrower than the page', () => {
  /** A rectangle from (200,200) to (400,400), placed by a finger and left selected, on a
   *  surface drawing the page at `scale` px a unit. */
  function placed(scale: number): { c: Controller; id: string } {
    const c = solo();
    c.setViewScale(scale);
    c.setTool('rect');
    c.pointerDown({ x: 200, y: 200 }, { by: 'touch' });
    c.pointerMove({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    return { c, id: c.scene.shapes().at(-1)!.id };
  }

  function drag(c: Controller, from: Point, to: Point) {
    c.pointerDown(from, { by: 'touch' });
    c.pointerMove(to);
    c.pointerUp(to);
  }

  it('lets a fingertip take a handle it covers, rather than drawing beside it', () => {
    // 25 units right of the bottom-right corner: 10 px on a phone drawing the page at 0.4,
    // under the finger aiming at the handle, but past the reach a page-wide view gives.
    const press = { x: 425, y: 400 };
    const phone = placed(0.4);
    drag(phone.c, press, { x: 500, y: 450 });
    assert.equal(phone.c.scene.shapes().length, 1, 'nothing new was drawn');
    const box = bounds(phone.c.scene.resolvedShape(phone.id)!);
    assert.ok(box.maxX > 450, 'the corner went with the finger');

    const desk = placed(1);
    drag(desk.c, press, { x: 500, y: 450 });
    assert.equal(desk.c.scene.shapes().length, 2, 'a page-wide view draws there, as it did');
  });

  it("keeps the delete handle out of a grown corner's way", () => {
    // Right on the top-right corner, which the delete handle stands off: grown reach with
    // the old offset would have put the corner in the delete handle's reach, and a resize
    // aimed squarely at it threw the shape away.
    const { c, id } = placed(0.4);
    drag(c, { x: 400, y: 200 }, { x: 450, y: 150 });
    assert.ok(c.scene.resolvedShape(id), 'still there');
    assert.ok(bounds(c.scene.resolvedShape(id)!).maxX > 430, 'and resized');
  });

  it('grows the tap a finger makes with a shape tool', () => {
    const c = solo();
    c.setViewScale(0.4);
    c.setTool('arrow');
    // 15 units: 6 px of a finger's roll at this scale, not a stub of an arrow.
    drag(c, { x: 100, y: 100 }, { x: 115, y: 100 });
    assert.equal(c.scene.shapes().length, 0);
  });

  it('never shrinks the controls on a view that draws the page larger', () => {
    // Within a page-wide finger's reach of the corner, but outside it at half the size.
    const press = { x: 412, y: 400 };
    const big = placed(2);
    drag(big.c, press, { x: 500, y: 450 });
    assert.equal(big.c.scene.shapes().length, 1, 'the corner is still taken');
  });
});

describe("the surface's text editor", () => {
  /** A surface that reports its editor and closes it when asked, as the three real ones do. */
  function writing(): { c: Controller; closed: () => number; id: string } {
    let closed = 0;
    const c = solo({
      closeTextEditor: () => {
        closed++;
        c.setTextEditing(null);
      },
    });
    c.setTool('text');
    const id = c.addText(100, 100);
    c.setText(id, 'hi');
    c.setTextEditing(id);
    return { c, closed: () => closed, id };
  }

  it('is closed by a tool change, however the tool was picked', () => {
    const { c, closed } = writing();
    c.setTool('text');
    assert.equal(closed(), 0, 'the same tool again is not a change');
    c.setTool('rect');
    assert.equal(closed(), 1, 'picking another tool ends writing');
    c.setTool('select');
    assert.equal(closed(), 1, 'and there is nothing left to close');
  });

  it('is closed by reaching for a pointer, which stands the tool down', () => {
    const { c, closed } = writing();
    c.setPointer('laser');
    assert.equal(closed(), 1);
  });

  it('wears no transform frame while the box is up', () => {
    const { c, id } = writing();
    c.select(id);
    assert.equal(c.liveLayer().selection, null, 'the box is the box, not a thing to resize');
    assert.notEqual(c.selectionStyle(), null, 'but the palette still answers for it');
    c.setTextEditing(null);
    assert.ok(c.liveLayer().selection, 'and the frame is back once it is written');
  });

  /** A surface that opens its editor when asked, as the three real ones do. */
  function surface(): { c: Controller; opened: () => string[] } {
    const opened: string[] = [];
    const c = solo({
      openTextEditor: (id) => {
        opened.push(id);
        c.setTextEditing(id);
      },
    });
    return { c, opened: () => opened };
  }

  it('is opened on the node the Text tool taps out', () => {
    const { c, opened } = surface();
    c.setTool('text');
    c.pointerDown({ x: 40, y: 40 });
    c.pointerUp({ x: 40, y: 40 });
    const id = c.scene.shapes().at(-1)!.id;
    assert.equal(c.scene.get(id)!.type, 'text');
    assert.deepEqual(opened(), [id]);
    assert.deepEqual(c.getSelectedIds(), [], 'the box is what the letters go to, not a selection');
  });

  it('is opened by a second press on held text, with the Text tool still in hand', () => {
    const { c, opened } = surface();
    c.setTool('text');
    c.pointerDown({ x: 40, y: 40 });
    c.pointerUp({ x: 40, y: 40 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setText(id, 'hello there');
    c.setTextEditing(null);
    c.selectPlaced(id);
    // Two presses in the middle of the written glyphs, clear of the frame's corners.
    c.pointerDown({ x: 90, y: 52 }, { taps: 1 });
    c.pointerUp({ x: 90, y: 52 });
    c.pointerDown({ x: 90, y: 52 }, { taps: 2 });
    assert.deepEqual(opened(), [id, id], 'the second press writes rather than placing a box');
    assert.equal(c.scene.shapes().length, 1);
  });

  it('takes hold of a box the Text tool presses on, rather than putting another down', () => {
    const { c, opened } = surface();
    c.setTool('text');
    c.pointerDown({ x: 40, y: 40 });
    c.pointerUp({ x: 40, y: 40 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setText(id, 'hello there');
    c.setTextEditing(null);
    c.deselect();
    // A press on the written glyphs takes the box; a second one writes in it.
    c.pointerDown({ x: 90, y: 52 }, { taps: 1 });
    c.pointerUp({ x: 90, y: 52 });
    assert.deepEqual(c.getSelectedIds(), [id]);
    assert.equal(c.scene.shapes().length, 1, 'nothing new was placed');
    c.pointerDown({ x: 90, y: 52 }, { taps: 2 });
    assert.deepEqual(opened(), [id, id]);
    c.pointerUp({ x: 90, y: 52 });
    c.setTextEditing(null);
    // Empty space is still where the tool puts a box down.
    c.deselect();
    c.pointerDown({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.equal(c.scene.shapes().length, 2);
  });

  it('takes hold of a mosaic the Mosaic tool presses on, whatever effect it wears', () => {
    const c = solo();
    c.setTool('mosaic');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 220, y: 180 });
    c.pointerUp({ x: 220, y: 180 });
    const id = c.scene.shapes().at(-1)!.id;
    c.select(id);
    c.styleSelection({ mosaic: { effect: 'blur' } });
    c.deselect();
    // A blur is a mosaic wearing another effect, so the tool that makes blocks still takes it.
    c.pointerDown({ x: 160, y: 140 });
    assert.deepEqual(c.getSelectedIds(), [id], 'the press took the region, not a new one');
    c.pointerUp({ x: 160, y: 140 });
    assert.equal(c.scene.shapes().length, 1, 'nothing new was drawn over it');
    // Empty space is still where the tool draws.
    c.deselect();
    c.pointerDown({ x: 500, y: 500 });
    c.pointerMove({ x: 600, y: 560 });
    c.pointerUp({ x: 600, y: 560 });
    assert.equal(c.scene.shapes().length, 2);
  });

  it('takes hold of a badge the Counter tool presses on, rather than numbering another', () => {
    const c = solo();
    c.setTool('counter');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    const id = c.scene.shapes().at(-1)!.id;
    c.deselect();
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    assert.deepEqual(c.getSelectedIds(), [id]);
    assert.equal(c.scene.shapes().length, 1, 'no second badge on the first');
    c.deselect();
    c.pointerDown({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.equal(c.scene.shapes().length, 2, 'and empty space still numbers a new one');
  });

  it('outlines the box a Text-tool press would take, and nothing else', () => {
    const { c } = surface();
    c.setTool('pen');
    c.pointerDown({ x: 300, y: 300 });
    c.pointerMove({ x: 360, y: 300 });
    c.pointerUp({ x: 360, y: 300 });
    const id = c.addText(100, 100);
    c.setText(id, 'hello there');
    c.deselect();
    c.setTool('text');
    c.pointerMove({ x: 120, y: 112 });
    assert.equal(c.liveLayer().hover!.length, 1, 'the box lights under the pointer');
    c.pointerMove({ x: 330, y: 300 });
    assert.equal(c.liveLayer().hover!.length, 0, 'ink the Text tool cannot take does not');
    c.setTool('eraser');
    c.pointerMove({ x: 120, y: 112 });
    assert.equal(c.liveLayer().hover!.length, 0, 'and a tool that takes nothing offers nothing');
  });

  it('is opened by Enter over a held text node, and only over one', () => {
    const { c, opened } = surface();
    const id = c.addText(100, 100);
    c.setText(id, 'hi');
    assert.equal(c.editSelectedText(), false, 'nothing is held');
    c.select(id);
    assert.equal(c.editSelectedText(), true);
    assert.deepEqual(opened(), [id]);
    assert.equal(c.editSelectedText(), false, "and Enter is the writing's own key from here");
  });
});

describe('the Select tool and marks', () => {
  /** Three strokes: two near one another (one mark) and one far away (another). */
  function marks(c: Controller): { near: string[]; far: string } {
    c.setTool('pen');
    const stroke = (x: number, y: number) => {
      c.deselect();
      c.pointerDown({ x, y });
      c.pointerMove({ x: x + 10, y: y + 10 });
      c.pointerUp({ x: x + 20, y: y + 20 });
      return c.scene.shapes().at(-1)!.id;
    };
    const a = stroke(10, 10);
    const b = stroke(50, 10);
    const far = stroke(600, 600);
    c.setTool('select');
    c.deselect();
    return { near: [a, b], far };
  }

  it('takes hold of the whole mark, not the one stroke under the pointer', () => {
    const c = solo();
    const { near } = marks(c);
    c.pointerDown({ x: 15, y: 15 });
    c.pointerUp({ x: 15, y: 15 });
    assert.deepEqual(c.getSelectedIds().sort(), [...near].sort());
  });

  /** One pen stroke, straight, with no ladder: everything lands on the source. */
  function draw(c: Controller, x0: number, y0: number, x1: number, y1: number): string {
    c.deselect();
    c.pointerDown({ x: x0, y: y0 });
    c.pointerMove({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
    c.pointerUp({ x: x1, y: y1 });
    return c.scene.shapes().at(-1)!.id;
  }

  it('measures how tall a word stands by its body, not by one ascender', () => {
    const c = solo();
    c.setTool('pen');
    // Three letters on a line and one stroke reaching well above them: an 80-tall box
    // around ink that stands about 40 tall.
    const word = [draw(c, 100, 210, 150, 210), draw(c, 160, 210, 210, 210), draw(c, 220, 210, 270, 210), draw(c, 280, 140, 280, 220)];
    // Twenty below the ascender's foot: inside a share of the box, outside a share of the body.
    const under = draw(c, 100, 240, 150, 240);
    c.setTool('select');
    c.deselect();
    c.pointerDown({ x: 105, y: 240 });
    c.pointerUp({ x: 105, y: 240 });
    assert.deepEqual(c.getSelectedIds(), [under], 'the ascender did not buy the word a deeper band');
    c.deselect();
    c.pointerDown({ x: 105, y: 210 });
    c.pointerUp({ x: 105, y: 210 });
    assert.deepEqual(c.getSelectedIds().sort(), [...word].sort(), 'and the word is still whole');
  });

  it('reaches further above a line of writing than below it', () => {
    const c = solo();
    c.setTool('pen');
    // Two strokes standing 100 tall: room enough above for a dot or an accent.
    const word = [draw(c, 100, 100, 100, 200), draw(c, 140, 100, 140, 200)];
    const above = draw(c, 100, 84, 140, 84);
    const below = draw(c, 100, 216, 140, 216);
    c.setTool('select');
    c.deselect();
    c.pointerDown({ x: 105, y: 84 });
    c.pointerUp({ x: 105, y: 84 });
    assert.deepEqual(c.getSelectedIds().sort(), [...word, above].sort(), 'the same distance above is part of the line');
    c.deselect();
    c.pointerDown({ x: 105, y: 216 });
    c.pointerUp({ x: 105, y: 216 });
    assert.deepEqual(c.getSelectedIds(), [below], 'and below the underline is something else');
  });

  it('leaves ink well below a tall drawing out of its mark', () => {
    const c = solo();
    c.setTool('pen');
    draw(c, 200, 100, 200, 500);
    const below = draw(c, 200, 600, 240, 600);
    c.setTool('select');
    c.deselect();
    c.pointerDown({ x: 205, y: 600 });
    c.pointerUp({ x: 205, y: 600 });
    assert.deepEqual(c.getSelectedIds(), [below], 'a hundred below the ink is another mark');
  });

  it('runs freehand ink together and nothing else', () => {
    const c = solo();
    const { near } = marks(c);
    // A rectangle drawn over the two strokes. It is a placement, not a run of ink.
    c.setTool('rect');
    c.pointerDown({ x: 12, y: 40 });
    c.pointerMove({ x: 80, y: 70 });
    c.pointerUp({ x: 80, y: 70 });
    const box = c.scene.shapes().at(-1)!.id;
    c.setTool('select');
    c.deselect();
    c.pointerDown({ x: 15, y: 15 });
    c.pointerUp({ x: 15, y: 15 });
    assert.deepEqual(c.getSelectedIds().sort(), [...near].sort(), 'the ink, without the box');
    c.deselect();
    c.pointerDown({ x: 14, y: 42 });
    c.pointerUp({ x: 14, y: 42 });
    assert.deepEqual(c.getSelectedIds(), [box], 'and the box on its own');
  });

  it('drills into the mark on a second press, and stays there', () => {
    const c = solo();
    const { near } = marks(c);
    c.pointerDown({ x: 15, y: 15 }, { taps: 2 });
    c.pointerUp({ x: 15, y: 15 });
    assert.deepEqual(c.getSelectedIds(), [near[0]!]);
    // A press back on the one it drilled to keeps it: taking hold does not re-expand.
    c.pointerDown({ x: 15, y: 15 });
    c.pointerUp({ x: 15, y: 15 });
    assert.deepEqual(c.getSelectedIds(), [near[0]!]);
  });

  it('adds and removes a whole mark at a time', () => {
    const c = solo();
    const { near, far } = marks(c);
    c.pointerDown({ x: 605, y: 605 });
    c.pointerUp({ x: 605, y: 605 });
    // Clear of the growing group frame's own corners, which take a press first.
    c.pointerDown({ x: 60, y: 20 }, { additive: true });
    c.pointerUp({ x: 60, y: 20 });
    assert.deepEqual(c.getSelectedIds().sort(), [far, ...near].sort());
    c.pointerDown({ x: 60, y: 20 }, { additive: true });
    c.pointerUp({ x: 60, y: 20 });
    assert.deepEqual(c.getSelectedIds(), [far]);
  });

  it('outlines the mark under the pointer, and only while the Select tool is up', () => {
    const c = solo();
    const { near } = marks(c);
    c.pointerMove({ x: 15, y: 15 });
    assert.equal(c.liveLayer().hover?.length, near.length);
    c.pointerMove({ x: 900, y: 900 });
    assert.equal(c.liveLayer().hover?.length, 0);
    c.pointerMove({ x: 15, y: 15 });
    c.setTool('pen');
    assert.equal(c.liveLayer().hover?.length, 0, 'another tool offers nothing');
  });

  it('does not outline what is already held', () => {
    const c = solo();
    marks(c);
    c.pointerDown({ x: 15, y: 15 });
    c.pointerUp({ x: 15, y: 15 });
    c.pointerMove({ x: 15, y: 15 });
    assert.equal(c.liveLayer().hover?.length, 0, 'the selection frame says it already');
  });

  it('answers which text node is under a point, for the editor a double press opens', () => {
    const c = solo();
    const id = c.addText(100, 100);
    c.setText(id, 'hello');
    c.setTool('select');
    assert.equal(c.textAt({ x: 102, y: 105 }), id);
    assert.equal(c.textAt({ x: 900, y: 900 }), null);
  });
});

describe('a text node is the size of its text', () => {
  it('grows and shrinks with what is written', () => {
    const c = solo();
    const id = c.addText(0, 0);
    const empty = c.scene.get(id)!.geometry as TextGeometry;
    c.setText(id, 'a longer line of writing');
    const written = c.scene.get(id)!.geometry as TextGeometry;
    assert.ok(written.w > empty.w, 'the box followed the text out');
    c.setText(id, 'a');
    assert.ok((c.scene.get(id)!.geometry as TextGeometry).w < written.w, 'and back in');
  });

  it('is one line tall per line, and no more', () => {
    const c = solo();
    const id = c.addText(0, 0);
    c.setText(id, 'one');
    const one = (c.scene.get(id)!.geometry as TextGeometry).h;
    c.setText(id, 'one\ntwo\nthree');
    assert.equal((c.scene.get(id)!.geometry as TextGeometry).h, one * 3);
  });

  it('refits when the size slider restyles it', () => {
    const c = solo();
    const id = c.addText(0, 0);
    c.setText(id, 'hello');
    const before = c.scene.get(id)!.geometry as TextGeometry;
    c.select(id);
    c.styleSelection({ size: 12 });
    const after = c.scene.get(id)!.geometry as TextGeometry;
    assert.ok(after.h > before.h, 'a bigger font is a bigger box');
    c.undo();
    assert.deepEqual(c.scene.get(id)!.geometry, before, 'and undo puts the box back');
  });
});

describe('a text node marked out with a marquee', () => {
  it('keeps the box a marquee drew, and fits the writing into it instead', () => {
    const opened: string[] = [];
    const c = solo({ openTextEditor: (id) => opened.push(id) });
    c.setTool('text');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 400, y: 200 });
    c.pointerUp({ x: 400, y: 200 });
    const shape = c.scene.shapes().at(-1)!;
    const g = shape.geometry as TextGeometry;
    assert.equal(shape.type, 'text');
    assert.ok(g.constrained, "a dragged box is the user's, not a measurement");
    assert.deepEqual([g.w, g.h], [300, 100]);
    assert.deepEqual(applyTransform(shape.transform, 0, 0), { x: 100, y: 100 });
    assert.deepEqual(opened, [shape.id], 'the box the drag marked out is opened for writing');
    assert.deepEqual(c.getSelectedIds(), [], 'the box is what the letters go to');
    const cap = textPageSize(shape);
    c.setText(shape.id, 'a much longer line of writing than that');
    const written = c.scene.get(shape.id)!;
    assert.deepEqual(
      [(written.geometry as TextGeometry).w, (written.geometry as TextGeometry).h],
      [300, 100],
      'writing into it does not move its edges',
    );
    assert.ok(textPageSize(written) < cap, 'the writing is set smaller to stay inside');
  });

  it('shows the area it marked out to the surface marking it, and to nobody else', () => {
    const ops: OpBatch = [];
    const c = solo({ openTextEditor: () => {}, emitOps: (batch) => ops.push(...batch) });
    c.setTool('text');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 400, y: 200 });
    assert.equal(c.liveLayer().marked?.type, 'text', 'the area shows while it is dragged out');
    c.pointerUp({ x: 400, y: 200 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setTextEditing(id);
    // The editor outlines the box it is open on, so the surface paints no second edge.
    assert.equal(c.liveLayer().marked ?? null, null, 'and the editor takes over once it is written into');
    // A peer holds the same empty node and paints no part of it: an area is the business
    // of whoever marked it out, and a tapped box shows a peer nothing either.
    const peer = solo();
    peer.applyRemoteOps(structuredClone(ops));
    assert.ok(peer.scene.get(id), 'the peer has the node');
    assert.equal(peer.liveLayer().marked ?? null, null, 'and shows no box for it');
  });

  it('closes the editor when what it is open on goes', () => {
    const closed: number[] = [];
    const opened: string[] = [];
    const c = solo({
      openTextEditor: (id) => opened.push(id),
      closeTextEditor: () => closed.push(1),
    });
    c.setTool('text');
    c.pointerDown({ x: 40, y: 40 });
    c.pointerUp({ x: 40, y: 40 });
    const id = opened.at(-1)!;
    c.setTextEditing(id);
    c.setText(id, 'something');
    assert.deepEqual(closed, [], 'writing into it keeps it open');
    // Clear takes the node out from under the box; the shell must not stand over the
    // empty screen waiting for something else to close it.
    c.clear();
    assert.equal(closed.length, 1, 'the editor is told its node is gone');
    // And when a peer takes it away instead.
    c.setTool('text');
    c.pointerDown({ x: 90, y: 90 });
    c.pointerUp({ x: 90, y: 90 });
    const next = opened.at(-1)!;
    c.setTextEditing(next);
    c.applyRemoteOps([{ id: next, stamp: { c: 9_999, a: 'b' }, fields: { deleted: true } }]);
    assert.equal(closed.length, 2, 'however it goes');
  });

  it("reads a pen's wandering tap as a tap, and its drag as a drag", () => {
    const c = solo({ openTextEditor: () => {} });
    c.setTool('text');
    // A pen skates: a tap lands a few units from where it started, and a box marked out
    // over that distance is not a box anybody meant to mark out.
    c.pointerDown({ x: 40, y: 40 }, { by: 'pen' });
    c.pointerMove({ x: 45, y: 44 });
    c.pointerUp({ x: 45, y: 44 });
    const tapped = c.scene.shapes().at(-1)!;
    assert.ok(!(tapped.geometry as TextGeometry).constrained, 'a tap, so the box follows the writing');
    // The same wander from a mouse is a drag: it lands where it is put.
    c.pointerDown({ x: 200, y: 40 }, { by: 'mouse' });
    c.pointerMove({ x: 205, y: 44 });
    c.pointerUp({ x: 205, y: 44 });
    assert.ok((c.scene.shapes().at(-1)!.geometry as TextGeometry).constrained);
    // And a pen that travels is still marking out an area.
    c.pointerDown({ x: 400, y: 40 }, { by: 'pen' });
    c.pointerMove({ x: 500, y: 100 });
    c.pointerUp({ x: 500, y: 100 });
    assert.ok((c.scene.shapes().at(-1)!.geometry as TextGeometry).constrained);
  });

  it('gives a box a pen put down room to write in', () => {
    const c = solo({ openTextEditor: () => {} });
    c.setTool('text');
    c.pointerDown({ x: 40, y: 40 }, { by: 'pen' });
    c.pointerUp({ x: 40, y: 40 });
    const byPen = c.scene.shapes().at(-1)!;
    const fs = fontSizeOf(byPen);
    assert.ok((byPen.geometry as TextGeometry).w >= fs * 6, "a word's worth of box, not a caret's");
    c.pointerDown({ x: 300, y: 40 }, { by: 'mouse' });
    c.pointerUp({ x: 300, y: 40 });
    const byMouse = c.scene.shapes().at(-1)!;
    assert.ok((byMouse.geometry as TextGeometry).w < fs, 'a typed box is as wide as its caret');
    // The writing takes the width over from the first word, whichever hand placed it.
    c.setText(byPen.id, 'hi');
    assert.ok((c.scene.get(byPen.id)!.geometry as TextGeometry).w < fs * 6);
  });

  it('is tapped out unconstrained, dragged out constrained, by the one tool', () => {
    const c = solo({ openTextEditor: () => {} });
    c.setTool('text');
    c.pointerDown({ x: 40, y: 40 });
    c.pointerUp({ x: 40, y: 40 });
    const tapped = c.scene.shapes().at(-1)!;
    assert.ok(!(tapped.geometry as TextGeometry).constrained);
    assert.deepEqual(applyTransform(tapped.transform, 0, 0), { x: 40, y: 40 });
  });

  it('reshapes freely, unlike a box measured from its writing', () => {
    const c = solo({ openTextEditor: () => {} });
    c.setTool('text');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 200, y: 160 });
    c.pointerUp({ x: 200, y: 160 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setText(id, 'a much longer line of writing');
    c.setTextEditing(null);
    const before = textPageSize(c.scene.get(id)!);
    c.setTool('select');
    c.select(id);
    // Grab the bottom-right corner and widen x only: an area, not a picture.
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 400, y: 160 });
    c.pointerUp({ x: 400, y: 160 });
    const d = decompose(c.scene.get(id)!.transform);
    assert.ok(Math.abs(d.scaleX - 3) < 1e-6, 'x followed the corner');
    assert.ok(Math.abs(d.scaleY - 1) < 1e-6, 'y stayed put, so the box is not aspect-locked');
    assert.ok(textPageSize(c.scene.get(id)!) > before, 'and the writing grew into the room');
  });

  it("never sets a constrained node's writing above the tool's own size", () => {
    const c = solo({ openTextEditor: () => {} });
    c.setTool('text');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 900, y: 600 });
    c.pointerUp({ x: 900, y: 600 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setText(id, 'hi');
    const shape = c.scene.get(id)!;
    assert.equal(textPageSize(shape), shape.style.fontSize, 'a box this big stops at the ceiling');
  });
});

describe('the Image tool places where the picture goes, then asks for one', () => {
  /** The asks the surface's picker was given, and the controller that made them. */
  function picking() {
    const asks: { at: Point; box: { w: number; h: number } | null }[] = [];
    const c = solo({ pickImage: (at, box) => asks.push({ at, box }) });
    c.setTool('image');
    return { c, asks };
  }

  it('asks for a picture at the point a tap landed, with no box', () => {
    const { c, asks } = picking();
    c.pointerDown({ x: 120, y: 90 });
    c.pointerUp({ x: 120, y: 90 });
    assert.deepEqual(asks, [{ at: { x: 120, y: 90 }, box: null }]);
    assert.deepEqual(c.scene.shapes(), [], 'and places nothing until one arrives');
  });

  it('asks with the box a drag marked out, measured at its middle', () => {
    const { c, asks } = picking();
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 220 });
    c.pointerUp({ x: 300, y: 220 });
    assert.deepEqual(asks, [{ at: { x: 200, y: 160 }, box: { w: 200, h: 120 } }]);
    assert.deepEqual(c.scene.shapes(), [], 'a picker nobody has answered has placed nothing');
  });

  it('shows the area it marked out to the surface marking it, and to nobody else', () => {
    const ops: OpBatch = [];
    const { c } = picking();
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 220 });
    assert.equal(c.liveLayer().marked?.type, 'image', 'the area shows while it is dragged out');
    c.pointerUp({ x: 300, y: 220 });
    assert.equal(c.liveLayer().marked ?? null, null, 'and goes with the gesture');
    assert.deepEqual(ops, [], 'nothing about an unanswered picker reached a peer');
  });

  it('fits a picture into the box, and a tapped one keeps its own size', () => {
    const { c, asks } = picking();
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 220 });
    c.pointerUp({ x: 300, y: 220 });
    const drawn = asks.at(-1)!;
    c.addImage('data:,', drawn.box!.w, drawn.box!.h, drawn.at.x, drawn.at.y, undefined, true);
    const boxed = c.scene.shapes().at(-1)!;
    const g = boxed.geometry as ImageGeometry;
    assert.ok(g.constrained, "the box is the user's");
    assert.deepEqual([g.w, g.h], [200, 120]);
    assert.deepEqual(applyTransform(boxed.transform, 0, 0), { x: 100, y: 100 });
    // The picture sits inside it at its own proportions, centred, rather than stretched.
    assert.deepEqual(pictureBox(g, { w: 100, h: 100 }), { x: 40, y: 0, w: 120, h: 120 });
    c.addImage('data:,', 80, 40, 500, 500);
    const tapped = c.scene.shapes().at(-1)!.geometry as ImageGeometry;
    assert.ok(!tapped.constrained);
    assert.deepEqual(pictureBox(tapped, { w: 8, h: 4 }), { x: 0, y: 0, w: 80, h: 40 });
  });

  it('reshapes a drawn box freely, where a picture at its own size keeps its ratio', () => {
    const { c } = picking();
    c.addImage('data:,', 200, 120, 200, 160, undefined, true);
    const boxed = c.scene.shapes().at(-1)!.id;
    c.addImage('data:,', 200, 120, 600, 160);
    const own = c.scene.shapes().at(-1)!.id;
    c.setTool('select');
    // Grab each one's bottom-right corner and widen x alone.
    const widen = (id: string, corner: Point) => {
      c.select(id);
      c.pointerDown(corner);
      c.pointerMove({ x: corner.x + 200, y: corner.y });
      c.pointerUp({ x: corner.x + 200, y: corner.y });
      return decompose(c.scene.get(id)!.transform);
    };
    const drawn = widen(boxed, { x: 300, y: 220 });
    assert.ok(Math.abs(drawn.scaleX - 2) < 1e-6, 'x followed the corner');
    assert.ok(Math.abs(drawn.scaleY - 1) < 1e-6, 'and y stayed, so the box is an area');
    const kept = widen(own, { x: 700, y: 220 });
    assert.ok(Math.abs(kept.scaleX - kept.scaleY) < 1e-6, "the picture's own box keeps its ratio");
  });

  it("keeps the picture's proportions when the box it sits in is reshaped", () => {
    const { c } = picking();
    // A 200x120 drawn box holding a square picture: 120x120, centred, 40 in from each side.
    c.addImage('data:,', 200, 120, 200, 160, undefined, true);
    const id = c.scene.shapes().at(-1)!.id;
    const square = { w: 100, h: 100 };
    const before = pictureLayout(c.scene.get(id)!, square).box;
    assert.deepEqual(before, { x: 40, y: 0, w: 120, h: 120 });
    // Widen it by half again on x alone. The area grows; what is in it does not squash.
    c.setTool('select');
    c.select(id);
    c.pointerDown({ x: 300, y: 220 });
    c.pointerMove({ x: 400, y: 220 });
    c.pointerUp({ x: 400, y: 220 });
    const { pose, box } = pictureLayout(c.scene.get(id)!, square);
    assert.ok(Math.abs(box.w - box.h) < 1e-6, 'the picture is still square');
    assert.deepEqual(decompose(pose).scaleX, decompose(pose).scaleY);
    // Drawn in the page at the size it was, and still centred in the wider box.
    const tl = applyTransform(pose, box.x, box.y);
    const br = applyTransform(pose, box.x + box.w, box.y + box.h);
    assert.ok(Math.abs(br.x - tl.x - 120) < 1e-6, 'the same width on the page');
    assert.ok(Math.abs(tl.x - 100 - (300 - 120) / 2) < 1e-6, 'centred in the 300-wide area');
  });

  it('takes hold of a picture it finds under the press rather than placing another', () => {
    const { c, asks } = picking();
    c.addImage('data:,', 200, 120, 200, 160);
    const id = c.scene.shapes().at(-1)!.id;
    c.setTool('image');
    c.pointerDown({ x: 200, y: 160 });
    c.pointerMove({ x: 240, y: 160 });
    c.pointerUp({ x: 240, y: 160 });
    assert.deepEqual(asks, [], 'no picker for a press that landed on a picture');
    assert.equal(decompose(c.scene.get(id)!.transform).x, 140, 'it moved instead');
  });
});

describe('the ruler: an aid on the surface, not a member of the drawing', () => {
  /** Drag a ruler out along x: 200 long from (100,100), so its box is (100,100)-(300,122). */
  function ruler(c: Controller): Shape {
    c.setTool('ruler');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 100 });
    c.pointerUp({ x: 300, y: 100 });
    return c.scene.transients().at(-1)!;
  }

  /** A page point on that ruler's unit tag. */
  function unitAt(c: Controller, shape: Shape): Point {
    const f = rulerFrame(c.scene.resolvedShape(shape.id) ?? shape)!;
    const [tl, , br] = rulerUnitTag(f)!.corners;
    return { x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 };
  }

  it('is placed by dragging the edge it measures with, and joins no drawing', () => {
    const c = solo();
    const r = ruler(c);
    assert.equal(r.type, 'ruler');
    const g = r.geometry as RulerGeometry;
    assert.ok(Math.abs(g.w - 200) < 1e-6, 'as long as the drag');
    assert.equal(g.h, RULER_PLACED_DEPTH, 'and as deep as the tool lays them down');
    assert.equal(rulerMetrics(g.h).labels, true, 'which is shallow, but never so shallow that the scale loses its numbers');
    assert.deepEqual(c.scene.shapes(), [], 'nothing was added to the drawing');
    assert.equal(c.isEmpty(), true, 'so closing the palette has nothing to ask about');
  });

  it('lies along the drag, so it is placed at the angle it is to measure', () => {
    const c = solo();
    c.setTool('ruler');
    c.pointerDown({ x: 0, y: 0 });
    c.pointerMove({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    const f = rulerFrame(c.scene.resolvedTransients().at(-1)!)!;
    assert.ok(Math.abs(f.angle - Math.PI / 4) < 1e-9, 'turned to the drag');
    assert.ok(Math.abs(f.len - Math.hypot(100, 100)) < 1e-6, 'and as long as it');
  });

  it('is told to nobody, however it is placed, moved, turned or taken away', () => {
    const ops: OpBatch[] = [];
    const provisional: unknown[] = [];
    const transforms: unknown[] = [];
    const c = solo({
      emitOps: (b) => ops.push(b),
      emitProvisional: (p) => provisional.push(p),
      emitTransform: (f) => transforms.push(f),
    });
    const r = ruler(c);
    c.setTool('select');
    c.select(r.id);
    // Move it by the body, off the pivot dot so the press moves rather than pivots.
    c.pointerDown({ x: 150, y: 110 });
    c.pointerMove({ x: 180, y: 130 });
    c.pointerUp({ x: 180, y: 130 });
    // Turn it, and change its unit.
    armPivot(c);
    const ring = onRing(c);
    c.pointerDown(ring);
    c.pointerMove({ x: ring.x, y: ring.y + 40 });
    c.pointerUp({ x: ring.x, y: ring.y + 40 });
    c.pointerDown(unitAt(c, c.scene.transients().at(-1)!));
    c.pointerUp(unitAt(c, c.scene.transients().at(-1)!));
    c.erase(c.getSelectedIds());
    assert.deepEqual(ops.flat(), [], 'not one op left this device');
    assert.deepEqual(provisional, [], 'and no live frame either');
    assert.deepEqual(transforms, []);
  });

  it("leaves a peer's screen bare while it is drawn on this one", () => {
    const { a, b } = pair();
    ruler(a);
    assert.deepEqual(b.scene.transients(), [], 'the peer has no ruler');
    assert.deepEqual(b.scene.shapes(), []);
  });

  it("is in no document, no annotation export and no undo of somebody else's", () => {
    const c = solo();
    ruler(c);
    assert.deepEqual(c.toDocument().shapes, [], 'a saved drawing carries no aid');
    assert.deepEqual(exportAnnotations(c.scene).annotations, [], 'and neither does an export');
  });

  it('is taken hold of and transformed like any other placement', () => {
    const c = solo();
    const r = ruler(c);
    c.setTool('select');
    c.select(r.id);
    assert.deepEqual(c.getSelectedIds(), [r.id], 'the handles are around it');
    assert.ok(c.liveLayer().selection, 'with a frame on screen');
    c.pointerDown({ x: 150, y: 110 });
    c.pointerMove({ x: 250, y: 110 });
    c.pointerUp({ x: 250, y: 110 });
    const moved = c.scene.resolvedShape(r.id)!;
    assert.ok(Math.abs(applyTransform(moved.transform, 0, 0).x - 200) < 1e-6, 'and it went where it was dragged');
  });

  it('changes its unit at the chip beside its zero, with the straightedge never picked up', () => {
    const c = solo({ sourcePixels: () => ({ perUnit: 2, scale: 2 }) });
    const r = ruler(c);
    assert.equal(rulerUnit(r.geometry), 'px', 'a ruler opens marked in pixels');
    // A placement lands selected; let go of it, so the press is only the chip's.
    c.deselect();
    const press = () => {
      const at = unitAt(c, c.scene.resolvedShape(r.id)!);
      c.pointerDown(at);
      c.pointerUp(at);
      return rulerUnit(c.scene.get(r.id)!.geometry);
    };
    assert.equal(press(), 'pt', 'pixels to points, this surface knowing the difference');
    assert.deepEqual(c.getSelectedIds(), [], 'without taking hold of the straightedge');
    assert.equal(press(), 'pct');
    assert.equal(press(), 'px', 'and round again');
  });

  it('walks only the units this surface can put a number to', () => {
    // Nothing said about pixels, so percent is all a ruler here can honestly read.
    const c = solo();
    const r = ruler(c);
    c.deselect();
    const at = unitAt(c, r);
    c.pointerDown(at);
    c.pointerUp(at);
    assert.equal(rulerUnit(c.scene.get(r.id)!.geometry), 'pct');
    const again = unitAt(c, c.scene.resolvedShape(r.id)!);
    c.pointerDown(again);
    c.pointerUp(again);
    assert.equal(rulerUnit(c.scene.get(r.id)!.geometry), 'pct', 'and there is nowhere else to go');
  });

  it('opens every new ruler in pixels, whatever the last one was changed to', () => {
    const c = solo({ sourcePixels: () => ({ perUnit: 1, scale: 1 }) });
    const r = ruler(c);
    c.deselect();
    const at = unitAt(c, r);
    c.pointerDown(at);
    c.pointerUp(at);
    assert.equal(rulerUnit(c.scene.get(r.id)!.geometry), 'pct');
    c.setTool('ruler');
    c.pointerDown({ x: 100, y: 400 });
    c.pointerMove({ x: 300, y: 400 });
    c.pointerUp({ x: 300, y: 400 });
    assert.equal(rulerUnit(c.scene.transients().at(-1)!.geometry), 'px');
  });

  it('takes the unit back on an undo, and the ruler on the next one', () => {
    const c = solo();
    const r = ruler(c);
    const at = unitAt(c, r);
    c.pointerDown(at);
    c.pointerUp(at);
    assert.notEqual(rulerUnit(c.scene.get(r.id)!.geometry), 'px');
    c.undo();
    assert.equal(rulerUnit(c.scene.get(r.id)!.geometry), 'px');
    c.undo();
    assert.deepEqual(c.scene.transients(), [], 'and the straightedge is gone');
    c.redo();
    assert.equal(c.scene.transients().length, 1, 'redo puts it back');
  });

  it('rides the live layer, over the ink rather than in it', () => {
    const c = solo({ sourcePixels: () => ({ perUnit: 3, scale: 2 }) });
    const r = ruler(c);
    const live = c.liveLayer();
    assert.deepEqual(
      live.rulers?.map((s) => s.id),
      [r.id],
      'the transient layer paints it',
    );
    assert.equal(live.draft, null, 'a ruler under the pointer is not a draft shape');
    assert.deepEqual(live.rulerSource, { perUnit: 3, scale: 2 }, 'with what the surface measures');
  });

  it('says nothing about pixels where the surface cannot', () => {
    const c = solo();
    ruler(c);
    assert.equal(c.liveLayer().rulerSource, null);
  });

  it('turns about its zero, that being the end it measures from', () => {
    const c = solo();
    ruler(c);
    // Local (0,0) rather than the middle of the box: the ruler was dragged from (100,100).
    assert.deepEqual(c.liveLayer().selection?.pivot, { x: 100, y: 100 });
  });

  it('steps both its sizes under Shift rather than keeping a ratio nobody wants', () => {
    const c = solo({ sourcePixels: () => ({ perUnit: 1, scale: 1 }) });
    const r = ruler(c);
    c.setTool('select');
    c.select(r.id);
    // Grab the far corner of the 200x22 box at (300,122) and pull it well out of ratio.
    const drag = (snap: boolean) => {
      c.pointerDown({ x: 300, y: 122 });
      c.pointerMove({ x: 361, y: 200 }, { aspect: snap });
      c.pointerUp({ x: 361, y: 200 });
      const d = decompose(c.scene.get(r.id)!.transform);
      return { len: 200 * d.scaleX, depth: RULER_PLACED_DEPTH * d.scaleY };
    };
    const free = drag(false);
    assert.ok(Math.abs(free.len - 261) < 1e-6, 'free, the corner goes where the pointer is');
    assert.ok(Math.abs(free.depth - 100) < 1e-6);
    c.undo();
    const snapped = drag(true);
    // Half a minor tick is 2.5 units here, so 261 lands on 260; the depth step is 11, so
    // 100 lands on 99.
    assert.ok(Math.abs(snapped.len - 260) < 1e-6, `length snapped, got ${snapped.len}`);
    assert.ok(Math.abs(snapped.depth - 99) < 1e-6, `depth snapped, got ${snapped.depth}`);
    assert.ok(
      Math.abs(snapped.len / 200 - snapped.depth / RULER_PLACED_DEPTH) > 0.5,
      'and the two axes were free of each other, which an aspect lock is not',
    );
  });

  it('is swept away with everything else by Clear', () => {
    const c = solo();
    ruler(c);
    c.clear();
    assert.deepEqual(c.scene.transients(), []);
  });
});

describe('Controller merged samples', () => {
  it('keeps the samples a browser merged into a move, and streams once a move', () => {
    let frames = 0;
    const c = new Controller({
      author: 'a',
      emitOps: () => {},
      onChange: () => {},
      emitProvisional: () => frames++,
    });
    c.setTool('pen');
    c.pointerDown({ x: 10, y: 10, p: 0.5 });
    c.pointerMove({ x: 40, y: 12, p: 0.5 }, undefined, [
      { x: 20, y: 30, p: 0.5 },
      { x: 30, y: 5, p: 0.5 },
    ]);
    c.pointerMove({ x: 60, y: 20, p: 0.5 }, undefined, [{ x: 50, y: 40, p: 0.5 }]);
    assert.equal(frames, 2, 'one frame for each move, however many samples it carried');
    c.pointerUp({ x: 60, y: 20, p: 0.5 });
    const [stroke] = c.scene.shapes();
    const xs = fromStrokePoints((stroke!.geometry as StrokeGeometry).points).map((p) => p.x);
    assert.deepEqual(xs.slice(0, 6), [10, 20, 30, 40, 50, 60], 'every sample, in order');
  });
});
