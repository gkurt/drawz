/**
 * The pictures an `image` shape paints, decoded once per page and held within a budget. The
 * ink renderer asks for them by hook during a paint (`drawzee/web`); the eraser bakes
 * from {@link ImageCache.full}.
 */
import type { ImageBlob, ImageGeometry } from "#src/model/shapes.ts";
import { asImageSource, scratchCanvas } from "./canvas.ts";

/** Where an image shape's full pixels are, for a surface that can reach them: a URL for a blob hash, or null. Resolved per paint. */
export type BlobPictures = (hash: string) => string | null;

/** How one runtime turns a picture's `src` into something its canvas can draw. `target`, when
 *  given, is the exact pixel size to decode at; a decoder free to ignore it returns the
 *  picture's own size and nothing breaks but the saving. Injected because {@link ImageCache}
 *  also runs outside a browser, where there is no `Image` constructor. */
export type PictureDecoder = (
  src: string,
  target?: { w: number; h: number },
) => Promise<CanvasImageSource | null>;

/**
 * Longest edge a picture is *painted* from. A drawing shows a picture at a fraction of the
 * page's width, and a phone photograph is a dozen megapixels: decoding what is on screen
 * rather than what the camera took is the difference between about 8 MiB and about 50 MiB
 * held per picture, for as long as the drawing is open. On a tablet that difference is the
 * tab surviving. The eraser is unaffected — it bakes through {@link ImageCache.full}, which
 * decodes at the picture's own resolution.
 */
export const DISPLAY_MAX_EDGE = 1600;

/** Decoded bytes {@link ImageCache} keeps before it drops the least recently painted. Not a
 *  memory limit — canvases lent to it are never dropped — but a bound on the one thing here
 *  that grows with how long somebody keeps drawing. */
export const DECODED_BUDGET_BYTES = 64 * 1024 * 1024;

/** Below this, a picture is left alone while anything larger is still droppable. A shape
 *  whose blob has gone falls back to the preview that rides in its op, and previews are
 *  small: dropping one frees nothing worth having and costs the shape its fallback, so it
 *  blanks instead of softening. Only a cache made of nothing but previews evicts them. */
const SPARE_BELOW_BYTES = 1024 * 1024;

/** Decode straight to `target`, so a picture that large never has to exist. `null` where the
 *  runtime cannot, and the caller falls back to decoding whole. */
async function decodeBounded(
  src: string,
  target: { w: number; h: number },
): Promise<CanvasImageSource | null> {
  if (typeof createImageBitmap !== "function" || typeof fetch !== "function") return null;
  try {
    const blob = await (await fetch(src)).blob();
    // A bitmap from a blob is same-origin by construction, so a canvas drawing it stays readable.
    return await createImageBitmap(blob, {
      resizeWidth: target.w,
      resizeHeight: target.h,
      resizeQuality: "high",
    });
  } catch {
    return null;
  }
}

function decodeElement(src: string): Promise<CanvasImageSource | null> {
  return new Promise((settle) => {
    const img = new Image();
    // CORS-clean, or a canvas that draws it is tainted and the eraser cannot read its bake
    // back out. An app serving pictures over its own protocol must send CORS headers; data: and blob: sources are unaffected.
    img.crossOrigin = "anonymous";
    // A failed source is remembered failed: `complete` is true of a picture that did not decode, and handing one back throws at worst.
    img.onload = () => settle(img.naturalWidth === 0 ? null : img);
    img.onerror = () => settle(null);
    img.src = src;
  });
}

/** Redraw a decoded picture at `target` and let the original go. The costly way round —
 *  the full picture does exist, for a moment — but it bounds what is *kept* on a runtime
 *  whose `createImageBitmap` will not resize, and every runtime has a canvas. */
function shrink(picture: CanvasImageSource, target: { w: number; h: number }): CanvasImageSource {
  const canvas = scratchCanvas(target.w, target.h);
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return picture;
  ctx.drawImage(picture, 0, 0, target.w, target.h);
  return asImageSource(canvas);
}

/** The browser's {@link PictureDecoder}, and the default. */
const decodeInDocument: PictureDecoder = async (src, target) => {
  if (target) {
    const bounded = await decodeBounded(src, target);
    if (bounded) return bounded;
  }
  const whole = await decodeElement(src);
  if (!whole || !target) return whole;
  return shrink(whole, target);
};

/** The cache key a picture held for a blob hash sits under, apart from any `src`. */
function blobKey(hash: string): string {
  return `blob:${hash}`;
}

/** One source decoded at one size. A picture painted small and baked whole is two entries,
 *  which is the point: the big one goes when the budget says so and the small one stays. */
function sizedKey(src: string, target?: { w: number; h: number }): string {
  return target ? `${src}|${target.w}x${target.h}` : src;
}

