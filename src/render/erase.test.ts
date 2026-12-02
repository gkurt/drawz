import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { keptSpans, mergeCuts } from '#src/model/cuts.ts';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import { fromTRS, translation } from '#src/model/matrix.ts';
import type { Point, Shape } from '#src/model/shapes.ts';
import {
  carvePolyline,
  coveredSpans,
  hitGlyphs,
  outlineSlice,
  paramOutline,
  rectOutline,
  segmentOutline,
  sweep,
  textPieces,
} from './erase.ts';
import { glyphSpans, TEXT_LINE_HEIGHT } from './measure.ts';

function line(x0: number, x1: number, y: number, step = 10): Point[] {
  const pts: Point[] = [];
  for (let x = x0; x <= x1; x += step) pts.push({ x, y, p: 0.5 });
  return pts;
}

function near(a: number, b: number, tol = 1e-6): void {
  assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
}

describe('cuts', () => {
  it('merges overlapping and touching spans and drops empty ones', () => {
    assert.deepEqual(
      mergeCuts([
        [0.5, 0.6],
        [0.1, 0.3],
        [0.3, 0.4],
        [0.2, 0.2],
      ]),
      [
        [0.1, 0.4],
        [0.5, 0.6],
      ],
    );
  });

  it('keeps the complement', () => {
    assert.deepEqual(keptSpans([[0.25, 0.5]]), [
      [0, 0.25],
      [0.5, 1],
    ]);
    assert.deepEqual(keptSpans([]), [[0, 1]]);
    assert.deepEqual(keptSpans([[0, 1]]), []);
  });
});

describe('carvePolyline', () => {
  it('leaves an untouched line alone, and says so', () => {
    assert.equal(carvePolyline(line(0, 100, 0), [{ x: 50, y: 40 }], 10, 0), null);
  });

  it("cuts a line into two where the disc crosses it, at the disc's edge", () => {
    const runs = carvePolyline(line(0, 100, 0), [{ x: 50, y: 0 }], 8, 0)!;
    assert.equal(runs.length, 2);
    const [left, right] = runs as [Point[], Point[]];
    near(left[left.length - 1]!.x, 42);
    near(right[0]!.x, 58);
    assert.equal(left[0]!.x, 0, 'the original start is kept');
    assert.equal(right[right.length - 1]!.x, 100, 'the original end is kept');
  });

  it('pulls a cut end back by the trim, leaving original ends where they were', () => {
    const runs = carvePolyline(line(0, 100, 0), [{ x: 50, y: 0 }], 8, 3)!;
    const [left, right] = runs as [Point[], Point[]];
    near(left[left.length - 1]!.x, 39);
    near(right[0]!.x, 61);
    assert.equal(left[0]!.x, 0);
    assert.equal(right[right.length - 1]!.x, 100);
  });

  it('interpolates pressure at the cut', () => {
    const pts: Point[] = [
      { x: 0, y: 0, p: 0 },
      { x: 100, y: 0, p: 1 },
    ];
    const runs = carvePolyline(pts, [{ x: 50, y: 0 }], 10, 0)!;
    near(runs[0]![1]!.p!, 0.4);
    near(runs[1]![0]!.p!, 0.6);
  });

  it('takes a whole line that the discs cover', () => {
    const discs = sweep({ x: -10, y: 0 }, { x: 110, y: 0 }, 10);
    assert.deepEqual(carvePolyline(line(0, 100, 0), discs, 10, 0), []);
  });

  it('drops dust shorter than the trim', () => {
    // Two discs 4 apart leave a 0-length sliver once each side is trimmed by 3.
    const runs = carvePolyline(
      line(0, 100, 0),
      [
        { x: 40, y: 0 },
        { x: 60, y: 0 },
      ],
      8,
      3,
    )!;
    assert.equal(runs.length, 2, 'the sliver between the discs is gone');
  });

  it('ignores a graze that stops short of the centerline', () => {
    assert.equal(carvePolyline(line(0, 100, 0), [{ x: 50, y: 9 }], 8, 0), null);
  });

  it('erases a lone dot the disc reaches', () => {
    assert.deepEqual(carvePolyline([{ x: 5, y: 5 }], [{ x: 6, y: 6 }], 3, 0), []);
    assert.equal(carvePolyline([{ x: 5, y: 5 }], [{ x: 60, y: 6 }], 3, 0), null);
  });
});

