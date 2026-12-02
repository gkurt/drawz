import { describe, it } from 'bun:test';
// The Highlighter over the drawing's own writing: a band on a text node covers exactly the
// characters the sweep crossed. Without a canvas every glyph is half the font size wide, so
// at 20 a glyph is 10 units and a line 24.
import assert from 'node:assert/strict';
import { Controller, type ControllerHooks } from './controller.ts';
import { ANCHOR_INHERITANCE, type FramePose, GROUP_INHERITANCE } from './model/frames.ts';
import type { TextRun } from './model/highlight.ts';
import { fromTRS, translation } from './model/matrix.ts';
import { DEFAULT_STYLE, type HighlightGeometry, type Point, type Shape, type Transform } from './model/shapes.ts';
import { obbCorners } from './render/geometry.ts';
import { textBox } from './render/measure.ts';
import { boxOn, textRows } from './render/text-range.ts';

const SIZE = 20;
const GLYPH = 10;
const LINE = 24;

function highlighter(hooks: Partial<ControllerHooks> = {}): Controller {
  const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, ...hooks });
  c.setTool('highlighter');
  return c;
}

/** A text node from a peer, so it can wear any transform and sit on any frame. */
function write(
  c: Controller,
  text: string,
  transform: Transform = translation(100, 100),
  parentId: string | null = null,
  inheritance = GROUP_INHERITANCE,
): string {
  const id = `b:${text.length}:${transform.join(',')}`;
  c.applyRemoteOps([
    {
      id,
      stamp: c.tick(),
      fields: {
        type: 'text',
        transform,
        geometry: { text, ...textBox(text, SIZE) },
        style: { ...DEFAULT_STYLE, fontSize: SIZE },
        z: 'a0',
        parentId,
        transformInheritance: inheritance,
        deleted: false,
      },
    },
  ]);
  return id;
}

function sweep(c: Controller, a: Point, b: Point, steps = 6): void {
  c.pointerDown(a);
  for (let i = 1; i <= steps; i++) c.pointerMove({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps });

  c.pointerUp(b);
}

const bands = (c: Controller): Shape[] =>
  c.scene
    .resolvedShapes()
    .filter((s) => s.type === 'highlight')
    .sort((p, q) => {
      const dy = p.transform[5] - q.transform[5];
      return dy !== 0 && !Number.isNaN(dy) ? dy : p.transform[4] - q.transform[4];
    });

const boxOf = (s: Shape) => {
  const g = s.geometry as HighlightGeometry;
  return { x: s.transform[4], y: s.transform[5], w: g.w, h: g.h };
};

const marked = (s: Shape) => (s.geometry as HighlightGeometry).marked;

const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;

