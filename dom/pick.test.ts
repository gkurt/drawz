import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { svgSize } from './pick.ts';

describe("an SVG picture's size", () => {
  it('is its width and height where both are lengths in pixels', () => {
    assert.deepEqual(svgSize('120', '40px', '0 0 10 10'), [120, 40]);
  });

  it("keeps the view box's proportions where it gives one side or none", () => {
    assert.deepEqual(svgSize('200', null, '0 0 100 50'), [200, 100]);
    assert.deepEqual(svgSize('100%', '30', '0,0,100,50'), [60, 30]);
    assert.deepEqual(svgSize(null, null, '0 0 100 50'), [100, 50]);
  });

  it("is a page's default with no size to read", () => {
    assert.deepEqual(svgSize('2em', null, null), [300, 150]);
  });
});
