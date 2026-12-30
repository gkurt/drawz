/**
 * The ink renderer for a page, compiled from Rust: `crates/draw`, the renderer every native
 * surface runs, painting through `crates/canvas`'s browser backend straight onto the page's
 * own canvas contexts, so no Skia ships and nothing is copied. It is a page's only ink
 * renderer: there is no other in TypeScript.
 *
 * The module loads on the first paint that asks for it, or earlier where a page calls
 * {@link loadInk} itself. By default it is the copy inlined in this package, so it loads with no
 * setup in any bundler; {@link configureInk} hands it the wasm as a file instead, or an app's
 * own build over the `drawz-web` crate. A paint asked for before it is there paints nothing, and the last
 * one each context was asked for is made once it is. Where it cannot load (no browser, as
 * under Bun) nothing is painted.
 *
 * Each context keeps its own painter, which keeps what was handed over: the scene a change
 * at a time (`SceneHandoff`), the live layer whole but for what its pointers' histories
 * gained (`LiveHandoff`). What only the page can do — decode a picture, fetch the screen
 * behind a mosaic, paint a pointer it alone knows ({@link setPointerPainter}) — the renderer
 * asks for during the paint.
 */
import packageJson from '#package.json' with { type: 'json' };
import {
  type Ground,
  type ImageCache,
  type ImageGeometry,
  LiveHandoff,
  type LiveLayer,
  type LivePointer,
  look,
  MOSAIC_PUNCH,
  type MosaicSource,
  type PageBox,
  SceneHandoff,
  type Shape,
  type ShapeClip,
  subscribeLook,
  type Viewport,
} from '#src/index.ts';

/** The release this page half is, which the module must have been built from. */
const PACKAGE_VERSION = packageJson.version;

/** `wasm/src/lib.rs`'s `InkCanvas`, as the bindings build it. */
interface InkCanvas {
  /** {@link PAINTED_WHOLE} and {@link PAINTED_READ_BACKDROP}, as bits. */
  paint_scene(
    ctx: Context,
    viewport: Float64Array,
    clips: string | null,
    mosaic: number,
    hooks: Hooks,
    ground: string | null,
    guides: boolean,
  ): number;
  paint_live(ctx: Context, viewport: Float64Array, mosaic: number, hooks: Hooks): void;
  scene_svg(
    viewport: Float64Array,
    width: number,
    height: number,
    rasterScale: number,
    clips: string | null,
    mosaic: number,
    hooks: Hooks,
    under: CanvasImageSource | null,
    paper: string | null,
  ): string;
  update_scene(handoff: string): void;
  free(): void;
  update_live(frame: string): void;
}

/** Where the module's wasm comes from: wasm-bindgen's own `InitInput`, a URL to fetch, a
 *  response, the bytes or a compiled module. */
export type InkWasm = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

/**
 * The module's bindings, as wasm-bindgen writes them (`--target web`), of what is used here:
 * this package's own, or an app's build over the `drawz-web` crate, which exports all of
 * this too.
 */
export interface InkBindings {
  default(options: { module_or_path: InkWasm }): Promise<unknown>;
  InkCanvas: new () => InkCanvas;
  set_look(accent: string, handle: string, hover: string, dot: string, hand: string, sans: string, mono: string): void;
  /** The drawz release the module was built from (`wasm/src/lib.rs`). */
  drawz_version(): string;
}

type Glue = InkBindings;

/** What {@link configureInk} takes. */
export interface InkOptions {
  /**
   * The module's wasm. Leave it out for this package's own, inlined; pass a URL to load it as
   * a file of its own (it ships as `drawz/drawz_web_bg.wasm`), which keeps the base64 out
   * of the page. With `bindings`, the wasm of that build, and then it is required.
   */
  wasm?: InkWasm | Promise<InkWasm>;
  /**
   * An app's own module, built over the `drawz-web` crate (to paint its pointers natively,
   * `paint_pointers_with`): its wasm-bindgen bindings, loaded in place of this package's. Its
   * `drawz-web` must be this package's release.
   */
  bindings?: () => Promise<InkBindings>;
}

