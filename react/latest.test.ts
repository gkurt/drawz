// What reads its options once (a controller, a mounted surface) calls the callbacks of the
// latest render, so a component rendering again or hot reloaded is never heard stale.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { following } from './latest.ts';

interface Options {
  name: string;
  say?: (to: string) => string;
  pointer?: { down?: (n: number) => number };
  list?: number[];
}

describe('following', () => {
  it('calls the latest callback, at any depth of plain objects', () => {
    let latest: Options = { name: 'a', say: (to) => `a ${to}`, pointer: { down: (n) => n + 1 } };
    const read = following(latest, {
      get current() {
        return latest;
      },
    });
    latest = { name: 'b', say: (to) => `b ${to}`, pointer: { down: (n) => n + 2 } };
    assert.equal(read.say?.('x'), 'b x');
    assert.equal(read.pointer?.down?.(1), 3);
  });

  it('keeps the first values, the first callback where the latest left it out, and the skipped as they are', () => {
    const list = [1];
    const say = (to: string) => `a ${to}`;
    let latest: Options = { name: 'a', say, list };
    const read = following(
      latest,
      {
        get current() {
          return latest;
        },
      },
      ['say'],
    );
    latest = { name: 'b', list: [2] };
    assert.equal(read.name, 'a');
    assert.equal(read.list, list);
    assert.equal(read.say, say);
    const unskipped = following<Options>(
      { name: 'a', say },
      {
        get current() {
          return latest;
        },
      },
    );
    assert.equal(unskipped.say?.('x'), 'a x');
  });

  it('calls a method on the object it came from', () => {
    const latest = {
      word: 'b',
      say() {
        return this.word;
      },
    };
    assert.equal(
      following(
        { ...latest, word: 'a' },
        {
          get current() {
            return latest;
          },
        },
      ).say(),
      'b',
    );
  });
});
