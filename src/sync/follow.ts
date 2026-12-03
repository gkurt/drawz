import type { Controller } from '#src/controller.ts';
import { DocSync, type DrawSyncEnvelope } from './docsync.ts';
import type { OpBatch } from './ops.ts';

/** What a {@link LogFollower} is told and asks for. */
export interface LogFollowerOptions {
  /** The drawing the log is applied to. */
  controller: Pick<Controller, 'resetScene' | 'applyRemoteOps'>;
  /**
   * Ask the log's owner for what this peer lacks: everything of `epoch` from `have` on, or the
   * whole log when `epoch` is not the log's (`null` before the first delivery). Answer with
   * the envelope, a promise of one, or nothing when the answer comes back as a later
   * {@link LogFollower.deliver}.
   */
  pull: (epoch: number | null, have: number) => DrawSyncEnvelope | null | undefined | Promise<DrawSyncEnvelope | null | undefined>;
  /** After the scene changed, to repaint it. */
  changed?: () => void;
  /** The log restarted, and the scene was emptied for it. */
  onReset?: () => void;
  /** Ops applied, the peer's own echoed back among them. */
  onApply?: (ops: OpBatch) => void;
  /** A pull failed, or answered with something that would not apply. The next delivery asks again. */
  onError?: (err: unknown) => void;
}

/**
 * A drawing kept in step with a committed-op log someone else owns: every delivery, pushed or
 * pulled, goes through {@link deliver}, and a hole in front of one is healed by pulling from
 * where the drawing stands ({@link DocSync}). One pull is in flight at a time; a hole a push
 * shows meanwhile is pulled for once that one lands. A pull's own answer starts from where it
 * was asked, so it never asks again on its own.
 */
export class LogFollower {
  private readonly position = new DocSync();
  private readonly options: LogFollowerOptions;
  private pulling = false;
  private pullAgain = false;

  constructor(options: LogFollowerOptions) {
    this.options = options;
  }

  /** How many ops of the current log the drawing holds. */
  get have(): number {
    return this.position.have;
  }

  /** The log's epoch the drawing follows, `null` before the first delivery. */
  get knownEpoch(): number | null {
    return this.position.knownEpoch;
  }

  /** One delivery from the log's owner. */
  deliver(envelope: DrawSyncEnvelope): void {
    if (this.take(envelope)) this.pull();
  }

  /** Ask the owner for what the drawing lacks: on mount, or when a channel that may have
   *  dropped deliveries opens again. */
  pull(): void {
    if (this.pulling) {
      this.pullAgain = true;
      return;
    }
    this.pulling = true;
    let answer: ReturnType<LogFollowerOptions['pull']>;
    try {
      answer = this.options.pull(this.position.knownEpoch, this.position.have);
    } catch (err) {
      this.settle(err);
      return;
    }
    if (answer instanceof Promise) {
      answer.then(
        (env) => this.answered(env),
        (err: unknown) => this.settle(err),
      );
    } else {
      this.answered(answer);
    }
  }

  /** Forget the log and empty the drawing, for a peer moving to another log; {@link pull}
   *  then asks for the new one whole. */
  restart(): void {
    this.position.reset();
    this.options.controller.resetScene();
    this.options.changed?.();
  }

  private answered(env: DrawSyncEnvelope | null | undefined): void {
    try {
      if (env) this.take(env);
      this.settle(null);
    } catch (err) {
      this.settle(err);
    }
  }

  private settle(err: unknown): void {
    if (err !== null) this.options.onError?.(err);
    this.pulling = false;
    if (!this.pullAgain) return;
    this.pullAgain = false;
    this.pull();
  }

  /** Applies a delivery; whether it showed a hole. */
  private take(envelope: DrawSyncEnvelope): boolean {
    const { epoch, base, ops } = envelope;
    const act = this.position.absorb({ epoch, base, ops });
    const { controller, changed, onReset, onApply } = this.options;
    if (act.reset) {
      controller.resetScene();
      onReset?.();
    }
    if (act.apply) {
      controller.applyRemoteOps(act.apply);
      onApply?.(act.apply);
    }
    if (act.reset || act.apply) changed?.();
    return act.request;
  }
}
