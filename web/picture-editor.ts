/**
 * A picture edited under a drawing: cropped, turned, flipped and resized, each step in the
 * drawing's own undo history, between the marks. A crop only moves the part of the page that is
 * kept, so the marks stay marks. Any other step makes them part of the picture and starts the
 * page afresh, and Undo gives them back.
 *
 * The page's width spans the picture, as it does for {@link renderPicture} with a `size`. After
 * a crop the picture is a part of that page ({@link PictureEditor.region}).
 */
import {
  type Backdrop,
  type Controller,
  type FrameRect,
  loadTextFont,
  LOGICAL_WIDTH,
  scaleTranslate,
  type Shape,
  type ShapeClip,
  type Viewport,
} from '#src/index.ts';
import { drawScene, loadInk } from './index.ts';
import { canvas, decoded, type PictureOptions, type PictureRegion } from './picture.ts';

/** One change to a picture, in pixels of the picture as it stands. */
export type PictureStep =
  | { kind: 'crop'; x: number; y: number; width: number; height: number }
  /** Clockwise. */
  | { kind: 'rotate'; by: 90 | 180 | 270 }
  /** `x` swaps left and right, `y` top and bottom. */
  | { kind: 'flip'; axis: 'x' | 'y' }
  | { kind: 'resize'; width: number; height: number };

/** What a picture starts as: anything a canvas draws, at its own size. */
export type PictureSourceImage = HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | ImageBitmap;

/** The picture between two steps, for an app that does the same to a file of its own. */
export interface PictureStage {
  readonly width: number;
  readonly height: number;
  /** The marks to lay over it before {@link step}, alone at its size; `null` for none. Those a
   *  crop keeps are laid by the stage that makes them part of the picture. */
  ink(): Promise<HTMLCanvasElement | null>;
  /** The step then taken; `null` for the picture as it stands. */
  readonly step: PictureStep | null;
}

export interface PictureEditorOptions extends Pick<PictureOptions, 'pictures' | 'decode'> {
  /** The most pixels kept of the pictures Undo goes back to; past it the oldest are let go,
   *  and made again when they are asked for. 64 million by default. */
  keepPixels?: number;
}

/** The marks a step made part of the picture, as they stood. */
interface Baked {
  shapes: Shape[];
  clips: Map<string, ShapeClip>;
}

interface Stage {
  readonly from: { stage: Stage; step: PictureStep; baked: Baked } | null;
  readonly width: number;
  readonly height: number;
  /** Pixels a page unit, and the part of the page it covers. */
  readonly unit: number;
  readonly region: PictureRegion;
  /** The picture before the marks on it now, once made. */
  pixels: CanvasImageSource | null;
}

const KEEP_PIXELS = 64e6;

/** Whether two sizes are one. */
function sameSize(a: { width: number; height: number }, b: { width: number; height: number }): boolean {
  return a.width === b.width && a.height === b.height;
}

/** `step` in whole pixels and inside a picture of `size`, or `null` where it changes nothing. */
export function settledStep(step: PictureStep, size: { width: number; height: number }): PictureStep | null {
  if (step.kind === 'crop') {
    const held = (at: number, most: number) => Math.min(most, Math.max(0, Math.round(at)));
    const [x, y] = [held(step.x, size.width), held(step.y, size.height)];
    const width = held(step.x + step.width, size.width) - x;
    const height = held(step.y + step.height, size.height) - y;
    if (!(width > 0) || !(height > 0) || sameSize({ width, height }, size)) return null;
    return { kind: 'crop', x, y, width, height };
  }
  if (step.kind !== 'resize') return step;
  const to = { width: Math.max(1, Math.round(step.width)), height: Math.max(1, Math.round(step.height)) };
  if (!Number.isFinite(to.width + to.height) || sameSize(to, size)) return null;
  return { kind: 'resize', ...to };
}

/** The size `step` leaves a picture of `size`. */
export function sizeAfter(step: PictureStep, size: { width: number; height: number }): { width: number; height: number } {
  if (step.kind === 'crop' || step.kind === 'resize') return { width: step.width, height: step.height };
  if (step.kind === 'rotate' && step.by !== 180) return { width: size.height, height: size.width };
  return { width: size.width, height: size.height };
}

