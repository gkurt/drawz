import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { cloneStop, type Gradient, gradientCss, normalizeGradient, sameGradient, settleStop, splitEnd } from './gradient.ts';

const RAMP: Gradient = {
  from: '#000000',
  to: '#ffffff',
  // Out of position order on purpose: an index is the order they were made in.
  mid: [
    { color: '#ff0000', at: 0.7 },
    { color: '#00ff00', at: 0.3 },
  ],
  angle: 90,
  shape: 'linear',
};

const NEAR = 0.03;

test('a dropped stop keeps its place when it is on its own', () => {
  const { gradient, chosen } = settleStop(RAMP, 0, NEAR);
  assert.deepEqual(gradient.mid, RAMP.mid);
  assert.deepEqual(chosen, { mid: 0 });
});

test('a stop dropped on an end gives that end its colour and is gone', () => {
  const dropped = {
    ...RAMP,
    mid: [
      { color: '#ff0000', at: 0.01 },
      { color: '#00ff00', at: 0.3 },
    ],
  };
  const { gradient, chosen } = settleStop(dropped, 0, NEAR);
  assert.equal(gradient.from, '#ff0000');
  assert.deepEqual(gradient.mid, [{ color: '#00ff00', at: 0.3 }]);
  assert.deepEqual(chosen, { end: 'from' });
});

test('and on the far end, the same the other way about', () => {
  const dropped = { ...RAMP, mid: [{ color: '#ff0000', at: 0.999 }] };
  const { gradient, chosen } = settleStop(dropped, 0, NEAR);
  assert.equal(gradient.to, '#ff0000');
  assert.equal(gradient.mid.length, 0);
  assert.deepEqual(chosen, { end: 'to' });
});

test('a stop dropped on another takes its place, and the index follows', () => {
  // The dropped one is index 1, and the stop it lands on is below it in `mid`.
  const dropped = {
    ...RAMP,
    mid: [
      { color: '#ff0000', at: 0.7 },
      { color: '#00ff00', at: 0.69 },
    ],
  };
  const { gradient, chosen } = settleStop(dropped, 1, NEAR);
  assert.deepEqual(gradient.mid, [{ color: '#00ff00', at: 0.69 }]);
  // Removing what was below it moved it down a place: a picker holding index 1 would be
  // editing nothing.
  assert.deepEqual(chosen, { mid: 0 });
});

test("cloning a stop copies the colour, not the ramp's colour there", () => {
  const { gradient, index } = cloneStop(RAMP, 1);
  assert.equal(index, 2);
  assert.deepEqual(gradient.mid[index], { color: '#00ff00', at: 0.3 });
  // A clone that never moved settles back to one stop.
  assert.equal(settleStop(gradient, index, NEAR).gradient.mid.length, 2);
});

test('dragging an end drags a copy, and the end stays where it was', () => {
  const { gradient, index } = splitEnd(RAMP, 'to');
  assert.equal(gradient.to, '#ffffff');
  assert.deepEqual(gradient.mid[index], { color: '#ffffff', at: 1 });
});

test('a ramp stored by its old flag is still a radial one', () => {
  const read = normalizeGradient({ from: '#000000', to: '#ffffff', angle: 0, radial: true });
  assert.equal(read?.shape, 'radial');
  assert.equal(normalizeGradient({ from: '#000000', to: '#ffffff', angle: 0 })?.shape, 'linear');
});

test('a conic ramp is CSS with both an angle and a centre, its stops in degrees', () => {
  const css = gradientCss({ ...RAMP, mid: [], shape: 'conic', angle: 20, origin: { x: 0.25, y: 0.5 } });
  assert.equal(css, 'conic-gradient(from 20deg at 25% 50%, #000000 0deg, #ffffff 360deg)');
});

test('two ramps differing only in what their shape ignores are the same ramp', () => {
  const a: Gradient = { ...RAMP, mid: [], shape: 'radial', angle: 10 };
  assert.equal(sameGradient(a, { ...a, angle: 200 }), true);
  assert.equal(sameGradient(a, { ...a, origin: { x: 0, y: 0 } }), false);
  const b: Gradient = { ...RAMP, mid: [], shape: 'conic' };
  // Conic uses both, so neither is free.
  assert.equal(sameGradient(b, { ...b, angle: 200 }), false);
  assert.equal(sameGradient(b, { ...b, origin: { x: 0, y: 0 } }), false);
});
