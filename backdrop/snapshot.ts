import { DRAWZEE_ATTR } from '#dom/attr.ts';
import type { Backdrop } from '#src/index.ts';
import { Changes } from './changes.ts';

/**
 * Takes a picture of an element, leaving out each node `filter` refuses: the page's choice of
 * library, e.g. modern-screenshot's
 * `(el, filter) => domToCanvas(el, { filter, scale: devicePixelRatio })`, or snapdom's or
 * html2canvas's equivalent. drawzee depends on none of them.
 */
export type Capture = (element: HTMLElement, filter: (node: Node) => boolean) => Promise<CanvasImageSource>;

export interface SnapshotBackdropOptions {
  /** Least time between two captures, in ms: a capture walks and serialises the whole element.
   *  250 by default. */
  throttle?: number;
  /** What else to leave out of the picture. drawzee's own elements always are. */
  filter?: (node: Node) => boolean;
}

/** A backdrop taken from the page, which can also be told to take its picture again. */
export interface SnapshotBackdrop extends Backdrop {
  subscribe(onChange: () => void): () => void;
  /** Take the picture again, for a change no observer sees (a canvas inside, a video). */
  changed(): void;
}

function ours(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return !!el?.closest(`[${DRAWZEE_ATTR}]`);
}

/**
 * The pixels behind the ink from a part of the page: `element` as `capture` pictures it, laid
 * where the element is now. Taken again after the element changes (its nodes, its size, a
 * scroll inside it, a picture or a font loading), at most once per `throttle`, and only while
 * something paints from it: a page with no mosaic never pays for a capture.
 *
 * A capture is asynchronous, so a mosaic shows the last picture taken: stale for a moment
 * after a change, never readable, since the mosaic is opaque over what it hides. Before the
 * first, a mosaic is the neutral block.
 */
export function snapshotBackdrop(element: HTMLElement, capture: Capture, options: SnapshotBackdropOptions = {}): SnapshotBackdrop {
  const throttle = options.throttle ?? 250;
  const filter = (node: Node) => !ours(node) && (options.filter?.(node) ?? true);
  let picture: CanvasImageSource | null = null;
  /** Whether the element changed since the picture was taken. */
  let dirty = true;
  /** Whether anything painted from the picture since it was last taken. */
  let wanted = false;
  let busy = false;
  let last = 0;
  let timer: number | undefined;

  const take = () => {
    timer = undefined;
    if (busy || !dirty || !wanted) return;
    const wait = last + throttle - performance.now();
    if (wait > 0) {
      timer = window.setTimeout(take, wait);
      return;
    }
    busy = true;
    dirty = false;
    wanted = false;
    capture(element, filter)
      .then(
        (taken) => {
          picture = taken;
          changes.emit();
        },
        // A capture that failed leaves the last picture, or the neutral block.
        () => {},
      )
      .finally(() => {
        busy = false;
        last = performance.now();
        if (dirty) take();
      });
  };
  const schedule = () => {
    dirty = true;
    if (timer === undefined) take();
  };

  const mutations = new MutationObserver((records) => {
    if (records.some((r) => !ours(r.target))) schedule();
  });
  const resizes = new ResizeObserver(schedule);
  const onFonts = () => schedule();
  const changes = new Changes(
    () => {
      mutations.observe(element, { subtree: true, childList: true, attributes: true, characterData: true });
      resizes.observe(element);
      // Capture phase: a scroll inside the element and a picture loading do not bubble.
      element.addEventListener('scroll', schedule, true);
      element.addEventListener('load', schedule, true);
      document.fonts.addEventListener('loadingdone', onFonts);
    },
    () => {
      mutations.disconnect();
      resizes.disconnect();
      element.removeEventListener('scroll', schedule, true);
      element.removeEventListener('load', schedule, true);
      document.fonts.removeEventListener('loadingdone', onFonts);
      window.clearTimeout(timer);
      timer = undefined;
    },
  );

  return {
    paint(ctx, page) {
      wanted = true;
      if (dirty && timer === undefined) take();
      // Lined up by where the element and the canvas are on the page: off it, there is nothing
      // to line up with.
      if (!picture || !page) return false;
      const r = element.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      ctx.drawImage(picture, r.left - page.left, r.top - page.top, r.width, r.height);
      return true;
    },
    subscribe: (onChange) => changes.subscribe(onChange),
    changed: schedule,
  };
}