let options: InkOptions = {};

/** Whether two sources name the same module: a URL by what it spells, since a page running
 *  its setup again makes a new one; bindings by being there, since each run makes a new loader. */
function sameInk(a: InkOptions, b: InkOptions): boolean {
  const spelled = (wasm: InkOptions['wasm']) => (typeof wasm === 'string' ? wasm : wasm instanceof URL ? wasm.href : wasm);
  return spelled(a.wasm) === spelled(b.wasm) && (a.bindings === undefined) === (b.bindings === undefined);
}

/**
 * Where the module comes from, for the load that has not happened yet: call it before the
 * first paint or {@link loadInk}. Once the module is loading, the same source again is
 * nothing (a hot reload running the page's setup again) and another one throws.
 */
export function configureInk(next: InkOptions): void {
  if (loading && sameInk(options, next)) return;
  if (loading) throw new Error('drawz: configureInk() after the ink module started loading; call it before the first paint');
  if (next.bindings !== undefined && next.wasm === undefined)
    throw new Error("drawz: configureInk({ bindings }) needs the build's `wasm` too");
  options = next;
}

/** The module and its wasm, from {@link configureInk}'s options or this package's own. */
async function resolveModule(): Promise<{ module: Glue; wasm: InkWasm | Promise<InkWasm> }> {
  if (options.bindings) return { module: await options.bindings(), wasm: options.wasm! };
  // Imported here rather than at the top: a page that never paints, or a runtime with no
  // browser canvas (a test under Bun), never fetches it; nor the inlined copy, when the app
  // hands its wasm over. `wasm/pkg/` is `scripts/build.mjs`'s output, typed by `InkBindings`
  // so an unbuilt checkout still typechecks.
  // @ts-ignore
  const module = (await import('#wasm/pkg/drawz_web.js')) as Glue;
  if (options.wasm !== undefined) return { module, wasm: options.wasm };
  // @ts-ignore
  const { default: base64 } = (await import('#wasm/pkg/drawz_web_inline.js')) as { default: string };
  return { module, wasm: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) };
}

/** The page's look, into the module's renderer. */
function handLook(module: Glue): void {
  const l = look();
  module.set_look(l.accent, l.handle, l.hover, l.dot, l.fonts.hand, l.fonts.sans, l.fonts.mono);
}

/** `wasm/src/lib.rs`'s `Hooks`. */
interface Hooks {
  picture(key: string): CanvasImageSource | null;
  backdrop(ctx: Context): boolean;
  pointer(ctx: Context, index: number): boolean;
  pattern(ctx: Context, name: string): boolean;
}

/** `wasm/src/lib.rs`'s bits of how a scene paint went. */
const PAINTED_WHOLE = 1;
const PAINTED_READ_BACKDROP = 2;

/** A context either renderer paints on. */
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

let glue: Glue | null = null;
let loading: Promise<void> | null = null;

/**
 * The module, compiled once per page. Called by the first paint; a page that wants the
 * Rust renderer from its very first frame calls it first and waits.
 */
export function loadInk(): Promise<void> {
  loading ??= (async () => {
    const { module, wasm } = await resolveModule();
    // Settled here: wasm-bindgen fetches a URL it is handed, but not one a promise resolves to.
    await module.default({ module_or_path: await wasm });
    const built = module.drawz_version();
    const mismatch = `drawz: the ink module was built from drawz ${built}, the page's drawz is ${PACKAGE_VERSION}; build it over drawz-web ${PACKAGE_VERSION}`;
    if (built !== PACKAGE_VERSION) throw new Error(mismatch);
    handLook(module);
    subscribeLook(() => handLook(module));
    glue = module;
    const asked = [...waiting.values()];
    waiting.clear();
    for (const paint of asked) paint();
  })();
  return loading;
}

