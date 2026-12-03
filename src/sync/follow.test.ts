import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { DrawSyncEnvelope } from './docsync.ts';
import { LogFollower, type LogFollowerOptions } from './follow.ts';
import type { OpBatch, PutOp } from './ops.ts';

const op = (id: string): PutOp => ({ id, stamp: { c: 1, a: 'a' }, fields: {} });
const ops = (...ids: string[]): OpBatch => ids.map(op);

/** A drawing that records what it was told, and a follower over it. */
function follower(pull: LogFollowerOptions['pull'], more: Partial<LogFollowerOptions> = {}) {
  const told: string[] = [];
  const pulls: (number | null)[][] = [];
  const f = new LogFollower({
    controller: {
      resetScene: () => told.push('reset'),
      applyRemoteOps: (batch) => told.push(`apply ${batch.map((o) => o.id).join(',')}`),
    },
    pull: (epoch, have) => {
      pulls.push([epoch, have]);
      return pull(epoch, have);
    },
    changed: () => told.push('changed'),
    ...more,
  });
  return { f, told, pulls };
}

describe('LogFollower', () => {
  it('enters a log from its start and applies what follows', () => {
    const { f, told, pulls } = follower(() => null);
    f.deliver({ epoch: 3, base: 0, ops: ops('a') });
    f.deliver({ epoch: 3, base: 1, ops: ops('b') });
    assert.deepEqual(told, ['reset', 'apply a', 'changed', 'apply b', 'changed']);
    assert.deepEqual(pulls, []);
    assert.equal(f.have, 2);
  });

  it('heals a hole with a pull from where it stands, answered at once', () => {
    const { f, told, pulls } = follower((_, have) => ({ epoch: 3, base: have, ops: ops('b', 'c') }));
    f.deliver({ epoch: 3, base: 0, ops: ops('a') });
    f.deliver({ epoch: 3, base: 2, ops: ops('c') });
    assert.deepEqual(pulls, [[3, 1]]);
    assert.deepEqual(told.slice(-2), ['apply b,c', 'changed']);
    assert.equal(f.have, 3);
  });

  it('keeps one pull in flight, pulling once more for a hole shown meanwhile', async () => {
    let answer: (env: DrawSyncEnvelope) => void = () => {};
    const { f, pulls } = follower(
      () =>
        new Promise<DrawSyncEnvelope>((settle) => {
          answer = settle;
        }),
    );
    f.pull();
    f.pull();
    f.deliver({ epoch: 3, base: 4, ops: ops('e') });
    assert.equal(pulls.length, 1, 'one pull in flight');
    answer({ epoch: 3, base: 0, ops: ops('a', 'b') });
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(pulls, [
      [null, 0],
      [3, 2],
    ]);
  });

  it("a pull's own answer never asks again", () => {
    const { f, pulls } = follower(() => ({ epoch: 3, base: 7, ops: ops('h') }));
    f.pull();
    assert.equal(pulls.length, 1);
  });

  it('a pull answered later through deliver, as a message, is not in flight', () => {
    const { f, pulls } = follower(() => undefined);
    f.pull();
    f.pull();
    assert.equal(pulls.length, 2);
  });

  it('tells the page of a restarted log and of what it applied', () => {
    const resets: number[] = [];
    const applied: string[] = [];
    const { f } = follower(() => null, { onReset: () => resets.push(1), onApply: (b) => applied.push(...b.map((o) => o.id)) });
    f.deliver({ epoch: 3, base: 0, ops: ops('a') });
    f.deliver({ epoch: 4, base: 0, ops: ops('z') });
    assert.equal(resets.length, 2);
    assert.deepEqual(applied, ['a', 'z']);
  });

  it('a failed pull is reported and the next one goes', async () => {
    const errors: unknown[] = [];
    let fail = true;
    const { f, pulls } = follower(() => (fail ? Promise.reject(new Error('gone')) : null), { onError: (e) => errors.push(e) });
    f.pull();
    await Promise.resolve();
    await Promise.resolve();
    fail = false;
    f.pull();
    assert.equal(errors.length, 1);
    assert.equal(pulls.length, 2);
  });

  it('restarts for another log: the drawing emptied, and the next pull asks whole', () => {
    const { f, told, pulls } = follower(() => null);
    f.deliver({ epoch: 3, base: 0, ops: ops('a') });
    f.restart();
    f.pull();
    assert.deepEqual(told.slice(-2), ['reset', 'changed']);
    assert.deepEqual(pulls, [[null, 0]]);
  });
});
