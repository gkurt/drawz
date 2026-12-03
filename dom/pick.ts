import { type Controller, EMBEDDED_PX, type ImageBlob, placedImageSize, type Point, PREVIEW_PX } from '#src/index.ts';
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
  /** The longest side kept, in pixels: {@link EMBEDDED_PX} by default, or {@link PREVIEW_PX}
   *  for a picture `keep` took. */
  longest?: number;
  /** A JPEG's quality, 0 to 1. 0.9 by default. */
  quality?: number;
  /**
   * Keep the whole file somewhere of the app's own (a store its sessions share), answering the
   * name it is kept by, as a {@link ImageBlob.hash}, or `null` where it kept nothing. A kept
   * picture's op carries only a preview to paint while its bytes resolve; one not kept is
   * embedded whole, as with no `keep` at all.
   */
  keep?: (file: Blob) => Promise<string | null>;
}

/** A picture ready to ride in an op: `src` is its data URL, `blob` names the picture, and
 *  `file` is what `blob` names: the original where `keep` took it, else the bytes `src` holds. */
export interface EmbeddedPicture {
  src: string;
  blob: ImageBlob;
  file: Blob;
}

/**
 * A picture file as a drawing keeps it: at most `longest` pixels on its longest side, a JPEG
 * kept a JPEG (a photograph as a PNG is several times the size) and anything else a PNG, since
 * it may be see-through. Inside its document, named by its SHA-256; or, where `keep` took the
 * whole file, a preview in the document and the name `keep` gave. `null` for a file that is no
 * picture.
 */
export async function embedPicture(file: Blob, options: EmbedOptions = {}): Promise<EmbeddedPicture | null> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const { width, height } = bitmap;
  const kept = (await options.keep?.(file).catch(() => null)) ?? null;
  const scale = Math.min(1, (options.longest ?? (kept ? PREVIEW_PX : EMBEDDED_PX)) / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const encoded = await new Promise<Blob | null>((settle) => canvas.toBlob(settle, type, options.quality ?? 0.9));
  if (!encoded) return null;
  const src = await dataUrl(encoded);
  if (kept) return { src, blob: { hash: kept, w: width, h: height, type: file.type || 'application/octet-stream' }, file };
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await encoded.arrayBuffer()));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return { src, blob: { hash, w: canvas.width, h: canvas.height, type }, file: encoded };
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
