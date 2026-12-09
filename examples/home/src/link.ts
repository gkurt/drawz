// A pretend network between drawings on one page: what each one emits reaches the others a
// moment later, as it would over a real connection.
import type { Controller, ControllerHooks } from 'drawzee';

type Emit<K extends 'emitOps' | 'emitProvisional' | 'emitTransform' | 'emitCursor'> = Parameters<NonNullable<ControllerHooks[K]>>;

export class Link {
  /** How long anything takes to arrive, in ms. */
  latency = 80;

  setLatency(ms: number): void {
    this.latency = ms;
  }
  private readonly ends = new Map<string, Controller>();

  join(author: string, controller: Controller): void {
    this.ends.set(author, controller);
  }

  /** The hooks a drawing is made with to be heard by the others. */
  hooks(author: string) {
    return {
      author,
      emitOps: (...[batch]: Emit<'emitOps'>) => this.send(author, (c) => c.applyRemoteOps(batch)),
      emitProvisional: (...[p]: Emit<'emitProvisional'>) => this.send(author, (c) => c.applyRemoteProvisional(p)),
      emitTransform: (...[frame]: Emit<'emitTransform'>) => this.send(author, (c) => c.applyRemoteTransform(frame)),
      emitCursor: (...[x, y, opts]: Emit<'emitCursor'>) => this.send(author, (c) => c.applyRemoteCursor(author, x, y, opts)),
    };
  }

  private send(from: string, deliver: (to: Controller) => void): void {
    setTimeout(() => {
      for (const [author, to] of this.ends) if (author !== from) deliver(to);
    }, this.latency);
  }
}