/** Where `step` takes each pixel of a picture of `size`, as a canvas transform. */
export function stepTransform(step: PictureStep, { width, height }: { width: number; height: number }): Viewport {
  switch (step.kind) {
    case 'crop':
      return [1, 0, 0, 1, -step.x, -step.y];
    case 'resize':
      return [step.width / width, 0, 0, step.height / height, 0, 0];
    case 'flip':
      return step.axis === 'x' ? [-1, 0, 0, 1, width, 0] : [1, 0, 0, -1, 0, height];
    case 'rotate':
      if (step.by === 90) return [0, 1, -1, 0, height, 0];
      return step.by === 180 ? [-1, 0, 0, -1, width, height] : [0, -1, 1, 0, 0, width];
  }
}

/** Where a box on the page before `step` is on the page after it. */
function placeAfter(from: Stage, to: Stage, step: PictureStep): (box: FrameRect) => FrameRect {
  const [a, b, c, d, e, f] = stepTransform(step, from);
  const at = (x: number, y: number) => {
    const [px, py] = [(x - from.region.x) * from.unit, (y - from.region.y) * from.unit];
    return { x: (a * px + c * py + e) / to.unit, y: (b * px + d * py + f) / to.unit };
  };
  return ({ x, y, w, h }) => {
    const [p, q] = [at(x, y), at(x + w, y + h)];
    return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) };
  };
}

/** A canvas of `size` with its context, or an error a person can read. */
function made(size: { width: number; height: number }): { out: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const out = canvas(size.width, size.height);
  const ctx = out?.getContext('2d');
  if (!out || !ctx) throw new Error(`drawz: no canvas of ${size.width} by ${size.height} pixels`);
  ctx.imageSmoothingQuality = 'high';
  return { out, ctx };
}

export class PictureEditor {
  readonly controller: Controller;
  private readonly options: PictureEditorOptions;
  private stage: Stage;
  /** Steps are made one after the other, each from the picture the one before left. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private disposed = false;

  /** Edit `picture` under the drawing `controller` holds. */
  constructor(controller: Controller, picture: PictureSourceImage, options: PictureEditorOptions = {}) {
    this.controller = controller;
    this.options = options;
    const natural = 'naturalWidth' in picture;
    const width = natural ? picture.naturalWidth : picture.width;
    const height = natural ? picture.naturalHeight : picture.height;
    if (!(width > 0) || !(height > 0)) throw new Error('drawz: a picture to edit has to be loaded, with a size');
    this.stage = freshStage(null, { width, height }, picture);
  }

  /** The picture's size now, in pixels. */
  get size(): { width: number; height: number } {
    return { width: this.stage.width, height: this.stage.height };
  }

  /** The part of the page the picture covers: what a view fits, and an export keeps. */
  get region(): PictureRegion {
    return this.stage.region;
  }

  /** Pixels of the picture a page unit, which its actual size on a camera is one over. */
  get unit(): number {
    return this.stage.unit;
  }

  /** The steps made so far, first to last. */
  get steps(): readonly PictureStep[] {
    return this.chain().flatMap((s) => (s.from ? [s.from.step] : []));
  }

  /** Hear the picture change, by a step, an Undo or a Redo, or its pixels arrive; the answer stops. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Keep the part of the picture `area` covers. The marks stay as they are. */
  crop(area: { x: number; y: number; width: number; height: number }): Promise<boolean> {
    return this.apply({ kind: 'crop', x: area.x, y: area.y, width: area.width, height: area.height });
  }

  /** Turn the picture clockwise, with its marks in it. */
  rotate(by: 90 | 180 | 270): Promise<boolean> {
    return this.apply({ kind: 'rotate', by });
  }

  /** Flip the picture, with its marks in it: `x` swaps left and right. */
  flip(axis: 'x' | 'y'): Promise<boolean> {
    return this.apply({ kind: 'flip', axis });
  }

  /** Make the picture `width` by `height` pixels, with its marks in it. */
  resize(size: { width: number; height: number }): Promise<boolean> {
    return this.apply({ kind: 'resize', width: size.width, height: size.height });
  }

