/**
 * `drawzee/backdrop`: ready backdrops, the pixels a mosaic hides and a lens enlarges, each
 * telling the drawing when its picture changed. A page hands one to a surface's `backdrop`
 * option, or writes its own `Backdrop`.
 */
export { drawableBackdrop, drawableSupported } from './drawable.ts';
export { type ChangingBackdrop, mediaBackdrop, type MediaBackdropOptions, type MediaPlace, type MediaSource } from './media.ts';
export { type Capture, snapshotBackdrop, type SnapshotBackdrop, type SnapshotBackdropOptions } from './snapshot.ts';
