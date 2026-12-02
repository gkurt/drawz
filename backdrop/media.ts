import type { Backdrop } from '#src/index.ts';
import { boxOf, Changes } from './changes.ts';

/** A picture the page already has as pixels. */
export type MediaSource = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas | ImageBitmap;

/** Where a picture lies on the canvas, in the canvas's CSS px. */
export interface MediaPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MediaBackdropOptions {
  /** Where the picture lies, from the canvas's size in CSS px; `null` while it lies nowhere.
   *  Absent, it is stretched over the whole canvas. */
  place?: (box: { width: number; height: number }) => MediaPlace | null;
}

/** A backdrop that can also be told its picture changed, for a source with no signal of its
 *  own: a canvas the page paints. */
export interface ChangingBackdrop extends Backdrop {
  subscribe(onChange: () => void): () => void;
  changed(): void;
}

function ready(source: MediaSource): boolean {
  if (source instanceof HTMLImageElement) return source.complete && source.naturalWidth > 0;
  // `HAVE_CURRENT_DATA`: a frame to draw. Before it a mosaic is the neutral block, never a
  // black frame that reads as a picture.
  if (source instanceof HTMLVideoElement) return source.readyState >= 2 && source.videoWidth > 0;
  return source.width > 0 && source.height > 0;
}

/**
 * The pixels behind the ink from an image, a video, a canvas or a bitmap. A video tells the
 * drawing about each frame it shows, and an image when it loads; a canvas the page paints has
 * no signal, so the page calls `changed()` after painting it.
 */
export function mediaBackdrop(source: MediaSource, options: MediaBackdropOptions = {}): ChangingBackdrop {
  let frame: number | null = null;
  const events = ['load', 'loadeddata', 'seeked', 'resize', 'emptied'] as const;
  const onEvent = () => changes.emit();
  const watchFrames = (video: HTMLVideoElement) => {
    const next = () => {
      frame = video.requestVideoFrameCallback(() => {
        changes.emit();
        next();
      });
    };
    next();
  };
  const changes = new Changes(
    () => {
      if (source instanceof HTMLImageElement || source instanceof HTMLVideoElement)
        for (const e of events) source.addEventListener(e, onEvent);

      if (source instanceof HTMLVideoElement) {
        // Where a browser has no per-frame callback, playing time is the next best signal.
        if (typeof Reflect.get(source, 'requestVideoFrameCallback') === 'function') watchFrames(source);
        else source.addEventListener('timeupdate', onEvent);
      }
    },
    () => {
      if (source instanceof HTMLImageElement || source instanceof HTMLVideoElement)
        for (const e of events) source.removeEventListener(e, onEvent);

      if (source instanceof HTMLVideoElement) {
        if (frame !== null) source.cancelVideoFrameCallback(frame);
        source.removeEventListener('timeupdate', onEvent);
      }
      frame = null;
    },
  );
  return {
    paint(ctx) {
      if (!ready(source)) return false;
      const box = boxOf(ctx);
      const at = options.place ? options.place(box) : { x: 0, y: 0, width: box.width, height: box.height };
      if (!at || at.width <= 0 || at.height <= 0) return false;
      ctx.drawImage(source, at.x, at.y, at.width, at.height);
      return true;
    },
    subscribe: (onChange) => changes.subscribe(onChange),
    changed: () => changes.emit(),
  };
}