  /**
   * Make one step, as one action in the drawing's history. It is made once its pixels are
   * there, so nothing shows half done; the answer says whether it changed anything. Steps asked
   * for together are made in that order.
   */
  apply(step: PictureStep): Promise<boolean> {
    const next = this.queue.then(() => this.make(step));
    this.queue = next.catch(() => {});
    return next;
  }

  private async make(asked: PictureStep): Promise<boolean> {
    // Marks are finished before they are looked at; again after the wait, which someone may
    // have drawn or undone during.
    for (;;) {
      if (this.disposed) return false;
      this.controller.settle();
      const from = this.stage;
      const step = settledStep(asked, from);
      if (!step) return false;
      const keeps = step.kind === 'crop';
      const before = await this.pixelsOf(from);
      const seen = keeps ? [] : this.controller.scene.resolvedShapes();
      const images = seen.length > 0 ? await this.ready(seen) : null;
      this.controller.settle();
      const shapes = keeps ? [] : this.controller.scene.resolvedShapes();
      const known = new Set(seen.map((s) => s.id));
      if (this.stage !== from || shapes.some((s) => !known.has(s.id))) continue;
      if (this.disposed) return false;

      const baked = this.bake(shapes);
      const under = images ? laidOver(from, before, inkOf(from, baked, before, images)) : before;
      const to = after(from, step, baked);
      to.pixels = taken(from, to, step, under);
      const edit = { undo: () => this.show(from), redo: () => this.show(to) };
      this.stage = to;
      if (keeps) this.controller.recordEdit(edit);
      else this.controller.bakeInk(edit, placeAfter(from, to, step));
      this.letGo();
      this.tell();
      return true;
    }
  }

  /** What `shapes` were, and where each may paint, for making the picture again later. */
  private bake(shapes: Shape[]): Baked {
    const clips = new Map<string, ShapeClip>();
    for (const shape of shapes) {
      const clip = this.controller.clipOf(shape);
      if (clip) clips.set(shape.id, clip);
    }
    return { shapes, clips };
  }

  /** The renderer, the text face and every placed picture, there to paint `shapes` with. */
  private async ready(shapes: Shape[]) {
    await loadInk();
    await loadTextFont().catch(() => {});
    return decoded(shapes, this.options);
  }

  private show(stage: Stage): void {
    this.stage = stage;
    if (!stage.pixels) {
      const told = () => this.tell();
      void this.pixelsOf(stage).then(told, told);
    }
    this.tell();
  }

  /** A stage's picture, made again from the one before where it was let go. */
  private async pixelsOf(stage: Stage): Promise<CanvasImageSource> {
    if (stage.pixels) return stage.pixels;
    // The first stage has its picture always.
    const { stage: from, step, baked } = stage.from!;
    let under = await this.pixelsOf(from);
    if (baked.shapes.length > 0) under = laidOver(from, under, inkOf(from, baked, under, await this.ready(baked.shapes)));
    stage.pixels ??= taken(from, stage, step, under);
    return stage.pixels;
  }

  /** Let go of the oldest pictures past the budget, never the first, which is not ours to make
   *  again, nor the one shown. */
  private letGo(): void {
    let kept = 0;
    for (let s = this.stage; s.from; s = s.from.stage) {
      if (!s.pixels) continue;
      kept += s.width * s.height;
      if (kept > (this.options.keepPixels ?? KEEP_PIXELS) && s !== this.stage) s.pixels = null;
    }
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }

  private chain(): Stage[] {
    const out: Stage[] = [];
    for (let s: Stage | null = this.stage; s; s = s.from?.stage ?? null) out.unshift(s);
    return out;
  }

  /**
   * Paint the picture, without the marks on it now, where `viewport` puts it: for the canvas a
   * page lays under the drawing. `false` while an undone step's pixels are being made again;
   * {@link subscribe} says when they are there.
   */
  paint(ctx: CanvasRenderingContext2D, viewport: Viewport): boolean {
    const { pixels, region } = this.stage;
    if (!pixels) return false;
    const [a, b, c, d, e, f] = viewport;
    ctx.save();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(pixels, region.x, region.y, region.w, region.h);
    ctx.restore();
    return true;
  }

