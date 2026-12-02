import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mapCentredOn, mapCut, mapWindow } from './map.ts';

const frame = { x: 100, y: 50, w: 400, h: 200 };
const size = { width: 800, height: 600 };

describe('the map', () => {
  it('shows the window as the part of the frame the container sees', () => {
    // The frame's top-left at the container's top-left, two px a unit: 400 by 300 units shown.
    const w = mapWindow({ zoom: 2, x: -200, y: -100 }, size, frame);
    assert.deepEqual(w, { x: 0, y: 0, width: 1, height: 1.5 });
  });

  it('centres the view on a point of the map without changing the zoom', () => {
    const view = mapCentredOn({ zoom: 3, x: 0, y: 0 }, size, frame, { x: 0.5, y: 0.5 });
    assert.equal(view.zoom, 3);
    const w = mapWindow(view, size, frame);
    assert.ok(Math.abs(w.x + w.width / 2 - 0.5) < 1e-9);
    assert.ok(Math.abs(w.y + w.height / 2 - 0.5) < 1e-9);
  });

  it('is wanted only while some of the frame is out of view', () => {
    assert.equal(mapCut({ x: -0.1, y: -0.1, width: 1.2, height: 1.2 }), false);
    assert.equal(mapCut({ x: 0.2, y: 0, width: 0.5, height: 1 }), true);
    assert.equal(mapCut({ x: -0.5, y: 0, width: 1, height: 1 }), true);
  });
});
