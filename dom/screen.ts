/**
 * A picture of a screen, window or tab of this device, chosen in the browser's own sharing
 * dialog: one frame of a display capture, which stops as soon as the frame is in hand. The
 * browser's dialog is the only way a page reaches the screen, so the choice of what to share
 * is the choice of picture.
 */

export interface ScreenPictureOptions {
  /** Whether the tab showing the drawing is offered too. Off by default: it is the one thing
   *  never worth a picture of, being the drawing itself. */
  thisTab?: boolean;
  /** What the dialog opens on, where the browser lets a page say: a whole `monitor`, a
   *  `window`, or a `browser` tab. The user still chooses. */
  prefer?: 'monitor' | 'window' | 'browser';
  /** The picture's format, as `toBlob` takes it; PNG by default, which keeps text sharp. */
  type?: string;
  /** For a lossy `type`, 0 to 1. */
  quality?: number;
  /** How long to wait for the capture's first frame before taking what the video holds (ms).
   *  500 by default. */
  firstFrameMs?: number;
  /** Told why there is no picture when the capture went wrong, rather than the user closing
   *  the dialog or choosing nothing: only a failure is worth telling them about. */
  failed?: (cause: unknown) => void;
}

/** Whether this browser can share a screen at all. Phone and tablet browsers cannot, and a
 *  choice that opens nothing is worse than no choice. */
export function offersScreenPicture(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

/** The sharing dialog's options this asks for, some of which the DOM types do not carry. */
interface DisplayOptions extends DisplayMediaStreamOptions {
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
  monitorTypeSurfaces?: 'include' | 'exclude';
}

/**
 * Ask for a screen and take one frame of it. Call it straight from the press that chose it:
 * the browser opens its dialog only inside a user gesture. `null` when the user closed the
 * dialog or the browser refused, and `failed` is told when that was no choice of theirs.
 */
export async function grabScreenPicture(options: ScreenPictureOptions = {}): Promise<File | null> {
  if (!offersScreenPicture()) return null;
  const fail = (cause: unknown): null => {
    options.failed?.(cause);
    return null;
  };
  const type = options.type ?? 'image/png';
  const asked: DisplayOptions = {
    video: options.prefer ? { displaySurface: options.prefer } : true,
    audio: false,
    selfBrowserSurface: options.thisTab === true ? 'include' : 'exclude',
    // One frame is taken and the share stops: there is nothing to switch to afterwards.
    surfaceSwitching: 'exclude',
  };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(asked);
  } catch (cause) {
    return declined(cause) ? null : fail(cause);
  }
  const video = document.createElement('video');
  try {
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await firstFrame(video, options.firstFrameMs ?? 500);
    if (!(video.videoWidth > 0) || !(video.videoHeight > 0)) return fail(new Error('the capture showed nothing'));
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fail(new Error('no canvas to take the frame on'));
    ctx.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, options.quality));
    if (!blob) return fail(new Error('the frame could not be encoded'));
    const extension = blob.type.split('/')[1] ?? 'png';
    return new File([blob], `screen.${extension}`, { type: blob.type });
  } catch (cause) {
    return fail(cause);
  } finally {
    video.srcObject = null;
    for (const track of stream.getTracks()) track.stop();
  }
}

/** Whether a refused capture was the user's choice: the dialog closed, or sharing denied. */
function declined(cause: unknown): boolean {
  return cause instanceof DOMException && (cause.name === 'NotAllowedError' || cause.name === 'AbortError');
}

/** A playing video can still be showing nothing: the capture's first frame is what counts. */
function firstFrame(video: HTMLVideoElement, wait: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, wait);
    if ('requestVideoFrameCallback' in video) {
      video.requestVideoFrameCallback(() => {
        clearTimeout(timer);
        resolve();
      });
    }
  });
}