  /** The picture as a surface's `backdrop`, which mosaics, lenses and a multiplied marker read:
   *  `viewport` is the surface's own now, `null` before it is mounted. */
  backdrop(viewport: () => Viewport | null): Backdrop {
    return {
      paint: (ctx) => {
        const v = viewport();
        return v !== null && this.paint(ctx, v);
      },
      subscribe: (onChange) => this.subscribe(onChange),
    };
  }

  /** The picture as it stands with every mark on it, at its own size. */
  async render(): Promise<HTMLCanvasElement> {
    await this.queue;
    const { stage } = this;
    const baked = this.bake(this.controller.scene.resolvedShapes());
    const under = await this.pixelsOf(stage);
    const ink = baked.shapes.length > 0 ? inkOf(stage, baked, under, await this.ready(baked.shapes)) : null;
    return laidOver(stage, under, ink);
  }

  /** How the picture came to be from the one it was, first to last, for an app that does the
   *  same to a file of its own (at a depth or in a colour space no canvas keeps). */
  stages(): PictureStage[] {
    const chain = this.chain();
    const now = this.bake(this.controller.scene.resolvedShapes());
    return chain.map((stage, i) => {
      const out = chain[i + 1]?.from ?? null;
      const baked = out ? out.baked : now;
      return {
        width: stage.width,
        height: stage.height,
        step: out?.step ?? null,
        ink: async () => {
          if (baked.shapes.length === 0) return null;
          const under = await this.pixelsOf(stage);
          return inkOf(stage, baked, under, await this.ready(baked.shapes));
        },
      };
    });
  }

  /** Stop: a step still waiting is not made. The history keeps the ones that were. */
  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

/** A stage whose page is the picture's own, its width spanning it. */
function freshStage(from: Stage['from'], size: { width: number; height: number }, pixels: CanvasImageSource | null): Stage {
  const unit = size.width / LOGICAL_WIDTH;
  return { from, ...size, unit, region: { x: 0, y: 0, w: LOGICAL_WIDTH, h: size.height / unit }, pixels };
}

/** The stage `step` leaves: the same page for a crop, one of its own for the rest. */
function after(from: Stage, step: PictureStep, baked: Baked): Stage {
  const link = { stage: from, step, baked };
  if (step.kind !== 'crop') return freshStage(link, sizeAfter(step, from), null);
  const { unit } = from;
  const region = { x: from.region.x + step.x / unit, y: from.region.y + step.y / unit, w: step.width / unit, h: step.height / unit };
  return { from: link, width: step.width, height: step.height, unit, region, pixels: null };
}

/** `step` done to `under`, the picture of `from`. */
function taken(from: Stage, to: Stage, step: PictureStep, under: CanvasImageSource): HTMLCanvasElement {
  const { out, ctx } = made(to);
  ctx.setTransform(...stepTransform(step, from));
  ctx.drawImage(under, 0, 0, from.width, from.height);
  return out;
}

/** The marks of `baked` alone, at the size of `stage`, over whose picture they were drawn. */
function inkOf(stage: Stage, baked: Baked, under: CanvasImageSource, images: Awaited<ReturnType<typeof decoded>>): HTMLCanvasElement {
  const { out, ctx } = made(stage);
  const backdrop: Backdrop = {
    paint(to) {
      to.drawImage(under, 0, 0, stage.width, stage.height);
      return true;
    },
  };
  const { unit, region } = stage;
  const view = scaleTranslate(unit, -region.x * unit, -region.y * unit);
  drawScene(ctx, view, baked.shapes, images, backdrop, (shape) => baked.clips.get(shape.id) ?? null, null, false);
  return out;
}

/** `ink` over `under`, in a canvas of its own. */
function laidOver(size: { width: number; height: number }, under: CanvasImageSource, ink: CanvasImageSource | null): HTMLCanvasElement {
  const { out, ctx } = made(size);
  ctx.drawImage(under, 0, 0, size.width, size.height);
  if (ink) ctx.drawImage(ink, 0, 0);
  return out;
}
