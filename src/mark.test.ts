import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from './controller.ts';
import { isFault, type Mark, marksOf, patchFromMark } from './mark.ts';
import { Scene } from './model/scene.ts';
import {
  DEFAULT_STYLE,
  DEFAULT_ZOOM,
  defaultTail,
  LENS_MAX,
  lensRadius,
  SPOTLIGHT_DIM,
  type TextGeometry,
  ZOOM_MAX,
} from './model/shapes.ts';
import type { OpBatch } from './sync/ops.ts';

/** A controller with nowhere to send: every op lands in `sent`, and the assertions read
 *  the scene through {@link marks}. */
function peer() {
  const sent: OpBatch = [];
  const controller = new Controller({
    author: 'a',
    emitOps: (ops) => sent.push(...ops),
    onChange: () => {},
  });
  const scene = new Scene();
  return {
    controller,
    sent,
    /** The scene as a peer would hold it, built from the ops alone, so a field the
     *  controller kept to itself cannot pass a test. */
    marks(opts?: { points?: boolean }): Mark[] {
      scene.applyBatch(sent);
      return marksOf(scene, opts);
    },
    scene() {
      scene.applyBatch(sent);
      return scene;
    },
  };
}

function one(p: ReturnType<typeof peer>, opts?: { points?: boolean }): Mark {
  const all = p.marks(opts);
  assert.equal(all.length, 1, 'expected exactly one mark');
  return all[0]!;
}

