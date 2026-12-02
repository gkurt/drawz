/**
 * What a pointer has done, as the one input every renderer reads. Body, trails and marks
 * are all functions of an event history and an instant, never of state accumulated frame
 * to frame: a live view runs forward, a replay is scrubbed both ways, a screenshot asks
 * about one frozen instant. Nothing derived is stored; the indexes over the history
 * ({@link PointerHistory.presses}) are pure caches, rebuilt rather than maintained.
 *
 * Coordinates and clocks are the producer's own (video frame pixels on the video's
 * seconds, or fractions of the source on `performance.now() / 1000`). The drawing surface hands
 * renderers a projection.
 */

/** Which button, by logical role. Logical, not physical: macOS lets the left button be the
 *  secondary click, and a viewer cannot know. */
export type MouseButton = 'primary' | 'secondary' | 'middle' | 'other';

/** Who caused it: the one at the machine (`operator`), or a connected peer (`client`). */
export type MouseActor = 'operator' | 'client';

/** One thing that happened to a pointer. Flat rather than a union: both producers build
 *  these from flat records, and `kind` says which fields mean anything. */
export interface PointerEvent {
  /** The producer's own clock, in seconds. */
  at: number;
  kind: 'move' | 'down' | 'up' | 'scroll';
  /** The producer's own space. */
  x: number;
  y: number;
  button?: MouseButton;
  /** `2` for the second click of a double, `3` for a triple. */
  clicks?: number;
  /** One wheel movement, `scroll` only. */
  dx?: number;
  dy?: number;
  /** Stylus pressure, 0 to 1, where the device reports it. Absent is not zero: a renderer
   *  that needs a number picks its own default. */
  pressure?: number;
  /** Modifiers held, in the producer's fixed order. Never spells anything. */
  mods?: string[];
  by?: MouseActor;
}

/** A press paired with its release, the one thing the marks and a trail walk the whole history for. */
export interface Press {
  at: number;
  /** `null` while still held, which at the end of a recorded session is a real
   *  answer. */
  until: number | null;
  x: number;
  y: number;
  /** Where the button came up, which for a drag is somewhere else. */
  upX: number;
  upY: number;
  button: MouseButton;
  clicks?: number;
  mods: string[];
  by: MouseActor;
}

/** Index of the first event strictly after `at`. */
function firstAfter(events: readonly PointerEvent[], at: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]!.at <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of the first event at or after `at`. */
function firstAtOrAfter(events: readonly PointerEvent[], at: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]!.at < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A pointer's events in time order, with the queries renderers ask. One class for both
 *  producers: a recorded session builds one from its tracks; a live session pushes and
 *  {@link trim}s. */
export class PointerHistory {
  private events: PointerEvent[];
  /** Each held event's place in the order pushed, beside it: what lets a reader keeping its
   *  own copy take only what is new ({@link since}), whatever {@link trim} dropped. */
  private seqs: number[];
  /** The place of the newest event ever pushed. */
  private last: number;
  /** How many times {@link clear} has run: a reader's copy is stale once this moves. */
  private cleared = 0;
  /** Paired presses, rebuilt whenever the events change. A cache, not state. */
  private pressed: Press[] | null = null;

  constructor(events: PointerEvent[] = []) {
    this.events = events;
    this.seqs = events.map((_, i) => i + 1);
    this.last = events.length;
  }

  /** How many events are held. */
  get size(): number {
    return this.events.length;
  }

  /** The place of the newest event ever pushed, to hand back to {@link since}. */
  get pushed(): number {
    return this.last;
  }

  /** How many times the history has been cleared. */
  get clears(): number {
    return this.cleared;
  }

  /** The events pushed after place `seq` that are still held, oldest first. */
  since(seq: number): PointerEvent[] {
    let i = this.seqs.length;
    while (i > 0 && this.seqs[i - 1]! > seq) i -= 1;
    return this.events.slice(i);
  }

  /** Take one event. Events must arrive in time order; an out-of-order push is clamped to
   *  the last stamp rather than rejected, since a clock that stepped back is not worth a click. */
  push(event: PointerEvent): void {
    const last = this.events[this.events.length - 1];
    this.events.push(last && event.at < last.at ? { ...event, at: last.at } : event);
    this.seqs.push((this.last += 1));
    this.pressed = null;
  }

  /** Every event in `[from, to]`, in order. */
  between(from: number, to: number): PointerEvent[] {
    const out: PointerEvent[] = [];
    for (let i = firstAtOrAfter(this.events, from); i < this.events.length; i += 1) {
      const event = this.events[i]!;
      if (event.at > to) break;
      out.push(event);
    }
    return out;
  }

  /** The positions in `[from, to]`. Every event carries one, not just `move`: a trail that
   *  skipped presses would start late and end early. */
  path(from: number, to: number): PointerEvent[] {
    return this.between(from, to);
  }

