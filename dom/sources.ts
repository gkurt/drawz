/**
 * Where the Image tool's picture comes from: a file, the camera, a screen, or whatever the
 * app has of its own (a desktop app's own area picker). A surface offers the ones that can
 * give a picture there and then; with one, the Image tool goes straight to it, and with
 * several the page's chooser asks which (`Controller.pictureAsk`, `DrawzeePictureSources`).
 */
import { grabScreenPicture, offersScreenPicture, type ScreenPictureOptions } from './screen.ts';

/** What kind of place a picture comes from, for a chooser's icon and words. */
export type PictureSourceKind = 'file' | 'camera' | 'screen';

export interface PictureSource {
  /** The kind it is, or the closest one; an app's own source may name another and give a
   *  {@link label}. */
  kind: PictureSourceKind | (string & {});
  /** What a chooser calls it, over the words for its kind. */
  label?: string;
  /** Whether it can give a picture here, now: asked each time the Image tool asks, since a
   *  tablet with a mouse plugged in is still a tablet. Absent, always. */
  offered?(): boolean;
  /**
   * Get the picture. Called from inside the press that chose it, which is what a file
   * dialog, a camera or a screen share needs to open; `null` when the user closed it.
   */
  pick(): Promise<Blob | null>;
}

/** The sources in `sources` that can give a picture now. */
export function offeredSources(sources: readonly PictureSource[]): PictureSource[] {
  return sources.filter((source) => source.offered?.() ?? true);
}

/**
 * A hidden file input, clicked: what the page's file dialog and a phone's camera both open
 * from. Answers with the file, or `null` when the dialog was closed.
 */
function openInput(accept: string, capture?: 'environment' | 'user'): Promise<Blob | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (capture) input.setAttribute('capture', capture);
    // Some browsers open a dialog only for an input that is in the document.
    input.style.display = 'none';
    document.body.append(input);
    const settle = (file: Blob | null) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => settle(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => settle(null), { once: true });
    input.click();
  });
}

/** A picture file, from the page's file dialog (a phone's photo library). */
export function fileSource(options: { accept?: string } = {}): PictureSource {
  return { kind: 'file', pick: () => openInput(options.accept ?? 'image/*') };
}

/**
 * Whether this device's pointer is a finger. A file input carrying `capture` opens the camera
 * and offers the photo library nowhere, so the camera is a choice of its own, but only where
 * there is one behind it: a desktop browser hands both inputs to the same file dialog, and two
 * choices that do one thing are worse than one.
 */
export function touchDevice(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
}

/** A photo taken with the device's camera, where it has one ({@link touchDevice} by default). */
export function cameraSource(options: { facing?: 'environment' | 'user'; offered?: () => boolean } = {}): PictureSource {
  return {
    kind: 'camera',
    offered: options.offered ?? touchDevice,
    pick: () => openInput('image/*', options.facing ?? 'environment'),
  };
}

/** A screen, window or tab of this device, chosen in the browser's sharing dialog, where the
 *  browser has one ({@link offersScreenPicture}). */
export function screenSource(options: ScreenPictureOptions & { offered?: () => boolean } = {}): PictureSource {
  return { kind: 'screen', offered: options.offered ?? offersScreenPicture, pick: () => grabScreenPicture(options) };
}

/** Every source a browser has: a file, the camera on a touch device, and a screen where the
 *  browser can share one. */
export function webPictureSources(): PictureSource[] {
  return [fileSource(), cameraSource(), screenSource()];
}
