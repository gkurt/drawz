import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { erasedAt } from '#src/model/erased.ts';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import type {
  BoxGeometry,
  CounterGeometry,
  ImageGeometry,
  MosaicGeometry,
  Point,
  SegmentGeometry,
  StrokeGeometry,
} from '#src/model/shapes.ts';
import { fromStrokePoints } from '#src/model/shapes.ts';
import { pagePoints } from '#src/render/geometry.ts';
import { ImageCache } from '#src/render/images.ts';
import type { OpBatch } from '#src/sync/ops.ts';

function solo(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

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

/** A horizontal pen stroke from `x0` to `x1` at `y`. */
function stroke(c: Controller, x0: number, x1: number, y: number): string {
  c.setTool('pen');
  c.pointerDown({ x: x0, y });
  for (let x = x0 + 10; x < x1; x += 10) c.pointerMove({ x, y, p: 0.5 });
  c.pointerUp({ x: x1, y });
  const shapes = c.scene.shapes();
  return shapes[shapes.length - 1]!.id;
}

function drag(c: Controller, tool: 'rect' | 'ellipse' | 'arrow' | 'line' | 'spotlight' | 'magnifier', a: Point, b: Point): string {
  c.setTool(tool);
  c.pointerDown(a);
  c.pointerMove(b);
  c.pointerUp(b);
  const shapes = c.scene.shapes();
  return shapes[shapes.length - 1]!.id;
}

/** Sweep the eraser along a path with the default size (radius 8). */
function erase(c: Controller, path: Point[]): void {
  c.setTool('eraser');
  c.pointerDown(path[0]!);
  for (const p of path.slice(1)) c.pointerMove(p);
  c.pointerUp(path[path.length - 1]!);
}

const strokes = (c: Controller) => c.scene.shapes().filter((s) => s.type === 'stroke');

describe('the Eraser on a stroke', () => {
  it('splits it into two pieces and tombstones the original, as one undo entry', () => {
    const c = solo();
    const id = stroke(c, 0, 200, 100);
    erase(c, [
      { x: 100, y: 80 },
      { x: 100, y: 120 },
    ]);
    const left = strokes(c);
    assert.equal(left.length, 2);
    assert.ok(
      left.every((s) => s.id !== id),
      'the original is gone',
    );
    assert.equal(c.scene.get(id), null, 'no longer live');
    assert.ok(
      c.scene.creationOrder().some((r) => r.id === id),
      'tombstoned, not dropped',
    );
    const xs = left.map((s) => pagePoints(s).map((p) => p.x));
    assert.ok(Math.max(...xs[0]!) < 100 && Math.min(...xs[1]!) > 100, 'one piece each side of the sweep');
    assert.ok(Math.max(...xs[0]!) <= 92 + 1e-6 && Math.min(...xs[1]!) >= 108 - 1e-6, "cut at the disc's edge or further");
    assert.ok(
      left.every((s) => s.style.color === '#C8102E' && s.style.size === 4),
      "pieces wear the stroke's style",
    );

    c.undo();
    assert.equal(strokes(c).length, 1, 'one undo brings the whole stroke back');
    assert.equal(strokes(c)[0]!.id, id);
    c.redo();
    assert.equal(strokes(c).length, 2);
  });

  it('writes nothing while the hand is down, and shows the pieces meanwhile', () => {
    const emitted: OpBatch[] = [];
    const c = new Controller({ author: 'a', emitOps: (b) => emitted.push(b), onChange: () => {} });
    stroke(c, 0, 200, 100);
    const before = emitted.length;
    c.setTool('eraser');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 100, y: 110 });
    assert.equal(emitted.length, before, 'nothing on the wire mid-gesture');
    assert.equal(c.shapesForRender().length, 2, 'the render shows two pieces already');
    assert.ok(c.liveLayer().eraser!.r > 6, "the indicator is the eraser's own reach");
    c.pointerUp({ x: 100, y: 110 });
    assert.equal(emitted.length, before + 1, 'one batch on release');
    assert.equal(emitted[before]!.length, 3, 'a tombstone and two pieces');
  });

  it('Escape drops the gesture with nothing written', () => {
    const c = solo();
    const id = stroke(c, 0, 200, 100);
    c.setTool('eraser');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 100, y: 110 });
    c.cancelStroke();
    assert.deepEqual(
      strokes(c).map((s) => s.id),
      [id],
    );
    assert.equal(c.canUndo(), true, 'only the stroke itself is undoable');
    c.undo();
    assert.equal(strokes(c).length, 0);
  });

  it('a sweep that covers the whole stroke leaves nothing', () => {
    const c = solo();
    stroke(c, 0, 50, 100);
    erase(c, [
      { x: -10, y: 100 },
      { x: 60, y: 100 },
    ]);
    assert.equal(strokes(c).length, 0);
  });

  it('carves a stroke inside a frame where it is drawn, and the pieces stay in the frame', () => {
    const c = solo();
    const id = stroke(c, 0, 100, 50);
    // Attaching keeps the ink where it is on the page; its stored transform becomes frame-local.
    const f = c.addReferenceFrame({ w: 100, h: 100 }, { x: 0, y: 0 }, { x: 200, y: 200, scaleX: 2, scaleY: 2, rotation: 0 });
    c.attachToReferenceFrame([id], f, GROUP_INHERITANCE);
    erase(c, [
      { x: 50, y: 40 },
      { x: 50, y: 60 },
    ]);
    const pieces = strokes(c);
    assert.equal(pieces.length, 2);
    assert.ok(
      pieces.every((s) => s.parentId === f),
      'still attached',
    );
    const page = pieces.map((s) => pagePoints(c.scene.resolvedShape(s.id)!));
    assert.ok(Math.max(...page[0]!.map((p) => p.x)) < 50 && Math.min(...page[1]!.map((p) => p.x)) > 50, 'cut where it was drawn');
    assert.ok(
      page.every((pts) => pts.every((p) => Math.abs(p.y - 50) < 1e-6)),
      'still on the page where it was',
    );
    // Moving the frame moves the pieces with it.
    c.updateReferenceFrame(f, { x: 300, y: 200, scaleX: 2, scaleY: 2, rotation: 0 });
    const moved = pagePoints(c.scene.resolvedShape(pieces[0]!.id)!);
    assert.ok(Math.abs(moved[0]!.x - (page[0]![0]!.x + 100)) < 1e-6, 'the piece rode the frame');
  });

  it('converges on a peer', () => {
    const { a, b } = pair();
    stroke(a, 0, 200, 100);
    erase(a, [
      { x: 100, y: 90 },
      { x: 100, y: 110 },
    ]);
    assert.deepEqual(
      b.scene
        .shapes()
        .map((s) => s.id)
        .sort(),
      a.scene
        .shapes()
        .map((s) => s.id)
        .sort(),
    );
  });
});