/** Whether paints are the Rust renderer's yet. */
export function inkLoaded(): boolean {
  return glue !== null;
}

/** Whether this runtime can paint with the module at all: a page with a browser canvas. */
const canLoad = typeof window !== 'undefined' && typeof OffscreenCanvas !== 'undefined';

/**
 * Paints a live pointer the module does not, in the page, answering whether it did: one
 * neither paints is the plain dot. Constant screen size (`toScreen` the pointer's place, and
 * draw at one canvas pixel a unit): a pointer is aimed with, so it stays the same size however
 * far the drawing is zoomed.
 */
export type PagePointerPainter = (ctx: CanvasRenderingContext2D, pointer: LivePointer, v: Viewport) => boolean;

let pagePointers: PagePointerPainter | null = null;

/** Paint live pointers the module leaves with `paint` from now on, or with nothing again. */
export function setPointerPainter(paint: PagePointerPainter | null): void {
  pagePointers = paint;
}

/**
 * Rules a ground pattern the module does not draw, in the page: in the drawing's own units
 * through `v`, so it pans and zooms with the ink. Drawn behind the marks once they are painted
 * (the context's composite is `destination-over`), and only where guides are shown: a pattern
 * helps the user draw and is no part of the picture.
 */
export type GroundPatternPainter = (ctx: CanvasRenderingContext2D, ground: Ground, v: Viewport) => void;

const groundPainters = new Map<string, GroundPatternPainter>();

/** Paint the ground pattern `name` with `paint` from now on, or no longer. A surface showing
 *  it paints again on its next change. */
export function setGroundPainter(name: string, paint: GroundPatternPainter | null): void {
  if (paint) groundPainters.set(name, paint);
  else groundPainters.delete(name);
}

/** The ground as the module reads it, or `null` for none to paint. */
function groundOfPaint(ground: Ground | null | undefined): string | null {
  if (!ground || (ground.color === null && ground.pattern === 'none' && ground.sheet === null)) return null;
  return JSON.stringify(ground);
}

/** The last paint each context asked for before the module was there, made once it is. */
const waiting = new Map<Context, () => void>();

/** Each context's painter, and what was handed to it. */
interface Painter {
  ink: InkCanvas;
  scene: SceneHandoff;
  live: LiveHandoff;
  /** What the canvas holds from {@link keepScene}'s last paint, or `null` for nothing known. */
  kept: Kept | null;
}

/** A scene paint {@link keepScene} keeps, and everything it was painted from but the shapes,
 *  which the painter's `SceneHandoff` already tells apart. */
interface Kept {
  /** The renderer's word that the same scene paints the same again (`draw_scene`). */
  settled: boolean;
  /** The viewport, the context's transform and size, the shapes' clips, the page's clip and
   *  the mosaic source, as one string. */
  key: string;
  images: ImageCache | undefined;
  mosaic: MosaicSource;
  /** Each picture the paint asked for, and what it was given. */
  pictures: Map<string, CanvasImageSource | null>;
}

/** Each context's painter, gone with the context: nothing in a painter holds its context,
 *  which each paint is handed, so a canvas made for one paint is let go with what it held. */
const painters = new WeakMap<Context, Painter>();

/** `ctx`'s painter, or `null` while the module is not there to paint with: `paint` is then
 *  made once it is, unless the context asks for another first. */
function painterFor(ctx: Context, paint: () => void): Painter | null {
  if (!glue) {
    if (!canLoad) return null;
    // Made under the transform it was asked under, which the renderer paints through.
    const asked = ctx.getTransform();
    waiting.set(ctx, () => {
      const now = ctx.getTransform();
      ctx.setTransform(asked);
      paint();
      ctx.setTransform(now);
    });
    void loadInk().catch(() => {});
    return null;
  }
  let painter = painters.get(ctx);
  if (!painter) {
    painter = {
      ink: new glue.InkCanvas(),
      scene: new SceneHandoff(),
      live: new LiveHandoff(),
      kept: null,
    };
    painters.set(ctx, painter);
  }
  return painter;
}

