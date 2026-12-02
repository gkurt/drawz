import {
  type BlobPictures,
  type Controller,
  type CursorIntent,
  DrawingKeys,
  type DrawingKeysOptions,
  ImageCache,
  loadTextFont,
  type MosaicSource,
  type Point,
  type PointerSample,
  type Shape,
  toLogical,
  type Viewport,
  viewportForRect,
  viewportScale,
} from '#src/index.ts';
import { drawLive, forgetScene, keepScene, type PageClip } from '#web/index.ts';
import { DRAWZEE_ATTR } from './attr.ts';
import { defaultCursor } from './cursor.ts';
import { PointerInput } from './pointer.ts';
import { TextBox, type TextBoxOptions } from './text-box.ts';

/** A page's own say over a pointer event before the drawing hears it: `true` takes it (a
 *  pan, a pinch, a click that means something else), and the drawing never sees it. */
export interface PointerHooks {
  down?: (e: PointerEvent, at: Point) => boolean | void;
  move?: (e: PointerEvent, at: Point) => boolean | void;
  /** `keep` false for a `pointercancel`. */
  up?: (e: PointerEvent, keep: boolean) => boolean | void;
  leave?: (e: PointerEvent) => void;
}

export interface SurfaceOptions {
  /** Where the page lies in the container, from the container's size in CSS px. Absent, the
   *  page's logical width spans the container from its top-left corner; `null`, the page has
   *  nowhere to be yet and nothing is painted (an honest empty frame, not ink at a guess). */
  viewport?: (size: { width: number; height: number }) => Viewport | null;
  /** Whether presses draw. Off, the ink stays on screen and presses fall through. */
  interactive?: boolean;
  /** The keyboard shortcuts, or `false` to leave the keys to the page. */
  keys?: Omit<DrawingKeysOptions, 'controller' | 'isEditing'> | false;
  /** The CSS cursor for what the pointer would do; absent, the browser's own cursors. */
  cursor?: (intent: CursorIntent) => string;
  /** The full pictures the page holds by blob hash, for image shapes that name one. */
  pictures?: BlobPictures;
  /** What a mosaic or a lens shows: the page's backdrop (`drawzee/backdrop` has ready ones),
   *  `MOSAIC_PUNCH`, or a neutral block (absent). A backdrop that subscribes repaints the
   *  drawing when its picture changes; {@link Surface.setBackdrop} swaps it. */
  backdrop?: MosaicSource;
  /** The text box. */
  text?: TextBoxOptions;
  /** What of the container ink may cover, in CSS px; absent or null, all of it. */
  clip?: () => readonly PageClip[] | null;
  /** The shapes the scene canvas paints, of the drawing's own; absent, all of them. A page
   *  whose picture already has the ink in it paints none. */
  scene?: (shapes: Shape[]) => Shape[];
  /** Painted on the live canvas over the drawing's live layer, inside the clip. */
  overLive?: (ctx: CanvasRenderingContext2D, viewport: Viewport) => void;
  /** Heard after each painted frame; `true` asks for another (something of the page's is
   *  still moving). */
  frame?: (viewport: Viewport) => boolean | void;
  /** The page's say over the pointer before the drawing's. */
  pointer?: PointerHooks;
}

/** A drawing shown in a container: two canvases (the scene, and the live layer over it that
 *  takes the pointer) and, while writing, a text box. */
export interface Surface {
  /** Where the page lies now, logical units to container px. */
  readonly viewport: Viewport;
  /** The canvas that takes the pointer. */
  readonly element: HTMLCanvasElement;
  /** The pictures image shapes paint from, decoded once. */
  readonly images: ImageCache;
  /** Whether a text box is open. */
  readonly writing: boolean;
  setInteractive(on: boolean): void;
  /** Read the viewport again, after the page moved under the container (a pan or a zoom). */
  refit(): void;
  /** A point in client px (an event's `clientX`/`clientY`) as a point on the page. */
  toPage(clientX: number, clientY: number): Point;
  /** Put a text box over a text node (what `ControllerHooks.openTextEditor` asks). */
  openText(id: string): void;
  /** Submit the open text box, if any (what `ControllerHooks.closeTextEditor` asks). */
  closeText(): void;
  repaint(): void;
  /** What mosaics and lenses show from now on: see {@link SurfaceOptions.backdrop}. */
  setBackdrop(backdrop: MosaicSource): void;
  unmount(): void;
}

