//! `drawzee/web`'s wasm half: [`InkCanvas`] paints a scene or a live layer onto one of
//! the page's canvas contexts, with `drawzee/crates/draw`, the renderer every native surface runs.
//! The scene is handed over a change at a time (`render/handoff.rs`) and the live layer
//! whole but for its pointers' histories and the strokes being drawn; what only the page can
//! do (decode a picture, fetch the screen behind a mosaic, paint a pointer it alone knows) it
//! asks through [`Hooks`].
//!
//! Live pointers are painted by an app's own native painter first, if it built its own module
//! over this crate and installed one from its start function ([`paint_pointers_with`]); then
//! drawzee's own kinds (`drawzee-pointer`: `aim`, `laser`, `arrowhead`, `os`); then the page's
//! painter; and the plain dot for whatever is left.

use std::cell::Cell;
use std::collections::HashMap;

use drawzee::model::shapes::{Geometry, Shape};
use drawzee::render::ground::{Ground, GroundPaint, GroundPainter};
use drawzee::render::handoff::{HandedLive, HandedScene, Handoff, LiveFrame};
use drawzee::render::look::{set_look as use_look, Look};
use drawzee::render::mosaic::{Backdrop, MosaicScratch, MosaicSource};
use drawzee::render::renderer::{draw_live, draw_scene, PointerFrame, ShapeClip};
use drawzee::render::svg::{scene_svg, SvgScene};
use drawzee::render::viewport::Viewport;
use drawzee_canvas::canvas2d::{Canvas2d, Image};
use wasm_bindgen::prelude::*;
use web_sys::OffscreenCanvasRenderingContext2d as Context;

#[wasm_bindgen]
extern "C" {
    /// What the page answers for, `src/index.ts`'s `Hooks`.
    pub type Hooks;

    /// The picture for an image shape, by its blob's hash or else its `src`: anything a
    /// canvas draws from, or `null` while there is none.
    #[wasm_bindgen(method, structural)]
    fn picture(this: &Hooks, key: &str) -> JsValue;

    /// Paint what lies behind the canvas into `ctx`, for a mosaic or a lens; `false` when
    /// there is nothing to paint yet.
    #[wasm_bindgen(method, structural)]
    fn backdrop(this: &Hooks, ctx: &Context) -> bool;

    /// Draw the live pointer at `index` onto `ctx` as it stands, if the page paints that one:
    /// whether it did.
    #[wasm_bindgen(method, structural)]
    fn pointer(this: &Hooks, ctx: &Context, index: u32) -> bool;

    /// Rule the ground's pattern `name` onto `ctx`, if the page paints that one: whether it did.
    #[wasm_bindgen(method, structural)]
    fn pattern(this: &Hooks, ctx: &Context, name: &str) -> bool;
}

/// Paints a live pointer natively, answering whether it did.
pub type NativePointers = fn(&mut Canvas2d, &PointerFrame) -> bool;

thread_local! {
    static NATIVE_POINTERS: Cell<Option<NativePointers>> = const { Cell::new(None) };
}

/// Paint live pointers with `paint` before drawzee's own kinds and the page are asked, and the
/// plain dot after all three. For an app's own module over this crate, from its start
/// function.
pub fn paint_pointers_with(paint: NativePointers) {
    NATIVE_POINTERS.with(|native| native.set(Some(paint)));
}

/// The drawzee release this module was built from: `drawzee/web` refuses a module from another
/// one, an app's own build over this crate included, since the bindings and the page's half
/// must match.
#[wasm_bindgen]
pub fn drawzee_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// The page's look (`src/render/look.ts`), for every paint from now on.
#[wasm_bindgen]
pub fn set_look(
    accent: &str,
    handle: &str,
    hover: &str,
    dot: &str,
    hand: &str,
    sans: &str,
    mono: &str,
) {
    use_look(Look {
        accent: accent.into(),
        handle: handle.into(),
        hover: hover.into(),
        dot: dot.into(),
        hand: hand.into(),
        sans: sans.into(),
        mono: mono.into(),
    });
}

