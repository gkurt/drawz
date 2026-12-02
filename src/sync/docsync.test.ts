import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DocSync } from "./docsync.ts";
import type { OpBatch, PutOp } from "./ops.ts";

const op = (id: string): PutOp => ({ id, stamp: [1, 0, "a"] as never, fields: {} });
const ops = (...ids: string[]): OpBatch => ids.map(op);

describe("DocSync", () => {
  it("enters a fresh epoch from its beginning with a reset", () => {
    const d = new DocSync();
    const act = d.absorb({ epoch: 7, base: 0, ops: ops("a:1", "a:2") });
    assert.deepEqual(act, { reset: true, apply: ops("a:1", "a:2"), request: false });
    assert.equal(d.have, 2);
    assert.equal(d.knownEpoch, 7);
  });

  it("applies contiguous deliveries and advances", () => {
    const d = new DocSync();
    d.absorb({ epoch: 7, base: 0, ops: ops("a:1") });
    const act = d.absorb({ epoch: 7, base: 1, ops: ops("a:2", "a:3") });
    assert.deepEqual(act, { reset: false, apply: ops("a:2", "a:3"), request: false });
    assert.equal(d.have, 3);
  });

  it("applies an overlapping re-delivery without regressing", () => {
    const d = new DocSync();
    d.absorb({ epoch: 7, base: 0, ops: ops("a:1", "a:2", "a:3") });
    // A full-log resend (the log's owner healing a lagged relay) overlaps what we have.
    const act = d.absorb({ epoch: 7, base: 0, ops: ops("a:1", "a:2", "a:3", "a:4") });
    assert.equal(act.reset, false);
    assert.equal(act.apply?.length, 4);
    assert.equal(d.have, 4);
  });

  it("asks for a sync instead of applying around a hole", () => {
    const d = new DocSync();
    d.absorb({ epoch: 7, base: 0, ops: ops("a:1") });
    const act = d.absorb({ epoch: 7, base: 5, ops: ops("a:6") });
    assert.deepEqual(act, { reset: false, apply: null, request: true });
    assert.equal(d.have, 1, "a gapped delivery advances nothing");
  });

  it("asks for a sync on an epoch change that doesn't start at 0", () => {
    const d = new DocSync();
    d.absorb({ epoch: 7, base: 0, ops: ops("a:1") });
    const act = d.absorb({ epoch: 9, base: 3, ops: ops("a:4") });
    assert.deepEqual(act, { reset: false, apply: null, request: true });
    assert.equal(d.knownEpoch, 7, "the new epoch is not adopted mid-log");
  });

  it("resets the scene when the log restarted (clear-all, owner restart)", () => {
    const d = new DocSync();
    d.absorb({ epoch: 7, base: 0, ops: ops("a:1", "a:2") });
    const act = d.absorb({ epoch: 9, base: 0, ops: [] });
    assert.deepEqual(act, { reset: true, apply: [], request: false });
    assert.equal(d.have, 0);
    assert.equal(d.knownEpoch, 9);
  });

  it("reset() forgets the position so the next delivery re-enters", () => {
    const d = new DocSync();
    d.absorb({ epoch: 7, base: 0, ops: ops("a:1") });
    d.reset();
    assert.equal(d.knownEpoch, null);
    const act = d.absorb({ epoch: 7, base: 0, ops: ops("a:1") });
    assert.equal(act.reset, true);
  });
});