/** The size a picture should be painted from, or `undefined` to decode it whole — which is
 *  the answer for anything already smaller than {@link DISPLAY_MAX_EDGE}, so a modest
 *  picture is decoded once and serves both painting and baking. */
function displayTarget(blob: ImageBlob): { w: number; h: number } | undefined {
  const longest = Math.max(blob.w, blob.h);
  if (!Number.isFinite(longest) || longest <= DISPLAY_MAX_EDGE) return undefined;
  const scale = DISPLAY_MAX_EDGE / longest;
  return {
    w: Math.max(1, Math.round(blob.w * scale)),
    h: Math.max(1, Math.round(blob.h * scale)),
  };
}

/** What holding this picture costs, as RGBA. Zero for anything that will not say its size,
 *  which simply never counts against the budget. */
function bytesOf(picture: CanvasImageSource): number {
  const sized = picture as Partial<Record<"naturalWidth" | "naturalHeight" | "width" | "height", unknown>>;
  const w = typeof sized.naturalWidth === "number" ? sized.naturalWidth : sized.width;
  const h = typeof sized.naturalHeight === "number" ? sized.naturalHeight : sized.height;
  if (typeof w !== "number" || typeof h !== "number") return 0;
  return Math.max(0, Math.round(w * h * 4));
}

/** A decoded picture and what it costs. `pinned` is a canvas lent by a caller that will take
 *  it back ({@link ImageCache.hold}); the budget may never drop one. */
interface Held {
  picture: CanvasImageSource;
  bytes: number;
  pinned: boolean;
}

/**
 * In-memory image cache so an `image` shape's picture decodes once.
 *
 * Pictures are decoded at the size they are *painted* ({@link DISPLAY_MAX_EDGE}) rather than
 * the size they were taken, and what is held is bounded ({@link DECODED_BUDGET_BYTES}): a
 * drawing of camera photographs used to hold every one of them at full resolution forever,
 * which on a tablet is how a scene with a handful of pictures in it dies. The eraser still
 * bakes from full pixels — {@link full} decodes them on demand and hands the only reference
 * over — so nothing it writes is any smaller than before.
 */
export class ImageCache {
  /** Decoded pictures, in least-recently-asked-for order: a `Map` iterates by insertion, and
   *  asking for one re-inserts it, so the first entry is the first to go. */
  private entries = new Map<string, Held>();
  /** Sources still decoding, so a shape asked for every frame starts one decode and not sixty. */
  private pending = new Set<string>();
  /** Sources that did not decode; asked again they answer nothing. */
  private broken = new Set<string>();
  /** Unpinned bytes held, kept in step with {@link entries} so the budget is not re-summed per paint. */
  private bytes = 0;
  /** The full-resolution picture {@link takeFull} has decoded and not yet handed over. */
  private slot: { key: string; picture: CanvasImageSource } | null = null;
  private outstanding = 0;
  private readonly onLoad: () => void;
  private readonly pictures: BlobPictures | null;
  private readonly decode: PictureDecoder;
  /** `pictures` answers for {@link ImageBlob} hashes on a surface that has the blobs; without one
   *  every shape draws its own `src`, the preview. `decode` defaults to the document's; pass one on
   *  a surface that is not a browser. */
  constructor(onLoad: () => void, pictures?: BlobPictures, decode?: PictureDecoder) {
    this.onLoad = onLoad;
    this.pictures = pictures ?? null;
    this.decode = decode ?? decodeInDocument;
  }
  get(src: string): CanvasImageSource | null {
    return this.decoded(src);
  }
  /** One source at one size, decoded once and kept until the budget wants the room. */
  private decoded(src: string, target?: { w: number; h: number }): CanvasImageSource | null {
    const key = sizedKey(src, target);
    const held = this.entries.get(key);
    if (held) {
      // Re-inserting is what makes the map an LRU: this one is now the newest.
      this.entries.delete(key);
      this.entries.set(key, held);
      return held.picture;
    }
    return this.start(key, src, target, (picture) => this.keep(key, picture, false));
  }

  /**
   * The one full-resolution picture on hand, handed over as it is asked for. Kept apart from
   * {@link entries}: the eraser copies what it gets into its own raster at once, and a
   * camera photograph is tens of megabytes to leave in a cache that a paint could evict out
   * from under the gesture still decoding it. At most one waits here, and asking for another
   * picture releases it.
   */
  private takeFull(src: string): CanvasImageSource | null {
    if (this.slot?.key === src) {
      const picture = this.slot.picture;
      this.slot = null;
      return picture;
    }
    // A gesture that asked and then thought better of it left one here; it is not this one's.
    this.slot = null;
    return this.start(src, src, undefined, (picture) => {
      this.slot = { key: src, picture };
    });
  }

