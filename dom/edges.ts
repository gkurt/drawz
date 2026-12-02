/**
 * The lines in a surface's backdrop, for a mark to snap onto: the backdrop painted small, its
 * edges found (`drawzee/edges`), and the answer kept until the picture changes. Read only when
 * a gesture snaps, so a surface nobody snaps on never pays for it.
 */
import { analyze, type EdgeField, type EdgeOptions, fieldLines, lumaOf } from '#edges/index.ts';
import { type Backdrop, type PageBox, type SnapTargets, toLogical, type Viewport } from '#src/index.ts';

/** See {@link EdgeSnapOptions.width}. */
const SNAP_WIDTH = 640;

export interface EdgeSnapOptions {
  /** How wide the backdrop is read, in pixels, at most the surface's own width: wider puts
   *  the lines nearer where they are drawn and costs more. 640 by default, about a page unit
   *  out on a page-wide surface (some 40 ms a read); `DETECT_WIDTH`'s 320, enough to find a
   *  screen's windows, leaves a thin line's sides 2 or 3 units off, and reading as wide as
   *  the page (1000) puts them exactly. */
  width?: number;
  /** How a line is told from the rest; see `EdgeOptions` in `drawzee/edges`. */
  detect?: EdgeOptions;
  /** Edges less sure than this (`Edge.confidence`, 0 to 1) are not snapped onto. 0 by default. */
  minConfidence?: number;
  /** The least time between two reads of a backdrop that changes (ms): how stale the lines
   *  may be while it moves. 1000 by default. A backdrop that cannot say it changed is read
   *  again this often while gestures snap. */
  every?: number;
}

/** What a surface keeps of its backdrop's lines. */
export interface BackdropEdges {
  /** The lines, in page units through `viewport`, read again if stale; `null` for none. */
  lines(viewport: Viewport): SnapTargets | null;
  /** The edges as found, in fractions of the surface's box; `null` where the backdrop gave no
   *  pixels. */
  field(): EdgeField | null;
  /** The backdrop's picture changed, or it was swapped. */
  changed(): void;
}

export interface EdgeSource {
  backdrop(): Backdrop | null;
  /** The surface's box, in CSS px. */
  size(): { width: number; height: number };
  /** Where that box is on the page, for a backdrop taken from it. */
  page(): PageBox | null;
  /** Whether the backdrop says when it changes; one that cannot is read on a timer. */
  heard(): boolean;
}

export function backdropEdges(source: EdgeSource, options: EdgeSnapOptions = {}): BackdropEdges {
  const width = Math.max(16, Math.round(options.width ?? SNAP_WIDTH));
  const every = options.every ?? 1000;
  let canvas: HTMLCanvasElement | null = null;
  let found: EdgeField | null = null;
  let readAt = -Infinity;
  let readSize = { width: 0, height: 0 };
  let stale = true;

  const read = (): EdgeField | null => {
    const size = source.size();
    const resized = size.width !== readSize.width || size.height !== readSize.height;
    const now = performance.now();
    const due = stale || resized || !source.heard();
    if (!due || (!resized && now - readAt < every)) return found;
    readAt = now;
    readSize = size;
    stale = false;
    found = sample(size);
    return found;
  };

  const sample = (size: { width: number; height: number }): EdgeField | null => {
    const backdrop = source.backdrop();
    if (!backdrop || !(size.width > 0) || !(size.height > 0)) return null;
    const w = Math.min(width, Math.round(size.width));
    const h = Math.max(3, Math.round((w * size.height) / size.width));
    canvas ??= document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    try {
      ctx.setTransform(w / size.width, 0, 0, h / size.height, 0, 0);
      if (!backdrop.paint(ctx, source.page())) return null;
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const { luma } = lumaOf(pixels, w, h);
      return analyze(luma, w, h, options.detect);
    } catch {
      // A tainted picture or a backdrop that threw: no lines, not broken ones.
      return null;
    }
  };

  return {
    lines(viewport) {
      const field = read();
      if (!field) return null;
      const size = readSize;
      return fieldLines(
        field,
        (f) => toLogical(viewport, f * size.width, 0).x,
        (f) => toLogical(viewport, 0, f * size.height).y,
        options.minConfidence ?? 0,
      );
    },
    field: read,
    changed() {
      stale = true;
    },
  };
}
