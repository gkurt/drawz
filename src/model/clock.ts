/**
 * Logical clock for last-write-wins merge. A {@link Stamp} is a Lamport counter tagged with
 * the author id: a total order across peers with no shared wall clock. Each peer advances its
 * counter past every incoming stamp, so a reply is always newer, and the higher stamp wins
 * each field identically on every peer.
 */

/** A comparable logical timestamp. */
export interface Stamp {
  /** Monotonic per-author Lamport counter. */
  c: number;
  /** Author id, used only to break counter ties. */
  a: string;
}

/** Order two stamps: by counter, then by author id. */
export function compareStamp(x: Stamp, y: Stamp): number {
  if (x.c !== y.c) return x.c - y.c;
  return x.a < y.a ? -1 : x.a > y.a ? 1 : 0;
}

/** True when `x` is strictly newer than `y`. */
export function isNewer(x: Stamp, y: Stamp): boolean {
  return compareStamp(x, y) > 0;
}

/**
 * A monotonic Lamport clock for one author. {@link tick} mints the next local stamp;
 * {@link observe} folds a remote stamp in.
 */
export class Clock {
  private counter = 0;
  private readonly author: string;

  constructor(author: string) {
    this.author = author;
  }

  /** Mint the next stamp for a local op. */
  tick(): Stamp {
    this.counter += 1;
    return { c: this.counter, a: this.author };
  }

  /** Advance past a remote stamp so future local stamps outrank it. */
  observe(stamp: Stamp): void {
    if (stamp.c > this.counter) this.counter = stamp.c;
  }
}