describe('the Eraser on outlines', () => {
  it("cuts a rectangle's edge under the same id", () => {
    const c = solo();
    const id = drag(c, 'rect', { x: 100, y: 100 }, { x: 300, y: 200 });
    erase(c, [
      { x: 200, y: 90 },
      { x: 200, y: 110 },
    ]);
    const shape = c.scene.get(id)!;
    assert.equal(shape.deleted, false, 'the rectangle is still the rectangle');
    const cuts = (shape.geometry as BoxGeometry).cuts!;
    assert.equal(cuts.length, 1);
    assert.ok(cuts[0]![0] > 0.1 && cuts[0]![1] < 0.15, 'a span of the top edge');
    assert.equal(c.scene.shapes().length, 1);
    c.undo();
    assert.equal((c.scene.get(id)!.geometry as BoxGeometry).cuts, undefined, 'undo takes the cuts back off');
  });

  it('a second sweep adds to the cuts', () => {
    const c = solo();
    const id = drag(c, 'rect', { x: 100, y: 100 }, { x: 300, y: 200 });
    erase(c, [{ x: 200, y: 100 }]);
    erase(c, [{ x: 300, y: 150 }]);
    assert.equal((c.scene.get(id)!.geometry as BoxGeometry).cuts!.length, 2);
  });

  it("an arrow swept end to end is gone; one erased at the head loses the head's span", () => {
    const c = solo();
    const id = drag(c, 'arrow', { x: 0, y: 100 }, { x: 200, y: 100 });
    erase(c, [{ x: 200, y: 100 }]);
    const cuts = (c.scene.get(id)!.geometry as SegmentGeometry).cuts!;
    assert.equal(cuts.length, 1);
    assert.equal(cuts[0]![1], 1, 'the span reaches the head');
    erase(c, [
      { x: -10, y: 100 },
      { x: 210, y: 100 },
    ]);
    assert.equal(c.scene.get(id), null);
  });

  it('a filled ellipse keeps its fill when the whole outline is erased', () => {
    const c = solo();
    c.setStyle({ fill: '#00ff00' });
    const id = drag(c, 'ellipse', { x: 100, y: 100 }, { x: 140, y: 140 });
    c.setStyle({ size: 32 });
    erase(c, [{ x: 120, y: 120 }]);
    const shape = c.scene.get(id)!;
    assert.equal(shape.deleted, false);
    assert.deepEqual((shape.geometry as BoxGeometry).cuts, [[0, 1]]);
  });

  it('leaves a picture where nothing here can reach its pixels', () => {
    const c = solo();
    c.addImage('data:,x', 100, 100, 150, 150);
    erase(c, [
      { x: 150, y: 150 },
      { x: 250, y: 250 },
    ]);
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['image'],
    );
  });
});

