import { type Controller, EMBEDDED_PX, type ImageBlob, placedImageSize, type Point } from '#src/index.ts';
import { fileSource } from './sources.ts';

/**
 * The Image tool's place, answered with the page's file picker: the picture rides in the op
 * itself ({@link embedPicture}), since nothing here keeps the full one. A box the user drew is its place; a tap takes the picture's own proportions.
 */
export function pickPicture(
  controller: Controller,
  at: Point,
  box: { w: number; h: number } | null,
  place: (file: Blob, at: Point, box: { w: number; h: number } | null) => Promise<unknown> = (file, a, b) =>
    placePicture(controller, file, a, b),
): void {
  void fileSource()
    .pick()
    .then((file) => file && place(file, at, box));
}

/** How {@link embedPicture} keeps a picture. */
export interface EmbedOptions {
  /** The longest side kept, in pixels. {@link EMBEDDED_PX} by default. */
  longest?: number;
  /** A JPEG's quality, 0 to 1. 0.9 by default. */
  quality?: number;
}

/** A picture ready to ride in an op: `src` is its data URL, `blob` names it by its SHA-256,
 *  and `file` is the bytes `src` holds. */
export interface EmbeddedPicture {
  src: string;
  blob: ImageBlob;
  file: Blob;
}

/**
 * A picture file as a drawing keeps it inside its document: at most `longest` pixels on its
 * longest side, a JPEG kept a JPEG (a photograph as a PNG is several times the size) and
 * anything else a PNG, since it may be see-through. `null` for a file that is no picture.
 */
export async function embedPicture(file: Blob, options: EmbedOptions = {}): Promise<EmbeddedPicture | null> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const scale = Math.min(1, (options.longest ?? EMBEDDED_PX) / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const kept = await new Promise<Blob | null>((settle) => canvas.toBlob(settle, type, options.quality ?? 0.9));
  if (!kept) return null;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await kept.arrayBuffer()));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return { src: await dataUrl(kept), blob: { hash, w: canvas.width, h: canvas.height, type }, file: kept };
}

/** Put a picture file down at `at`, in `box` or at its own proportions, kept as
 *  {@link embedPicture} keeps it. */
export async function placePicture(
  controller: Controller,
  file: Blob,
  at: Point,
  box: { w: number; h: number } | null = null,
  options: EmbedOptions = {},
): Promise<string | null> {
  const picture = await embedPicture(file, options);
  if (!picture) return null;
  const size = box ?? placedImageSize(picture.blob.w, picture.blob.h);
  const id = controller.addImage(picture.src, size.w, size.h, at.x, at.y, picture.blob, !!box);
  controller.select(id);
  return id;
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((settle, fail) => {
    const reader = new FileReader();
    reader.onload = () => settle(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => fail(reader.error ?? new Error('could not read the picture'));
    reader.readAsDataURL(blob);
  });
}
