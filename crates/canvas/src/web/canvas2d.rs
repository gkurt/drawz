//! `canvas2d` in a browser: the page's own canvas behind the API the Skia one offers, as far as
//! `crates/draw` paints with it. Every call is the canvas call of the same name; where the Skia
//! canvas defines something a browser does not (its colour channels, its pixel order, a
//! rounded rectangle built from arcs), this does what that one does, so the two differ in
//! nothing but the rasterizer.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use wasm_bindgen::{JsCast, JsValue};
use web_sys::{
    CanvasGradient, CanvasWindingRule, HtmlCanvasElement, HtmlImageElement, ImageBitmap, ImageData,
    OffscreenCanvas, OffscreenCanvasRenderingContext2d as Context,
};

/// A picture: a canvas holding pixels ([`Canvas2d::snapshot`]), or a decoded bitmap the page
/// handed over. A snapshot shares the canvas it was taken of until that is drawn on again.
#[derive(Clone)]
pub enum Image {
    Canvas(Arc<Mutex<OffscreenCanvas>>),
    Bitmap(ImageBitmap),
    /// A decoded `<img>` of the page's.
    Element(HtmlImageElement),
    /// A canvas on the page.
    PageCanvas(HtmlCanvasElement),
}

impl Image {
    /// Whatever the page draws pictures from (`CanvasImageSource`), or `None` for anything
    /// this cannot draw.
    pub fn from_js(value: JsValue) -> Option<Image> {
        let value = match value.dyn_into::<ImageBitmap>() {
            Ok(b) => return Some(Image::Bitmap(b)),
            Err(v) => v,
        };
        let value = match value.dyn_into::<HtmlImageElement>() {
            Ok(i) => return Some(Image::Element(i)),
            Err(v) => v,
        };
        let value = match value.dyn_into::<HtmlCanvasElement>() {
            Ok(c) => return Some(Image::PageCanvas(c)),
            Err(v) => v,
        };
        value
            .dyn_into::<OffscreenCanvas>()
            .ok()
            .map(|c| Image::Canvas(Arc::new(Mutex::new(c))))
    }

    pub fn width(&self) -> i32 {
        match self {
            Image::Canvas(c) => held(c).width() as i32,
            Image::Bitmap(b) => b.width() as i32,
            Image::Element(i) => i.natural_width() as i32,
            Image::PageCanvas(c) => c.width() as i32,
        }
    }

    pub fn height(&self) -> i32 {
        match self {
            Image::Canvas(c) => held(c).height() as i32,
            Image::Bitmap(b) => b.height() as i32,
            Image::Element(i) => i.natural_height() as i32,
            Image::PageCanvas(c) => c.height() as i32,
        }
    }
}

/// Whether two pictures are the one picture, the same object the page holds: not merely the
/// same pixels.
pub fn same_image(a: &Image, b: &Image) -> bool {
    match (a, b) {
        (Image::Canvas(a), Image::Canvas(b)) => {
            Arc::ptr_eq(a, b) || JsValue::from(&*held(a)) == JsValue::from(&*held(b))
        }
        (Image::Bitmap(a), Image::Bitmap(b)) => a == b,
        (Image::Element(a), Image::Element(b)) => a == b,
        (Image::PageCanvas(a), Image::PageCanvas(b)) => a == b,
        _ => false,
    }
}

/// An encoded picture decoded. A browser decodes asynchronously, so here never: the page
/// decodes a picture and hands it over as an [`Image::Bitmap`].
pub fn decode_image(_bytes: &[u8]) -> Option<Image> {
    None
}

