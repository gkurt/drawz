import type { Backdrop } from '#src/index.ts';
import { Changes } from './changes.ts';

/** Whether this browser renders elements of the page into a canvas (HTML-in-Canvas). */
export function drawableSupported(): boolean {
  return typeof HTMLCanvasElement !== 'undefined' && 'requestPaint' in HTMLCanvasElement.prototype;
}

/**
 * The pixels behind the ink from a canvas the browser renders the page's elements into
 * (HTML-in-Canvas: `<canvas content="drawable">` with `drawable` children, `layoutsubtree`
 * before Chrome 157), which the page draws in its `paint` handler. Exact and synchronous: the
 * canvas's own pixels, laid where it is on the page, and told of every change by its `paint`
 * event.
 *
 * Read from the canvas rather than drawn from the elements: the browser draws an element's
 * capture only into the canvas it was captured from. `null` where the browser has no
 * HTML-in-Canvas: fall back to `snapshotBackdrop`. What the browser keeps out of a page's
 * pixels (cross-origin pictures and frames, visited links) is not in the picture.
 */
export function drawableBackdrop(canvas: HTMLCanvasElement): Backdrop | null {
  if (!drawableSupported()) return null;
  // After the page's own handler has drawn: the drawing repaints on a later frame.
  const onPaint = () => changes.emit();
  const changes = new Changes(
    () => {
      canvas.addEventListener('paint', onPaint);
      const request: unknown = Reflect.get(canvas, 'requestPaint');
      if (typeof request === 'function') Reflect.apply(request, canvas, []);
    },
    () => canvas.removeEventListener('paint', onPaint),
  );
  return {
    paint(ctx, page) {
      if (!page || canvas.width === 0 || canvas.height === 0) return false;
      const r = canvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      ctx.drawImage(canvas, r.left - page.left, r.top - page.top, r.width, r.height);
      return true;
    },
    subscribe: (onChange) => changes.subscribe(onChange),
  };
}
