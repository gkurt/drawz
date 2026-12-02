/**
 * How many presses in a row a press is. A DOM `PointerEvent` cannot say: `detail` carries
 * a click count on `mousedown`, and is 0 on `pointerdown` — which is the event every
 * surface here draws from, since it is the one a pen and a finger raise too.
 *
 * One counter per surface, fed the press in logical page coordinates.
 */

/** How long after a press another is still the same one, doubled (ms). The interval an OS
 *  double-click uses; nothing here reads a system preference, and a pen is slower than a mouse. */
const REPEAT_MS = 450;

/** How far a repeat may land from the first press and still be about the same thing
 *  (logical units). A finger wanders more than a mouse; a second thing to press is further off. */
const REPEAT_SLOP = 10;

export class TapCounter {
  private at = 0;
  private x = 0;
  private y = 0;
  private count = 0;

  /** Record a press and answer how many it is: 1 for a fresh one, 2 for a double, and on. */
  press(x: number, y: number): number {
    const now = performance.now();
    const repeat =
      this.count > 0 && now - this.at <= REPEAT_MS && Math.hypot(x - this.x, y - this.y) <= REPEAT_SLOP;
    this.count = repeat ? this.count + 1 : 1;
    this.at = now;
    this.x = x;
    this.y = y;
    return this.count;
  }

  /** Forget the run, so what follows is a fresh press: a tool change, a surface losing the pointer. */
  reset(): void {
    this.count = 0;
  }
}
