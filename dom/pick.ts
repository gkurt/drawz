import { type Controller, EMBEDDED_PX, type ImageBlob, placedImageSize, type Point, PREVIEW_PX } from '#src/index.ts';
import { fileSource } from './sources.ts';

const SVG_TYPE = 'image/svg+xml';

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
  const kept = (await options.keep?.(file).catch(() => null)) ?? null;
  const longest = options.longest ?? (kept ? PREVIEW_PX : EMBEDDED_PX);
  const picture = file.type === SVG_TYPE ? await svgPicture(file, longest) : await createImageBitmap(file).catch(() => null);
  if (!picture) return null;
  const { width, height } = picture;
  // A vector picture has no pixels of its own to keep, so it is drawn at the most kept.
  const scale = file.type === SVG_TYPE ? 1 : Math.min(1, longest / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  if ('close' in picture) picture.close();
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

/**
 * An SVG file drawn as a picture `longest` pixels on its longest side. Shown as a page shows
 * one in an `<img>`: none of its scripts run and nothing it links to is fetched, so a file
 * from anywhere is only ever a picture. `null` for a file that is no SVG.
 */
async function svgPicture(file: Blob, longest: number): Promise<HTMLImageElement | null> {
  const doc = new DOMParser().parseFromString(await file.text(), SVG_TYPE);
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) return null;
  // Never fetched from a picture, and a browser paints a broken picture's icon in its place.
  for (const el of doc.querySelectorAll('[href], [*|href]')) {
    // A copy: removing from the live list as it is walked would skip the next one.
    for (const attr of Array.from(el.attributes))
      if (attr.localName === 'href' && !/^(#|data:)/i.test(attr.value.trim())) el.removeAttributeNode(attr);
  }
  const [w, h] = svgSize(root.getAttribute('width'), root.getAttribute('height'), root.getAttribute('viewBox'));
  const scale = longest / Math.max(w, h);
  // Its own size, written in, so it is drawn sharp at this one rather than stretched from a default.
  root.setAttribute('width', String(Math.max(1, Math.round(w * scale))));
  root.setAttribute('height', String(Math.max(1, Math.round(h * scale))));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: SVG_TYPE }));
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    return image;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** An SVG's size from its root's `width`, `height` and `viewBox`: a length in pixels where
 *  it gives one, the view box's proportions where it gives one side or none, and a page's
 *  default for a picture with no size at all. */
export function svgSize(width: string | null, height: string | null, viewBox: string | null): [number, number] {
  const px = (v: string | null) => {
    const m = v?.trim().match(/^(\d*\.?\d+(?:e[+-]?\d+)?)(px)?$/i);
    const n = m ? Number(m[1]) : Number.NaN;
    return n > 0 ? n : null;
  };
  const box =
    viewBox
      ?.trim()
      .split(/[\s,]+/)
      .map(Number) ?? [];
  const vw = box.length === 4 && box[2]! > 0 && box[3]! > 0 ? box[2]! : null;
  const vh = vw === null ? null : box[3]!;
  const w = px(width);
  const h = px(height);
  if (w !== null && h !== null) return [w, h];
  if (vw !== null && vh !== null) {
    if (w !== null) return [w, (w * vh) / vw];
    if (h !== null) return [(h * vw) / vh, h];
    return [vw, vh];
  }
  return [w ?? 300, h ?? 150];
}
