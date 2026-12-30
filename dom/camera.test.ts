import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { type CameraOptions, createCamera, fitted } from './camera.ts';

describe('camera', () => {
  it('fits an extent whole, in the middle, no larger than asked', () => {
    const v = fitted({ x: 0, y: 0, w: 1000, h: 500 }, { width: 600, height: 600 }, 50, 1);
    assert.equal(v.zoom, 0.5);
    assert.equal(v.x + 500 * v.zoom, 300);
    assert.equal(v.y + 250 * v.zoom, 300);
    assert.equal(fitted({ x: 0, y: 0, w: 10, h: 10 }, { width: 600, height: 600 }, 0, 1).zoom, 1);
  });

  /** A camera over a 1000 by 500 extent, in a container with no size until it is given one. */
  function unsized(options?: CameraOptions) {
    let size = { width: 0, height: 0 };
    const extent = { x: 0, y: 0, w: 1000, h: 500 };
    const camera = createCamera({ size: () => size, extent: () => extent, moved: () => {} }, options);
    const give = (width: number, height: number) => {
      size = { width, height };
      camera.open();
    };
    return { camera, give, extent };
  }

  it('opens on the drawing once it has a size, over no view the page set before then', () => {
    const { camera, give } = unsized();
    give(0, 0);
    give(2000, 1000);
    assert.equal(camera.view.zoom, 1, 'actual size where it fits');
    give(500, 500);
    assert.equal(camera.view.zoom, 1, 'and only the once');

    const early = unsized();
    early.camera.set({ zoom: 3, x: 5, y: 7 });
    early.give(2000, 1000);
    assert.deepEqual(early.camera.view, { zoom: 3, x: 5, y: 7 });

    // The view it already had, asked for by name, is a choice too.
    const same = unsized();
    same.camera.set({ zoom: 1, x: 0, y: 0 });
    same.give(2000, 1000);
    assert.deepEqual(same.camera.view, { zoom: 1, x: 0, y: 0 });
  });

  it('opens on a fit when asked, by option or by a fit before there was a size', () => {
    const whole = fitted({ x: 0, y: 0, w: 1000, h: 500 }, { width: 3000, height: 2000 }, 0, 8);
    const byOption = unsized({ view: 'fit', margin: 0 });
    byOption.give(3000, 2000);
    assert.deepEqual(byOption.camera.view, whole);
    const byCall = unsized({ margin: 0 });
    byCall.camera.fit();
    byCall.give(3000, 2000);
    assert.deepEqual(byCall.camera.view, whole);
    // A view set after the fit was asked for is the later word.
    const over = unsized();
    over.camera.fit();
    over.camera.set({ zoom: 2, x: 1, y: 1 });
    over.give(3000, 2000);
    assert.equal(over.camera.view.zoom, 2);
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
