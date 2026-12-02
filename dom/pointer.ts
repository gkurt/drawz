import {
  cmdOrCtrlHeld,
  type Controller,
  gestureMods,
  instrumentFor,
  mergedBefore,
  type Point,
  type PointerSample,
  TapCounter,
} from '#src/index.ts';

/** What a press needs of the text box: whether one is open, and to open or close one. */
export interface TextEntry {
  readonly open: boolean;
  openOn(id: string): void;
  close(): void;
}

export interface PointerInputOptions {
  /** A pointer sample as a point on the page, its pressure in `p`. */
  toPoint: (e: PointerSample) => Point;
  text: TextEntry;
  /** Whether a press takes the pointer for its gesture; absent, every press but a finger's
   *  (a finger's capture would hold a page scroll it was not meant for). */
  capture?: (e: PointerEvent) => boolean;
}

/**
 * Pointer events to a {@link Controller}: what every surface does with a press, a move and a
 * release once it has decided the pointer is the drawing's. A press while a box is open
 * submits it and nothing else; a second press on text with the Select tool opens a box on
 * it; anything else goes to the controller with its modifiers, its instrument and how many
 * presses in a row it is.
 */
export class PointerInput {
  private readonly controller: Controller;
  private readonly options: PointerInputOptions;
  private readonly taps = new TapCounter();

  constructor(controller: Controller, options: PointerInputOptions) {
    this.controller = controller;
    this.options = options;
  }

  /** `selecting`: the press is the Select tool's whatever is in hand (somewhere nothing may
   *  be drawn, see `Controller.pointerDown`). `on`: the element that takes the pointer for
   *  the gesture; absent, the one listening (a React handler's `nativeEvent` has the root
   *  there, so it passes its own). */
  down(e: PointerEvent, { selecting = false, on }: { selecting?: boolean; on?: Element } = {}): void {
    const { controller, options } = this;
    // A press otherwise moves focus to the document after this handler, off the box about
    // to open or already open.
    if (controller.getTool() === 'text' || options.text.open) e.preventDefault();
    // The way out of writing is not the way into writing again.
    if (options.text.open) {
      options.text.close();
      return;
    }
    const pt = options.toPoint(e);
    const taps = this.taps.press(pt.x, pt.y);
    // A second press may open a box on held text, which the controller decides.
    if (taps > 1) e.preventDefault();
    if ((selecting || controller.getTool() === 'select') && taps > 1) {
      const id = controller.textAt(pt);
      if (id) {
        options.text.openOn(id);
        return;
      }
    }
    if (options.capture?.(e) ?? e.pointerType !== 'touch') (on ?? (e.currentTarget as Element | null))?.setPointerCapture?.(e.pointerId);

    // Shift or the platform's ⌘/Ctrl adds to a selection (Ctrl on a Mac is a right click); the right button opens a selected arrow's
    // marker picker; Alt drags copies.
    controller.pointerDown(pt, {
      additive: e.shiftKey || cmdOrCtrlHeld(e),
      secondary: e.button === 2,
      by: instrumentFor(e.pointerType),
      taps,
      duplicate: e.altKey,
      selecting,
    });
  }

  move(e: PointerEvent): void {
    const { toPoint } = this.options;
    this.controller.pointerMove(toPoint(e), gestureMods(e), mergedBefore(e).map(toPoint));
  }

  /** `keep` false when the browser took the pointer back mid-gesture: what it was making
   *  is dropped. */
  up(e: PointerEvent, keep = true): void {
    if (keep) this.controller.pointerUp(this.options.toPoint(e), gestureMods(e));
    else this.controller.cancelStroke();
  }

  /** Off the surface: nothing is hovered, and the next press starts a fresh count. */
  leave(): void {
    this.controller.clearHover();
    this.taps.reset();
  }
}
