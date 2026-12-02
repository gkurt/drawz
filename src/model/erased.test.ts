import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { discMeetsBox, erasedAt, erasedCoversAll, type ErasedTrail } from './erased.ts';

const across = (v: number, r = 0.1): ErasedTrail => ({
  rx: r,
  ry: r,
  points: [
    [-0.5, v],
    [1.5, v],
  ],
});

describe("a mosaic's erased trails", () => {
  it('take a capsule of their own radii, a lone press a disc', () => {
    const t: ErasedTrail[] = [
      {
        rx: 0.1,
        ry: 0.2,
        points: [
          [0.2, 0.5],
          [0.8, 0.5],
        ],
      },
    ];
    assert.ok(erasedAt(t, 0.5, 0.69) && !erasedAt(t, 0.5, 0.71));
    assert.ok(erasedAt(t, 0.89, 0.5) && !erasedAt(t, 0.91, 0.5));
    const press: ErasedTrail[] = [{ rx: 0.1, ry: 0.1, points: [[0.5, 0.5]] }];
    assert.ok(erasedAt(press, 0.55, 0.55) && !erasedAt(press, 0.6, 0.6));
  });

  it('meet the box only within a disc of it', () => {
    assert.ok(discMeetsBox(1.05, 0.5, 0.1, 0.1));
    assert.ok(!discMeetsBox(1.15, 0.5, 0.1, 0.1));
    assert.ok(!discMeetsBox(1.08, 1.08, 0.1, 0.1), 'a corner is round');
  });

  it('cover the whole box only when no sliver is left standing', () => {
    const rows = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95].map((v) => across(v));
    assert.equal(erasedCoversAll(rows), true);
    assert.equal(erasedCoversAll(rows.filter((_, i) => i !== 3)), false, 'a strip left in the middle');
    assert.equal(erasedCoversAll([]), false);
  });
});