  /**
   * Where a remote pointer is drawn at `atSecs`: interpolated between the two samples that
   * bracket a moment `behind` seconds ago. Drawn at its latest sample a networked hand
   * lurches; rendering a little behind buys the pair an interpolation needs. Not for a
   * local pointer, which has no jitter to hide. Position only: the letters stay at the
   * instants they happened. Falls back to the last known position once the hand stops.
   */
  smoothed(atSecs: number, behind: number): { x: number; y: number } | null {
    const want = atSecs - behind;
    const before = this.at(want);
    if (!before) {
      // The stream has only just started; the first sample beats no pointer.
      const first = this.events[0];
      return first ? { x: first.x, y: first.y } : null;
    }
    const after = this.events[firstAfter(this.events, want)];
    if (!after || !(after.at > before.at)) return { x: before.x, y: before.y };
    const t = Math.min(1, Math.max(0, (want - before.at) / (after.at - before.at)));
    return {
      x: before.x + (after.x - before.x) * t,
      y: before.y + (after.y - before.y) * t,
    };
  }

  /** The last position at or before `atSecs`, or `null` before the first event. */
  at(atSecs: number): PointerEvent | null {
    const i = firstAfter(this.events, atSecs);
    return i > 0 ? this.events[i - 1]! : null;
  }

  /** Presses overlapping `[from, to]`, paired with their releases. Pairing walks the whole
   *  history, so it is cached. An `up` with no `down` is dropped, not invented. */
  presses(from: number, to: number): Press[] {
    const all = (this.pressed ??= this.pair());
    return all.filter((press) => press.at <= to && (press.until === null || press.until >= from));
  }

  /**
   * Scroll ticks in `[from, to]`, coalesced into bursts at query time, so one function
   * serves both producers: a recorded session's ticks arrive already grouped and group
   * alone; a live session's arrive raw. A burst is stamped at its last tick, so the carets keep
   * flowing while the wheel is still turning.
   */
  bursts(from: number, to: number, gapSecs: number): PointerEvent[] {
    const out: PointerEvent[] = [];
    // Reach back a gap before the window: a burst that began earlier is still one burst.
    for (const event of this.between(from - gapSecs, to)) {
      if (event.kind !== 'scroll') continue;
      const open = out[out.length - 1];
      if (open && event.at - open.at <= gapSecs) {
        open.at = event.at;
        open.x = event.x;
        open.y = event.y;
        open.dx = (open.dx ?? 0) + (event.dx ?? 0);
        open.dy = (open.dy ?? 0) + (event.dy ?? 0);
        open.mods = event.mods;
        continue;
      }
      out.push({ ...event });
    }
    return out.filter((burst) => burst.at >= from);
  }

  /**
   * Drop everything before `atSecs - keepSecs`, a live producer's only bound.
   *
   * A `down` is spared while its press is open or its release is still inside the window:
   * trimming it makes the press stop existing (the `up` pairs with nothing) and everything
   * derived from it vanishes at once. Two shipped bugs, one either side of the release.
   * `keepSecs` covers the longest thing anything derives from a release. Only the `down`
   * is spared; everything inside the press goes, so an hour's drag costs one event.
   */
  trim(atSecs: number, keepSecs: number): void {
    const cutoff = atSecs - keepSecs;
    if (this.events.length === 0 || this.events[0]!.at >= cutoff) return;
    const spared = this.downsStillDrawn(cutoff);
    const keeps = this.events.map((event) => event.at >= cutoff || spared.has(event));
    if (keeps.every(Boolean)) return;
    this.events = this.events.filter((_, i) => keeps[i]);
    this.seqs = this.seqs.filter((_, i) => keeps[i]);
    this.pressed = null;
  }

  /** The `down` events whose press is still drawn at `cutoff`, by identity, so {@link trim}
   *  can spare them without an index into an array it is about to rewrite. */
  private downsStillDrawn(cutoff: number): Set<PointerEvent> {
    const open = new Map<MouseButton, PointerEvent>();
    const spared = new Set<PointerEvent>();
    for (const event of this.events) {
      const button = event.button ?? 'other';
      // The wheel press opens nothing (see `pair`), so it is never spared.
      if (event.kind === 'down' && button !== 'middle') {
        open.set(button, event);
        continue;
      }
      if (event.kind !== 'up') continue;
      const down = open.get(button);
      if (!down) continue;
      open.delete(button);
      // Released, but the release is still inside the window: the streak is draining.
      if (event.at >= cutoff) spared.add(down);
    }
    // Still held: no bound at all.
    for (const down of open.values()) spared.add(down);
    return spared;
  }

  /** Forget everything. */
  clear(): void {
    this.events.length = 0;
    this.seqs.length = 0;
    this.cleared += 1;
    this.pressed = null;
  }

  private pair(): Press[] {
    const presses: Press[] = [];
    const open = new Map<MouseButton, number>();
    for (const event of this.events) {
      const button = event.button ?? 'other';
      if (event.kind === 'down') {
        // A wheel press opens nothing: it cannot be dragged and draws as a one-shot.
        if (button === 'middle') continue;
        open.set(button, presses.length);
        presses.push({
          at: event.at,
          until: null,
          x: event.x,
          y: event.y,
          upX: event.x,
          upY: event.y,
          button,
          clicks: event.clicks,
          mods: event.mods ?? [],
          by: event.by ?? 'operator',
        });
        continue;
      }
      if (event.kind !== 'up') continue;
      const index = open.get(button);
      if (index === undefined) continue;
      open.delete(button);
      const press = presses[index]!;
      press.until = event.at;
      press.upX = event.x;
      press.upY = event.y;
    }
    return presses;
  }
}