/// What a mosaic shows, as the page says it (`src/index.ts` `MOSAIC_*`).
const MOSAIC_NEUTRAL: u8 = 0;
const MOSAIC_PUNCH: u8 = 1;

/// The page's backdrop, painted through its hook.
struct PageBackdrop<'a>(&'a Hooks);

impl Backdrop for PageBackdrop<'_> {
    fn paint(&mut self, ctx: &mut Canvas2d) -> bool {
        self.0.backdrop(ctx.context())
    }
}

/// What one of the page's canvas contexts was handed, and its scratch canvases. Not the
/// context itself, which each paint is given: held here, it could never be collected, since
/// the page keeps this by the context, weakly, and a canvas made for one paint (a reader's, a
/// save's) would keep its pixels and these for as long as the page lives.
#[wasm_bindgen]
pub struct InkCanvas {
    scene: HandedScene,
    live: HandedLive,
    scratch: MosaicScratch,
}

#[wasm_bindgen]
impl InkCanvas {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> InkCanvas {
        InkCanvas {
            scene: HandedScene::default(),
            live: HandedLive::default(),
            scratch: MosaicScratch::default(),
        }
    }

    /// One frame's scene change (`SceneHandoff`).
    pub fn update_scene(&mut self, handoff: &str) -> Result<(), JsError> {
        let handoff: Handoff = serde_json::from_str(handoff)?;
        self.scene.apply(handoff);
        Ok(())
    }

    /// One frame's live layer (`LiveHandoff`).
    pub fn update_live(&mut self, frame: &str) -> Result<(), JsError> {
        let frame: LiveFrame = serde_json::from_str(frame)?;
        self.live.apply(frame);
        Ok(())
    }

    /// The scene as handed over, painted onto `ctx` as `drawScene` paints it: the canvas
    /// cleared within whatever clip the page set, and drawn under the transform it set. `viewport` maps
    /// logical space onto that; `clips` is a JSON map of shape id to the rects that shape may
    /// paint in, for the shapes that have one; `ground` the JSON of what it is all made on,
    /// or none, and `guides` whether its pattern and sheet outline are drawn (on screen, not in
    /// a picture). How the paint went, `draw_scene`'s answer as bits: [`PAINTED_WHOLE`] and
    /// [`PAINTED_READ_BACKDROP`].
    pub fn paint_scene(
        &mut self,
        ctx: JsValue,
        viewport: &[f64],
        clips: Option<String>,
        mosaic: u8,
        hooks: &Hooks,
        ground: Option<String>,
        guides: bool,
    ) -> Result<u8, JsError> {
        let v = matrix(viewport)?;
        let ground: Option<Ground> = ground.map(|g| serde_json::from_str(&g)).transpose()?;
        let mut pattern = |ctx: &mut Canvas2d, name: &str| hooks.pattern(ctx.context(), name);
        let clips: Option<HashMap<String, ShapeClip>> =
            clips.map(|c| serde_json::from_str(&c)).transpose()?;
        let clip_of = |s: &Shape| -> Option<ShapeClip> { clips.as_ref()?.get(&s.id).cloned() };
        let mut images = |g: &Geometry| picture(hooks, g);
        let mut page = PageBackdrop(hooks);
        let source = mosaic_source(mosaic, &mut page);
        let ctx = &mut Canvas2d::on_context(ctx);
        begin(ctx);
        let painted = draw_scene(
            ctx,
            &v,
            self.scene.shapes(),
            Some(&mut images),
            source,
            Some(&clip_of),
            Some(&mut self.scratch),
            ground.as_ref().map(|g| GroundPaint {
                ground: g,
                guides,
                custom: Some(&mut pattern as GroundPainter),
            }),
        );
        Ok(u8::from(painted.whole) * PAINTED_WHOLE
            + u8::from(painted.read_backdrop) * PAINTED_READ_BACKDROP)
    }