describe('marks', () => {
  it('round-trips a box through the wire unchanged', () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [100, 200, 300, 80] });
    assert.ok(!isFault(added));
    const mark = one(p);
    assert.equal(mark.kind, 'rect');
    assert.deepEqual(mark.box, [100, 200, 300, 80]);
    assert.equal(mark.angle, undefined, 'an upright shape reports no angle');
  });

  it('round-trips a turned box, box and angle both', () => {
    const p = peer();
    p.controller.addMark({ kind: 'rect', box: [100, 200, 300, 80], angle: 30 });
    const mark = one(p);
    assert.deepEqual(mark.box, [100, 200, 300, 80], 'the box is the one that was placed');
    assert.equal(mark.angle, 30);
  });

  it('places an arrow at the points it was given', () => {
    const p = peer();
    p.controller.addMark({ kind: 'arrow', from: [10, 20], to: [400, 260] });
    const mark = one(p);
    assert.deepEqual(mark.from, [10, 20]);
    assert.deepEqual(mark.to, [400, 260]);
    assert.equal(mark.via, undefined, 'a straight arrow bows through nothing');
    assert.equal(mark.head, undefined, 'the head an arrow has always worn is not restated');
  });

  it('keeps a bow, as the point the curve passes through', () => {
    const p = peer();
    p.controller.addMark({ kind: 'arrow', from: [0, 0], to: [200, 0], via: [100, 60] });
    const mark = one(p);
    assert.deepEqual(mark.via, [100, 60]);
  });

  it("names the markers that are not an arrow's own", () => {
    const p = peer();
    p.controller.addMark({ kind: 'arrow', from: [0, 0], to: [100, 0], head: 'none', tail: 'dot' });
    const mark = one(p);
    assert.equal(mark.head, 'none');
    assert.equal(mark.tail, 'dot');
  });

  it("withholds a stroke's points from a listing, but says how many", () => {
    const p = peer();
    p.controller.addMark({
      kind: 'stroke',
      points: [
        [0, 0],
        [10, 10],
        [20, 5],
      ],
    });
    const listed = one(p);
    assert.equal(listed.points, undefined);
    assert.equal(listed.pointCount, 3);
    const asked = one(p, { points: true });
    assert.deepEqual(asked.points, [
      [0, 0],
      [10, 10],
      [20, 5],
    ]);
  });

  it('gives a badge the number it was told, in a square box', () => {
    const p = peer();
    p.controller.addMark({ kind: 'counter', box: [50, 50, 40, 40], n: 7 });
    const mark = one(p);
    assert.equal(mark.n, 7);
    assert.deepEqual(mark.box, [50, 50, 40, 40]);
  });

  it('refuses a picture, and says what to do instead', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'image', box: [0, 0, 10, 10] });
    assert.ok(isFault(answer));
  });

  it('refuses a box with no size rather than drawing nothing', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'rect', box: [10, 10, 0, 50] });
    assert.ok(isFault(answer));
  });

  it('refuses a colour that is not hex', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'rect', box: [0, 0, 10, 10], color: 'red' });
    assert.ok(isFault(answer));
  });

  it('moves a mark without touching its style', () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [0, 0, 100, 100], color: '#112233' });
    assert.ok(!isFault(added));
    const at = p.sent.length;
    p.controller.patchMark(added.id, { box: [40, 40, 100, 100] });
    assert.equal(p.sent.length, at + 1);
    const fields = p.sent[at]!.fields as Record<string, unknown>;
    assert.ok('transform' in fields, 'a move writes the placement');
    assert.ok(!('style' in fields), 'and says nothing about the colour');
  });

  it('recolours a mark without touching its placement', () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [0, 0, 100, 100] });
    assert.ok(!isFault(added));
    const at = p.sent.length;
    p.controller.patchMark(added.id, { color: '#00ff00' });
    const fields = p.sent[at]!.fields as Record<string, unknown>;
    assert.ok('style' in fields);
    assert.ok(!('transform' in fields), "a recolour leaves the placement's stamp alone");
    assert.ok(!('geometry' in fields));
    assert.equal(one(p).color, '#00ff00');
  });

  it('keeps the half of a box an edit did not name', () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [10, 20, 300, 80] });
    assert.ok(!isFault(added));
    p.controller.patchMark(added.id, { box: [10, 20, 300, 200] });
    assert.deepEqual(one(p).box, [10, 20, 300, 200]);
  });

  it("edits a text mark's words and nothing else", () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'text', box: [0, 0, 240, 40], text: 'before' });
    assert.ok(!isFault(added));
    p.controller.patchMark(added.id, { text: 'after' });
    const mark = one(p);
    assert.equal(mark.text, 'after');
    assert.deepEqual(mark.box, [0, 0, 240, 40]);
  });

  it("refuses an edit that would change a mark's kind", () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [0, 0, 10, 10] });
    assert.ok(!isFault(added));
    const answer = patchFromMark(p.scene(), added.id, { kind: 'ellipse' });
    assert.ok(isFault(answer));
  });

  it('refuses an edit to a mark that is not there', () => {
    const p = peer();
    const answer = patchFromMark(p.scene(), 'a:99', { color: '#000000' });
    assert.ok(isFault(answer));
  });

  it('undoes an edit back to what it was', () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [0, 0, 100, 100], color: '#112233' });
    assert.ok(!isFault(added));
    p.controller.patchMark(added.id, { color: '#00ff00' });
    assert.equal(one(p).color, '#00ff00');
    p.controller.undo();
    assert.equal(one(p).color, '#112233');
  });

  it('erases a mark by id', () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'rect', box: [0, 0, 10, 10] });
    assert.ok(!isFault(added));
    p.controller.erase([added.id]);
    assert.deepEqual(p.marks(), []);
  });

  it("reads a mosaic's options, and takes them back", () => {
    const p = peer();
    const added = p.controller.addMark({
      kind: 'mosaic',
      box: [0, 0, 100, 40],
      effect: 'blur',
      strength: 9,
      scrim: 0.5,
      background: '#000000',
    });
    assert.ok(!isFault(added));
    const mark = one(p);
    assert.equal(mark.effect, 'blur');
    assert.equal(mark.strength, 9);
    assert.equal(mark.scrim, 0.5);
    assert.equal(mark.background, '#000000');
  });

  it("clamps a mosaic's strength rather than refusing it", () => {
    const p = peer();
    p.controller.addMark({ kind: 'mosaic', box: [0, 0, 10, 10], strength: 9999 });
    assert.equal(one(p).strength, 12);
  });

  it('reads a finish, its colour and its size, and takes them back clamped', () => {
    const p = peer();
    const added = p.controller.addMark({
      kind: 'rect',
      box: [0, 0, 100, 40],
      finish: 'soft',
      finishColor: '#2563eb80',
      finishSize: 99,
    });
    assert.ok(!isFault(added));
    const mark = one(p);
    assert.deepEqual([mark.finish, mark.finishColor, mark.finishSize], ['soft', '#2563eb80', 24]);
    p.controller.patchMark(added.id, { finish: 'sticker' });
    assert.deepEqual(
      [one(p).finish, one(p).finishColor, one(p).finishSize],
      ['sticker', undefined, undefined],
      'a sticker starts from its own colour and size',
    );
  });

  it("refuses a finish's colour or size on a mark with no finish, and a colour that is not hex", () => {
    const p = peer();
    assert.ok(isFault(p.controller.addMark({ kind: 'rect', box: [0, 0, 10, 10], finishSize: 8 })));
    assert.ok(isFault(p.controller.addMark({ kind: 'rect', box: [0, 0, 10, 10], finish: 'shadow', finishColor: 'red' })));
    assert.deepEqual(p.marks(), []);
  });

  it("lights a spotlight's box and dims the rest with its own dim, not the pen's ink", () => {
    const p = peer();
    p.controller.addMark({ kind: 'spotlight', box: [100, 100, 200, 120], angle: 15, spot: 'ellipse' });
    const mark = one(p);
    assert.equal(mark.kind, 'spotlight');
    assert.deepEqual(mark.box, [100, 100, 200, 120]);
    assert.equal(mark.angle, 15);
    assert.equal(mark.spot, 'ellipse');
    assert.equal(mark.color, SPOTLIGHT_DIM);
    assert.equal(mark.size, undefined, 'a spotlight has no line to be a width of');
  });

  it('refuses a spotlight opening it cannot cut', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'spotlight', box: [0, 0, 10, 10], spot: 'star' as never });
    assert.ok(isFault(answer));
  });

  it('places a magnifier from the detail to the lens, and reads it back', () => {
    const p = peer();
    p.controller.addMark({ kind: 'magnifier', from: [100, 100], to: [300, 50], radius: 60, zoom: 3 });
    const mark = one(p);
    assert.deepEqual(mark.from, [100, 100]);
    assert.deepEqual(mark.to, [300, 50]);
    assert.equal(mark.radius, 60);
    assert.equal(mark.zoom, 3);
  });

  it("gives a magnifier the toolbar's lens when told no radius, and clamps one out of range", () => {
    const p = peer();
    p.controller.addMark({ kind: 'magnifier', from: [0, 0], to: [200, 0] });
    p.controller.addMark({ kind: 'magnifier', from: [0, 0], to: [200, 0], radius: 9999, zoom: 50 });
    const [plain, huge] = p.marks();
    assert.equal(plain!.radius, lensRadius(DEFAULT_STYLE.size));
    assert.equal(plain!.zoom, DEFAULT_ZOOM);
    assert.equal(huge!.radius, LENS_MAX);
    assert.equal(huge!.zoom, ZOOM_MAX);
  });

  it("moves a magnifier's lens without changing its size or what it shows", () => {
    const p = peer();
    const added = p.controller.addMark({ kind: 'magnifier', from: [100, 100], to: [300, 50], radius: 70 });
    assert.ok(!isFault(added));
    p.controller.patchMark(added.id, { to: [400, 300] });
    const mark = one(p);
    assert.deepEqual(mark.from, [100, 100]);
    assert.deepEqual(mark.to, [400, 300]);
    assert.equal(mark.radius, 70);
  });

  it('draws a rimless rectangular lens and reads its proportions back', () => {
    const p = peer();
    p.controller.addMark({ kind: 'magnifier', from: [100, 100], to: [300, 50], radius: 90, radiusY: 40, lens: 'rect', size: 0 });
    const mark = one(p);
    assert.deepEqual([mark.lens, mark.radius, mark.radiusY, mark.size], ['rect', 90, 40, 0]);
    const round = p.controller.addMark({ kind: 'magnifier', from: [0, 0], to: [200, 0], lens: 'oval' as never });
    assert.ok(isFault(round));
  });

  it('puts a stamp in the square a badge would take, and names its glyph', () => {
    const p = peer();
    p.controller.addMark({ kind: 'stamp', box: [50, 60, 80, 40], glyph: 'warning' });
    const mark = one(p);
    assert.equal(mark.glyph, 'warning');
    assert.deepEqual(mark.box, [50, 60, 40, 40], 'the smaller side, from the same corner as a counter');
    assert.equal(mark.size, undefined);
  });

  it('refuses a stamp glyph it does not have', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'stamp', box: [0, 0, 40, 40], glyph: 'star' as never });
    assert.ok(isFault(answer));
  });

  it("aims a callout's tail at the point it was given", () => {
    const p = peer();
    p.controller.addMark({
      kind: 'text',
      box: [200, 100, 160, 40],
      angle: 30,
      text: 'here',
      plate: 'bubble',
      pointsAt: [120, 300],
    });
    const mark = one(p);
    assert.equal(mark.plate, 'bubble');
    assert.deepEqual(mark.pointsAt, [120, 300]);
    assert.deepEqual(mark.box, [200, 100, 160, 40]);
  });

  it('gives a callout told no point the tail the toolbar would', () => {
    const p = peer();
    p.controller.addMark({ kind: 'text', box: [200, 100, 160, 40], text: 'here', plate: 'bubble', fontSize: 20 });
    const tail = defaultTail(20, 40);
    assert.deepEqual(one(p).pointsAt, [200 + tail.x, 100 + tail.y]);
  });

  it('reads plain text as sitting on nothing, and any other plate by name', () => {
    const p = peer();
    p.controller.addMark({ kind: 'text', box: [0, 0, 100, 40], text: 'plain' });
    p.controller.addMark({ kind: 'text', box: [0, 50, 100, 40], text: 'pill', plate: 'pill' });
    const [plain, pill] = p.marks();
    assert.equal(plain!.plate, undefined);
    assert.equal(pill!.plate, 'pill');
    assert.equal(pill!.pointsAt, undefined, 'only a bubble has a tail to aim');
  });

  it('refuses a tail on text that is not a callout', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'text', box: [0, 0, 100, 40], text: 'x', pointsAt: [0, 200] });
    assert.ok(isFault(answer));
  });

  it('refuses a plate it does not have', () => {
    const p = peer();
    const answer = p.controller.addMark({ kind: 'text', box: [0, 0, 100, 40], plate: 'cloud' as never });
    assert.ok(isFault(answer));
  });

  it('rewords a callout without touching its tail', () => {
    const p = peer();
    const added = p.controller.addMark({
      kind: 'text',
      box: [200, 100, 160, 40],
      text: 'before',
      plate: 'bubble',
      pointsAt: [123.456, 301.789],
    });
    assert.ok(!isFault(added));
    const tailOf = () => (p.scene().get(added.id)!.geometry as TextGeometry).tail;
    const before = tailOf();
    assert.ok(before);
    p.controller.patchMark(added.id, { text: 'after' });
    assert.deepEqual(tailOf(), before, 'exactly, not as rounded for a listing');
  });

  it('keeps a moved callout pointing at what it pointed at', () => {
    const p = peer();
    const added = p.controller.addMark({
      kind: 'text',
      box: [200, 100, 160, 40],
      text: 'x',
      plate: 'bubble',
      pointsAt: [120, 300],
    });
    assert.ok(!isFault(added));
    p.controller.patchMark(added.id, { box: [500, 400, 160, 40] });
    const mark = one(p);
    assert.deepEqual(mark.box, [500, 400, 160, 40]);
    assert.deepEqual(mark.pointsAt, [120, 300]);
  });

  it("keeps a callout's tail through taking its bubble off and putting it back", () => {
    const p = peer();
    const added = p.controller.addMark({
      kind: 'text',
      box: [0, 0, 160, 40],
      text: 'x',
      plate: 'bubble',
      pointsAt: [80, 200],
    });
    assert.ok(!isFault(added));
    p.controller.patchMark(added.id, { plate: 'none' });
    assert.equal(one(p).pointsAt, undefined);
    p.controller.patchMark(added.id, { plate: 'bubble' });
    assert.deepEqual(one(p).pointsAt, [80, 200]);
  });

  it('says a mark is attached when it rides a window', () => {
    // Straight into a scene: nothing here attaches ink, so the only way to hold a parented
    // shape is to be handed one, as a peer whose user drew on a window sends.
    const scene = new Scene();
    scene.applyBatch([
      {
        id: 'b:1',
        stamp: { c: 1, a: 'b' },
        fields: {
          type: 'rect',
          transform: [1, 0, 0, 1, 10, 10],
          geometry: { w: 40, h: 20 },
          style: { color: '#112233', size: 4 },
          z: 'a0',
          parentId: 'f1',
          deleted: false,
        },
      },
    ]);
    assert.equal(marksOf(scene)[0]!.attached, true);
  });
});