describe('sweep', () => {
  it('lays discs at most half a radius apart, ending at the target', () => {
    const discs = sweep({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    assert.equal(discs[discs.length - 1]!.x, 100);
    for (let i = 1; i < discs.length; i++) assert.ok(discs[i]!.x - discs[i - 1]!.x <= 5 + 1e-9);
    assert.ok(discs[0]!.x > 0, "the start was the last sweep's end");
  });
});

function shape(type: Shape['type'], geometry: Shape['geometry'], transform = translation(0, 0)): Shape {
  return {
    id: 's',
    type,
    transform,
    geometry,
    style: { color: '#000', size: 2 },
    z: 'a0',
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

describe('coveredSpans', () => {
  it("cuts a rectangle's top edge as a span of the first quarter", () => {
    const o = paramOutline(shape('rect', { w: 100, h: 100 }))!;
    const spans = coveredSpans(o.pts, o.u, [{ x: 50, y: 0 }], 10);
    assert.equal(spans.length, 1);
    near(spans[0]![0], 0.1);
    near(spans[0]![1], 0.15);
  });

  it('a disc on a corner cuts both edges as one span', () => {
    const o = paramOutline(shape('rect', { w: 100, h: 100 }))!;
    const spans = coveredSpans(o.pts, o.u, [{ x: 100, y: 0 }], 10);
    assert.equal(spans.length, 1);
    near(spans[0]![0], 0.225);
    near(spans[0]![1], 0.275);
  });

  it('follows the rectangle onto the page through its transform', () => {
    const o = paramOutline(shape('rect', { w: 100, h: 100 }, fromTRS(200, 300, 2, 2, 0)))!;
    const spans = coveredSpans(o.pts, o.u, [{ x: 300, y: 300 }], 10);
    assert.equal(spans.length, 1);
    near(spans[0]![0], 0.1125);
    near(spans[0]![1], 0.1375);
  });

  it('cuts an ellipse by the angle its arc is drawn with', () => {
    // A circle of radius 50: three o'clock is u = 0, so a disc there straddles the seam.
    const o = paramOutline(shape('ellipse', { w: 100, h: 100 }))!;
    const spans = coveredSpans(o.pts, o.u, [{ x: 100, y: 50 }], 5);
    assert.equal(spans.length, 2, 'one span each side of the seam');
    // Half-angle of the chord a radius-5 disc cuts from a radius-50 circle.
    const half = Math.asin(5 / 50) / (Math.PI * 2);
    near(spans[0]![0], 0, 1e-3);
    near(spans[0]![1], half, 1e-3);
    near(spans[1]![0], 1 - half, 1e-3);
    near(spans[1]![1], 1, 1e-3);
  });

  it('cuts a segment by the fraction of its length', () => {
    const o = segmentOutline({ x: 0, y: 0 }, { x: 200, y: 0 });
    const spans = coveredSpans(o.pts, o.u, [{ x: 100, y: 0 }], 10);
    assert.deepEqual(
      spans.map((s) => s.map((v) => Math.round(v * 1000) / 1000)),
      [[0.45, 0.55]],
    );
  });

  it('slices the outline between two parameters', () => {
    const pts = outlineSlice(rectOutline(100, 100), 0.1, 0.4);
    assert.equal(pts.length, 3);
    near(pts[0]!.x, 40);
    near(pts[0]!.y, 0);
    near(pts[1]!.x, 100);
    near(pts[1]!.y, 0);
    near(pts[2]!.x, 100);
    near(pts[2]!.y, 60);
  });
});

describe('text', () => {
  const text = (body: string, fontSize = 20): Shape => ({
    ...shape('text', { text: body, w: 100, h: fontSize * TEXT_LINE_HEIGHT }),
    style: { color: '#000', size: 2, fontSize },
  });

  it('measures glyphs on grapheme clusters', () => {
    const spans = glyphSpans('a👍b', 20);
    assert.deepEqual(
      spans.map((s) => s.text),
      ['a', '👍', 'b'],
    );
    assert.ok(
      spans.every((s, i) => i === 0 || s.x0 === spans[i - 1]!.x1),
      'spans abut',
    );
  });

  it('finds the glyph under the disc', () => {
    // Without a canvas every glyph is half the font size wide: "hello" at 20 is 10 each.
    const t = text('hello');
    assert.deepEqual(hitGlyphs(t, [{ x: 25, y: 10 }], 2), ['0:2']);
    assert.deepEqual(hitGlyphs(t, [{ x: 25, y: 200 }], 2), [], 'a disc off the line hits nothing');
  });

  it('splits a line at the erased glyph into two nodes on the same baseline', () => {
    const t = text('hello world');
    const pieces = textPieces(t, new Set(['0:5']));
    assert.equal(pieces.length, 2);
    assert.equal((pieces[0]!.geometry as { text: string }).text, 'hello');
    assert.equal((pieces[1]!.geometry as { text: string }).text, 'world');
    assert.equal(pieces[1]!.transform[4], 60, 'the second piece starts where its first glyph was');
    assert.equal(pieces[1]!.transform[5], 0, 'same line');
    assert.equal(pieces[1]!.style.fontSize, 20);
  });

  it('drops whitespace at a cut and a run of nothing but space', () => {
    const t = text('ab cd');
    // Erase the "c": "ab " survives, trimmed to "ab"; "d" survives.
    const pieces = textPieces(t, new Set(['0:3']));
    assert.deepEqual(
      pieces.map((p) => (p.geometry as { text: string }).text),
      ['ab', 'd'],
    );
    // Erase everything but the space.
    assert.deepEqual(textPieces(t, new Set(['0:0', '0:1', '0:3', '0:4'])), []);
  });

  it('measures a tab to its stop, and ends a piece at one so the writing after it stays put', () => {
    // Glyphs and a space are 10 wide here, so the stops are every 40.
    const t = text('ab\tcd\tef');
    assert.deepEqual(
      glyphSpans('ab\tcd\tef', 20).map((s) => [s.x0, s.x1]),
      [
        [0, 10],
        [10, 20],
        [20, 40],
        [40, 50],
        [50, 60],
        [60, 80],
        [80, 90],
        [90, 100],
      ],
    );
    const pieces = textPieces(t, new Set(['0:0']));
    assert.deepEqual(
      pieces.map((p) => [(p.geometry as { text: string }).text, p.transform[4]]),
      [
        ['b', 10],
        ['cd', 40],
        ['ef', 80],
      ],
    );
  });

  it('keeps lines the eraser never reached together', () => {
    const t = text('one\ntwo\nthree\nfour');
    const pieces = textPieces(t, new Set(['2:1']));
    assert.deepEqual(
      pieces.map((p) => (p.geometry as { text: string }).text),
      ['one\ntwo', 't', 'ree', 'four'],
    );
    assert.equal(pieces[1]!.transform[5], 2 * 20 * TEXT_LINE_HEIGHT, "the cut line's baseline");
    assert.equal(pieces[3]!.transform[5], 3 * 20 * TEXT_LINE_HEIGHT);
  });
});