  /** Start one decode of `src`, or nothing if one is already running or has already failed. */
  private start(
    key: string,
    src: string,
    target: { w: number; h: number } | undefined,
    settled: (picture: CanvasImageSource) => void,
  ): null {
    if (this.broken.has(key) || this.pending.has(key)) return null;
    this.pending.add(key);
    this.outstanding += 1;
    // Failure settles the count as surely as success: an offline renderer waits for {@link busy} to fall. A decoder that throws counts as one that failed.
    void (async () => {
      let picture: CanvasImageSource | null = null;
      try {
        picture = await this.decode(src, target);
      } catch {
        picture = null;
      }
      this.pending.delete(key);
      this.outstanding -= 1;
      if (picture) settled(picture);
      else this.broken.add(key);
      this.onLoad();
    })();
    return null;
  }
  private keep(key: string, picture: CanvasImageSource, pinned: boolean): void {
    this.drop(key);
    const bytes = pinned ? 0 : bytesOf(picture);
    this.entries.set(key, { picture, bytes, pinned });
    this.bytes += bytes;
    this.trim();
  }
  private drop(key: string): void {
    const held = this.entries.get(key);
    if (!held) return;
    this.entries.delete(key);
    this.bytes -= held.bytes;
  }
  /** Drop the least recently asked for until the budget is met: the big ones first, and the
   *  small ones only if that was not enough. Never the newest — a single picture larger than
   *  the whole budget must still be answerable, or the paint that asked for it decodes it
   *  again every frame and never gets it. */
  private trim(): void {
    for (const floor of [SPARE_BELOW_BYTES, 0]) {
      if (this.bytes <= DECODED_BUDGET_BYTES) return;
      for (const key of [...this.entries.keys()].slice(0, -1)) {
        if (this.bytes <= DECODED_BUDGET_BYTES) return;
        const held = this.entries.get(key);
        if (held && !held.pinned && held.bytes >= floor) this.drop(key);
      }
    }
  }
  /** The picture for one image shape, at the size it is painted: the blob where resolvable
   *  and decoded, else the shape's own `src`, the preview. Asked per paint. */
  image(geometry: ImageGeometry): CanvasImageSource | null {
    const blob = geometry.blob;
    if (blob) {
      const url = this.pictures?.(blob.hash);
      if (url) {
        const shown = this.decoded(url, displayTarget(blob));
        if (shown) {
          // The store's copy has arrived; the canvas lent for the hash can go back.
          this.drop(blobKey(blob.hash));
          return shown;
        }
      }
      const baked = this.entries.get(blobKey(blob.hash));
      if (baked) return baked.picture;
    }
    return geometry.src ? this.decoded(geometry.src) : null;
  }
  /**
   * The picture at its own resolution, or null while it is unreachable or still decoding:
   * never the preview, and never the painted size. The eraser bakes from this, since baking
   * from either of those would throw the picture's resolution away.
   *
   * The pixels are handed over rather than kept — the one caller copies them into its own
   * raster immediately, and a camera photograph is tens of megabytes to leave lying about.
   * Asking twice decodes twice, which is the right trade for something one gesture does once.
   */
  full(geometry: ImageGeometry): CanvasImageSource | null {
    const blob = geometry.blob;
    if (!blob) return geometry.src ? this.decoded(geometry.src) : null;
    // A picture just baked is already here at full resolution, lent by the eraser itself.
    const baked = this.entries.get(blobKey(blob.hash));
    if (baked) return baked.picture;
    const url = this.pictures?.(blob.hash);
    if (!url) return null;
    // A picture small enough to be painted whole is already decoded whole: that one entry
    // serves the paint and the bake both, and is kept rather than handed over.
    if (displayTarget(blob) == null) return this.decoded(url);
    return this.takeFull(url);
  }
  /** Paint `picture` for any shape whose `src` is `src`, from now until {@link forget}. The eraser shows its work through this. */
  hold(src: string, picture: CanvasImageSource): void {
    this.keep(src, picture, true);
    this.broken.delete(src);
  }
  /** Paint `picture` for a blob hash until the store's copy resolves: a picture just baked, before its bytes are stored. */
  holdBlob(hash: string, picture: CanvasImageSource): void {
    this.keep(blobKey(hash), picture, true);
  }
  forget(src: string): void {
    this.drop(src);
  }

  /** Whether any asset asked for is still on its way, for a renderer that must produce a finished frame. */
  get busy(): boolean {
    return this.outstanding > 0;
  }

  /** Decoded bytes held, for a test or a diagnostic. Lent canvases are not counted: they are not this cache's to free. */
  get held(): number {
    return this.bytes;
  }
}
