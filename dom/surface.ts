import type { EdgeField } from '#edges/index.ts';
import {
  type BlobPictures,
  type Controller,
  type CursorIntent,
  DrawingKeys,
  type DrawingKeysOptions,
  ImageCache,
  loadTextFont,
  type MosaicSource,
  type PictureDecoder,
  type Point,
  type PointerSample,
  type Shape,
  subscribeLook,
  toLogical,
  type Viewport,
  viewportForRect,
  viewportScale,
} from '#src/index.ts';
import { drawLive, forgetScene, keepScene, type PageClip } from '#web/index.ts';
import { arrivalOf, type ArrivalOptions, DROP_ATTR, droppable, editable, land, type PlaceImage } from './arrive.ts';
import { DRAWZ_ATTR } from './attr.ts';
import { type Camera, type CameraHost, type CameraOptions, createCamera, viewportOf, wheelZoom } from './camera.ts';
import { toolCursor } from './cursor.ts';
import { backdropEdges, type EdgeSnapOptions } from './edges.ts';
import { placePicture } from './pick.ts';
import { PointerInput } from './pointer.ts';
import { fileSource, offeredSources, type PictureSource } from './sources.ts';
import { svgMarks } from './svg-marks.ts';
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
  /** The CSS cursor for what the pointer would do; absent, {@link toolCursor}: drawn cursors,
   *  a placing tool's carrying its glyph and a brush's its tip. `cursorKit(glyphs)` keeps
   *  those with an app's own icons; `browserCursor` is the platform's. */
  cursor?: (intent: CursorIntent) => string;
  /** The full pictures the page holds by blob hash, for image shapes that name one. */
  pictures?: BlobPictures;
  /** Turns an image shape's `src` into something to paint; absent, the document fetches and
   *  decodes it. An app whose pictures live behind its own store or protocol answers here. */
  decode?: PictureDecoder;
  /** What a mosaic or a lens shows: the page's backdrop (`drawz/backdrop` has ready ones),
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
  /** How a picture or words pasted or dropped from outside land; `false` leaves pastes and
   *  drops to the page. */
  arrivals?: ArrivalOptions | false;
  /**
   * The surface's own view of an edgeless page, which the user pans (the wheel, a drag with
   * Space held or the middle button, two fingers) and zooms (⌘ or Ctrl with the wheel, a
   * pinch) about the pointer; {@link Surface.camera} moves it too. Takes the place of
   * {@link viewport}. A blank canvas wants one; a drawing over a picture laid out by the page
   * does not.
   */
  camera?: boolean | CameraOptions;
  /** Puts a picture down, for a paste, a drop and the Image tool's file picker; absent, it is
   *  embedded in the drawing at `EMBEDDED_PX` (`placePicture`). An app that keeps the full
   *  picture elsewhere (`pictures`) places it here. */
  placeImage?: PlaceImage;
  /**
   * Lines in the backdrop a mark snaps onto (see `Controller.setSnapping` for when and onto
   * what else): found in its pixels when a gesture first snaps, and found again once it
   * changes. On by default where there is a backdrop; `false` turns it off, an object tunes it.
   */
  edges?: boolean | EdgeSnapOptions;
  /** Where the Image tool's picture may come from ({@link Surface.setPictureSources}); a file
   *  alone by default. */
  pictureSources?: readonly PictureSource[];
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
  /** Hear every paint, with the viewport it was painted through: for chrome that reads the
   *  controller's live state (the attachment ladder) as often as the canvas shows it. */
  onPaint(listener: (viewport: Viewport) => void): () => void;
  /** What mosaics and lenses show from now on: see {@link SurfaceOptions.backdrop}. */
  setBackdrop(backdrop: MosaicSource): void;
  /** The view of an edgeless page, where {@link SurfaceOptions.camera} asked for one. */
  readonly camera: Camera | null;
  /** The lines found in the backdrop, in fractions of the surface's box ({@link
   *  SurfaceOptions.edges}): for an app offering the areas they close (`findRegions`).
   *  `null` with no backdrop, edges off, or a picture that gave no pixels. */
  pictureEdges(): EdgeField | null;
  /** Where the Image tool's picture may come from, of {@link SurfaceOptions.pictureSources}:
   *  the ones that can give one now. */
  pictureSources(): PictureSource[];
  /** Offer these instead: with one that can give a picture, the Image tool goes straight to
   *  it, and with several it asks the page's chooser (`Controller.pictureAsk`). */
  setPictureSources(sources: readonly PictureSource[]): void;
  /** Put a picture down as a paste, a drop and the Image tool do ({@link SurfaceOptions.placeImage}). */
  placePicture(file: Blob, at: Point, box?: { w: number; h: number } | null): Promise<unknown>;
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
  canvas.setAttribute(DRAWZ_ATTR, '');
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
  let hover: PointerEvent | undefined;
  let gone = false;
  let backdrop = options.backdrop;
  let unsubscribe: (() => void) | null = null;
  const painted = new Set<(viewport: Viewport) => void>();

  const cameraOptions = options.camera === true ? {} : typeof options.camera === 'object' ? options.camera : null;
  const cameraHost: CameraHost = { size: () => size, extent: () => cameraOptions?.extent?.() ?? controller.extent(), moved: () => refit() };
  const camera = cameraOptions ? createCamera(cameraHost, cameraOptions) : null;
  /** A drag panning the view, by the pointer that holds it. */
  let pan: { id: number; x: number; y: number } | null = null;
  let spaceHeld = false;
  /** The fingers down, while the camera follows them. */
  const touches = new Map<number, { x: number; y: number }>();
  /** Two fingers' spread and middle when last seen, while they pinch; `true` once they let go
   *  and a finger is still down, which draws nothing. */
  let pinch: { spread: number; x: number; y: number } | true | null = null;

  const images = new ImageCache(() => repaint(), options.pictures, options.decode);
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
      keepScene(
        baseCtx,
        v,
        options.scene ? options.scene(shapes) : shapes,
        images,
        backdrop,
        (shape) => controller.clipOf(shape),
        clip,
        placed ? controller.ground() : null,
      );
    }
    if (liveCtx) {
      paintClipped(liveCtx, clip, () => {
        drawLive(liveCtx, v, placed ? controller.liveLayer() : {}, images, backdrop);
        if (placed) options.overLive?.(liveCtx, v);
      });
    }
    showCursor();
    for (const listener of painted) listener(v);
    const more = placed ? options.frame?.(v) : false;
    if (animating || more) repaint();
  };
  // Also on every move: a move that changes nothing on the canvas paints nothing, and the
  // cursor would stay the last tool's.
  function showCursor(): void {
    const next = !interactive
      ? ''
      : pan
        ? 'grabbing'
        : spaceHeld
          ? 'grab'
          : (options.cursor ?? toolCursor)(
              controller.cursor(viewportScale(viewport()), hover && controller.getTool() === 'highlighter' ? toPoint(hover) : undefined),
            );
    if (next !== cursor) live.style.cursor = cursor = next;
  }
  function repaint(): void {
    if (frame === 0 && !gone) frame = requestAnimationFrame(paint);
  }

  const refit = () => {
    placed = camera
      ? viewportOf(camera.view)
      : options.viewport
        ? options.viewport(size)
        : viewportForRect({ left: 0, top: 0, width: size.width > 0 ? size.width : 1 });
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
    camera?.open();
    refit();
  };
  // A new picture behind the ink: what the scene canvas kept from the old one is stale.
  const backdropChanged = () => {
    const ctx = base.getContext('2d');
    if (ctx) forgetScene(ctx);
    edges?.changed();
    repaint();
  };
  const edgeOptions = options.edges === false ? null : options.edges === true || options.edges === undefined ? {} : options.edges;
  const edges = edgeOptions
    ? backdropEdges(
        {
          backdrop: () => (typeof backdrop === 'object' ? backdrop : null),
          size: () => size,
          page: () => {
            const r = live.getBoundingClientRect();
            return { left: r.left, top: r.top, width: r.width, height: r.height };
          },
          heard: () => typeof backdrop === 'object' && !!backdrop.subscribe,
        },
        edgeOptions,
      )
    : null;
  if (edges) controller.setPictureLines(() => edges.lines(viewport()));
  let pictureSources: readonly PictureSource[] = options.pictureSources ?? [fileSource()];

  const follow = (next: MosaicSource) => {
    unsubscribe?.();
    unsubscribe = typeof next === 'object' && next.subscribe ? next.subscribe(backdropChanged) : null;
  };
  follow(backdrop);

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  void loadTextFont().then(repaint);
  // A new accent or new faces: what the scene canvas kept was painted in the old ones.
  const unlook = subscribeLook(() => {
    backdropChanged();
    void loadTextFont().then(backdropChanged);
  });

  const hooks = options.pointer ?? {};
  /** A pointer in container px. */
  const local = (e: { clientX: number; clientY: number }) => {
    const r = live.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const spreadOf = () => {
    const [a, b] = [...touches.values()];
    if (!a || !b) return null;
    return { spread: Math.hypot(b.x - a.x, b.y - a.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  /** The camera's say over a press, before the page's and the drawing's: whether it took it. */
  const cameraDown = (e: PointerEvent): boolean => {
    if (!camera) return false;
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, local(e));
      // A second finger: what the first began is a pinch, not a mark.
      if (touches.size === 2) {
        controller.cancelStroke();
        pinch = spreadOf();
        repaint();
        return true;
      }
      return touches.size > 2 || pinch !== null;
    }
    if (e.button !== 1 && !spaceHeld) return false;
    e.preventDefault();
    pan = { id: e.pointerId, ...local(e) };
    live.setPointerCapture?.(e.pointerId);
    repaint();
    return true;
  };
  const cameraMove = (e: PointerEvent): boolean => {
    if (!camera) return false;
    if (pan?.id === e.pointerId) {
      const at = local(e);
      camera.panBy(at.x - pan.x, at.y - pan.y);
      pan = { id: e.pointerId, ...at };
      return true;
    }
    if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return false;
    touches.set(e.pointerId, local(e));
    if (pinch === null) return false;
    const now = spreadOf();
    if (pinch !== true && now) {
      if (pinch.spread > 0) camera.zoomBy(now.spread / pinch.spread, now);
      camera.panBy(now.x - pinch.x, now.y - pinch.y);
      pinch = now;
    }
    return true;
  };
  const cameraUp = (e: PointerEvent): boolean => {
    if (!camera) return false;
    if (pan?.id === e.pointerId) {
      pan = null;
      repaint();
      return true;
    }
    if (e.pointerType !== 'touch' || !touches.delete(e.pointerId)) return false;
    if (pinch === null) return false;
    pinch = touches.size > 0 ? true : null;
    return true;
  };
  const track = (e: PointerEvent) => {
    hover = e.pointerType === 'touch' ? undefined : e;
  };
  const onDown = (e: PointerEvent) => {
    track(e);
    if (!interactive || cameraDown(e)) return;
    if (hooks.down?.(e, toPoint(e))) return;
    input.down(e, { on: live });
  };
  const onMove = (e: PointerEvent) => {
    track(e);
    if (!interactive || cameraMove(e)) return;
    if (hooks.move?.(e, toPoint(e))) return;
    input.move(e);
    showCursor();
  };
  const onUp = (e: PointerEvent) => {
    if (!interactive || cameraUp(e) || hooks.up?.(e, true)) return;
    input.up(e);
  };
  const onCancel = (e: PointerEvent) => {
    hover = undefined;
    if (!interactive || cameraUp(e) || hooks.up?.(e, false)) return;
    input.up(e, false);
  };
  // ⌘ or Ctrl (a trackpad's pinch arrives as Ctrl) zooms about the pointer; else it pans.
  const onWheel = (e: WheelEvent) => {
    if (!camera || !interactive) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      camera.zoomBy(wheelZoom(e), local(e));
      return;
    }
    const k = e.deltaMode === 1 ? 16 : 1;
    const sideways = e.shiftKey && e.deltaX === 0;
    camera.panBy(-(sideways ? e.deltaY : e.deltaX) * k, -(sideways ? 0 : e.deltaY) * k);
  };
  // Space held makes a drag a pan, as in every canvas app; not while words are being typed.
  const onSpaceDown = (e: KeyboardEvent) => {
    if (!camera || !interactive || e.code !== 'Space' || text.open || editable(e.target)) return;
    e.preventDefault();
    if (spaceHeld) return;
    spaceHeld = true;
    repaint();
  };
  const onSpaceUp = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || !spaceHeld) return;
    spaceHeld = false;
    repaint();
  };
  const onBlur = () => {
    spaceHeld = false;
    repaint();
  };
  if (camera) {
    live.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onSpaceDown, true);
    window.addEventListener('keyup', onSpaceUp, true);
    window.addEventListener('blur', onBlur);
  }
  const onLeave = (e: PointerEvent) => {
    hover = undefined;
    input.leave();
    hooks.leave?.(e);
    repaint();
  };
  // The right button opens a selected arrow's marker picker, not the page's menu.
  const onMenu = (e: Event) => {
    if (interactive) e.preventDefault();
  };
  live.addEventListener('pointerenter', (e) => {
    track(e);
    showCursor();
  });
  live.addEventListener('pointerdown', onDown);
  live.addEventListener('pointermove', onMove);
  live.addEventListener('pointerup', onUp);
  live.addEventListener('pointercancel', onCancel);
  live.addEventListener('pointerleave', onLeave);
  live.addEventListener('contextmenu', onMenu);

  const placeImage: PlaceImage = options.placeImage ?? ((file, at, box) => placePicture(controller, file, at, box));
  const arrivals = options.arrivals === false ? null : (options.arrivals ?? {});
  // Where a paste lands: the middle of what the container shows.
  const middle = () => toLogical(viewport(), size.width / 2, size.height / 2);
  const arrive = (found: Parameters<typeof land>[1], at: Point) => {
    void land(controller, found, at, placeImage, arrivals?.svg === 'picture' ? undefined : svgMarks).catch(() => {});
  };
  const readClipboard = arrivals?.readClipboard;
  const pasteOutside = readClipboard
    ? () => {
        void readClipboard().then(
          (found) => found && arrive(found, middle()),
          () => {},
        );
        return true;
      }
    : undefined;
  const onPaste = (e: ClipboardEvent) => {
    if (!interactive || text.open || e.defaultPrevented || !e.clipboardData || editable(e.target)) return;
    const found = arrivalOf(e.clipboardData);
    if (found.images.length === 0 && found.text.trim() === '') return;
    e.preventDefault();
    arrive(found, middle());
  };
  const dropping = (on: boolean) => {
    if (on) container.setAttribute(DROP_ATTR, '');
    else container.removeAttribute(DROP_ATTR);
  };
  const onDragOver = (e: DragEvent) => {
    if (!interactive || !droppable(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dropping(true);
  };
  const onDragLeave = () => dropping(false);
  const onDrop = (e: DragEvent) => {
    dropping(false);
    if (!interactive || !e.dataTransfer) return;
    e.preventDefault();
    const r = live.getBoundingClientRect();
    arrive(arrivalOf(e.dataTransfer), toLogical(viewport(), e.clientX - r.left, e.clientY - r.top));
  };
  if (arrivals) {
    // Not with the app's own clipboard: it is read on the key, and a paste event too would land twice.
    if (!readClipboard) document.addEventListener('paste', onPaste);
    if (arrivals.drop ?? true) {
      live.addEventListener('dragover', onDragOver);
      live.addEventListener('dragleave', onDragLeave);
      live.addEventListener('drop', onDrop);
    }
  }

  const keys = options.keys === false ? null : new DrawingKeys({ pasteOutside, ...options.keys, controller, isEditing: () => text.open });
  const onKeyDown = (e: KeyboardEvent) => {
    if (interactive && keys?.keydown(e)) e.preventDefault();
    if (e.key === 'Alt') repaint();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (keys?.keyup(e)) e.preventDefault();
    if (e.key === 'Alt') repaint();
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
    camera,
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
    onPaint(listener) {
      painted.add(listener);
      return () => painted.delete(listener);
    },
    setBackdrop(next) {
      if (next === backdrop) return;
      backdrop = next;
      follow(next);
      backdropChanged();
    },
    pictureEdges: () => edges?.field() ?? null,
    pictureSources: () => offeredSources(pictureSources),
    setPictureSources(sources) {
      pictureSources = sources;
    },
    placePicture: (file, at, box = null) => placeImage(file, at, box),
    unmount() {
      if (gone) return;
      gone = true;
      if (edges) controller.setPictureLines(null);
      unsubscribe?.();
      unlook();
      if (frame !== 0) cancelAnimationFrame(frame);
      observer.disconnect();
      text.close();
      keys?.dispose();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onSpaceDown, true);
      window.removeEventListener('keyup', onSpaceUp, true);
      window.removeEventListener('blur', onBlur);
      dropping(false);
      base.remove();
      live.remove();
    },
  };
}