describe('the Highlighter over a text node', () => {
  it('bands exactly the characters dragged across, on a surface that cannot read', () => {
    const c = highlighter();
    write(c, 'hello world');
    // From a little into the "e" to past the middle of the "o": "ello".
    sweep(c, { x: 113, y: 110 }, { x: 147, y: 113 });
    const [band, ...rest] = bands(c);
    assert.equal(rest.length, 0);
    assert(band);
    assert.deepEqual(boxOf(band), { x: 100 + GLYPH, y: 100, w: GLYPH * 4, h: LINE });
    assert.equal(marked(band), 'ello');
  });

  it('takes a glyph once more than half of it is crossed, the way a selection does', () => {
    const c = highlighter();
    write(c, 'hello world');
    // Short of the middle of the "o", and starting past the middle of the "h".
    sweep(c, { x: 106, y: 110 }, { x: 144, y: 110 });
    const [band] = bands(c);
    assert(band);
    assert.equal(marked(band), 'ell');
  });

  it('covers whole lines between the two ends of a sweep down the node', () => {
    const c = highlighter();
    write(c, 'one\ntwo\nthree');
    // From inside the "n" of the first line to past the middle of the "r" of the third.
    sweep(c, { x: 112, y: 110 }, { x: 126, y: 100 + LINE * 2 + 10 });
    const laid = bands(c);
    assert.deepEqual(laid.map(boxOf), [
      { x: 110, y: 100, w: GLYPH * 2, h: LINE },
      { x: 100, y: 100 + LINE, w: GLYPH * 3, h: LINE },
      { x: 100, y: 100 + LINE * 2, w: GLYPH * 3, h: LINE },
    ]);
    assert.deepEqual(laid.map(marked), ['ne', 'two', 'thr']);
  });

  it('marks the same characters swept backwards', () => {
    const c = highlighter();
    write(c, 'one\ntwo\nthree');
    sweep(c, { x: 126, y: 100 + LINE * 2 + 10 }, { x: 112, y: 110 });
    assert.deepEqual(bands(c).map(marked), ['ne', 'two', 'thr']);
  });

  it("reaches a tab's stop, the way the writing is painted", () => {
    // a b, then the tab out to the stop at 40, then c d.
    const c = highlighter();
    write(c, 'ab\tcd');
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    const [band] = bands(c);
    assert(band);
    assert.deepEqual(boxOf(band), { x: 100, y: 100, w: 50, h: LINE });
    assert.equal(marked(band), 'ab\tc');
  });

  it('covers the whole tab when the sweep starts in its first half', () => {
    const c = highlighter();
    write(c, 'ab\tcd');
    sweep(c, { x: 125, y: 110 }, { x: 159, y: 110 });
    const [band] = bands(c);
    assert(band);
    assert.deepEqual(boxOf(band), { x: 120, y: 100, w: 40, h: LINE });
    // The words it covers, not the space before them.
    assert.equal(marked(band), 'cd');
  });

  it('lays the band along a turned node, turned with it', () => {
    const c = highlighter();
    const pose = fromTRS(300, 100, 1, 1, Math.PI / 2);
    write(c, 'hello', pose);
    // Along the node's own line, which runs down the page: local x is page y.
    sweep(c, { x: 288, y: 112 }, { x: 288, y: 147 });
    const [band] = bands(c);
    assert(band);
    const corners = obbCorners(band);
    const expected: Point[] = [
      [GLYPH, 0],
      [GLYPH * 5, 0],
      [GLYPH * 5, LINE],
      [GLYPH, LINE],
    ].map(([x, y]) => ({ x: 300 - y!, y: 100 + x! }));
    corners.forEach((p, i) => assert(near(p, expected[i]!), `corner ${i}`));
    assert.equal(marked(band), 'ello');
  });

  it('scales the band with a scaled node', () => {
    const c = highlighter();
    write(c, 'hello', fromTRS(100, 100, 2, 2, 0));
    sweep(c, { x: 125, y: 120 }, { x: 195, y: 120 });
    const [band] = bands(c);
    assert(band);
    assert.deepEqual(band.transform, [2, 0, 0, 2, 120, 100]);
    const { w, h } = band.geometry as HighlightGeometry;
    assert.deepEqual({ w, h }, { w: GLYPH * 4, h: LINE });
  });

  it('joins a band of its colour already on the line', () => {
    const c = highlighter();
    write(c, 'hello world');
    sweep(c, { x: 101, y: 110 }, { x: 116, y: 110 });
    sweep(c, { x: 121, y: 110 }, { x: 146, y: 110 });
    const laid = bands(c);
    assert.equal(laid.length, 1);
    assert.deepEqual(boxOf(laid[0]!), { x: 100, y: 100, w: GLYPH * 5, h: LINE });
    assert.equal(marked(laid[0]!), 'hello');
    c.undo();
    assert.equal(bands(c).length, 2, 'one undo hands the first band back');
  });

  it('marks nothing for a tap', () => {
    const c = highlighter();
    write(c, 'hello');
    sweep(c, { x: 112, y: 110 }, { x: 112, y: 110 });
    assert.equal(bands(c).length, 0);
  });

  it("outranks the picture's writing under the node", () => {
    const asked: Point[] = [];
    const picture: TextRun = {
      rect: { x: 0, y: 95, w: 1000, h: 34 },
      axis: 'x',
      line: true,
      lines: [{ x: 0, y: 95, w: 1000, h: 34 }],
      lineIndex: 0,
    };
    const c = highlighter({
      readTextRun: (from) => {
        asked.push(from);
        return Promise.resolve(picture);
      },
    });
    write(c, 'hello world');
    sweep(c, { x: 113, y: 110 }, { x: 147, y: 110 });
    const [band, ...rest] = bands(c);
    assert.equal(rest.length, 0);
    assert(band);
    assert.equal(marked(band), 'ello');
    assert.deepEqual(asked, [], 'the surface is never asked about writing the drawing has');
  });

  it('outlines the line a press would band, on the live layer every surface paints', () => {
    const c = highlighter();
    write(c, 'one\ntwo');
    c.aimBand({ x: 110, y: 100 + LINE + 5 });
    const aim = c.liveLayer().bandAim;
    assert(aim);
    assert.deepEqual(aim, [
      { x: 100, y: 100 + LINE },
      { x: 130, y: 100 + LINE },
      { x: 130, y: 100 + LINE * 2 },
      { x: 100, y: 100 + LINE * 2 },
    ]);
    assert.equal(c.bandAim(), null, "the picture's own outline is not drawn for it");
    c.aimBand({ x: 600, y: 600 });
    assert.equal(c.liveLayer().bandAim, null);
  });
});