    /// The scene as handed over, written as an SVG document `width` by `height` units, the
    /// arguments as [`Self::paint_scene`]'s; `raster_scale` is canvas pixels a unit for what
    /// only pixels show, `under` the picture the drawing was made over (anything a canvas
    /// draws from, or `null`), and `paper` the ground's colour.
    #[allow(clippy::too_many_arguments)]
    pub fn scene_svg(
        &mut self,
        viewport: &[f64],
        width: f64,
        height: f64,
        raster_scale: f64,
        clips: Option<String>,
        mosaic: u8,
        hooks: &Hooks,
        under: JsValue,
        paper: Option<String>,
    ) -> Result<String, JsError> {
        let v = matrix(viewport)?;
        let clips: Option<HashMap<String, ShapeClip>> =
            clips.map(|c| serde_json::from_str(&c)).transpose()?;
        let clip_of = |s: &Shape| -> Option<ShapeClip> { clips.as_ref()?.get(&s.id).cloned() };
        let mut images = |g: &Geometry| picture(hooks, g);
        let mut page = PageBackdrop(hooks);
        let source = mosaic_source(mosaic, &mut page);
        Ok(scene_svg(
            &v,
            self.scene.shapes(),
            SvgScene {
                width,
                height,
                raster_scale,
                under: Image::from_js(under),
                paper: paper.as_deref(),
            },
            Some(&mut images),
            source,
            Some(&clip_of),
        ))
    }

    /// The live layer as handed over, painted as `drawLive` paints it; the arguments as
    /// [`Self::paint_scene`]'s.
    pub fn paint_live(
        &mut self,
        ctx: JsValue,
        viewport: &[f64],
        mosaic: u8,
        hooks: &Hooks,
    ) -> Result<(), JsError> {
        let v = matrix(viewport)?;
        let mut images = |g: &Geometry| picture(hooks, g);
        let mut page = PageBackdrop(hooks);
        let source = mosaic_source(mosaic, &mut page);
        let native = NATIVE_POINTERS.with(Cell::get);
        let mut painter = |ctx: &mut Canvas2d, i: usize, frame: &PointerFrame| {
            native.is_some_and(|paint| paint(ctx, frame))
                || drawzee_pointer::live::paint_live(ctx, frame)
                || hooks.pointer(ctx.context(), i as u32)
        };
        let pointers = self.live.pointers();
        let ctx = &mut Canvas2d::on_context(ctx);
        begin(ctx);
        draw_live(
            ctx,
            &v,
            self.live.layer(),
            &pointers,
            Some(&mut painter),
            Some(&mut images),
            source,
            Some(&mut self.scratch),
        );
        Ok(())
    }
}

/// `paint_scene`'s bit for a paint that drew everything it was asked to.
pub const PAINTED_WHOLE: u8 = 1;
/// `paint_scene`'s bit for a paint that read the page's backdrop.
pub const PAINTED_READ_BACKDROP: u8 = 2;

fn matrix(m: &[f64]) -> Result<Viewport, JsError> {
    m.try_into()
        .map_err(|_| JsError::new("a transform is six numbers"))
}

fn mosaic_source<'a>(mosaic: u8, page: &'a mut PageBackdrop<'_>) -> MosaicSource<'a> {
    match mosaic {
        MOSAIC_NEUTRAL => MosaicSource::Neutral,
        MOSAIC_PUNCH => MosaicSource::Punch,
        _ => MosaicSource::Backdrop(page),
    }
}

/// A fresh frame, from the state the page left: cleared within its clip, the rest of the
/// state the renderer's defaults, and the page's transform kept, which the paint draws under.
fn begin(ctx: &mut Canvas2d) {
    let base = ctx.get_transform();
    ctx.reset();
    ctx.set_transform(base);
}

/// An image shape's picture, as the page has it.
fn picture(hooks: &Hooks, g: &Geometry) -> Option<Image> {
    let key = match &g.blob {
        Some(blob) => blob.hash.as_str(),
        None => g.src.as_deref()?,
    };
    Image::from_js(hooks.picture(key))
}