/**
 * Clear the canvas and paint every committed shape in order.
 *
 * `mosaic` is the backdrop to pixelate, or {@link MOSAIC_PUNCH}; omitted, mosaics paint a
 * neutral block. `clipOf` says a shape's target is partly hidden, so ink attached to a window
 * obeys that window's occlusion. `ground` is painted behind the marks: its colour always, its
 * pattern and sheet outline only with `guides`, which a picture made to keep leaves off.
 */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  v: Viewport,
  shapes: Shape[],
  images?: ImageCache,
  mosaic?: MosaicSource,
  clipOf?: (shape: Shape) => ShapeClip | null,
  ground?: Ground | null,
  guides = true,
): void {
  const painter = painterFor(ctx, () => drawScene(ctx, v, shapes, images, mosaic, clipOf, ground, guides));
  if (!painter) return;
  const change = painter.scene.next(shapes);
  if (change) painter.ink.update_scene(JSON.stringify(change));
  painter.kept = null;
  painter.ink.paint_scene(
    ctx,
    new Float64Array(v),
    clipsOf(shapes, clipOf),
    mosaicOf(mosaic),
    hooks(ctx, shapes, images, mosaic, v, null, ground ?? null),
    groundOfPaint(ground),
    guides,
  );
}

/** How {@link drawSceneSvg} writes a scene. */
export interface SceneSvgOptions {
  /** The file's size in its own units, which the viewport maps the page onto. */
  width: number;
  height: number;
  /** Canvas pixels a file unit for what only pixels show: mosaics, lenses, a finish's cast. */
  rasterScale: number;
  images?: ImageCache;
  mosaic?: MosaicSource;
  clipOf?: (shape: Shape) => ShapeClip | null;
  /** The picture the drawing was made over, stretched under it all. */
  under?: CanvasImageSource | null;
  /** The ground's colour, under every mark. */
  paper?: string | null;
}

/**
 * `shapes` written as an SVG document by the same renderer {@link drawScene} paints with:
 * paths and text, with what only pixels show laid in as pictures. `null` before the module
 * has loaded ({@link loadInk}) or where it cannot.
 */
export function drawSceneSvg(v: Viewport, shapes: Shape[], options: SceneSvgOptions): string | null {
  if (!glue) return null;
  const { width, height, rasterScale, images, mosaic, clipOf } = options;
  // What a backdrop is asked to paint for: a page of the raster's size.
  const page =
    typeof OffscreenCanvas === 'undefined'
      ? null
      : new OffscreenCanvas(Math.max(1, Math.ceil(width * rasterScale)), Math.max(1, Math.ceil(height * rasterScale))).getContext('2d');
  if (!page) return null;
  const ink = new glue.InkCanvas();
  try {
    const change = new SceneHandoff().next(shapes);
    if (change) ink.update_scene(JSON.stringify(change));
    return ink.scene_svg(
      new Float64Array(v),
      width,
      height,
      rasterScale,
      clipsOf(shapes, clipOf),
      mosaicOf(mosaic),
      hooks(page, shapes, images, mosaic, v, null, null),
      options.under ?? null,
      options.paper ?? null,
    );
  } finally {
    ink.free();
  }
}

