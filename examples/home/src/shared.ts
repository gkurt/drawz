// What every demo on the page shares: whose turn the keyboard is, and a network between peers.
import {
  type Controller,
  DEFAULT_BINDINGS,
  defaultAction,
  detectPlatform,
  type DrawingAction,
  type OpBatch,
  type Provisional,
  type TransformPreview,
} from 'drawzee';
import type { Drawing, MountOptions, PointerHooks } from 'drawzee/dom';
import type { DrawingSource } from 'drawzee/toolbar';
import { useCallback, useSyncExternalStore } from 'react';

// Every surface hears the window's keys, so with several on one page only the one last
// pressed in may act on them, or P would arm the pen in all of them at once.
let active: Drawing | null = null;

/** The keys a drawing takes while it is the one last pressed in. */
export function keysOf(drawing: Drawing): MountOptions['keys'] {
  return { resolve: (e) => (active === drawing ? defaultAction(e) : null) };
}

/** Make `drawing` the one the keys go to, then let the press through to it. */
export function claimKeys(drawing: Drawing, then?: PointerHooks['down']): PointerHooks['down'] {
  return (e, at) => {
    active = drawing;
    return then?.(e, at);
  };
}

export function setActive(drawing: Drawing): void {
  active = drawing;
}

// A drawing announces what its gestures and keys change, never what the page sets on its
// controller itself (a tool, a colour, a pointer), so the page tells its own readers.
const touchedBy = new WeakMap<Drawing, Set<() => void>>();

/** Say the page changed `drawing` itself, so everything reading it reads again. */
export function touched(drawing: Drawing): void {
  for (const listener of touchedBy.get(drawing) ?? []) listener();
}

function listenTouched(drawing: Drawing, listener: () => void): () => void {
  const own = touchedBy.get(drawing) ?? new Set();
  touchedBy.set(drawing, own);
  own.add(listener);
  const off = drawing.subscribe(listener);
  return () => {
    own.delete(listener);
    off();
  };
}

const sources = new WeakMap<Drawing, DrawingSource>();

/** The drawing as a toolbar hears it: its own changes and the page's. The same object each
 *  time, as a provider keeps one model per source. */
export function sourceOf(drawing: Drawing): DrawingSource {
  let source = sources.get(drawing);
  if (!source) {
    source = { controller: drawing.controller, subscribe: (listener) => listenTouched(drawing, listener) };
    sources.set(drawing, source);
  }
  return source;
}

/** `useDrawingState`, also hearing what the page set itself ({@link touched}). The answer must be a primitive. */
export function useValue<T>(drawing: Drawing, read: (c: Controller) => T): T {
  const subscribe = useCallback((listener: () => void) => listenTouched(drawing, listener), [drawing]);
  return useSyncExternalStore(subscribe, () => read(drawing.controller));
}

const mac = detectPlatform() === 'mac';

/** The first chord bound to an action, spelled for this platform. */
export function chordOf(action: DrawingAction): string {
  const chord = DEFAULT_BINDINGS[action][0];
  if (!chord) return '';
  return chord
    .replace('CmdOrCtrl+', mac ? '⌘' : 'Ctrl+')
    .replace('Shift+', mac ? '⇧' : 'Shift+')
    .replace('Alt+', mac ? '⌥' : 'Alt+')
    .replace('Arrow', '')
    .replace('Backspace', '⌫')
    .replace('Escape', 'Esc');
}

type Message =
  | { kind: 'ops'; batch: OpBatch }
  | { kind: 'provisional'; p: Provisional }
  | { kind: 'transform'; frame: TransformPreview }
  | { kind: 'cursor'; x: number; y: number; opts: { kind: string; down: boolean; color: string; pressure?: number } };

/**
 * A pretend network between peers: committed ops are reliable and wait out a disconnect,
 * everything live is best effort and dropped while offline, as a real pair of transports
 * would be.
 */
export class Net {
  private latency = 80;
  private online = true;
  private readonly peers = new Map<string, Controller>();
  private readonly held: { from: string; batch: OpBatch }[] = [];
  private inFlight = 0;
  private readonly listeners = new Set<() => void>();

  join(author: string, controller: Controller): void {
    this.peers.set(author, controller);
  }

  /** The hooks a peer passes its controller to be heard by the others. */
  hooksFor(author: string) {
    return {
      author,
      emitOps: (batch: OpBatch) => this.send(author, { kind: 'ops', batch }),
      emitProvisional: (p: Provisional) => this.send(author, { kind: 'provisional', p }),
      emitTransform: (frame: TransformPreview) => this.send(author, { kind: 'transform', frame }),
      emitCursor: (x: number, y: number, opts: { kind: string; down: boolean; color: string; pressure?: number }) =>
        this.send(author, { kind: 'cursor', x, y, opts }),
    };
  }

  getLatency(): number {
    return this.latency;
  }

  setLatency(ms: number): void {
    this.latency = ms;
  }

  isOnline(): boolean {
    return this.online;
  }

  /** Committed batches waiting for the connection to come back. */
  pending(): number {
    return this.held.length + this.inFlight;
  }

  setOnline(on: boolean): void {
    this.online = on;
    if (on) for (const { from, batch } of this.held.splice(0)) this.send(from, { kind: 'ops', batch });
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private send(from: string, message: Message): void {
    if (!this.online) {
      if (message.kind === 'ops') {
        this.held.push({ from, batch: message.batch });
        this.notify();
      }
      return;
    }
    const reliable = message.kind === 'ops';
    if (reliable) this.inFlight += 1;
    setTimeout(() => {
      if (reliable) this.inFlight -= 1;
      for (const [author, peer] of this.peers) if (author !== from) deliver(peer, from, message);
      if (reliable) this.notify();
    }, this.latency);
  }
}

function deliver(peer: Controller, from: string, message: Message): void {
  switch (message.kind) {
    case 'ops':
      peer.applyRemoteOps(message.batch);
      return;
    case 'provisional':
      peer.applyRemoteProvisional(message.p);
      return;
    case 'transform':
      peer.applyRemoteTransform(message.frame);
      return;
    case 'cursor':
      peer.applyRemoteCursor(from, message.x, message.y, message.opts);
  }
}

/** Whether two peers hold the same drawing: every shape, frame, thread and the ground, field for field. */
export function sameScene(a: Controller, b: Controller): boolean {
  return fingerprint(a) === fingerprint(b);
}

function fingerprint(c: Controller): string {
  const snap = c.scene.snapshot();
  const byId = (rows: { id: string }[] | undefined) => stable([...(rows ?? [])].sort((x, y) => (x.id < y.id ? -1 : 1)));
  return [byId(snap.shapes), byId(snap.frames), byId(snap.threads), byId(snap.messages), stable(snap.ground ?? null)].join('|');
}

// Peers that merged the same fields in a different order hold objects whose keys differ in
// order alone, which is the same drawing.
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Hand `file` to the browser as a download named `name`. */
export function download(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