/// Pixels already decoded, RGBA row by row, as a picture: held on a canvas of their own,
/// which `drawImage` draws from at once. `premultiplied` pixels are made straight first, since
/// `putImageData` takes straight alpha.
pub fn image_from_rgba(width: u32, height: u32, rgba: &[u8], premultiplied: bool) -> Option<Image> {
    let len = (width as usize) * (height as usize) * 4;
    if width == 0 || height == 0 || rgba.len() < len {
        return None;
    }
    let mut straight = rgba[..len].to_vec();
    if premultiplied {
        for p in straight.chunks_exact_mut(4) {
            let a = p[3];
            if a != 0 && a != 255 {
                for c in &mut p[..3] {
                    *c = ((u32::from(*c) * 255 + u32::from(a) / 2) / u32::from(a)).min(255) as u8;
                }
            }
        }
    }
    let data = ImageData::new_with_u8_clamped_array_and_sh(
        wasm_bindgen::Clamped(&straight),
        width,
        height,
    )
    .ok()?;
    let canvas = OffscreenCanvas::new(width, height).ok()?;
    let ctx = canvas
        .get_context("2d")
        .ok()
        .flatten()?
        .dyn_into::<Context>()
        .ok()?;
    ctx.put_image_data(&data, 0.0, 0.0).ok()?;
    Some(Image::Canvas(Arc::new(Mutex::new(canvas))))
}

/// A face handed over as bytes. A page registers its faces with `@font-face` before it draws,
/// so here there is nothing to do.
pub fn register_font(_bytes: &[u8], _family: &str) -> bool {
    true
}

/// Where the page's DOM puts the first baseline of a line box in `font`, `line_height` CSS px
/// tall, as `measure.ts`'s `domBaseline` asks it: a zero-sized inline-block sits on the
/// baseline, so its top edge is the baseline. `None` with no DOM to ask (a worker). Kept only
/// once the face is the one that will be painted: a fallback's metrics, kept before a webfont
/// lands, would never be corrected.
pub fn dom_baseline(font: &str, line_height: f64) -> Option<f64> {
    thread_local! {
        static SEEN: std::cell::RefCell<HashMap<String, f64>> = Default::default();
    }
    let key = format!("{font}/{line_height}");
    if let Some(seen) = SEEN.with(|s| s.borrow().get(&key).copied()) {
        return Some(seen);
    }
    let document = web_sys::window()?.document()?;
    let body = document.body()?;
    let boxed = document.create_element("div").ok()?;
    boxed
        .set_attribute(
            "style",
            &format!(
                "position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre;\
                 margin:0;padding:0;border:0;font:{font};line-height:{line_height}px;"
            ),
        )
        .ok()?;
    let probe = document.create_element("span").ok()?;
    probe
        .set_attribute("style", "display:inline-block;width:0;height:0;")
        .ok()?;
    boxed.append_with_str_1("Mg").ok()?;
    boxed.append_with_node_1(&probe).ok()?;
    body.append_with_node_1(&boxed).ok()?;
    let at = probe.get_bounding_client_rect().top() - boxed.get_bounding_client_rect().top();
    boxed.remove();
    if !at.is_finite() {
        return None;
    }
    if document.fonts().check(font).unwrap_or(false) {
        SEEN.with(|s| s.borrow_mut().insert(key, at));
    }
    Some(at)
}

