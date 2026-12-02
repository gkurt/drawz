import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { LOGICAL_WIDTH } from '#src/index.ts';
import { NO_GROUND } from '#src/model/ground.ts';
import { pictureFrame } from './picture.ts';

function page(extent: { x: number; y: number; w: number; h: number } | null, sheet: { w: number; h: number } | null = null) {
  return { extent: () => extent, ground: () => ({ ...NO_GROUND, sheet }) };
}

describe('pictureFrame', () => {
  it('over a picture, keeps the whole picture at its own pixel size, wherever the marks are', () => {
    const frame = pictureFrame(page({ x: 900, y: 900, w: 10, h: 10 }), { size: { width: 1600, height: 900 } });
    assert.ok(frame);
    assert.equal(frame.region.w * frame.scale, 1600);
    assert.equal(frame.region.h * frame.scale, 900);
    assert.equal(frame.region.w, LOGICAL_WIDTH);
    assert.equal(frame.region.x, 0);
  });

  it('on a blank canvas, keeps the marks with room round them, and the sheet exactly', () => {
    const marks = pictureFrame(page({ x: 10, y: 20, w: 100, h: 50 }), { margin: 8 });
    assert.deepEqual(marks?.region, { x: 2, y: 12, w: 116, h: 66 });
    const sheet = pictureFrame(page({ x: 0, y: 0, w: 800, h: 600 }, { w: 800, h: 600 }), { margin: 8 });
    assert.deepEqual(sheet?.region, { x: 0, y: 0, w: 800, h: 600 });
  });

  it('has nothing to keep for an empty drawing', () => {
    assert.equal(pictureFrame(page(null)), null);
  });

  it('lowers the scale rather than ask for a canvas past the limit', () => {
    const frame = pictureFrame(page({ x: 0, y: 0, w: 4000, h: 3000 }), { scale: 2, margin: 0, maxPixels: 1_000_000 });
    assert.ok(frame);
    const pixels = frame.region.w * frame.scale * frame.region.h * frame.scale;
    assert.ok(pixels <= 1_000_000 + 1);
    assert.ok(pixels > 990_000);
  });
});
