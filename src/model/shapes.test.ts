import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { rectOutline } from '#src/render/erase.ts';
import { styleFor } from '#src/tools/tools.ts';
import { badgeOf, counterLabel, dashOf, finishOf, fromStrokePoints, inkOf, roundPoint, strokeLength, toStrokePoints } from './shapes.ts';

describe('style options', () => {
  it('counts in letters the way a spreadsheet names its columns', () => {
    assert.deepEqual(
      [1, 2, 26, 27, 52, 53].map((n) => counterLabel(n, 'letters')),
      ['A', 'B', 'Z', 'AA', 'AZ', 'BA'],
    );
    assert.equal(counterLabel(0, 'letters'), '0', 'no letter for nothing');
    assert.equal(counterLabel(27, 'numbers'), '27');
  });

  it('reads what is missing or unknown as what a shape always was', () => {
    assert.equal(dashOf({ color: '#000', size: 1, dash: 'wavy' as never }), 'solid');
    assert.deepEqual(badgeOf({ color: '#000', size: 1 }), { look: 'filled', shape: 'circle', count: 'numbers' });
    assert.deepEqual(inkOf({ color: '#000', size: 1, ink: { smoothing: 4, taper: Number.NaN, pressure: -1 } }), {
      smoothing: 1,
      taper: 0,
      pressure: 0,
    });
  });

  it('starts text outlined, and a callout on its bubble alone', () => {
    const palette = { color: '#000', size: 4 };
    assert.equal(finishOf(styleFor('text', palette)), 'outline');
    assert.equal(finishOf(styleFor('callout', palette)), 'none');
    assert.equal(finishOf(styleFor('pen', palette)), 'none');
  });
});

describe("a rounded rectangle's outline", () => {
  it('walks once round, closing where it began, its parameter rising a quarter a side', () => {
    const o = rectOutline(200, 100, 20);
    assert.deepEqual(o.pts[0], o.pts.at(-1));
    assert.deepEqual([o.u[0], o.u.at(-1)], [0, 1]);
    for (let i = 1; i < o.u.length; i++) assert.ok(o.u[i]! >= o.u[i - 1]!, 'never back');
    const xs = o.pts.map((p) => p.x);
    const ys = o.pts.map((p) => p.y);
    assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [0, 200, 0, 100]);
  });

  it('holds the radius to half the shorter side, and is the plain box without one', () => {
    const capped = rectOutline(200, 40, 100);
    assert.ok(capped.pts.every((p) => p.y >= 0 && p.y <= 40));
    assert.deepEqual(rectOutline(10, 10, 0).u, [0, 0.25, 0.5, 0.75, 1]);
  });
});

describe("a stroke's stored samples", () => {
  const samples = [
    { x: 10.123456, y: -0.0001, p: 0.51234, t: 16.6 },
    { x: 20, y: 30.005, p: 0.5, t: 33.3 },
  ];

  it('reads back what it stores, at the grain it keeps', () => {
    const stored = toStrokePoints(samples);
    assert.deepEqual(fromStrokePoints(stored), samples.map(roundPoint));
    assert.deepEqual(toStrokePoints(fromStrokePoints(stored)), stored, 'rounding twice changes nothing');
    assert.equal(strokeLength(stored), samples.length);
    assert.ok(!Object.is(fromStrokePoints(stored)[0]!.y, -0), 'no negative zero to print');
  });

  it('keeps a channel only when every sample has it', () => {
    const [first, second] = samples;
    const mixed = toStrokePoints([{ x: first!.x, y: first!.y }, second!]);
    assert.equal(mixed.p, undefined);
    assert.equal(mixed.t, undefined);
    assert.ok(fromStrokePoints(mixed).every((pt) => !('p' in pt) && !('t' in pt)));
    assert.deepEqual(toStrokePoints([]), { xy: [] });
  });
});