/** Where `band` sits on text node `text`'s writing, in the node's layout units. */
function onWriting(c: Controller, text: string, band: string) {
  const node = c.scene.resolvedShape(text)!;
  const box = boxOn(textRows(node).pose, c.scene.resolvedShape(band)!);
  assert(box, 'the band is upright on the writing');
  return Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]));
}

/** Turn the selection a quarter turn on its ring. */
function quarterTurn(c: Controller): void {
  const sel = c.liveLayer().selection!;
  const { r, at } = sel.spin!;
  const pivot = sel.pivot!;
  const on = (a: number) => ({ x: pivot.x + Math.cos(a) * r, y: pivot.y + Math.sin(a) * r });
  c.pointerDown(on(at));
  c.pointerMove(on(at + Math.PI / 4));
  c.pointerMove(on(at + Math.PI / 2));
  c.pointerUp(on(at + Math.PI / 2));
}

describe('a band on a text node belongs to the node', () => {
  it('groups a node on its own with its band, and a second band joins the group', () => {
    const c = highlighter();
    const text = write(c, 'one\ntwo');
    sweep(c, { x: 101, y: 110 }, { x: 126, y: 110 });
    const [first] = bands(c);
    assert(first);
    const group = c.scene.get(text)!.parentId;
    assert(group, 'the node is grouped');
    assert.deepEqual(c.scene.groupOf(text)?.sort(), [first.id, text].sort());
    // The node did not move for it.
    assert.deepEqual(c.scene.resolvedShape(text)!.transform, [1, 0, 0, 1, 100, 100]);
    sweep(c, { x: 101, y: 100 + LINE + 10 }, { x: 126, y: 100 + LINE + 10 });
    const second = bands(c).find((s) => s.id !== first.id)!;
    assert.equal(c.scene.get(second.id)!.parentId, group, 'into the same group, no new one');
    assert.equal(c.scene.groupOf(text)?.length, 3);
  });

  it('is carried when the node is moved', () => {
    const c = highlighter();
    const text = write(c, 'hello world');
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    const band = bands(c)[0]!.id;
    const before = onWriting(c, text, band);
    c.setTool('select');
    // On the writing past the band: a press there takes the node, and the node is its group.
    c.pointerDown({ x: 185, y: 110 });
    c.pointerMove({ x: 225, y: 150 });
    c.pointerUp({ x: 225, y: 150 });
    assert.deepEqual(c.scene.resolvedShape(text)!.transform.slice(4), [140, 140]);
    assert.deepEqual(onWriting(c, text, band), before);
  });

  it('turns and scales with the node', () => {
    const c = highlighter();
    const text = write(c, 'hello world');
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    const band = bands(c)[0]!.id;
    const before = onWriting(c, text, band);
    c.setTool('select');
    c.pointerDown({ x: 185, y: 110 });
    c.pointerUp({ x: 185, y: 110 });
    quarterTurn(c);
    const turned = c.scene.resolvedShape(text)!.transform;
    assert(Math.abs(turned[1] - 1) < 1e-6, 'the node turned a quarter');
    assert.deepEqual(onWriting(c, text, band), before);
    // A group frame scaled carries both alike.
    const group = c.scene.get(text)!.parentId!;
    const pose: FramePose = { ...c.scene.getFrame(group)!.pose, scaleX: 2, scaleY: 2 };
    c.updateReferenceFrame(group, pose);
    assert.deepEqual(onWriting(c, text, band), before);
  });

  it('goes with one undo, which leaves the node where and as it was', () => {
    const c = highlighter();
    const text = write(c, 'hello');
    const was = c.scene.get(text)!;
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    c.undo();
    assert.equal(bands(c).length, 0);
    const now = c.scene.get(text)!;
    assert.equal(now.parentId, null);
    assert.deepEqual(now.transform, was.transform);
    c.redo();
    assert.equal(bands(c).length, 1);
    assert.equal(c.scene.groupOf(text)?.length, 2);
  });

  it('is deleted with the node, and comes back with it', () => {
    const c = highlighter();
    const text = write(c, 'hello world');
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    c.erase([text]);
    assert.equal(bands(c).length, 0);
    c.undo();
    assert.equal(bands(c).length, 1);
    // The Deleter on the writing past the band takes the band too.
    c.setTool('deleter');
    c.pointerDown({ x: 185, y: 110 });
    c.pointerUp({ x: 185, y: 110 });
    assert.equal(c.scene.get(text), null);
    assert.equal(bands(c).length, 0);
    c.undo();
    assert.equal(bands(c).length, 1);
  });

  it('groups a node on a window with its band on that window, which carries the pair', () => {
    const c = highlighter();
    c.applyRemoteOps([
      {
        kind: 'frame',
        id: 'b:frame:1',
        stamp: c.tick(),
        fields: {
          pose: { x: 50, y: 50, scaleX: 1, scaleY: 1, rotation: 0 },
          size: { w: 400, h: 300 },
          pivot: { x: 0, y: 0 },
          target: { kind: 'window', id: 'w' },
          deleted: false,
        },
      },
    ]);
    const text = write(c, 'hello world', translation(50, 50), 'b:frame:1', ANCHOR_INHERITANCE);
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    const [band] = bands(c);
    assert(band);
    const group = c.scene.get(text)!.parentId!;
    assert.notEqual(group, 'b:frame:1', 'the node went into a group');
    assert.equal(c.scene.get(band.id)!.parentId, group);
    assert.deepEqual(c.scene.frameParentOf(group), { id: 'b:frame:1', inheritance: ANCHOR_INHERITANCE });
    assert.deepEqual(
      c.boundTargets().map((b) => b.frameId),
      ['b:frame:1'],
      'the window is still followed',
    );
    assert.deepEqual(boxOf(band), { x: 100, y: 100, w: GLYPH * 5, h: LINE });
    assert.deepEqual(c.scene.resolvedShape(text)!.transform.slice(4), [100, 100], 'the node did not move');
    // The node moved within the window carries the band.
    c.setTool('select');
    c.pointerDown({ x: 185, y: 110 });
    c.pointerMove({ x: 205, y: 140 });
    c.pointerUp({ x: 205, y: 140 });
    assert.deepEqual(c.scene.resolvedShape(text)!.transform.slice(4), [120, 130]);
    assert.deepEqual(onWriting(c, text, band.id), { x: 0, y: 0, w: GLYPH * 5, h: LINE });
    // And the window carries both.
    c.updateReferenceFrame('b:frame:1', { x: 80, y: 70, scaleX: 1, scaleY: 1, rotation: 0 });
    assert.deepEqual(c.scene.resolvedShape(text)!.transform.slice(4), [150, 150]);
    assert.deepEqual(onWriting(c, text, band.id), { x: 0, y: 0, w: GLYPH * 5, h: LINE });
    c.erase([text]);
    assert.equal(bands(c).length, 0, 'and it goes with the node');
  });

  it('takes the band away with one undo, leaving the node on its window as it was', () => {
    const c = highlighter();
    c.applyRemoteOps([
      {
        kind: 'frame',
        id: 'b:frame:1',
        stamp: c.tick(),
        fields: {
          pose: { x: 50, y: 50, scaleX: 1, scaleY: 1, rotation: 0 },
          size: { w: 400, h: 300 },
          pivot: { x: 0, y: 0 },
          target: { kind: 'window', id: 'w' },
          deleted: false,
        },
      },
    ]);
    const text = write(c, 'hello', translation(50, 50), 'b:frame:1', ANCHOR_INHERITANCE);
    const was = c.scene.get(text)!;
    sweep(c, { x: 101, y: 110 }, { x: 146, y: 110 });
    c.undo();
    assert.equal(bands(c).length, 0);
    const now = c.scene.get(text)!;
    assert.equal(now.parentId, 'b:frame:1');
    assert.deepEqual(now.transform, was.transform);
    assert.deepEqual(now.transformInheritance, ANCHOR_INHERITANCE);
    c.redo();
    assert.equal(c.scene.groupOf(text)?.length, 2);
  });
});
