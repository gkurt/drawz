import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createCamera, fitted } from './camera.ts';

describe('camera', () => {
  it('fits an extent whole, in the middle, no larger than asked', () => {
    const v = fitted({ x: 0, y: 0, w: 1000, h: 500 }, { width: 600, height: 600 }, 50, 1);
    assert.equal(v.zoom, 0.5);
    assert.equal(v.x + 500 * v.zoom, 300);
    assert.equal(v.y + 250 * v.zoom, 300);
    assert.equal(fitted({ x: 0, y: 0, w: 10, h: 10 }, { width: 600, height: 600 }, 0, 1).zoom, 1);
  });

  it('keeps the point under the pointer where it is as it zooms, within its range', () => {
    let moved = 0;
    const camera = createCamera({ size: () => ({ width: 800, height: 600 }), extent: () => null, moved: () => (moved += 1) }, { max: 4 });
    camera.zoomBy(2, { x: 200, y: 100 });
    // Page (200, 100) was under the pointer at zoom 1, and still is.
    assert.equal(camera.view.x + 200 * camera.view.zoom, 200);
    assert.equal(camera.view.y + 100 * camera.view.zoom, 100);
    camera.zoomBy(100);
    assert.equal(camera.view.zoom, 4);
    assert.equal(moved, 2);
  });
});