/** A mosaic over `500..600` both ways. */
function mosaic(c: Controller): string {
  c.setTool('mosaic');
  c.pointerDown({ x: 500, y: 500 });
  c.pointerMove({ x: 600, y: 600 });
  c.pointerUp({ x: 600, y: 600 });
  return c.scene.shapes().at(-1)!.id;
}

const trailsOf = (c: Controller, id: string) => (c.scene.get(id)!.geometry as MosaicGeometry).erased ?? [];

describe('the Eraser on a mosaic', () => {
  it('opens it where the disc ran, in fractions of its box, and one undo closes it', () => {
    const c = solo();
    const id = mosaic(c);
    erase(c, [
      { x: 480, y: 550 },
      { x: 620, y: 550 },
    ]);
    const trails = trailsOf(c, id);
    assert.equal(trails.length, 1);
    assert.deepEqual(trails[0]!.points, [
      [-0.2, 0.5],
      [1.2, 0.5],
    ]);
    assert.equal(trails[0]!.rx, 0.08);
    assert.equal(trails[0]!.ry, 0.08);
    assert.ok(erasedAt(trails, 0.5, 0.55) && !erasedAt(trails, 0.5, 0.6));
    c.undo();
    assert.deepEqual(trailsOf(c, id), []);
  });

  it('starts another trail where the eraser left it and came back', () => {
    const c = solo();
    const id = mosaic(c);
    erase(c, [
      { x: 550, y: 520 },
      { x: 550, y: 700 },
      { x: 560, y: 700 },
      { x: 560, y: 560 },
    ]);
    const trails = trailsOf(c, id);
    assert.deepEqual(
      trails.map((t) => t.points),
      [
        [
          [0.5, 0.2],
          [0.5, 2],
        ],
        [
          [0.6, 2],
          [0.6, 0.6],
        ],
      ],
    );
  });

  it('keeps what an earlier gesture opened', () => {
    const c = solo();
    const id = mosaic(c);
    erase(c, [{ x: 550, y: 550 }]);
    erase(c, [{ x: 520, y: 520 }]);
    assert.equal(trailsOf(c, id).length, 2);
  });

  it('deletes one with nothing left standing', () => {
    const c = solo();
    const id = mosaic(c);
    c.setStyle({ size: 40 });
    erase(c, [
      { x: 480, y: 520 },
      { x: 620, y: 520 },
      { x: 620, y: 580 },
      { x: 480, y: 580 },
    ]);
    assert.equal(c.scene.get(id), null);
    c.undo();
    assert.deepEqual(trailsOf(c, id), [], 'one undo brings it back whole');
  });

  it('follows a mosaic flipped on the page', () => {
    const c = solo();
    const id = mosaic(c);
    c.select(id);
    c.flipSelection('x');
    // Mirrored across: the box's own left edge now runs down the right side.
    erase(c, [{ x: 590, y: 550 }]);
    const [u, v] = trailsOf(c, id)[0]!.points[0]!;
    assert.ok(Math.abs(u - 0.1) < 1e-4 && Math.abs(v - 0.5) < 1e-4, `${u},${v}`);
  });

  it('carries the hole to a peer', () => {
    const { a, b } = pair();
    const id = mosaic(a);
    erase(a, [{ x: 550, y: 550 }]);
    assert.deepEqual(trailsOf(b, id), trailsOf(a, id));
    assert.equal(trailsOf(b, id).length, 1);
  });

  it('leaves a locked one alone', () => {
    const c = solo();
    const id = mosaic(c);
    c.select(id);
    c.setLocked(true);
    erase(c, [{ x: 550, y: 550 }]);
    assert.deepEqual(trailsOf(c, id), []);
  });
});