/** A rectangle of the page's clip, in the coordinates the context draws in. */
export interface PageClip {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * {@link drawScene} for a canvas a page keeps the scene on from frame to frame: painted again
 * only when something it paints from changed (a shape, the viewport, the context's transform
 * or size, a clip, the mosaic source, a picture), or when the last paint was not settled (a
 * picture still decoding, text set before its face loaded, a mosaic over a backdrop, which
 * changes on its own).
 *
 * `clip`, the page's own, is cut here rather than set on the context, since a paint kept is a
 * paint not made: the whole canvas is cleared and the scene painted inside it. The canvas must
 * hold nothing else, so a page that clears or resizes it calls {@link forgetScene} after,
 * since assigning a canvas's size clears it even when the size is the same.
 */
export function keepScene(
  ctx: CanvasRenderingContext2D,
  v: Viewport,
  shapes: Shape[],
  images?: ImageCache,
  mosaic?: MosaicSource,
  clipOf?: (shape: Shape) => ShapeClip | null,
  clip?: readonly PageClip[] | null,
  ground?: Ground | null,
  guides = true,
): void {
  const painter = painterFor(ctx, () => keepScene(ctx, v, shapes, images, mosaic, clipOf, clip, ground, guides));
  if (!painter) return;
  const change = painter.scene.next(shapes);
  if (change) painter.ink.update_scene(JSON.stringify(change));
  const clips = clipsOf(shapes, clipOf);
  const t = ctx.getTransform();
  const key = JSON.stringify([
    v,
    [t.a, t.b, t.c, t.d, t.e, t.f],
    [ctx.canvas.width, ctx.canvas.height],
    clips,
    clip ?? null,
    mosaicOf(mosaic),
    groundOfPaint(ground),
    guides,
  ]);
  const pictures = picturesOf(shapes);
  const kept = painter.kept;
  if (
    !change &&
    kept?.settled &&
    kept.key === key &&
    kept.images === images &&
    kept.mosaic === mosaic &&
    sameAnswers(kept.pictures, pictures, images)
  )
    return;

  const asked = new Map<string, CanvasImageSource | null>();
  const answers = hooks(ctx, shapes, images, mosaic, v, null, ground ?? null, pictures, asked);
  const paintedGround = groundOfPaint(ground);
  let painted: number;
  if (clip) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    for (const r of clip) ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    painted = painter.ink.paint_scene(ctx, new Float64Array(v), clips, mosaicOf(mosaic), answers, paintedGround, guides);
    ctx.restore();
  } else {
    painted = painter.ink.paint_scene(ctx, new Float64Array(v), clips, mosaicOf(mosaic), answers, paintedGround, guides);
  }
  // A backdrop that says when it changed is trusted to: what was painted from it is kept until
  // it does, and the page then calls `forgetScene`.
  const read = (painted & PAINTED_READ_BACKDROP) !== 0;
  const trusted = typeof mosaic === 'object' && mosaic.subscribe !== undefined;
  const settled = (painted & PAINTED_WHOLE) !== 0 && (!read || trusted);
  painter.kept = { settled, key, images, mosaic, pictures: asked };
}

/** Forget what {@link keepScene} last painted on `ctx`, which the page has cleared or resized:
 *  its next call paints. */
export function forgetScene(ctx: CanvasRenderingContext2D): void {
  const painter = painters.get(ctx);
  if (painter) painter.kept = null;
}

/** The shapes' clips as the renderer takes them, a JSON map of id to rects, or `null` for
 *  none. */
function clipsOf(shapes: readonly Shape[], clipOf: ((shape: Shape) => ShapeClip | null) | undefined): string | null {
  if (!clipOf) return null;
  let clips: Record<string, ShapeClip> | null = null;
  for (const shape of shapes) {
    const clip = clipOf(shape);
    if (clip) (clips ??= {})[shape.id] = clip;
  }
  return clips && JSON.stringify(clips);
}

/** The image shapes' pictures by the key the renderer asks for them by: the blob's hash, or
 *  else the `src`. */
function picturesOf(shapes: readonly Shape[]): Map<string, ImageGeometry> {
  const pictures = new Map<string, ImageGeometry>();
  for (const shape of shapes) {
    if (shape.type !== 'image') continue;
    const g = shape.geometry as ImageGeometry;
    pictures.set(g.blob?.hash ?? g.src, g);
  }
  return pictures;
}

/** Whether each picture a paint was given is the one it would be given now: none has landed,
 *  been swapped for its full picture or been let go since. */
