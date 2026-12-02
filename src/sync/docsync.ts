import type { OpBatch } from "./ops.ts";

/**
 * One committed-op delivery from the per-source draw log the document's owner keeps, stamped
 * with where it sits.
 * `epoch` names the log's lifetime and changes whenever the log restarts, so a peer can tell
 * "the document went away" from "I missed some of it". `base` is the index of `ops[0]`, so a peer that has applied `have` ops can tell a contiguous (or overlapping; ops are idempotent under LWW) delivery from one with a hole in front.
 */
export interface DrawSyncEnvelope {
  epoch: number;
  base: number;
  ops: OpBatch;
}

/** What {@link DocSync.absorb} decided, in order: reset the scene (epoch changed), then apply, or instead ask the log's owner for `draw-sync` from {@link DocSync.have} (a gap). */
export interface DocSyncAction {
  reset: boolean;
  apply: OpBatch | null;
  request: boolean;
}

/**
 * A peer's position in the owner's committed-op log, and the one rule for advancing it. Every
 * delivery is a {@link DrawSyncEnvelope} absorbed here. LWW makes over-delivery harmless, so
 * the only failure to catch is a hole, and the answer is never to apply around it but to ask
 * for everything since {@link have}. The scene owner holds one of these beside the scene, which makes "ops arrived before anyone listened" impossible.
 */
export class DocSync {
  private epoch: number | null = null;
  private count = 0;

  /** How many ops of the current epoch's log this peer has applied. */
  get have(): number {
    return this.count;
  }

  /** The log epoch this peer is tracking, `null` before the first delivery. Sent on a `draw-sync` request so the log's owner can tell a stale peer. */
  get knownEpoch(): number | null {
    return this.epoch;
  }

  /** Feed one envelope; returns what the scene owner must do, in field order ({@link DocSyncAction}). */
  absorb(env: DrawSyncEnvelope): DocSyncAction {
    if (this.epoch !== env.epoch) {
      // A new epoch is only enterable from its beginning.
      if (env.base === 0) {
        this.epoch = env.epoch;
        this.count = env.ops.length;
        return { reset: true, apply: env.ops, request: false };
      }
      return { reset: false, apply: null, request: true };
    }
    if (env.base > this.count) {
      return { reset: false, apply: null, request: true };
    }
    // Contiguous or overlapping: apply everything (idempotent) and advance.
    this.count = Math.max(this.count, env.base + env.ops.length);
    return { reset: false, apply: env.ops, request: false };
  }

  /** Forget the position entirely (the scene beside it was reset). The next delivery re-enters via its epoch. */
  reset(): void {
    this.epoch = null;
    this.count = 0;
  }
}