describe('the Eraser on badges and words', () => {
  it('deletes a stamp, a spotlight and a magnifier whole', () => {
    const c = solo();
    c.setTool('stamp');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    drag(c, 'spotlight', { x: 300, y: 100 }, { x: 400, y: 200 });
    drag(c, 'magnifier', { x: 600, y: 100 }, { x: 800, y: 300 });
    assert.deepEqual(
      c.scene
        .shapes()
        .map((s) => s.type)
        .sort(),
      ['magnifier', 'spotlight', 'stamp'],
    );
    erase(c, [{ x: 100, y: 100 }]);
    erase(c, [{ x: 350, y: 150 }]);
    erase(c, [{ x: 800, y: 300 }]);
    assert.deepEqual(c.scene.shapes(), []);
  });

  it('deletes a counter whole and renumbers the rest', () => {
    const c = solo();
    c.addCounter(100, 100);
    c.addCounter(200, 100);
    c.addCounter(300, 100);
    erase(c, [{ x: 200, y: 100 }]);
    const ns = c.scene
      .shapes()
      .map((s) => (s.geometry as CounterGeometry).n)
      .sort((a, b) => a - b);
    assert.deepEqual(ns, [1, 2]);
    c.undo();
    assert.equal(c.scene.shapes().length, 3, 'one undo for the delete and the renumbering');
  });

  it('splits a text node at the erased glyph', () => {
    const c = solo();
    // Without a canvas a glyph is half the font size wide: fontSize 20 puts "hello" at 0..50.
    const id = c.addText(100, 100, 20);
    c.setText(id, 'hello world');
    // The narrowest eraser (radius 2), on the space between the words.
    c.setStyle({ size: 1 });
    erase(c, [{ x: 100 + 55, y: 112 }]);
    const texts = c.scene.shapes().filter((s) => s.type === 'text');
    assert.deepEqual(texts.map((s) => (s.geometry as { text: string }).text).sort(), ['hello', 'world']);
    assert.ok(texts.every((s) => s.id !== id));
    const world = texts.find((s) => (s.geometry as { text: string }).text === 'world')!;
    assert.equal(world.transform[4], 160, 'placed where its first glyph was');
    assert.equal(world.transform[5], 100);
  });
});

describe('the Deleter', () => {
  it('still takes whatever it touches, whole', () => {
    const c = solo();
    const id = stroke(c, 0, 200, 100);
    c.setTool('deleter');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerUp({ x: 100, y: 100 });
    assert.equal(c.scene.get(id), null);
    assert.equal(c.scene.shapes().length, 0);
    assert.equal(c.liveLayer().eraser, null);
  });

  it('keeps its fixed reach as the indicator', () => {
    const c = solo();
    c.setTool('deleter');
    c.pointerDown({ x: 10, y: 10 });
    assert.equal(c.liveLayer().eraser!.r, 6);
    c.pointerUp({ x: 10, y: 10 });
  });
});

describe("a stroke's points", () => {
  it('keep their pressure and timing through a cut', () => {
    const c = solo();
    stroke(c, 0, 200, 100);
    erase(c, [{ x: 100, y: 100 }]);
    for (const s of strokes(c)) {
      const pts = fromStrokePoints((s.geometry as StrokeGeometry).points);
      assert.ok(pts.every((p) => p.p !== undefined && p.t !== undefined));
    }
  });
});

