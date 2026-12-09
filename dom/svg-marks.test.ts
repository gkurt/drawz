import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { boxOf, faceOf, inert, paintOf, straightened } from './svg-marks.ts';

const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

describe('a part of an SVG placed as a box', () => {
  it('is its box moved and grown where the part is', () => {
    assert.deepEqual(boxOf({ a: 2, b: 0, c: 0, d: 3, e: 10, f: 20 }, 1, 1, 4, 2), { box: [12, 23, 8, 6], angle: 0, sy: 3 });
  });

  it('turns about its middle where the part is turned', () => {
    const t = Math.PI / 6;
    const placed = boxOf({ a: Math.cos(t), b: Math.sin(t), c: -Math.sin(t), d: Math.cos(t), e: 0, f: 0 }, -5, -5, 10, 10);
    assert.ok(placed);
    assert.ok(Math.abs(placed.angle - 30) < 1e-9);
    placed.box.forEach((v, i) => assert.ok(Math.abs(v - [-5, -5, 10, 10][i]!) < 1e-9));
  });

  it('is no box where the part is slanted or mirrored', () => {
    assert.equal(boxOf({ ...identity, c: 0.5 }, 0, 0, 10, 10), null);
    assert.equal(boxOf({ ...identity, a: -1 }, 0, 0, 10, 10), null);
  });
});

describe("a part's paint", () => {
  it('is its colour, with every opacity on the way folded into it', () => {
    assert.equal(paintOf('rgb(255, 0, 16)', 1), '#ff0010');
    assert.equal(paintOf('rgba(0, 0, 0, 0.5)', 0.5), '#00000040');
    assert.equal(paintOf('color(srgb 1 0.5 0 / 50%)', 1), '#ff800080');
  });

  it('is none for none, a paint server, or nothing to see', () => {
    assert.equal(paintOf('none', 1), null);
    assert.equal(paintOf('url("#g") rgb(0, 0, 0)', 1), null);
    assert.equal(paintOf('rgb(0, 0, 0)', 0), null);
  });
});

describe('a run of points', () => {
  it('keeps only its corners where it runs straight', () => {
    const run: [number, number][] = [
      [0, 0],
      [5, 0],
      [10, 0],
      [10, 5],
      [10, 10],
    ];
    assert.deepEqual(straightened(run), [
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
  });
});

describe('a face read from a font family', () => {
  it('is the nearest face the drawing has', () => {
    assert.equal(faceOf('"Courier New", monospace'), 'mono');
    assert.equal(faceOf('"Comic Sans MS", cursive'), 'hand');
    assert.equal(faceOf('Helvetica, Arial, sans-serif'), 'sans');
  });
});

describe("an SVG's stylesheet laid out on the page", () => {
  it('fetches nothing: no import, and no address but its own', () => {
    const css = inert(
      '@import url(https://x.test/a.css); .a{background:url("https://x.test/t.png")} .b{fill:url(#g)} .c{background:url(data:image/png;base64,AA)}',
    );
    assert.ok(!css.includes('x.test'), css);
    assert.ok(css.includes('url(#g)'));
    assert.ok(css.includes('url(data:image/png;base64,AA)'));
  });
});