/**
 * Run `paint` clipped to `clip` on a canvas cleared whole: a clipped `clearRect` clears only
 * inside the clip, so ink dragged out of it would leave a trail.
 */
export function paintClipped(ctx: CanvasRenderingContext2D, clip: readonly PageClip[] | null | undefined, paint: () => void): void {
  if (!clip) {
    paint();
    return;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  for (const r of clip) ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  paint();
  ctx.restore();
}

/** The two canvases fill the container; the live one sits on top and hears the pointer. */
function makeCanvas(container: HTMLElement, live: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.setAttribute(DRAWZEE_ATTR, '');
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;${live ? 'touch-action:none;' : 'pointer-events:none;'}`;
  container.append(canvas);
  return canvas;
}

/**
 * Show a controller's drawing in `container`. The page answers the controller's hooks; for
 * the text box, point `openTextEditor` and `closeTextEditor` at {@link Surface.openText} and
 * {@link Surface.closeText} and `onChange` at {@link Surface.repaint} (`createDrawing` does
 * all three).
 */
export function mountSurface(container: HTMLElement, controller: Controller, options: SurfaceOptions = {}): Surface {
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  const base = makeCanvas(container, false);
  const live = makeCanvas(container, true);
  let interactive = options.interactive ?? true;
  let size = { width: 0, height: 0 };
  let placed: Viewport | null = null;
  const fallback = viewportForRect({ left: 0, top: 0, width: 1 });
  const viewport = () => placed ?? fallback;
  let frame = 0;
  let cursor = '';
  let gone = false;
  let backdrop = options.backdrop;
  let unsubscribe: (() => void) | null = null;

  const images = new ImageCache(() => repaint(), options.pictures);
  const text = new TextBox(container, controller, viewport, options.text);
  const toPoint = (e: PointerSample) => {
    const r = live.getBoundingClientRect();
    const p = toLogical(viewport(), e.clientX - r.left, e.clientY - r.top);
    return { x: p.x, y: p.y, p: e.pressure > 0 ? e.pressure : 0.5 };
  };
  const input = new PointerInput(controller, { toPoint, text });

  const paint = () => {
    frame = 0;
    if (gone) return;
    const animating = controller.advanceTransient();
    const v = viewport();
    const clip = options.clip?.() ?? null;
    const baseCtx = base.getContext('2d');
    const liveCtx = live.getContext('2d');
    if (baseCtx) {
      const shapes = placed ? controller.shapesForRender() : [];
      keepScene(baseCtx, v, options.scene ? options.scene(shapes) : shapes, images, backdrop, (shape) => controller.clipOf(shape), clip);
    }
    if (liveCtx) {
      paintClipped(liveCtx, clip, () => {
        drawLive(liveCtx, v, placed ? controller.liveLayer() : {}, images, backdrop);
        if (placed) options.overLive?.(liveCtx, v);
      });
    }
    const next = interactive ? (options.cursor ?? defaultCursor)(controller.cursor(viewportScale(v))) : '';
    if (next !== cursor) live.style.cursor = cursor = next;
    const more = placed ? options.frame?.(v) : false;
    if (animating || more) repaint();
  };
  function repaint(): void {
    if (frame === 0 && !gone) frame = requestAnimationFrame(paint);
  }

  const refit = () => {
    placed = options.viewport ? options.viewport(size) : viewportForRect({ left: 0, top: 0, width: size.width > 0 ? size.width : 1 });
    if (placed) controller.setViewScale(viewportScale(placed));
    text.follow();
    repaint();
  };
  const resize = () => {
    const box = container.getBoundingClientRect();
    size = { width: box.width, height: box.height };
    const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    for (const canvas of [base, live]) {
      canvas.width = Math.max(1, Math.round(size.width * dpr));
      canvas.height = Math.max(1, Math.round(size.height * dpr));
      const ctx = canvas.getContext('2d');
      // The backing store over the box, not the ratio: they differ when the box is not a
      // whole number of device pixels, and a mark would then land off where the page puts
      // the same CSS px.
      ctx?.setTransform(size.width > 0 ? canvas.width / size.width : 1, 0, 0, size.height > 0 ? canvas.height / size.height : 1, 0, 0);
      if (ctx) forgetScene(ctx);
    }
    refit();
  };
  // A new picture behind the ink: what the scene canvas kept from the old one is stale.
  const backdropChanged = () => {
    const ctx = base.getContext('2d');
    if (ctx) forgetScene(ctx);
    repaint();
  };
  const follow = (next: MosaicSource) => {
    unsubscribe?.();
    unsubscribe = typeof next === 'object' && next.subscribe ? next.subscribe(backdropChanged) : null;
  };
  follow(backdrop);

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  void loadTextFont().then(repaint);

  const hooks = options.pointer ?? {};
  const onDown = (e: PointerEvent) => {
    if (!interactive) return;
    if (hooks.down?.(e, toPoint(e))) return;
    input.down(e, { on: live });
  };
  const onMove = (e: PointerEvent) => {
    if (!interactive) return;
    if (hooks.move?.(e, toPoint(e))) return;
    input.move(e);
  };
  const onUp = (e: PointerEvent) => {
    if (!interactive || hooks.up?.(e, true)) return;
    input.up(e);
  };
  const onCancel = (e: PointerEvent) => {
    if (!interactive || hooks.up?.(e, false)) return;
    input.up(e, false);
  };
  const onLeave = (e: PointerEvent) => {
    input.leave();
    hooks.leave?.(e);
    repaint();
  };
  // The right button opens a selected arrow's marker picker, not the page's menu.
  const onMenu = (e: Event) => {
    if (interactive) e.preventDefault();
  };
  live.addEventListener('pointerdown', onDown);
  live.addEventListener('pointermove', onMove);
  live.addEventListener('pointerup', onUp);
  live.addEventListener('pointercancel', onCancel);
  live.addEventListener('pointerleave', onLeave);
  live.addEventListener('contextmenu', onMenu);

  const keys = options.keys === false ? null : new DrawingKeys({ ...options.keys, controller, isEditing: () => text.open });
  const onKeyDown = (e: KeyboardEvent) => {
    if (interactive && keys?.keydown(e)) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (keys?.keyup(e)) e.preventDefault();
  };
  if (keys) {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  const setInteractive = (on: boolean) => {
    interactive = on;
    live.style.pointerEvents = on ? '' : 'none';
    if (!on) {
      text.close();
      controller.cancelStroke();
      controller.deselect();
    }
    repaint();
  };
  if (!interactive) setInteractive(false);

  return {
    get viewport() {
      return viewport();
    },
    element: live,
    images,
    get writing() {
      return text.open;
    },
    setInteractive(on) {
      if (on !== interactive) setInteractive(on);
    },
    refit,
    toPage(clientX, clientY) {
      const r = live.getBoundingClientRect();
      return toLogical(viewport(), clientX - r.left, clientY - r.top);
    },
    openText: (id) => text.openOn(id),
    closeText: () => text.close(),
    repaint,
    setBackdrop(next) {
      if (next === backdrop) return;
      backdrop = next;
      follow(next);
      backdropChanged();
    },
    unmount() {
      if (gone) return;
      gone = true;
      unsubscribe?.();
      if (frame !== 0) cancelAnimationFrame(frame);
      observer.disconnect();
      text.close();
      keys?.dispose();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      base.remove();
      live.remove();
    },
  };
}