/** A 2D context that remembers what was punched out of it, standing in for a canvas in a test without one. */
class FakeContext {
  globalCompositeOperation = 'source-over';
  punched: { x: number; y: number; r: number }[] = [];
  drawn = 0;
  private path: { x: number; y: number; r: number }[] = [];
  save(): void {}
  restore(): void {
    this.globalCompositeOperation = 'source-over';
  }
  beginPath(): void {
    this.path = [];
  }
  moveTo(): void {}
  arc(x: number, y: number, r: number): void {
    this.path.push({ x, y, r });
  }
  fill(): void {
    if (this.globalCompositeOperation === 'destination-out') this.punched.push(...this.path);
  }
  drawImage(): void {
    this.drawn += 1;
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  readonly ctx = new FakeContext();
  getContext(): FakeContext {
    return this.ctx;
  }
  toDataURL(): string {
    return 'data:image/png;base64,iVBORw0KGgo=';
  }
}

/** Run `body` with a document that hands out fake canvases, and give back every canvas it made. */
async function withDocument(body: () => Promise<void> | void): Promise<FakeCanvas[]> {
  const made: FakeCanvas[] = [];
  const g = globalThis as { document?: unknown };
  const had = g.document;
  g.document = {
    createElement: () => {
      const canvas = new FakeCanvas();
      made.push(canvas);
      return canvas;
    },
  };
  try {
    await body();
  } finally {
    if (had === undefined) delete g.document;
    else g.document = had;
  }
  return made;
}

/** A controller with pictures: a cache whose decoder answers a 200x100 picture for anything, and a keeper that hashes by counting. */
function withPictures(keep: ((bytes: Uint8Array, type: string) => string | null) | null = null) {
  const kept: { bytes: Uint8Array; type: string }[] = [];
  // The store holds one picture, "orig"; anything else has only its preview here.
  const images = new ImageCache(
    () => {},
    (hash) => (hash === 'orig' ? 'asset:orig' : null),
    async () => ({ width: 200, height: 100 }) as unknown as CanvasImageSource,
  );
  const c = new Controller({
    author: 'a',
    emitOps: () => {},
    onChange: () => {},
    pictures: {
      images: () => images,
      keep:
        keep ??
        ((bytes, type) => {
          kept.push({ bytes, type });
          return `hash${kept.length}`;
        }),
    },
  });
  return { c, images, kept };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the Eraser on a picture', () => {
  it('punches the swept pixels out and names the baked picture under the same id, as one undo entry', async () => {
    const { c, images, kept } = withPictures();
    const made = await withDocument(async () => {
      // A 200x100 picture drawn at 100x50, so a page unit is two pixels.
      const id = c.addImage('data:,pic', 100, 50, 150, 125, { hash: 'orig', w: 200, h: 100, type: 'image/jpeg' });
      const before = c.scene.get(id)!.geometry as ImageGeometry;
      c.setStyle({ size: 2 });
      // First ask decodes; the eraser only bakes from the full picture.
      images.full(before);
      await settle();
      erase(c, [
        { x: 150, y: 100 },
        { x: 150, y: 150 },
      ]);
      const after = c.scene.get(id)!;
      const g = after.geometry as ImageGeometry;
      assert.equal(after.deleted, false);
      assert.equal(g.blob?.hash, 'hash1', "the keeper's hash");
      assert.equal(g.blob?.type, 'image/png');
      assert.deepEqual([g.blob?.w, g.blob?.h], [200, 100], 'natural size kept');
      assert.ok(g.src.startsWith('data:image/png'), 'a PNG preview rides in the op');
      assert.equal(kept.length, 1);
      assert.equal(kept[0]!.type, 'image/png');
      assert.ok(kept[0]!.bytes.length > 0);
      assert.deepEqual([g.w, g.h], [100, 50], 'the box is unchanged');
      c.undo();
      assert.deepEqual(c.scene.get(id)!.geometry, before, 'undo names the old picture again');
    });
    // One raster; a picture under the preview size is its own preview.
    assert.equal(made.length, 1);
    const raster = made[0]!;
    assert.deepEqual([raster.width, raster.height], [200, 100]);
    assert.equal(raster.ctx.drawn, 1, 'the picture was copied in once');
    assert.ok(raster.ctx.punched.length > 0);
    // The sweep passes the picture's middle, page (150, 125): pixels (100, 50), the discs at
    // most a page unit apart, radius 4 page units = 8 pixels.
    const middle = raster.ctx.punched.find((d) => Math.abs(d.x - 100) < 1e-6 && Math.abs(d.y - 50) <= 4);
    assert.ok(middle, 'the sweep crossed the middle');
    assert.ok(Math.abs(middle.r - 8) < 1e-6);
  });

  it("shows the punched canvas in the picture's place while the hand is down, and takes it back", async () => {
    const { c, images } = withPictures();
    await withDocument(async () => {
      const id = c.addImage('data:,pic', 200, 100, 100, 50);
      images.full(c.scene.get(id)!.geometry as ImageGeometry);
      await settle();
      c.setTool('eraser');
      c.pointerDown({ x: 100, y: 50 });
      const shown = c.shapesForRender().find((s) => s.id === id)!;
      const g = shown.geometry as ImageGeometry;
      assert.equal(g.src, `carve:${id}`);
      assert.ok(images.image(g), 'the cache answers the canvas for that src');
      c.cancelStroke();
      assert.equal(images.image(g), null, 'taken back on cancel');
      assert.equal((c.scene.get(id)!.geometry as ImageGeometry).src, 'data:,pic', 'nothing written');
    });
  });

  it('carries the picture itself when nothing can keep it', async () => {
    const { c, images } = withPictures(() => null);
    await withDocument(async () => {
      const id = c.addImage('data:,pic', 200, 100, 100, 50);
      images.full(c.scene.get(id)!.geometry as ImageGeometry);
      await settle();
      erase(c, [
        { x: 100, y: 40 },
        { x: 100, y: 60 },
      ]);
      const g = c.scene.get(id)!.geometry as ImageGeometry;
      assert.equal(g.blob, undefined);
      assert.ok(g.src.startsWith('data:image/png'));
    });
  });

  it('leaves a picture that will not bake as it was, and still lands the rest of the sweep', async () => {
    const { c, images } = withPictures();
    await withDocument(async () => {
      const id = c.addImage('data:,pic', 200, 100, 100, 50);
      images.full(c.scene.get(id)!.geometry as ImageGeometry);
      await settle();
      const s = stroke(c, 0, 200, 150);
      // A tainted canvas throws on read-back.
      FakeCanvas.prototype.toDataURL = () => {
        throw new Error('SecurityError');
      };
      try {
        erase(c, [
          { x: 100, y: 40 },
          { x: 100, y: 160 },
        ]);
      } finally {
        FakeCanvas.prototype.toDataURL = () => 'data:image/png;base64,iVBORw0KGgo=';
      }
      assert.equal((c.scene.get(id)!.geometry as ImageGeometry).src, 'data:,pic');
      assert.equal(c.scene.get(s), null, 'the stroke under the same sweep was still cut');
      assert.equal(strokes(c).length, 2);
    });
  });

  it('leaves a picture alone while only its preview is here, and without a keeper at all', async () => {
    const { c, images } = withPictures();
    await withDocument(async () => {
      // A blob nobody here holds: the cache can only ever answer the preview.
      const id = c.addImage('data:,preview', 200, 100, 100, 50, { hash: 'far', w: 2000, h: 1000, type: 'image/png' });
      images.image(c.scene.get(id)!.geometry as ImageGeometry);
      await settle();
      erase(c, [
        { x: 100, y: 40 },
        { x: 100, y: 60 },
      ]);
      assert.equal((c.scene.get(id)!.geometry as ImageGeometry).src, 'data:,preview');
      c.undo();
      assert.equal(c.scene.get(id), null, 'the one undo is the placement: the sweep wrote nothing');
    });
    const plain = solo();
    await withDocument(async () => {
      const id = plain.addImage('data:,pic', 200, 100, 100, 50);
      erase(plain, [
        { x: 100, y: 40 },
        { x: 100, y: 60 },
      ]);
      assert.equal((plain.scene.get(id)!.geometry as ImageGeometry).src, 'data:,pic');
    });
  });
});
