import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { type PointerEvent, PointerHistory } from './history.ts';

function move(at: number, x: number): PointerEvent {
  return { at, kind: 'move', x, y: 0 };
}
function down(at: number, over: Partial<PointerEvent> = {}): PointerEvent {
  return { at, kind: 'down', x: 0, y: 0, button: 'primary', mods: [], ...over };
}
function up(at: number, over: Partial<PointerEvent> = {}): PointerEvent {
  return { at, kind: 'up', x: 9, y: 9, button: 'primary', mods: [], ...over };
}
function history(...events: PointerEvent[]): PointerHistory {
  const h = new PointerHistory();
  for (const e of events) h.push(e);
  return h;
}

describe('PointerHistory', () => {
  it('answers a window without scanning outside it', () => {
    const h = history(move(0, 0), move(1, 1), move(2, 2), move(3, 3));
    assert.deepEqual(
      h.between(1, 2).map((e) => e.x),
      [1, 2],
    );
  });

  it('finds where the pointer was, without interpolating', () => {
    const h = history(move(0, 0), move(1, 10));
    assert.equal(h.at(0.9)?.x, 0, 'the last position at or before, not a guess between');
    assert.equal(h.at(1)?.x, 10);
    assert.equal(h.at(-1), null, 'nothing before the first event');
  });

  /** A clock that stepped backwards is not worth losing a click over, and the alternative is a binary search that silently stops working. */
  it('clamps an out-of-order push rather than corrupting the order', () => {
    const h = history(move(5, 0));
    h.push(move(1, 99));
    assert.deepEqual(
      h.between(0, 10).map((e) => e.at),
      [5, 5],
    );
  });

  describe('presses', () => {
    it('pairs a press with its own release, and keeps where each end was', () => {
      const press = history(down(1), up(2)).presses(0, 3).at(0)!;
      assert.deepEqual([press.at, press.until], [1, 2]);
      assert.deepEqual([press.x, press.upX], [0, 9]);
    });

    it('leaves a press that never came back up open', () => {
      assert.equal(history(down(1)).presses(0, 30).at(0)?.until, null);
    });

    /** An `up` whose `down` predates this producer has nothing to pair with: dropped rather than invented. */
    it('drops an unmatched release', () => {
      assert.deepEqual(history(up(1)).presses(0, 5), []);
    });

    /** The wheel being pressed cannot be dragged: a one-shot on its own layer, never a span. */
    it('does not open a span for a wheel press', () => {
      assert.deepEqual(history(down(1, { button: 'middle' })).presses(0, 5), []);
    });

    it('returns only presses overlapping the window', () => {
      const h = history(down(1), up(1.1), down(5), up(5.1));
      assert.deepEqual(
        h.presses(4, 6).map((p) => p.at),
        [5],
      );
      assert.equal(h.presses(2, 3).length, 0);
    });

    /** The pairing is a cache over the events, so an event arriving after a query changes the next answer. */
    it('re-pairs after the history changes', () => {
      const h = history(down(1));
      assert.equal(h.presses(0, 30).at(0)?.until, null);
      h.push(up(2));
      assert.equal(h.presses(0, 30).at(0)?.until, 2);
    });
  });

  describe('trim and clear', () => {
    it('drops what is older than the window a pointer asked to keep', () => {
      const h = history(move(0, 0), move(1, 1), move(2, 2));
      h.trim(2, 1);
      assert.deepEqual(
        h.between(-10, 10).map((e) => e.at),
        [1, 2],
      );
    });

    /** A press still held has no bound: trimming it away makes the press stop existing, and the `up` that would close it then pairs with nothing. */
    it('spares the down of a press that is still held', () => {
      const h = history(down(0), move(5, 50), move(9, 90));
      h.trim(9, 1);
      assert.equal(h.presses(-10, 30)[0]?.at, 0, 'the press survived');
      assert.deepEqual(
        h.between(-10, 30).map((e) => e.at),
        [0, 9],
        'but only its down — the path inside it is ordinary and goes',
      );
      // And it still closes.
      h.push(up(10));
      assert.equal(h.presses(-10, 30)[0]?.until, 10);
    });

    /** The other side of the same fault: sparing only open presses orphaned a long drag's `down` on the trim after release, so the draining streak and expanding release mark both vanished. */
    it('keeps sparing it while its release is still inside the window', () => {
      const h = history(down(0), move(8, 80), up(8.5), move(9, 90));
      h.trim(9, 1);
      assert.deepEqual(
        h.presses(-10, 30).map((p) => [p.at, p.until]),
        [[0, 8.5]],
        'the pair survives the release, so what it is still drawing survives with it',
      );
    });

    it('stops sparing it once the release has fallen out too', () => {
      const h = history(down(0), up(0.1), move(9, 90));
      h.trim(9, 1);
      assert.deepEqual(
        h.between(-10, 30).map((e) => e.at),
        [9],
      );
      assert.deepEqual(h.presses(-10, 30), []);
    });

    /** The wheel press opens no span (it cannot be dragged), so it is never exempt. */
    it('does not spare a wheel press', () => {
      const h = history(down(0, { button: 'middle' }), move(9, 90));
      h.trim(9, 1);
      assert.deepEqual(
        h.between(-10, 30).map((e) => e.at),
        [9],
      );
    });

    it('re-pairs after a trim, so a half-trimmed press cannot linger', () => {
      const h = history(down(0), up(0.1), down(5));
      assert.equal(h.presses(-10, 30).length, 2);
      h.trim(5, 1);
      assert.deepEqual(
        h.presses(-10, 30).map((p) => p.at),
        [5],
      );
    });

    it('forgets everything on clear', () => {
      const h = history(down(1), up(2));
      h.clear();
      assert.equal(h.size, 0);
      assert.deepEqual(h.presses(0, 10), []);
    });
  });

  describe('what is new since a reader last looked', () => {
    it('is what was pushed after its mark, whatever a trim dropped', () => {
      const h = history(down(0), move(0.1, 1), move(0.2, 2));
      const mark = h.pushed;
      h.push(move(5, 3));
      h.push(move(5.1, 4));
      // Drops the old moves and spares the held down, which sits before the new ones.
      h.trim(5.1, 1);
      assert.deepEqual(
        h.since(mark).map((e) => e.x),
        [3, 4],
      );
      assert.equal(h.since(0).length, h.size, 'and from nothing, everything held');
      assert.deepEqual(h.since(h.pushed), []);
    });

    it("says when a clear has made a reader's copy stale", () => {
      const h = history(move(0, 1));
      const clears = h.clears;
      h.clear();
      h.push(move(1, 2));
      assert.notEqual(h.clears, clears);
      assert.deepEqual(
        h.since(0).map((e) => e.x),
        [2],
      );
    });
  });

  describe("a remote pointer's position", () => {
    /** A hand on the other end of a network arrives in lurches; drawn at its newest sample it steps rather than moves. */
    it('moves between the two samples that bracket a moment just past', () => {
      const h = history(move(0, 0), move(0.1, 100));
      // Half a sample interval behind the second one: half way between them.
      assert.deepEqual(h.smoothed(0.11, 0.06), { x: 50, y: 0 });
    });

    /** Once the hand stops there is nothing later to interpolate toward, so the answer settles on the last position. */
    it('converges on the last sample once the hand stops', () => {
      const h = history(move(0, 0), move(0.1, 100));
      assert.deepEqual(h.smoothed(1, 0.06), { x: 100, y: 0 });
    });

    /** A pointer that showed up a moment ago is better drawn where it was than not at all. */
    it('answers from the first sample, and only that', () => {
      assert.deepEqual(history(move(1, 7)).smoothed(1.01, 0.06), { x: 7, y: 0 });
      assert.equal(history().smoothed(1, 0.06), null);
    });

    /** Pure in its arguments: the same instant answers the same way played or scrubbed backwards. */
    it('answers an instant the same forwards and backwards', () => {
      const h = history(move(0, 0), move(0.1, 100), move(0.2, 100), move(0.3, 250));
      const at = (i: number) => h.smoothed(i * 0.01, 0.06)?.x ?? -1;
      const forwards = Array.from({ length: 40 }, (_, i) => at(i));
      const backwards = Array.from({ length: 40 }, (_, i) => at(39 - i));
      assert.deepEqual(forwards, [...backwards].reverse());
    });
  });
});