function sameAnswers(
  given: ReadonlyMap<string, CanvasImageSource | null>,
  pictures: ReadonlyMap<string, ImageGeometry>,
  images: ImageCache | undefined,
): boolean {
  for (const [key, was] of given) {
    const g = pictures.get(key);
    if ((g && images ? images.image(g) : null) !== was) return false;
  }
  return true;
}

/** Clear the canvas and paint the transient layer over an already-drawn scene. */
export function drawLive(ctx: CanvasRenderingContext2D, v: Viewport, live: LiveLayer, images?: ImageCache, mosaic?: MosaicSource): void {
  const painter = painterFor(ctx, () => drawLive(ctx, v, live, images, mosaic));
  if (!painter) return;
  painter.ink.update_live(JSON.stringify(painter.live.next(live)));
  const drafts = [...(live.draft ? [live.draft] : []), ...(live.drafts ?? []), ...(live.crop ? [live.crop.picture] : [])];
  const pictures = picturesOf(drafts);
  // A pointer's picture is asked for by its `src`, as an image mark's is.
  for (const pointer of live.pointers ?? []) {
    const p = pointer.picture;
    if (p) pictures.set(p.src, { src: p.src, w: p.width, h: p.height });
  }
  painter.ink.paint_live(ctx, new Float64Array(v), mosaicOf(mosaic), hooks(ctx, drafts, images, mosaic, v, live, null, pictures));
}

/** Where a context's canvas sits on the page, or null for one that is not on a page. */
function pageBoxOf(ctx: Context): PageBox | null {
  const canvas = ctx.canvas;
  if (typeof HTMLCanvasElement === 'undefined' || !(canvas instanceof HTMLCanvasElement) || !canvas.isConnected) return null;
  const r = canvas.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/** `wasm/src/lib.rs` `MOSAIC_*`. */
function mosaicOf(mosaic: MosaicSource): number {
  if (mosaic === undefined) return 0;
  return mosaic === MOSAIC_PUNCH ? 1 : 2;
}

/** What the renderer asks the page during one paint; each picture it was given goes in
 *  `asked`. */
function hooks(
  page: Context,
  shapes: readonly Shape[],
  images: ImageCache | undefined,
  mosaic: MosaicSource,
  v: Viewport,
  live: LiveLayer | null,
  ground: Ground | null,
  pictures = picturesOf(shapes),
  asked?: Map<string, CanvasImageSource | null>,
): Hooks {
  return {
    picture(key) {
      const g = pictures.get(key);
      const picture = g && images ? images.image(g) : null;
      asked?.set(key, picture);
      return picture;
    },
    // The page's code runs inside a renderer call: a throw that crossed back into it would
    // leave the renderer held, and every later paint would fail. A throw is "no pixels".
    backdrop(ctx) {
      if (typeof mosaic !== 'object') return false;
      try {
        return mosaic.paint(ctx as CanvasRenderingContext2D, pageBoxOf(page));
      } catch {
        return false;
      }
    },
    pattern(ctx, name) {
      const paint = groundPainters.get(name);
      if (!paint || !ground) return false;
      try {
        paint(ctx as CanvasRenderingContext2D, ground, v);
        return true;
      } catch {
        return false;
      }
    },
    pointer(ctx, index) {
      const pointer = live?.pointers?.[index];
      try {
        return !!pointer && !!pagePointers?.(ctx as CanvasRenderingContext2D, pointer, v);
      } catch {
        return false;
      }
    },
  };
}

export { inkFrame } from './ink-frame.ts';
export { exportPicture, pictureFrame, type PictureOptions, type PictureRegion, renderPicture } from './picture.ts';
export {
  PictureEditor,
  type PictureEditorOptions,
  type PictureSourceImage,
  type PictureStage,
  type PictureStep,
} from './picture-editor.ts';
export { exportSvg, renderSvg, type SvgOptions } from './svg.ts';