thread_local! {
    static FALLBACKS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// How many times text has been set in a face the page has not loaded yet. A canvas draws such
/// text in a fallback face and never corrects it, so a paint during which this rose has to be
/// painted again once the face lands, and nothing painted then may be kept.
pub fn fallbacks() -> u64 {
    FALLBACKS.with(|n| n.get())
}

/// Whether every face `font` names that the page declares has loaded. Once loaded, a face
/// stays so. True with no DOM to ask (a worker), which cannot tell.
fn font_ready(font: &str) -> bool {
    thread_local! {
        static READY: std::cell::RefCell<std::collections::HashSet<String>> = Default::default();
    }
    if READY.with(|r| r.borrow().contains(font)) {
        return true;
    }
    let Some(document) = web_sys::window().and_then(|w| w.document()) else {
        return true;
    };
    let ready = document.fonts().check(font).unwrap_or(true);
    if ready {
        READY.with(|r| r.borrow_mut().insert(font.to_string()));
    }
    ready
}

// A call per polygon from wasm is ten crossings into the page and a colour string decoded,
// so the loop runs on the page's side: the same calls, with the colour `rgba` writes.
#[wasm_bindgen::prelude::wasm_bindgen(inline_js = r#"
export function fill_polygons(ctx, corners, xy, rgba) {
  let last = -1;
  for (let i = 0, at = 0; i * 4 < rgba.length; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    const colour = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    if (colour !== last) {
      ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
      last = colour;
    }
    ctx.beginPath();
    ctx.moveTo(xy[at], xy[at + 1]);
    for (let k = 1; k < corners; k++) ctx.lineTo(xy[at + k * 2], xy[at + k * 2 + 1]);
    at += corners * 2;
    ctx.closePath();
    ctx.fill();
  }
}
"#)]
extern "C" {
    fn fill_polygons(ctx: &Context, corners: u32, xy: &[f64], rgba: &[u8]);
}

/// What `measureText` measures.
pub struct TextMetrics {
    pub width: f64,
    pub actual_left: f64,
    pub actual_right: f64,
    pub actual_ascent: f64,
    pub actual_descent: f64,
    pub font_ascent: f64,
    pub font_descent: f64,
}

pub struct Canvas2d {
    canvas: OffscreenCanvas,
    ctx: Context,
    gradients: HashMap<u32, CanvasGradient>,
    /// How many saves are open: a reset closes them, as the Skia canvas restores to its first.
    saves: u32,
    /// The last snapshot handed out, which shares this canvas until it is drawn on
    /// ([`Self::own`]).
    lent: Option<Arc<Mutex<OffscreenCanvas>>>,
}

impl Canvas2d {
    pub fn new(width: i32, height: i32) -> Self {
        Canvas2d::on(
            OffscreenCanvas::new(width.max(1) as u32, height.max(1) as u32)
                .expect("an offscreen canvas"),
        )
    }

    fn on(canvas: OffscreenCanvas) -> Self {
        let ctx = canvas
            .get_context("2d")
            .ok()
            .flatten()
            .and_then(|c| c.dyn_into::<Context>().ok())
            .expect("a 2d context");
        Canvas2d::with(canvas, ctx)
    }

    /// Drawing on a context the page has, a canvas on the page's or an offscreen one's,
    /// in whatever state the page left it. Every call is made on the context by name, which
    /// both kinds answer alike, so neither has to be copied from or handed over.
    pub fn on_context(ctx: JsValue) -> Self {
        let canvas = js_sys::Reflect::get(&ctx, &JsValue::from_str("canvas"))
            .unwrap_or(JsValue::UNDEFINED)
            .unchecked_into::<OffscreenCanvas>();
        Canvas2d::with(canvas, ctx.unchecked_into::<Context>())
    }

    fn with(canvas: OffscreenCanvas, ctx: Context) -> Self {
        Canvas2d {
            canvas,
            ctx,
            gradients: HashMap::new(),
            saves: 0,
            lent: None,
        }
    }

    /// The canvas it draws on, for the page to show.
    pub fn canvas(&self) -> &OffscreenCanvas {
        &self.canvas
    }

    /// The canvas's own context, for the page to draw on in its present state: what only
    /// the page can draw, such as a plugin's cursor or what lies behind a mosaic. The page
    /// leaves the state as it found it.
    pub fn context(&mut self) -> &Context {
        self.own();
        &self.ctx
    }

    pub fn size(&self) -> (i32, i32) {
        (self.canvas.width() as i32, self.canvas.height() as i32)
    }

    pub fn extent(&self) -> (f64, f64, f64, f64) {
        let (w, h) = self.size();
        (0.0, 0.0, f64::from(w), f64::from(h))
    }

    /// Back to a fresh frame: transparent, identity, default state, no gradients.
    pub fn reset(&mut self) {
        self.own();
        self.default_state();
        let (w, h) = self.size();
        self.ctx.clear_rect(0.0, 0.0, f64::from(w), f64::from(h));
    }

    /// A fresh frame in one rectangle, the rest left as it is.
    pub fn reset_rect(&mut self, x: i32, y: i32, w: i32, h: i32) {
        self.own();
        self.default_state();
        self.ctx
            .clear_rect(f64::from(x), f64::from(y), f64::from(w), f64::from(h));
    }

    fn default_state(&mut self) {
        for _ in 0..self.saves {
            self.ctx.restore();
        }
        self.saves = 0;
        let c = &self.ctx;
        c.reset_transform().ok();
        c.set_global_alpha(1.0);
        c.set_global_composite_operation("source-over").ok();
        c.set_fill_style_str("#000");
        c.set_stroke_style_str("#000");
        c.set_line_width(1.0);
        c.set_line_cap("butt");
        c.set_line_join("miter");
        c.set_miter_limit(10.0);
        c.set_line_dash(&js_sys::Array::new()).ok();
        c.set_shadow_blur(0.0);
        c.set_shadow_offset_x(0.0);
        c.set_shadow_offset_y(0.0);
        c.set_shadow_color("rgba(0,0,0,0)");
        c.set_image_smoothing_enabled(true);
        c.set_font("10px sans-serif");
        c.set_text_align("start");
        c.set_text_baseline("alphabetic");
        c.begin_path();
        self.gradients.clear();
    }

    /// The frame as straight-alpha BGRA, row-major: the Skia canvas's `pixels`.
    pub fn pixels(&mut self) -> Vec<u8> {
        let (w, h) = self.size();
        let Ok(data) = self
            .ctx
            .get_image_data(0.0, 0.0, f64::from(w), f64::from(h))
        else {
            return vec![0; w as usize * h as usize * 4];
        };
        let mut px = data.data().0;
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2);
        }
        px
    }

    /// The frame so far, for `drawImage` onto another canvas. Not copied: it shares this
    /// canvas, which copies itself out to it only if drawn on while it is still held. Mostly a
    /// layer is snapshotted to be laid down and never drawn on again, and a copy each time
    /// was most of what a lens or a spotlight cost.
    pub fn snapshot(&mut self) -> Image {
        let lent = self
            .lent
            .get_or_insert_with(|| Arc::new(Mutex::new(self.canvas.clone())));
        Image::Canvas(lent.clone())
    }

    /// About to be drawn on: a snapshot still sharing the canvas gets the frame as it is now,
    /// copied.
    fn own(&mut self) {
        let Some(lent) = self.lent.take() else {
            return;
        };
        if Arc::strong_count(&lent) == 1 {
            return;
        }
        let (w, h) = self.size();
        let copy = Canvas2d::new(w, h);
        copy.ctx
            .draw_image_with_offscreen_canvas(&self.canvas, 0.0, 0.0)
            .ok();
        *held(&lent) = copy.canvas;
    }

    pub fn save(&mut self) {
        self.saves += 1;
        self.ctx.save();
    }

    pub fn restore(&mut self) {
        if self.saves > 0 {
            self.saves -= 1;
            self.ctx.restore();
        }
    }

    pub fn translate(&mut self, x: f64, y: f64) {
        self.ctx.translate(x, y).ok();
    }

    pub fn scale(&mut self, x: f64, y: f64) {
        self.ctx.scale(x, y).ok();
    }

    pub fn rotate(&mut self, radians: f64) {
        self.ctx.rotate(radians).ok();
    }

    pub fn transform(&mut self, m: [f64; 6]) {
        self.ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]).ok();
    }

    pub fn get_transform(&self) -> [f64; 6] {
        match self.ctx.get_transform() {
            Ok(m) => [m.a(), m.b(), m.c(), m.d(), m.e(), m.f()],
            Err(_) => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        }
    }

    pub fn set_transform(&mut self, m: [f64; 6]) {
        self.ctx
            .set_transform(m[0], m[1], m[2], m[3], m[4], m[5])
            .ok();
    }

    pub fn set_line_width(&mut self, w: f64) {
        self.ctx.set_line_width(w);
    }

    pub fn set_line_cap(&mut self, cap: &str) {
        self.ctx.set_line_cap(cap);
    }

    pub fn set_line_join(&mut self, join: &str) {
        self.ctx.set_line_join(join);
    }

    pub fn set_miter_limit(&mut self, v: f64) {
        self.ctx.set_miter_limit(v);
    }

    pub fn set_image_smoothing(&mut self, on: bool) {
        self.ctx.set_image_smoothing_enabled(on);
    }

    pub fn set_line_dash(&mut self, segments: &[f64]) {
        let array: js_sys::Array = segments.iter().map(|&s| JsValue::from_f64(s)).collect();
        self.ctx.set_line_dash(&array).ok();
    }

    pub fn set_shadow_blur(&mut self, v: f64) {
        self.ctx.set_shadow_blur(v.max(0.0));
    }

    pub fn set_shadow_offset_x(&mut self, v: f64) {
        self.ctx.set_shadow_offset_x(v);
    }

    pub fn set_shadow_offset_y(&mut self, v: f64) {
        self.ctx.set_shadow_offset_y(v);
    }

    pub fn set_shadow_color(&mut self, css: &str) {
        self.ctx.set_shadow_color(css);
    }

    pub fn set_shadow_color_rgba(&mut self, r: f64, g: f64, b: f64, a: f64) {
        self.ctx.set_shadow_color(&rgba(r, g, b, a));
    }

    pub fn set_global_alpha(&mut self, a: f64) {
        self.ctx.set_global_alpha(a);
    }

    pub fn set_font(&mut self, css: &str) {
        if !font_ready(css) {
            FALLBACKS.with(|n| n.set(n.get() + 1));
        }
        self.ctx.set_font(css);
    }

    pub fn set_text_align(&mut self, v: &str) {
        self.ctx.set_text_align(v);
    }

    pub fn set_text_baseline(&mut self, v: &str) {
        self.ctx.set_text_baseline(v);
    }

    pub fn set_composite(&mut self, op: &str) {
        self.ctx.set_global_composite_operation(op).ok();
    }

    pub fn set_fill_color(&mut self, css: &str) {
        self.ctx.set_fill_style_str(css);
    }

    pub fn set_stroke_color(&mut self, css: &str) {
        self.ctx.set_stroke_style_str(css);
    }

    /// `r`, `g`, `b` in 0–255 and `a` in 0–1, as the Skia canvas takes them.
    pub fn set_fill_rgba(&mut self, r: f64, g: f64, b: f64, a: f64) {
        self.ctx.set_fill_style_str(&rgba(r, g, b, a));
    }

    pub fn set_stroke_rgba(&mut self, r: f64, g: f64, b: f64, a: f64) {
        self.ctx.set_stroke_style_str(&rgba(r, g, b, a));
    }

    // Gradients: 0 linear (x0 y0 x1 y1), 1 radial (x0 y0 r0 x1 y1 r1), 2 conic (angle x y).

    pub fn create_gradient(&mut self, handle: u32, kind: u32, args: Vec<f64>) {
        let a = |i: usize| args.get(i).copied().unwrap_or(0.0);
        let made = match kind {
            0 => Some(self.ctx.create_linear_gradient(a(0), a(1), a(2), a(3))),
            1 => self
                .ctx
                .create_radial_gradient(a(0), a(1), a(2), a(3), a(4), a(5))
                .ok(),
            // Not in web-sys for an offscreen context, though every engine has it.
            2 => js_sys::Reflect::get(&self.ctx, &"createConicGradient".into())
                .ok()
                .and_then(|f| f.dyn_into::<js_sys::Function>().ok())
                .and_then(|f| {
                    f.call3(&self.ctx, &a(0).into(), &a(1).into(), &a(2).into())
                        .ok()
                })
                .and_then(|g| g.dyn_into::<CanvasGradient>().ok()),
            _ => None,
        };
        if let Some(g) = made {
            self.gradients.insert(handle, g);
        }
    }

    pub fn add_color_stop(&mut self, handle: u32, offset: f64, css: &str) -> bool {
        let Some(g) = self.gradients.get(&handle) else {
            return false;
        };
        // A colour the browser cannot read is skipped, as the Skia canvas skips it.
        g.add_color_stop(offset.clamp(0.0, 1.0) as f32, css).ok();
        true
    }

    pub fn set_fill_gradient(&mut self, handle: u32) -> bool {
        let Some(g) = self.gradients.get(&handle) else {
            return false;
        };
        self.ctx.set_fill_style_canvas_gradient(g);
        true
    }

    pub fn set_stroke_gradient(&mut self, handle: u32) -> bool {
        let Some(g) = self.gradients.get(&handle) else {
            return false;
        };
        self.ctx.set_stroke_style_canvas_gradient(g);
        true
    }

    pub fn begin_path(&mut self) {
        self.ctx.begin_path();
    }

    pub fn close_path(&mut self) {
        self.ctx.close_path();
    }

    pub fn move_to(&mut self, x: f64, y: f64) {
        self.ctx.move_to(x, y);
    }

    pub fn line_to(&mut self, x: f64, y: f64) {
        self.ctx.line_to(x, y);
    }

    pub fn quadratic_curve_to(&mut self, cx: f64, cy: f64, x: f64, y: f64) {
        self.ctx.quadratic_curve_to(cx, cy, x, y);
    }

    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.ctx.rect(x, y, w, h);
    }

    pub fn arc_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, r: f64) {
        self.ctx.arc_to(x1, y1, x2, y2, r.max(0.0)).ok();
    }

    pub fn arc(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        self.ctx.arc(x, y, r.max(0.0), start, end).ok();
    }

    pub fn arc_anticlockwise(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        self.ctx
            .arc_with_anticlockwise(x, y, r.max(0.0), start, end, true)
            .ok();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn ellipse(
        &mut self,
        x: f64,
        y: f64,
        rx: f64,
        ry: f64,
        rotation: f64,
        start: f64,
        end: f64,
    ) {
        self.ctx
            .ellipse(x, y, rx.max(0.0), ry.max(0.0), rotation, start, end)
            .ok();
    }

    /// Built from arcs, as the Skia canvas builds it, rather than the browser's `roundRect`.
    pub fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        use std::f64::consts::{FRAC_PI_2, PI};
        let mut r = r.max(0.0);
        if r > 0.0 {
            r *= (w / (2.0 * r)).min(h / (2.0 * r)).min(1.0);
        }
        self.move_to(x + r, y);
        self.line_to(x + w - r, y);
        self.arc(x + w - r, y + r, r, -FRAC_PI_2, 0.0);
        self.line_to(x + w, y + h - r);
        self.arc(x + w - r, y + h - r, r, 0.0, FRAC_PI_2);
        self.line_to(x + r, y + h);
        self.arc(x + r, y + h - r, r, FRAC_PI_2, PI);
        self.line_to(x, y + r);
        self.arc(x + r, y + r, r, PI, PI + FRAC_PI_2);
        self.ctx.close_path();
        self.ctx.move_to(x, y);
    }

    /// Fill polygons of `corners` corners each, every one in its own colour: `xy` holds each
    /// one's corners in turn, `x` then `y`, and `rgba` four channels a polygon, alpha among
    /// them. What a fill of each in turn paints, made at once: a honeycomb is thousands.
    pub fn fill_polygons(&mut self, corners: usize, xy: &[f64], rgba: &[u8]) {
        self.own();
        fill_polygons(&self.ctx, corners as u32, xy, rgba);
    }

    pub fn fill(&mut self, rule: Option<&str>) {
        self.own();
        self.ctx.fill_with_canvas_winding_rule(winding(rule));
    }

    pub fn stroke(&mut self) {
        self.own();
        self.ctx.stroke();
    }

    pub fn clip(&mut self, rule: Option<&str>) {
        self.ctx.clip_with_canvas_winding_rule(winding(rule));
    }

    pub fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.own();
        self.ctx.fill_rect(x, y, w, h);
    }

    pub fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.own();
        self.ctx.stroke_rect(x, y, w, h);
    }

    pub fn clear_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.own();
        self.ctx.clear_rect(x, y, w, h);
    }

    pub fn measure_text(&mut self, text: &str) -> f64 {
        self.ctx.measure_text(text).map_or(0.0, |m| m.width())
    }

    pub fn measure_text_metrics(&mut self, text: &str) -> TextMetrics {
        match self.ctx.measure_text(text) {
            Ok(m) => TextMetrics {
                width: m.width(),
                actual_left: m.actual_bounding_box_left(),
                actual_right: m.actual_bounding_box_right(),
                actual_ascent: m.actual_bounding_box_ascent(),
                actual_descent: m.actual_bounding_box_descent(),
                font_ascent: m.font_bounding_box_ascent(),
                font_descent: m.font_bounding_box_descent(),
            },
            Err(_) => TextMetrics {
                width: 0.0,
                actual_left: 0.0,
                actual_right: 0.0,
                actual_ascent: 0.0,
                actual_descent: 0.0,
                font_ascent: 0.0,
                font_descent: 0.0,
            },
        }
    }

    pub fn fill_text(&mut self, text: &str, x: f64, y: f64) {
        self.own();
        self.ctx.fill_text(text, x, y).ok();
    }

    pub fn stroke_text(&mut self, text: &str, x: f64, y: f64) {
        self.own();
        self.ctx.stroke_text(text, x, y).ok();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw_image(
        &mut self,
        image: &Image,
        sx: f64,
        sy: f64,
        sw: f64,
        sh: f64,
        dx: f64,
        dy: f64,
        dw: f64,
        dh: f64,
    ) {
        if !(sw > 0.0 && sh > 0.0 && dw != 0.0 && dh != 0.0) {
            return;
        }
        self.own();
        let c = &self.ctx;
        let drawn = match image {
            Image::Canvas(i) => c
                .draw_image_with_offscreen_canvas_and_sw_and_sh_and_dx_and_dy_and_dw_and_dh(
                    &held(i),
                    sx,
                    sy,
                    sw,
                    sh,
                    dx,
                    dy,
                    dw,
                    dh,
                ),
            Image::Bitmap(i) => c
                .draw_image_with_image_bitmap_and_sw_and_sh_and_dx_and_dy_and_dw_and_dh(
                    i, sx, sy, sw, sh, dx, dy, dw, dh,
                ),
            Image::Element(i) => c
                .draw_image_with_html_image_element_and_sw_and_sh_and_dx_and_dy_and_dw_and_dh(
                    i, sx, sy, sw, sh, dx, dy, dw, dh,
                ),
            Image::PageCanvas(i) => c
                .draw_image_with_html_canvas_element_and_sw_and_sh_and_dx_and_dy_and_dw_and_dh(
                    i, sx, sy, sw, sh, dx, dy, dw, dh,
                ),
        };
        drawn.ok();
    }

    /// The shadow [`Self::draw_image`] casts, without the picture: the picture is drawn a
    /// canvas's width and more to the left, where nothing of it lands, and its shadow cast
    /// back as far, where it would have fallen.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_image_shadow(
        &mut self,
        image: &Image,
        sx: f64,
        sy: f64,
        sw: f64,
        sh: f64,
        dx: f64,
        dy: f64,
        dw: f64,
        dh: f64,
    ) {
        let (w, h) = self.size();
        let away = f64::from(w + h) + 1024.0;
        let m = self.get_transform();
        let shadow = self.ctx.shadow_offset_x();
        self.ctx.set_shadow_offset_x(shadow + away);
        self.set_transform([m[0], m[1], m[2], m[3], m[4] - away, m[5]]);
        self.draw_image(image, sx, sy, sw, sh, dx, dy, dw, dh);
        self.set_transform(m);
        self.ctx.set_shadow_offset_x(shadow);
    }
}

/// A shared canvas, held: a poisoned lock still holds a canvas.
fn held(c: &Mutex<OffscreenCanvas>) -> MutexGuard<'_, OffscreenCanvas> {
    c.lock().unwrap_or_else(|e| e.into_inner())
}

fn winding(rule: Option<&str>) -> CanvasWindingRule {
    match rule {
        Some("evenodd") => CanvasWindingRule::Evenodd,
        _ => CanvasWindingRule::Nonzero,
    }
}

fn rgba(r: f64, g: f64, b: f64, a: f64) -> String {
    let c = |v: f64| v.clamp(0.0, 255.0);
    format!("rgba({},{},{},{})", c(r), c(g), c(b), a.clamp(0.0, 1.0))
}
