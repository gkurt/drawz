//! A canvas 2D context on a Skia raster surface: the replayer's target, for a live surface and
//! the export alike, so a cursor previewed here and burnt into an exported video are drawn the
//! same.
//!
//! The canvas matrix is kept at identity and the 2D transform is tracked here, because a
//! canvas path is transformed as it is built (a `rotate` after `lineTo` does not move the
//! line) while Skia transforms at draw time. Paths, clips and rects are therefore held in
//! device space; text and images, which a canvas transforms at draw time, are drawn under a
//! temporary `concat`. Gradients are user space at fill time, which is the shader's local matrix.

#![allow(deprecated)]
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use skia_safe::canvas::SrcRectConstraint;
use skia_safe::shaper::run_handler::{Buffer, RunInfo};
use skia_safe::shaper::RunHandler;
/// A picture: what [`Canvas2d::snapshot`] makes and [`Canvas2d::draw_image`] draws.
pub use skia_safe::Image;
use skia_safe::PathVerb;

/// Where a page's DOM puts the first baseline of a line box in `font`, `line_height` CSS px
/// tall. `None`: there is no DOM here.
pub fn dom_baseline(_font: &str, _line_height: f64) -> Option<f64> {
    None
}

/// How many times text has been set in a face that was not loaded yet: never counted here, where
/// a face is registered from its bytes at once ([`register_font`]) with nothing to wait for.
pub fn fallbacks() -> u64 {
    0
}

/// Whether two pictures are the one picture: not merely the same pixels.
pub fn same_image(a: &Image, b: &Image) -> bool {
    a.unique_id() == b.unique_id()
}

/// An encoded picture (PNG, JPEG, …) decoded. `None` for bytes that are not one.
pub fn decode_image(bytes: &[u8]) -> Option<Image> {
    Image::from_encoded(skia_safe::Data::new_copy(bytes))
}

use skia_safe::{
    font, gradient_shader, image_filters, paint, surfaces, BlendMode, BlurStyle, ClipOp, Color,
    Color4f, FilterMode, Font, FontMgr, GlyphId, MaskFilter, Matrix, MipmapMode, Paint, Path,
    PathBuilder, PathFillType, PictureRecorder, Point, Rect, SamplingOptions, Shader, Shaper,
    Surface, TileMode, Typeface,
};

use crate::css::{self, FontSpec};

#[derive(Clone)]
enum Style {
    Color(Color4f),
    Gradient(u32),
}

#[derive(Clone)]
struct State {
    matrix: Matrix,
    fill: Style,
    stroke: Style,
    line_width: f32,
    alpha: f32,
    blend: BlendMode,
    shadow_blur: f32,
    shadow_dx: f32,
    shadow_dy: f32,
    shadow_color: Color4f,
    font: FontSpec,
    text_align: String,
    text_baseline: String,
    cap: paint::Cap,
    join: paint::Join,
    /// The dash pattern in user units; scaled by the matrix at stroke time like the width.
    dash: Vec<f32>,
    miter_limit: f32,
    /// `imageSmoothingEnabled`: whether a scaled image is filtered or its texels kept square.
    smoothing: bool,
    /// `imageSmoothingQuality`, as `@napi-rs/canvas` samples each: `low` bilinear, `medium`
    /// bilinear over mipmaps, `high` Mitchell cubic.
    quality: Quality,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Quality {
    Low,
    Medium,
    High,
}

impl Default for State {
    fn default() -> Self {
        Self {
            matrix: Matrix::new_identity(),
            fill: Style::Color(Color4f::new(0.0, 0.0, 0.0, 1.0)),
            stroke: Style::Color(Color4f::new(0.0, 0.0, 0.0, 1.0)),
            line_width: 1.0,
            alpha: 1.0,
            blend: BlendMode::SrcOver,
            shadow_blur: 0.0,
            shadow_dx: 0.0,
            shadow_dy: 0.0,
            shadow_color: Color4f::new(0.0, 0.0, 0.0, 0.0),
            font: css::font("10px sans-serif"),
            text_align: "start".into(),
            text_baseline: "alphabetic".into(),
            cap: paint::Cap::Butt,
            join: paint::Join::Miter,
            dash: Vec::new(),
            miter_limit: 10.0,
            smoothing: true,
            quality: Quality::Low,
        }
    }
}

/// A recorded picture played from several threads at once. An `SkPicture` is immutable once
/// recorded and Skia plays one back concurrently; skia-safe only lacks the marker.
struct Shared(skia_safe::Picture);
unsafe impl Sync for Shared {}

/// A canvas this many pixels or more is read back in bands ([`Canvas2d::read_into`]); below
/// it a thread costs more than it saves.
const BANDED_READ: usize = 1 << 20;

/// A gradient as the plugin described it, in user space; the shader is built at fill time.
struct Gradient {
    kind: u32,
    args: Vec<f64>,
    stops: Vec<(f32, Color4f)>,
}

/// One step of [`Canvas2d::fingerprint`]'s hash: rotate, mix, multiply (FxHash's), which
/// spreads every bit of `value` across the result.
fn fold(hash: u64, value: u64) -> u64 {
    (hash.rotate_left(5) ^ value).wrapping_mul(0x517c_c1b7_2722_0a95)
}

pub struct Canvas2d {
    surface: Surface,
    /// What a GPU surface draws into, where the CPU reads it ([`crate::gpu`]).
    #[cfg(feature = "gpu")]
    backing: Option<crate::gpu::Backing>,
    /// Set between [`Self::record`] and [`Self::play`]: drawing lands here rather than on the
    /// surface.
    recorder: Option<PictureRecorder>,
    /// The raster's size.
    width: i32,
    height: i32,
    /// Where the raster's top-left is in the drawing space: (0, 0) but on a canvas that keeps
    /// what is drawn round its drawing space ([`Self::rgba_over`]).
    origin: (i32, i32),
    /// The drawing space's size ([`Self::size`]).
    space: (i32, i32),
    state: State,
    stack: Vec<State>,
    path: PathBuilder,
    /// The path's current point in user space, so an arc can start where the last segment ended.
    current: Option<Point>,
    gradients: HashMap<u32, Gradient>,
    /// Every call made since [`Self::fingerprint_from`], folded into one number
    /// ([`Self::fingerprint`]); `None` while nobody asked.
    print: Option<u64>,
}

impl Canvas2d {
    pub fn new(width: i32, height: i32) -> Self {
        // BGRA by name, not N32: this build's N32 is RGBA, and gpui uploads what it is given as BGRA.
        Self::in_order(width, height, skia_safe::ColorType::BGRA8888)
    }

    /// A canvas whose pixels are RGBA, for a file written in that order: [`Self::read_premul_rgba`]
    /// is then a copy, where a BGRA canvas swizzles every pixel of every frame on the way out.
    pub fn rgba(width: i32, height: i32) -> Self {
        Self::in_order(width, height, skia_safe::ColorType::RGBA8888)
    }

    /// An RGBA canvas `size` across whose raster is the rectangle `over` of its drawing space,
    /// `(x, y, width, height)`, round it: what is drawn past `size` up to that rectangle is
    /// kept. Drawing code sees a canvas `size` across, and lays out against that; the raster
    /// reads back at the rectangle's size.
    pub fn rgba_over(size: (i32, i32), over: (i32, i32, i32, i32)) -> Self {
        let (x, y, width, height) = over;
        let mut canvas = Self::in_order(width, height, skia_safe::ColorType::RGBA8888);
        canvas.origin = (x, y);
        canvas.space = size;
        canvas.surface.canvas().translate((-x as f32, -y as f32));
        canvas
    }

    fn in_order(width: i32, height: i32, order: skia_safe::ColorType) -> Self {
        let info =
            skia_safe::ImageInfo::new((width, height), order, skia_safe::AlphaType::Premul, None);
        #[cfg(feature = "gpu")]
        let (surface, backing) = match crate::gpu::surface(width, height, order) {
            Some((surface, backing)) => (surface, Some(backing)),
            None => (
                surfaces::raster(&info, None, None).expect("a raster surface"),
                None,
            ),
        };
        #[cfg(not(feature = "gpu"))]
        let surface = surfaces::raster(&info, None, None).expect("a raster surface");
        Self {
            surface,
            #[cfg(feature = "gpu")]
            backing,
            recorder: None,
            width,
            height,
            origin: (0, 0),
            space: (width, height),
            state: State::default(),
            stack: Vec::new(),
            path: PathBuilder::new(),
            current: None,
            gradients: HashMap::new(),
            print: None,
        }
    }

    /// The drawing space's size, which drawing lays out against.
    pub fn size(&self) -> (i32, i32) {
        self.space
    }

    /// The raster's size, which it reads back at: [`Self::size`] but where it keeps what is
    /// drawn round that ([`Self::rgba_over`]).
    pub fn raster_size(&self) -> (i32, i32) {
        (self.width, self.height)
    }

    /// Where the raster is in the drawing space, `(x, y, width, height)`: all that a clear or a
    /// fill over the whole canvas covers.
    pub fn extent(&self) -> (f64, f64, f64, f64) {
        let (x, y) = self.origin;
        (
            f64::from(x),
            f64::from(y),
            f64::from(self.width),
            f64::from(self.height),
        )
    }

    /// Fold every call from here on into a fingerprint ([`Self::fingerprint`]). The same calls
    /// with the same arguments, from the same start, draw the same pixels: a caller that
    /// paints a sequence of frames can tell an unchanged one before it costs a readback.
    /// Images are told apart by Skia's unique id, which an image keeps for life and never
    /// shares, so one rebuilt from fresh pixels reads as a change even when they are equal.
    pub fn fingerprint_from(&mut self) {
        self.print = Some(0x243f_6a88_85a3_08d3);
    }

    /// What has been asked of this canvas since [`Self::fingerprint_from`]; `None` if it never
    /// was. Measuring text draws nothing and is left out.
    pub fn fingerprint(&self) -> Option<u64> {
        self.print
    }

    fn feed(&mut self, op: u64, values: &[f64]) {
        if let Some(print) = self.print.as_mut() {
            *print = fold(*print, op);
            for v in values {
                *print = fold(*print, v.to_bits());
            }
        }
    }

    fn feed_str(&mut self, op: u64, text: &str) {
        if let Some(print) = self.print.as_mut() {
            *print = fold(*print, op);
            *print = fold(*print, text.len() as u64);
            for chunk in text.as_bytes().chunks(8) {
                let mut word = [0u8; 8];
                word[..chunk.len()].copy_from_slice(chunk);
                *print = fold(*print, u64::from_le_bytes(word));
            }
        }
    }

    /// Whether this canvas is drawn on the GPU ([`crate::gpu`]).
    pub fn on_gpu(&self) -> bool {
        #[cfg(feature = "gpu")]
        {
            self.backing.is_some()
        }
        #[cfg(not(feature = "gpu"))]
        {
            false
        }
    }

    /// What a GPU canvas draws into ([`crate::gpu::Shared`]), once the GPU has finished
    /// drawing it: for a consumer that shows, samples or encodes it as it is, with no copy.
    /// `None` for a raster canvas.
    #[cfg(feature = "gpu")]
    pub fn shared(&mut self) -> Option<crate::gpu::Shared> {
        let backing = self.backing.as_ref()?;
        crate::gpu::submit(true);
        Some(backing.shared())
    }

    /// `f` over the frame's pixels where the CPU can read them: a raster surface's own, or a
    /// GPU one's once the GPU is done with it ([`crate::gpu`]). Premultiplied, in the
    /// surface's own byte order.
    fn with_pixels<R>(&mut self, f: impl FnOnce(&skia_safe::Pixmap) -> R) -> Option<R> {
        if let Some(pixmap) = self.surface.peek_pixels() {
            return Some(f(&pixmap));
        }
        #[cfg(feature = "gpu")]
        if let Some(backing) = &self.backing {
            let info = self.surface.image_info();
            let mut read = backing.read(&mut self.surface)?;
            let row = read.row();
            let pixmap = skia_safe::Pixmap::new(&info, read.bytes(self.height as usize), row)?;
            return Some(f(&pixmap));
        }
        None
    }

    /// The frame so far as an image, for `drawImage` onto another canvas: what a browser does
    /// when handed a canvas element. A copy-on-write snapshot, so drawing on afterwards is free.
    pub fn snapshot(&mut self) -> Image {
        self.surface.image_snapshot()
    }

    /// Where drawing goes: the recording while there is one, else the surface.
    fn canvas(&mut self) -> &skia_safe::Canvas {
        match self.recorder.as_mut() {
            Some(recorder) => recorder
                .recording_canvas()
                .expect("a recording in progress"),
            None => self.surface.canvas(),
        }
    }

    /// Record what is drawn from here to [`Self::play`] instead of rasterizing it, so it can be
    /// rasterized across threads. Only from a fresh state (after [`Self::reset`] or a new
    /// canvas): the surface's own save stack and clip are not carried into the recording.
    pub fn record(&mut self) {
        debug_assert!(self.stack.is_empty() && self.recorder.is_none());
        let mut recorder = PictureRecorder::new();
        let (x, y) = self.origin;
        recorder.begin_recording(
            Rect::from_xywh(x as f32, y as f32, self.width as f32, self.height as f32),
            false,
        );
        self.recorder = Some(recorder);
    }

    /// Rasterize what was recorded since [`Self::record`] over what the surface holds, in
    /// `bands` horizontal strips painted at once, one thread each. The same pixels as drawing
    /// directly: every strip plays the whole picture under its own clip.
    pub fn play(&mut self, bands: usize) {
        let Some(picture) = self
            .recorder
            .take()
            .and_then(|mut r| r.finish_recording_as_picture(None))
        else {
            return;
        };
        self.stack.clear();
        let bands = bands.clamp(1, (self.height as usize / 32).max(1));
        // A GPU surface has no pixels here to cut into strips, and needs none: it plays whole.
        if bands == 1 || self.surface.peek_pixels().is_none() {
            picture.playback(self.surface.canvas());
            return;
        }
        // Writing through the pixels below would change an outstanding snapshot under it.
        self.surface
            .notify_content_will_change(skia_safe::surface::ContentChangeMode::Retain);
        let pixmap = self
            .surface
            .peek_pixels()
            .expect("a raster surface has pixels");
        let info = pixmap.info().clone();
        let row = pixmap.row_bytes();
        let height = self.height as usize;
        // SAFETY: the surface owns `row * height` bytes and nothing else touches them until
        // the scope below ends; the strips cut from them do not overlap.
        let pixels = unsafe {
            std::slice::from_raw_parts_mut(pixmap.writable_addr() as *mut u8, row * height)
        };
        let shared = Shared(picture);
        let per = height.div_ceil(bands).next_multiple_of(64);
        // Skia antialiases a shape's edge a little differently where the raster it lands in
        // cuts it, so each strip paints `OVERLAP` rows past its own on both sides and keeps
        // only its own: then the seams are exact. The overlap starts as what is there, read
        // before any strip writes.
        const OVERLAP: usize = 16;
        let ranges: Vec<(usize, usize, usize, usize)> = (0..height.div_ceil(per))
            .map(|k| {
                let (y0, y1) = (k * per, ((k + 1) * per).min(height));
                (
                    y0.saturating_sub(OVERLAP),
                    y0,
                    y1,
                    (y1 + OVERLAP).min(height),
                )
            })
            .collect();
        let edges: Vec<(Vec<u8>, Vec<u8>)> = ranges
            .iter()
            .map(|&(top, y0, y1, bottom)| {
                (
                    pixels[top * row..y0 * row].to_vec(),
                    pixels[y1 * row..bottom * row].to_vec(),
                )
            })
            .collect();
        std::thread::scope(|scope| {
            let strips = pixels.chunks_mut(row * per).zip(&ranges).zip(&edges);
            let origin = self.origin;
            for ((strip, &(top, _, _, bottom)), (above, below)) in strips {
                let (shared, info) = (&shared, &info);
                scope.spawn(move || {
                    let mut scratch = Vec::with_capacity((bottom - top) * row);
                    scratch.extend_from_slice(above);
                    scratch.extend_from_slice(strip);
                    scratch.extend_from_slice(below);
                    let band = info.with_dimensions((info.width(), (bottom - top) as i32));
                    let Some(mut surface) = surfaces::wrap_pixels(&band, &mut scratch, row, None)
                    else {
                        return;
                    };
                    let canvas = surface.canvas();
                    let (x, y) = origin;
                    canvas.translate((-x as f32, -(top as f32) - y as f32));
                    shared.0.playback(canvas);
                    drop(surface);
                    strip.copy_from_slice(&scratch[above.len()..above.len() + strip.len()]);
                });
            }
        });
    }

    /// Drop what was recorded since [`Self::record`] without drawing it: for a caller that
    /// recorded a frame and found it draws what the surface already holds.
    pub fn discard_recording(&mut self) {
        self.recorder = None;
        self.stack.clear();
    }

    /// Back to a fresh frame: transparent, identity, default state, no gradients.
    pub fn reset(&mut self) {
        self.feed(1, &[]);
        self.recorder = None;
        self.canvas().restore_to_count(1);
        self.canvas().clear(Color::TRANSPARENT);
        self.state = State::default();
        self.stack.clear();
        self.path = PathBuilder::new();
        self.current = None;
        self.gradients.clear();
    }

    /// A fresh frame in one rectangle of the canvas, device px, leaving the rest as it is:
    /// for a surface whose raster is deliberately larger than the part it draws
    /// ([`grow_for`]), where clearing the whole canvas would cost the size of the canvas.
    pub fn reset_rect(&mut self, x: i32, y: i32, w: i32, h: i32) {
        self.feed(2, &[x as f64, y as f64, w as f64, h as f64]);
        self.recorder = None;
        self.canvas().restore_to_count(1);
        self.state = State::default();
        self.stack.clear();
        self.path = PathBuilder::new();
        self.current = None;
        self.gradients.clear();
        self.clear_rect(x as f64, y as f64, w as f64, h as f64);
    }

    /// The frame as the surface holds it, premultiplied BGRA, row-major, `width * 4` bytes a
    /// row: what a `CGImage` made with `kCGImageAlphaPremultipliedFirst |
    /// kCGBitmapByteOrder32Little` reads as is, no conversion.
    pub fn pixels_premul(&mut self) -> Vec<u8> {
        if self.surface.image_info().color_type() != skia_safe::ColorType::BGRA8888 {
            let mut out = vec![0u8; self.width as usize * 4 * self.height as usize];
            let read = self.read_into(
                &mut out,
                skia_safe::ColorType::BGRA8888,
                skia_safe::AlphaType::Premul,
            );
            assert!(read, "a canvas reads back");
            return out;
        }
        let (stride, height) = (self.width as usize * 4, self.height as usize);
        self.with_pixels(|pixmap| {
            let row = pixmap.row_bytes();
            let bytes = pixmap.bytes().expect("readable pixels");
            if row == stride {
                return bytes[..stride * height].to_vec();
            }
            let mut out = Vec::with_capacity(stride * height);
            for y in 0..height {
                out.extend_from_slice(&bytes[y * row..y * row + stride]);
            }
            out
        })
        .expect("a canvas has pixels")
    }

    /// One rectangle of the frame, premultiplied BGRA, `w * 4` bytes a row. For a surface
    /// whose canvas is deliberately larger than the part it drew this frame: reading the
    /// whole canvas back would cost the size of the canvas rather than the size of the tile.
    /// Empty when the rectangle is not inside the canvas.
    pub fn pixels_premul_rect(&mut self, x: i32, y: i32, w: i32, h: i32) -> Vec<u8> {
        if w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > self.width || y + h > self.height {
            return Vec::new();
        }
        let info = skia_safe::ImageInfo::new(
            (w, h),
            skia_safe::ColorType::BGRA8888,
            skia_safe::AlphaType::Premul,
            None,
        );
        let stride = w as usize * 4;
        let mut out = vec![0u8; stride * h as usize];
        let read = self
            .with_pixels(|pixmap| pixmap.read_pixels(&info, &mut out, stride, (x, y)))
            .unwrap_or(false);
        assert!(read, "a canvas reads back");
        out
    }

    /// The frame as premultiplied RGBA into `out` (`width * height * 4` bytes, row-major), which
    /// is reused: a file of frames wants every frame in the same buffer, in the byte order it
    /// is written in, and Skia swizzles on the way out for nothing extra. False when `out` is
    /// the wrong size.
    pub fn read_premul_rgba(&mut self, out: &mut [u8]) -> bool {
        self.read_into(
            out,
            skia_safe::ColorType::RGBA8888,
            skia_safe::AlphaType::Premul,
        )
    }

    /// The frame as straight-alpha RGBA into `out` (`width * height * 4` bytes): what a
    /// browser's `putImageData` takes, read into a buffer that carries other bytes too. False
    /// when `out` is the wrong size.
    pub fn read_rgba(&mut self, out: &mut [u8]) -> bool {
        self.read_into(
            out,
            skia_safe::ColorType::RGBA8888,
            skia_safe::AlphaType::Unpremul,
        )
    }

    /// The frame as straight-alpha BGRA, row-major, `width * 4` bytes a row. Straight because
    /// gpui's sprite pipeline blends with `SourceAlpha`: handed the surface's own
    /// premultiplied bytes it multiplied by alpha again, and every soft edge wore a dark rim.
    /// Skia does the conversion on the way out.
    pub fn pixels(&mut self) -> Vec<u8> {
        self.straight(skia_safe::ColorType::BGRA8888)
    }

    /// The frame as straight-alpha RGBA: what a PNG holds, and what an app compositing layers
    /// of a picture over one another works in.
    pub fn pixels_rgba(&mut self) -> Vec<u8> {
        self.straight(skia_safe::ColorType::RGBA8888)
    }

    fn straight(&mut self, order: skia_safe::ColorType) -> Vec<u8> {
        let mut out = vec![0u8; self.width as usize * 4 * self.height as usize];
        let read = self.read_into(&mut out, order, skia_safe::AlphaType::Unpremul);
        assert!(read, "a raster surface reads back");
        out
    }

    /// The whole frame into `out`, packed, converted to `order` and `alpha`. A big canvas is
    /// read in bands on threads of their own: the conversion is per pixel, so the bands read
    /// exactly what one read does.
    fn read_into(
        &mut self,
        out: &mut [u8],
        order: skia_safe::ColorType,
        alpha: skia_safe::AlphaType,
    ) -> bool {
        let (width, height) = (self.width, self.height);
        let stride = width as usize * 4;
        if out.len() != stride * height as usize {
            return false;
        }
        let info =
            |rows: usize| skia_safe::ImageInfo::new((width, rows as i32), order, alpha, None);
        let bands = match width as usize * height as usize {
            n if n < BANDED_READ => 1,
            _ => std::thread::available_parallelism().map_or(1, |n| n.get().min(8)),
        };
        let rows = height as usize;
        self.with_pixels(|pixmap| {
            if bands == 1 {
                return pixmap.read_pixels(&info(rows), out, stride, (0, 0));
            }
            let source = pixmap.info().clone();
            let row = pixmap.row_bytes();
            // SAFETY: the pixmap's `row * rows` bytes, only read here, and nothing else touches
            // them while `&mut self` is held; the bands cut from them do not overlap.
            let pixels =
                unsafe { std::slice::from_raw_parts_mut(pixmap.addr() as *mut u8, row * rows) };
            let per = rows.div_ceil(bands);
            std::thread::scope(|scope| {
                let bands = pixels
                    .chunks_mut(row * per)
                    .zip(out.chunks_mut(stride * per));
                let reads: Vec<_> = bands
                    .map(|(from, into)| {
                        let (source, info) = (&source, &info);
                        scope.spawn(move || {
                            let n = into.len() / stride;
                            let band = source.with_dimensions((width, n as i32));
                            skia_safe::Pixmap::new(&band, from, row)
                                .is_some_and(|p| p.read_pixels(&info(n), into, stride, (0, 0)))
                        })
                    })
                    .collect();
                reads.into_iter().all(|r| r.join().unwrap_or(false))
            })
        })
        .unwrap_or(false)
    }

    // State.

    pub fn save(&mut self) {
        self.feed(3, &[]);
        self.stack.push(self.state.clone());
        self.canvas().save();
    }

    pub fn restore(&mut self) {
        self.feed(4, &[]);
        if let Some(state) = self.stack.pop() {
            self.state = state;
            self.canvas().restore();
        }
    }

    pub fn translate(&mut self, x: f64, y: f64) {
        self.feed(5, &[x, y]);
        self.state.matrix.pre_translate((x as f32, y as f32));
    }

    pub fn scale(&mut self, x: f64, y: f64) {
        self.feed(6, &[x, y]);
        self.state.matrix.pre_scale((x as f32, y as f32), None);
    }

    pub fn rotate(&mut self, radians: f64) {
        self.feed(7, &[radians]);
        self.state
            .matrix
            .pre_rotate(radians.to_degrees() as f32, None);
    }

    /// `transform(a, b, c, d, e, f)`: the matrix multiplied by this one, as a canvas does.
    pub fn transform(&mut self, m: [f64; 6]) {
        self.feed(8, &m);
        self.state.matrix.pre_concat(&matrix_of(m));
    }

    /// `getTransform()`, as `[a, b, c, d, e, f]`.
    pub fn get_transform(&self) -> [f64; 6] {
        let m = &self.state.matrix;
        [
            m.scale_x() as f64,
            m.skew_y() as f64,
            m.skew_x() as f64,
            m.scale_y() as f64,
            m.translate_x() as f64,
            m.translate_y() as f64,
        ]
    }

    /// `setTransform(a, b, c, d, e, f)`.
    pub fn set_transform(&mut self, m: [f64; 6]) {
        self.feed(9, &m);
        self.state.matrix = matrix_of(m);
    }

    pub fn set_line_width(&mut self, w: f64) {
        self.feed(10, &[w]);
        self.state.line_width = w as f32;
    }

    pub fn set_line_cap(&mut self, cap: &str) {
        self.feed_str(11, cap);
        self.state.cap = match cap {
            "round" => paint::Cap::Round,
            "square" => paint::Cap::Square,
            _ => paint::Cap::Butt,
        };
    }

    pub fn set_line_join(&mut self, join: &str) {
        self.feed_str(12, join);
        self.state.join = match join {
            "round" => paint::Join::Round,
            "bevel" => paint::Join::Bevel,
            _ => paint::Join::Miter,
        };
    }

    /// As the canvas does: an odd list is repeated so the pattern has an even count.
    pub fn set_miter_limit(&mut self, v: f64) {
        self.feed(13, &[v]);
        if v.is_finite() && v > 0.0 {
            self.state.miter_limit = v as f32;
        }
    }

    pub fn set_image_smoothing(&mut self, on: bool) {
        self.feed(14, &[f64::from(u8::from(on))]);
        self.state.smoothing = on;
    }

    /// Anything but the three words keeps the quality it had, as a canvas does.
    pub fn set_image_smoothing_quality(&mut self, quality: &str) {
        self.feed_str(15, quality);
        self.state.quality = match quality {
            "low" => Quality::Low,
            "medium" => Quality::Medium,
            "high" => Quality::High,
            _ => self.state.quality,
        };
    }

    pub fn set_line_dash(&mut self, segments: &[f64]) {
        self.feed(16, segments);
        let mut dash: Vec<f32> = segments.iter().map(|s| s.max(0.0) as f32).collect();
        if dash.len() % 2 == 1 {
            let again = dash.clone();
            dash.extend(again);
        }
        self.state.dash = if dash.iter().all(|d| *d == 0.0) {
            Vec::new()
        } else {
            dash
        };
    }

    pub fn set_global_alpha(&mut self, a: f64) {
        self.feed(17, &[a]);
        self.state.alpha = a.clamp(0.0, 1.0) as f32;
    }

    pub fn set_shadow_blur(&mut self, v: f64) {
        self.feed(18, &[v]);
        self.state.shadow_blur = v.max(0.0) as f32;
    }

    pub fn set_shadow_offset_x(&mut self, v: f64) {
        self.feed(19, &[v]);
        self.state.shadow_dx = v as f32;
    }

    pub fn set_shadow_offset_y(&mut self, v: f64) {
        self.feed(20, &[v]);
        self.state.shadow_dy = v as f32;
    }

    pub fn set_shadow_color(&mut self, css: &str) {
        self.feed_str(21, css);
        if let Some(c) = css::color(css) {
            self.state.shadow_color = c;
        }
    }

    pub fn set_shadow_color_rgba(&mut self, r: f64, g: f64, b: f64, a: f64) {
        self.feed(22, &[r, g, b, a]);
        self.state.shadow_color = rgba(r, g, b, a);
    }

    pub fn set_font(&mut self, css: &str) {
        self.feed_str(23, css);
        self.state.font = css::font(css);
    }

    pub fn set_text_align(&mut self, v: &str) {
        self.feed_str(24, v);
        self.state.text_align = v.to_string();
    }

    pub fn set_text_baseline(&mut self, v: &str) {
        self.feed_str(25, v);
        self.state.text_baseline = v.to_string();
    }

    pub fn set_composite(&mut self, op: &str) {
        self.feed_str(26, op);
        self.state.blend = match op {
            "source-over" => BlendMode::SrcOver,
            "source-in" => BlendMode::SrcIn,
            "source-out" => BlendMode::SrcOut,
            "source-atop" => BlendMode::SrcATop,
            "destination-over" => BlendMode::DstOver,
            "destination-in" => BlendMode::DstIn,
            "destination-out" => BlendMode::DstOut,
            "destination-atop" => BlendMode::DstATop,
            "lighter" => BlendMode::Plus,
            "copy" => BlendMode::Src,
            "xor" => BlendMode::Xor,
            "multiply" => BlendMode::Multiply,
            "screen" => BlendMode::Screen,
            "overlay" => BlendMode::Overlay,
            "darken" => BlendMode::Darken,
            "lighten" => BlendMode::Lighten,
            "color-dodge" => BlendMode::ColorDodge,
            "color-burn" => BlendMode::ColorBurn,
            "hard-light" => BlendMode::HardLight,
            "soft-light" => BlendMode::SoftLight,
            "difference" => BlendMode::Difference,
            "exclusion" => BlendMode::Exclusion,
            "hue" => BlendMode::Hue,
            "saturation" => BlendMode::Saturation,
            "color" => BlendMode::Color,
            "luminosity" => BlendMode::Luminosity,
            _ => return,
        };
    }

    pub fn set_fill_color(&mut self, css: &str) {
        self.feed_str(27, css);
        if let Some(c) = css::color(css) {
            self.state.fill = Style::Color(c);
        }
    }

    pub fn set_stroke_color(&mut self, css: &str) {
        self.feed_str(28, css);
        if let Some(c) = css::color(css) {
            self.state.stroke = Style::Color(c);
        }
    }

    pub fn set_fill_rgba(&mut self, r: f64, g: f64, b: f64, a: f64) {
        self.feed(29, &[r, g, b, a]);
        self.state.fill = Style::Color(rgba(r, g, b, a));
    }

    pub fn set_stroke_rgba(&mut self, r: f64, g: f64, b: f64, a: f64) {
        self.feed(30, &[r, g, b, a]);
        self.state.stroke = Style::Color(rgba(r, g, b, a));
    }

    pub fn set_fill_gradient(&mut self, handle: u32) -> bool {
        self.feed(31, &[f64::from(handle)]);
        if !self.gradients.contains_key(&handle) {
            return false;
        }
        self.state.fill = Style::Gradient(handle);
        true
    }

    pub fn set_stroke_gradient(&mut self, handle: u32) -> bool {
        self.feed(32, &[f64::from(handle)]);
        if !self.gradients.contains_key(&handle) {
            return false;
        }
        self.state.stroke = Style::Gradient(handle);
        true
    }

    // Gradients: 0 linear (x0 y0 x1 y1), 1 radial (x0 y0 r0 x1 y1 r1), 2 conic (angle x y).

    pub fn create_gradient(&mut self, handle: u32, kind: u32, args: Vec<f64>) {
        self.feed(33, &[f64::from(handle), f64::from(kind)]);
        self.feed(34, &args);
        self.gradients.insert(
            handle,
            Gradient {
                kind,
                args,
                stops: Vec::new(),
            },
        );
    }

    pub fn add_color_stop(&mut self, handle: u32, offset: f64, css: &str) -> bool {
        self.feed(35, &[f64::from(handle), offset]);
        self.feed_str(36, css);
        let Some(color) = css::color(css) else {
            return true;
        };
        let Some(g) = self.gradients.get_mut(&handle) else {
            return false;
        };
        g.stops.push((offset.clamp(0.0, 1.0) as f32, color));
        true
    }

    fn shader(&self, handle: u32, local: &Matrix) -> Option<Shader> {
        let g = self.gradients.get(&handle)?;
        let mut stops = g.stops.clone();
        stops.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        if stops.is_empty() {
            return None;
        }
        let colors: Vec<Color4f> = stops.iter().map(|s| s.1).collect();
        let pos: Vec<f32> = stops.iter().map(|s| s.0).collect();
        let colors = gradient_shader::GradientShaderColors::ColorsInSpace(&colors, None);
        let a = |i: usize| *g.args.get(i).unwrap_or(&0.0) as f32;
        match g.kind {
            0 => gradient_shader::linear(
                ((a(0), a(1)), (a(2), a(3))),
                colors,
                Some(pos.as_slice()),
                TileMode::Clamp,
                None,
                Some(local),
            ),
            1 => Shader::two_point_conical_gradient(
                (a(0), a(1)),
                a(2),
                (a(3), a(4)),
                a(5),
                colors,
                Some(pos.as_slice()),
                TileMode::Clamp,
                None,
                Some(local),
            ),
            _ => {
                // A canvas turns the whole sweep by its start angle; a sweep's own angles
                // would clamp everything before the start to the first colour instead.
                let mut turned = *local;
                turned.pre_rotate(a(0).to_degrees(), Some((a(1), a(2)).into()));
                gradient_shader::sweep(
                    (a(1), a(2)),
                    colors,
                    Some(pos.as_slice()),
                    TileMode::Clamp,
                    None,
                    None,
                    Some(&turned),
                )
            }
        }
    }

    /// A paint for `style`. `device` says whether the geometry is already in device space
    /// (paths) or will be drawn under the canvas matrix (text, images), which decides the
    /// gradient's local matrix and whether a stroke width needs the matrix's scale.
    fn paint(&self, style: &Style, stroke: bool, device: bool) -> Paint {
        let mut paint = Paint::default();
        paint.set_anti_alias(true);
        paint.set_blend_mode(self.state.blend);
        match style {
            Style::Color(c) => {
                paint.set_color4f(Color4f::new(c.r, c.g, c.b, c.a * self.state.alpha), None);
            }
            Style::Gradient(h) => {
                let identity = Matrix::new_identity();
                let local = if device {
                    &self.state.matrix
                } else {
                    &identity
                };
                match self.shader(*h, local) {
                    Some(shader) => {
                        paint.set_shader(shader);
                        paint.set_alpha_f(self.state.alpha);
                    }
                    None => {
                        paint.set_color4f(Color4f::new(0.0, 0.0, 0.0, 0.0), None);
                    }
                }
            }
        }
        if stroke {
            paint.set_style(paint::Style::Stroke);
            let scale = if device { self.matrix_scale() } else { 1.0 };
            paint.set_stroke_width(self.state.line_width * scale);
            paint.set_stroke_cap(self.state.cap);
            paint.set_stroke_join(self.state.join);
            paint.set_stroke_miter(self.state.miter_limit);
            if !self.state.dash.is_empty() {
                let intervals: Vec<f32> = self.state.dash.iter().map(|d| d * scale).collect();
                paint.set_path_effect(skia_safe::PathEffect::dash(&intervals, 0.0));
            }
        }
        paint
    }

    /// The shadow the current state casts, drawn on its own before the shape: a canvas
    /// composites the two separately, each under the clip, so one filter over both would
    /// lose the second coverage along an antialiased clip edge.
    fn shadow(&self, paint: &Paint) -> Option<Paint> {
        let s = &self.state;
        if !(s.shadow_color.a > 0.0
            && (s.shadow_blur > 0.0 || s.shadow_dx != 0.0 || s.shadow_dy != 0.0))
        {
            return None;
        }
        let sigma = s.shadow_blur / 2.0;
        let color = Color4f::new(
            s.shadow_color.r,
            s.shadow_color.g,
            s.shadow_color.b,
            s.shadow_color.a * s.alpha,
        );
        let mut shadow = paint.clone();
        shadow.set_image_filter(image_filters::drop_shadow_only(
            (s.shadow_dx, s.shadow_dy),
            (sigma, sigma),
            color,
            None,
            None,
            None,
        ));
        Some(shadow)
    }

    /// [`Self::shadow`] as a mask filter, for a paint with no shader: the same pixels, since
    /// the shadow of a solid colour is its shape's coverage times the shadow colour. With the
    /// device-space offset to draw it at.
    fn solid_shadow(&self, paint: &Paint) -> Option<(Paint, (f32, f32))> {
        if paint.shader().is_some() || paint.image_filter().is_some() {
            return None;
        }
        let s = &self.state;
        let mut solid = paint.clone();
        solid.set_color4f(
            Color4f::new(
                s.shadow_color.r,
                s.shadow_color.g,
                s.shadow_color.b,
                s.shadow_color.a * s.alpha * paint.alpha_f(),
            ),
            None,
        );
        solid.set_mask_filter(MaskFilter::blur(
            BlurStyle::Normal,
            s.shadow_blur / 2.0,
            false,
        ));
        Some((solid, (s.shadow_dx, s.shadow_dy)))
    }

    fn matrix_scale(&self) -> f32 {
        let m = &self.state.matrix;
        (m.scale_x() * m.scale_y() - m.skew_x() * m.skew_y())
            .abs()
            .sqrt()
    }

    // Paths, held in device space.

    fn device(&self, x: f64, y: f64) -> Point {
        self.state.matrix.map_point((x as f32, y as f32))
    }

    pub fn begin_path(&mut self) {
        self.feed(37, &[]);
        self.path = PathBuilder::new();
        self.current = None;
    }

    pub fn close_path(&mut self) {
        self.feed(38, &[]);
        self.path.close();
    }

    pub fn move_to(&mut self, x: f64, y: f64) {
        self.feed(39, &[x, y]);
        self.path.move_to(self.device(x, y));
        self.current = Some(Point::new(x as f32, y as f32));
    }

    pub fn line_to(&mut self, x: f64, y: f64) {
        self.feed(40, &[x, y]);
        if self.current.is_none() {
            return self.move_to(x, y);
        }
        self.path.line_to(self.device(x, y));
        self.current = Some(Point::new(x as f32, y as f32));
    }

    pub fn quadratic_curve_to(&mut self, cx: f64, cy: f64, x: f64, y: f64) {
        self.feed(41, &[cx, cy, x, y]);
        if self.current.is_none() {
            self.move_to(cx, cy);
        }
        self.path.quad_to(self.device(cx, cy), self.device(x, y));
        self.current = Some(Point::new(x as f32, y as f32));
    }

    #[allow(clippy::too_many_arguments)]
    pub fn bezier_curve_to(&mut self, c1x: f64, c1y: f64, c2x: f64, c2y: f64, x: f64, y: f64) {
        self.feed(42, &[c1x, c1y, c2x, c2y, x, y]);
        if self.current.is_none() {
            self.move_to(c1x, c1y);
        }
        self.path.cubic_to(
            self.device(c1x, c1y),
            self.device(c2x, c2y),
            self.device(x, y),
        );
        self.current = Some(Point::new(x as f32, y as f32));
    }

    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.feed(43, &[x, y, w, h]);
        self.move_to(x, y);
        self.line_to(x + w, y);
        self.line_to(x + w, y + h);
        self.line_to(x, y + h);
        self.path.close();
        self.current = Some(Point::new(x as f32, y as f32));
    }

    /// `roundRect(x, y, w, h, r)` with one radius for every corner, scaled down as the spec
    /// scales it when two corners would overlap. Clockwise from the top edge, closed, leaving
    /// the current point at `(x, y)`. For a non-negative box, which is every caller's.
    pub fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        self.feed(44, &[x, y, w, h, r]);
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
        self.path.close();
        self.current = Some(Point::new(x as f32, y as f32));
    }

    /// A user-space sub-path appended through the current matrix. Verb by verb rather than
    /// `add_path`: that starts a new contour, and a canvas `arcTo` continues the current one,
    /// so a rounded corner added as its own contour left the outline in pieces and its fill in slivers.
    fn append(&mut self, build: impl FnOnce(&mut PathBuilder)) {
        let mut sub = PathBuilder::new();
        let continuing = self.current.is_some();
        if let Some(p) = self.current {
            sub.move_to(p);
        }
        build(&mut sub);
        let last = sub.snapshot().last_pt();
        let path = sub.snapshot_and_transform(Some(&self.state.matrix));
        let mut first = true;
        for rec in path.iter() {
            let pts = rec.points();
            match rec.verb() {
                // The leading move is the current point, already in the path.
                PathVerb::Move if first && continuing => {}
                PathVerb::Move => {
                    self.path.move_to(pts[0]);
                }
                PathVerb::Line => {
                    self.path.line_to(pts[1]);
                }
                PathVerb::Quad => {
                    self.path.quad_to(pts[1], pts[2]);
                }
                PathVerb::Conic => {
                    self.path.conic_to(pts[1], pts[2], rec.conic_weight());
                }
                PathVerb::Cubic => {
                    self.path.cubic_to(pts[1], pts[2], pts[3]);
                }
                PathVerb::Close => {
                    self.path.close();
                }
            }
            first = false;
        }
        if let Some(p) = last {
            self.current = Some(p);
        }
    }

    pub fn arc(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        self.feed(45, &[x, y, r, start, end]);
        self.ellipse(x, y, r, r, 0.0, start, end);
    }

    /// `arc(x, y, r, start, end, true)`: the arc swept anticlockwise.
    pub fn arc_anticlockwise(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        self.feed(57, &[x, y, r, start, end]);
        self.ellipse_toward(x, y, r, r, 0.0, start, end, true);
    }

    /// `ellipse(x, y, rx, ry, rotation, start, end)`, clockwise, joined to the current point
    /// by a line as an arc is.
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
        self.feed(46, &[x, y, rx, ry, rotation, start, end]);
        self.ellipse_toward(x, y, rx, ry, rotation, start, end, false);
    }

    /// [`Self::ellipse`] swept either way: anticlockwise, the sweep is the spec's, the angle
    /// back from `start` to `end`, the whole turn where they are a turn or more apart.
    #[allow(clippy::too_many_arguments)]
    fn ellipse_toward(
        &mut self,
        x: f64,
        y: f64,
        rx: f64,
        ry: f64,
        rotation: f64,
        start: f64,
        end: f64,
        anticlockwise: bool,
    ) {
        let tau = std::f64::consts::TAU;
        let d = if anticlockwise {
            start - end
        } else {
            end - start
        };
        let sweep = if d >= tau {
            tau
        } else {
            ((d % tau) + tau) % tau
        };
        let dir = if anticlockwise { -1.0 } else { 1.0 };
        let oval = Rect::from_xywh(
            (x - rx) as f32,
            (y - ry) as f32,
            (2.0 * rx) as f32,
            (2.0 * ry) as f32,
        );
        let mut arc = PathBuilder::new();
        if sweep >= std::f64::consts::TAU - 1e-9 {
            arc.arc_to(oval, start.to_degrees() as f32, (180.0 * dir) as f32, true);
            arc.arc_to(
                oval,
                (start.to_degrees() + 180.0 * dir) as f32,
                (180.0 * dir) as f32,
                false,
            );
        } else {
            arc.arc_to(
                oval,
                start.to_degrees() as f32,
                (sweep.to_degrees() * dir) as f32,
                true,
            );
        }
        let turn = Matrix::rotate_deg_pivot(rotation.to_degrees() as f32, (x as f32, y as f32));
        let arc = arc.snapshot_and_transform(Some(&turn));
        let has_current = self.current.is_some();
        self.append(|sub| {
            for rec in arc.iter() {
                let pts = rec.points();
                match rec.verb() {
                    PathVerb::Move if has_current => {
                        sub.line_to(pts[0]);
                    }
                    PathVerb::Move => {
                        sub.move_to(pts[0]);
                    }
                    PathVerb::Line => {
                        sub.line_to(pts[1]);
                    }
                    PathVerb::Quad => {
                        sub.quad_to(pts[1], pts[2]);
                    }
                    PathVerb::Conic => {
                        sub.conic_to(pts[1], pts[2], rec.conic_weight());
                    }
                    PathVerb::Cubic => {
                        sub.cubic_to(pts[1], pts[2], pts[3]);
                    }
                    PathVerb::Close => {
                        sub.close();
                    }
                }
            }
        });
    }

    pub fn arc_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, r: f64) {
        self.feed(47, &[x1, y1, x2, y2, r]);
        if self.current.is_none() {
            return self.move_to(x1, y1);
        }
        self.append(|sub| {
            sub.arc_to_tangent((x1 as f32, y1 as f32), (x2 as f32, y2 as f32), r as f32);
        });
    }

    fn current_path(&self, rule: Option<&str>) -> Path {
        let mut path = self.path.snapshot();
        if rule == Some("evenodd") {
            path.set_fill_type(PathFillType::EvenOdd);
        }
        path
    }

    /// Fill polygons of `corners` corners each, every one in its own colour: `xy` holds each
    /// one's corners in turn, `x` then `y`, and `rgba` four channels a polygon, alpha among
    /// them. What a fill of each in turn paints, made at once: a honeycomb is thousands.
    pub fn fill_polygons(&mut self, corners: usize, xy: &[f64], rgba: &[u8]) {
        for (at, c) in xy.chunks_exact(corners * 2).zip(rgba.chunks_exact(4)) {
            self.set_fill_rgba(
                f64::from(c[0]),
                f64::from(c[1]),
                f64::from(c[2]),
                f64::from(c[3]) / 255.0,
            );
            self.begin_path();
            self.move_to(at[0], at[1]);
            for p in at[2..].chunks_exact(2) {
                self.line_to(p[0], p[1]);
            }
            self.close_path();
            self.fill(None);
        }
    }

    pub fn fill(&mut self, rule: Option<&str>) {
        self.feed_str(48, rule.unwrap_or(""));
        let path = self.current_path(rule);
        let paint = self.paint(&self.state.fill, false, true);
        self.draw_path(&path, paint);
    }

    /// `strokeRect`: the rectangle's outline, the current path left as it is.
    pub fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.feed(58, &[x, y, w, h]);
        let path = self.rect_path(x, y, w, h);
        let paint = self.paint(&self.state.stroke, true, true);
        self.draw_path(&path, paint);
    }

    pub fn stroke(&mut self) {
        self.feed(49, &[]);
        let path = self.path.snapshot();
        let paint = self.paint(&self.state.stroke, true, true);
        self.draw_path(&path, paint);
    }

    /// A path under the current composite. A canvas applies `source-in`, `source-out`,
    /// `destination-in`, `destination-atop` and `copy` to everything inside the clip, the
    /// pixels the shape misses included, where a Skia blend touches only what it covers; so
    /// those draw into a layer that is then composited whole.
    fn draw_path(&mut self, path: &Path, mut paint: Paint) {
        let blend = self.state.blend;
        let unbounded = matches!(
            blend,
            BlendMode::SrcIn
                | BlendMode::SrcOut
                | BlendMode::DstIn
                | BlendMode::DstATop
                | BlendMode::Src
        );
        if unbounded {
            paint.set_blend_mode(BlendMode::SrcOver);
        }
        let shadow = self.shadow(&paint).map(|s| (s, self.solid_shadow(&paint)));
        let canvas = self.canvas();
        if unbounded {
            let mut layer = Paint::default();
            layer.set_blend_mode(blend);
            canvas.save_layer(&skia_safe::canvas::SaveLayerRec::default().paint(&layer));
        }
        if let Some((shadow, solid)) = shadow {
            match solid {
                // A solid shape's shadow is its coverage blurred: an A8 mask, and for a rounded
                // rect Skia's cached nine-patch, where the filter blurs a whole colour layer.
                Some((solid, (dx, dy))) => {
                    canvas.save();
                    canvas.translate((dx, dy));
                    canvas.draw_path(path, &solid);
                    canvas.restore();
                }
                None => {
                    canvas.draw_path(path, &shadow);
                }
            }
        }
        canvas.draw_path(path, &paint);
        if unbounded {
            canvas.restore();
        }
    }

    pub fn clip(&mut self, rule: Option<&str>) {
        self.feed_str(50, rule.unwrap_or(""));
        let path = self.current_path(rule);
        self.canvas().clip_path(&path, ClipOp::Intersect, true);
    }

    fn rect_path(&self, x: f64, y: f64, w: f64, h: f64) -> Path {
        let mut b = PathBuilder::new();
        b.move_to(self.device(x, y));
        b.line_to(self.device(x + w, y));
        b.line_to(self.device(x + w, y + h));
        b.line_to(self.device(x, y + h));
        b.close();
        b.snapshot()
    }

    pub fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.feed(51, &[x, y, w, h]);
        let path = self.rect_path(x, y, w, h);
        let paint = self.paint(&self.state.fill, false, true);
        self.draw_path(&path, paint);
    }

    pub fn clear_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.feed(52, &[x, y, w, h]);
        let path = self.rect_path(x, y, w, h);
        let mut paint = Paint::default();
        paint.set_blend_mode(BlendMode::Clear);
        paint.set_anti_alias(false);
        self.canvas().draw_path(&path, &paint);
    }

    // Text.

    /// `text` shaped in the current font: ligatures, kerning and per-character fallback, as a
    /// browser lays a string out. Drawing glyph by glyph from the character map instead set
    /// "fitted" wider than any browser does, since the face joins its "fi".
    fn shape(&mut self, text: &str) -> Shaped {
        let spec = &self.state.font;
        Text::with(|t| {
            let font = t.font(spec);
            let mut runs = Runs::default();
            t.shaper.shape(text, &font, true, f32::MAX, &mut runs);
            Shaped {
                font,
                runs: runs.done,
                width: runs.x,
            }
        })
    }

    pub fn measure_text(&mut self, text: &str) -> f64 {
        self.shape(text).width as f64
    }

    /// `measureText(text)` whole: the advance and both bounding boxes, measured from the
    /// current `textBaseline` as a canvas measures them.
    pub fn measure_text_metrics(&mut self, text: &str) -> TextMetrics {
        let shaped = self.shape(text);
        let bounds = shaped.ink_bounds();
        let (dx, dy) = self.text_offset(&shaped.font, shaped.width);
        let (_, metrics) = shaped.font.metrics();
        TextMetrics {
            width: shaped.width as f64,
            actual_left: -(dx + bounds.left) as f64,
            actual_right: (dx + bounds.right) as f64,
            actual_ascent: -(dy + bounds.top) as f64,
            actual_descent: (dy + bounds.bottom) as f64,
            font_ascent: -(dy + metrics.ascent) as f64,
            font_descent: (dy + metrics.descent) as f64,
        }
    }

    /// Where `textAlign` and `textBaseline` put a run `width` wide, from the point it is drawn at.
    fn text_offset(&self, font: &Font, width: f32) -> (f32, f32) {
        let (_, metrics) = font.metrics();
        let dx = match self.state.text_align.as_str() {
            "center" => -width / 2.0,
            "right" | "end" => -width,
            _ => 0.0,
        };
        let dy = match self.state.text_baseline.as_str() {
            "top" => -metrics.ascent,
            "hanging" => -metrics.ascent * 0.8,
            "middle" => -(metrics.ascent + metrics.descent) / 2.0,
            "bottom" | "ideographic" => -metrics.descent,
            _ => 0.0,
        };
        (dx, dy)
    }

    pub fn fill_text(&mut self, text: &str, x: f64, y: f64) {
        self.feed(53, &[x, y]);
        self.feed_str(53, text);
        self.draw_text(text, x, y, false);
    }

    /// `strokeText`: the glyphs' outlines, in the stroke style and width, under the matrix.
    pub fn stroke_text(&mut self, text: &str, x: f64, y: f64) {
        self.feed(54, &[x, y]);
        self.feed_str(54, text);
        self.draw_text(text, x, y, true);
    }

    fn draw_text(&mut self, text: &str, x: f64, y: f64, stroke: bool) {
        let shaped = self.shape(text);
        let (dx, dy) = self.text_offset(&shaped.font, shaped.width);
        let style = if stroke {
            &self.state.stroke
        } else {
            &self.state.fill
        };
        let paint = self.paint(style, stroke, false);
        let shadow = self.shadow(&paint);
        let matrix = self.state.matrix;
        let canvas = self.canvas();
        canvas.save();
        canvas.concat(&matrix);
        let origin = Point::new(x as f32 + dx, y as f32 + dy);
        for paint in shadow.iter().chain([&paint]) {
            for run in &shaped.runs {
                canvas.draw_glyphs_at(
                    &run.glyphs,
                    run.positions.as_slice(),
                    origin,
                    &run.font,
                    paint,
                );
            }
        }
        canvas.restore();
    }
}

/// One stretch of shaped text in one face.
struct Run {
    font: Font,
    glyphs: Vec<GlyphId>,
    /// From the start of the text, on its baseline.
    positions: Vec<Point>,
}

struct Shaped {
    /// The face asked for; a run may be in a fallback.
    font: Font,
    runs: Vec<Run>,
    width: f32,
}

impl Shaped {
    /// The exact bounds of the glyphs' outlines, from the baseline at the run's start. Not a
    /// scaler's glyph bounds: CoreText answers those rounded out to whole pixels, a pixel or
    /// two taller than the ink, where a browser measures the outline itself.
    fn ink_bounds(&self) -> Rect {
        let mut out: Option<Rect> = None;
        for run in &self.runs {
            for (glyph, at) in run.glyphs.iter().zip(&run.positions) {
                let Some(path) = run.font.get_path(*glyph) else {
                    continue;
                };
                let b = path.compute_tight_bounds().with_offset(*at);
                if b.is_empty() {
                    continue;
                }
                out = Some(match out {
                    Some(r) => Rect::join2(r, b),
                    None => b,
                });
            }
        }
        out.unwrap_or_default()
    }
}

/// What the shaper hands back, run by run, laid end to end on one line.
#[derive(Default)]
struct Runs {
    done: Vec<Run>,
    glyphs: Vec<GlyphId>,
    positions: Vec<Point>,
    x: f32,
}

impl RunHandler for Runs {
    fn begin_line(&mut self) {}
    fn run_info(&mut self, _info: &RunInfo) {}
    fn commit_run_info(&mut self) {}
    fn run_buffer(&mut self, info: &RunInfo) -> Buffer<'_> {
        self.glyphs = vec![0; info.glyph_count];
        self.positions = vec![Point::default(); info.glyph_count];
        Buffer::new(
            &mut self.glyphs,
            &mut self.positions,
            Point::new(self.x, 0.0),
        )
    }
    fn commit_run_buffer(&mut self, info: &RunInfo) {
        self.done.push(Run {
            font: info.font.clone(),
            glyphs: std::mem::take(&mut self.glyphs),
            positions: std::mem::take(&mut self.positions),
        });
        self.x += info.advance.x;
    }
    fn commit_line(&mut self) {}
}

/// What `measureText` answers, in the units the font size is given in. The bounding boxes are
/// measured from the point the text is drawn at, as a canvas's are: `actual_ascent` up to the
/// top of the ink, `font_ascent` up to the top of the face's line box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextMetrics {
    pub width: f64,
    pub actual_left: f64,
    pub actual_right: f64,
    pub actual_ascent: f64,
    pub actual_descent: f64,
    pub font_ascent: f64,
    pub font_descent: f64,
}

/// Faces handed over as bytes, by the family name a `font` string asks for them by: what a
/// browser's `@font-face` or `GlobalFonts.register` does. Process-wide, as those are.
/// `tf` cut for `size`, as a browser's `font-optical-sizing: auto` cuts it: a face with an
/// optical size axis (SF has one) is otherwise drawn at its default, SF's Display cut, whose
/// tighter tracking set a 26px title 17% narrower than WebKit draws it.
fn optically_sized(tf: Typeface, size: f32) -> Typeface {
    use skia_safe::font_arguments::{variation_position::Coordinate, VariationPosition};
    let opsz = skia_safe::FourByteTag::from_chars('o', 'p', 's', 'z');
    let Some(axis) = tf
        .variation_design_parameters()
        .and_then(|axes| axes.into_iter().find(|a| a.tag == opsz))
    else {
        return tf;
    };
    let coordinates = [Coordinate {
        axis: opsz,
        value: size.clamp(axis.min, axis.max),
    }];
    let position = VariationPosition {
        coordinates: &coordinates,
    };
    let args = skia_safe::FontArguments::new().set_variation_design_position(position);
    tf.clone_with_arguments(&args).unwrap_or(tf)
}

static FACES: Mutex<Vec<(String, Typeface)>> = Mutex::new(Vec::new());
/// Bumped with each face registered, so a font resolved before it is resolved again.
static FACES_MADE: AtomicU64 = AtomicU64::new(0);

/// What text is drawn with, one per thread rather than per canvas: a font manager takes 10 to
/// 20ms to make on macOS, which a canvas made per repaint paid every repaint. Made at the
/// first text, so a thread that draws none never pays it.
struct Text {
    mgr: FontMgr,
    shaper: Shaper,
    fonts: HashMap<FontSpec, Font>,
    faces: u64,
}

thread_local! {
    static TEXT: RefCell<Option<Text>> = const { RefCell::new(None) };
}

impl Text {
    fn with<R>(f: impl FnOnce(&mut Text) -> R) -> R {
        TEXT.with_borrow_mut(|text| {
            let text = text.get_or_insert_with(|| {
                let mgr = FontMgr::new();
                Text {
                    shaper: Shaper::new(mgr.clone()),
                    mgr,
                    fonts: HashMap::new(),
                    faces: 0,
                }
            });
            let faces = FACES_MADE.load(Ordering::Acquire);
            if text.faces != faces {
                text.fonts.clear();
                text.faces = faces;
            }
            f(text)
        })
    }

    fn font(&mut self, spec: &FontSpec) -> Font {
        if let Some(f) = self.fonts.get(spec) {
            return f.clone();
        }
        let mgr = &self.mgr;
        // Each family in turn, as a canvas falls back: a face registered here first, then the
        // platform's. `match_family_style` rather than `legacy_make_typeface`, which answers an
        // unknown family with the default face and so never lets the list fall through.
        let typeface: Option<Typeface> = spec
            .families
            .iter()
            .find_map(|family| {
                registered(family, spec.style).or_else(|| {
                    mgr.match_family_style(crate::css::platform_family(family), spec.style)
                })
            })
            .or_else(|| mgr.legacy_make_typeface(None, spec.style));
        // A bold asked of a face that has no bold weight is drawn thickened, as a browser
        // synthesises one, rather than at the face's own weight.
        let synthetic = typeface
            .as_ref()
            .is_some_and(|tf| *spec.style.weight() >= 600 && *tf.font_style().weight() < 600);
        let mut f = match typeface {
            Some(tf) => Font::from_typeface(optically_sized(tf, spec.size), spec.size),
            None => Font::default(),
        };
        f.set_embolden(synthetic);
        // As a browser draws text on a transparent layer on macOS: grayscale coverage, the
        // outline unhinted, glyphs placed at fractions of a pixel. LCD coverage has nothing to
        // blend against on a transparent tile, and hinting moved the outlines off the ones a
        // browser draws.
        f.set_edging(font::Edging::AntiAlias);
        f.set_hinting(skia_safe::FontHinting::None);
        f.set_subpixel(true);
        self.fonts.insert(spec.clone(), f.clone());
        f
    }
}

/// Make the face in `bytes`, an sfnt or a WOFF2, answer to `family` on every canvas made from
/// now on. False when the bytes are not a face this platform reads.
pub fn register_font(bytes: &[u8], family: &str) -> bool {
    // Unpacked on every platform, not only where DirectWrite refuses WOFF2, so each one
    // draws from the same sfnt.
    let unpacked;
    let sfnt = if bytes.starts_with(b"wOF2") {
        let Ok(sfnt) = wuff::decompress_woff2(bytes) else {
            return false;
        };
        unpacked = sfnt;
        &unpacked[..]
    } else {
        bytes
    };
    let Some(face) = FontMgr::new().new_from_data(skia_safe::Data::new_copy(sfnt), None) else {
        return false;
    };
    let mut faces = FACES.lock().unwrap();
    faces.retain(|(f, _)| !f.eq_ignore_ascii_case(family));
    faces.push((family.to_string(), face));
    FACES_MADE.fetch_add(1, Ordering::Release);
    true
}

/// A registered face for `family`. One face per family, so any style answers with it, as a
/// browser synthesizes the styles a single `@font-face` does not have.
fn registered(family: &str, _style: skia_safe::FontStyle) -> Option<Typeface> {
    FACES
        .lock()
        .unwrap()
        .iter()
        .find(|(f, _)| f.eq_ignore_ascii_case(family))
        .map(|(_, face)| face.clone())
}

impl Canvas2d {
    /// `drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh)`: the source rectangle onto the
    /// destination rectangle, under the current matrix and alpha, as a canvas draws at draw time.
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
        self.draw_image_as(image, [sx, sy, sw, sh], [dx, dy, dw, dh], true);
    }

    /// The shadow [`Self::draw_image`] casts, without the picture: the same pixels it draws
    /// under the picture, for a caller that keeps the shadow to lay again.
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
        self.draw_image_as(image, [sx, sy, sw, sh], [dx, dy, dw, dh], false);
    }

    /// [`Self::draw_image`], with the picture over its shadow or (`picture` false) its shadow
    /// alone.
    fn draw_image_as(&mut self, image: &Image, from: [f64; 4], to: [f64; 4], picture: bool) {
        let [sx, sy, sw, sh] = from;
        let [dx, dy, dw, dh] = to;
        self.feed(
            if picture { 55 } else { 56 },
            &[f64::from(image.unique_id()), sx, sy, sw, sh, dx, dy, dw, dh],
        );
        if !(sw > 0.0 && sh > 0.0 && dw != 0.0 && dh != 0.0)
            || [sx, sy, dx, dy].iter().any(|v| !v.is_finite())
        {
            return;
        }
        let src = Rect::from_xywh(sx as f32, sy as f32, sw as f32, sh as f32);
        let dst = Rect::from_xywh(dx as f32, dy as f32, dw as f32, dh as f32);
        let mut paint = Paint::default();
        paint.set_anti_alias(true);
        paint.set_blend_mode(self.state.blend);
        paint.set_alpha_f(self.state.alpha);
        let sampling = match (self.state.smoothing, self.state.quality) {
            (false, _) => SamplingOptions::new(FilterMode::Nearest, MipmapMode::None),
            (true, Quality::Low) => SamplingOptions::new(FilterMode::Linear, MipmapMode::None),
            (true, Quality::Medium) => {
                SamplingOptions::new(FilterMode::Linear, MipmapMode::Nearest)
            }
            (true, Quality::High) => SamplingOptions::from(skia_safe::CubicResampler::mitchell()),
        };
        // A picture casts the state's shadow as a shape does, out of its own pixels.
        let shadow = self.shadow(&paint);
        let matrix = self.state.matrix;
        let canvas = self.canvas();
        canvas.save();
        canvas.concat(&matrix);
        for paint in shadow.iter().chain(picture.then_some(&paint)) {
            canvas.draw_image_rect_with_sampling_options(
                image,
                Some((&src, SrcRectConstraint::Fast)),
                dst,
                sampling,
                paint,
            );
        }
        canvas.restore();
    }
}

/// A canvas at least `pw` by `ph`, reusing `canvas` when it is already big enough. A surface
/// whose drawn region grows frame by frame would otherwise throw its raster away and allocate
/// another on almost every frame; growing with headroom and never shrinking makes that
/// logarithmic instead (measured at 3.9ms a frame before, `lab/gpuilab/README.md`). The
/// caller draws into the top-left and reads back what it drew ([`Canvas2d::pixels_premul_rect`]).
pub fn grow_for(canvas: Option<Canvas2d>, pw: i32, ph: i32, max: (i32, i32)) -> Canvas2d {
    let (pw, ph) = (pw.max(1), ph.max(1));
    // Half again past what is asked for, so a steady growth stops reallocating, but never
    // past the largest tile there could be: the headroom would then be raster nothing can
    // ever draw into.
    let grow = |c: i32, p: i32, max: i32| (c.max(p) * 3 / 2).clamp(p, max.max(p));
    if let Some(c) = canvas {
        let (cw, ch) = c.size();
        if cw >= pw && ch >= ph {
            return c;
        }
        return Canvas2d::new(grow(cw, pw, max.0), grow(ch, ph, max.1));
    }
    Canvas2d::new(grow(0, pw, max.0), grow(0, ph, max.1))
}

/// An image from RGBA bytes, `width * 4` a row. `premultiplied` says how the alpha was written:
/// a decoded asset is straight, a shader's output is premultiplied.
pub fn image_from_rgba(width: u32, height: u32, rgba: &[u8], premultiplied: bool) -> Option<Image> {
    if rgba.len() < (width * height * 4) as usize {
        return None;
    }
    let info = skia_safe::ImageInfo::new(
        (width as i32, height as i32),
        skia_safe::ColorType::RGBA8888,
        if premultiplied {
            skia_safe::AlphaType::Premul
        } else {
            skia_safe::AlphaType::Unpremul
        },
        None,
    );
    let data = skia_safe::Data::new_copy(rgba);
    skia_safe::images::raster_from_data(&info, data, (width * 4) as usize)
}

/// A canvas `[a, b, c, d, e, f]` as a Skia matrix.
fn matrix_of(m: [f64; 6]) -> Matrix {
    let [a, b, c, d, e, f] = m.map(|v| v as f32);
    Matrix::new_all(a, c, e, b, d, f, 0.0, 0.0, 1.0)
}

fn rgba(r: f64, g: f64, b: f64, a: f64) -> Color4f {
    Color4f::new(
        (r / 255.0).clamp(0.0, 1.0) as f32,
        (g / 255.0).clamp(0.0, 1.0) as f32,
        (b / 255.0).clamp(0.0, 1.0) as f32,
        a.clamp(0.0, 1.0) as f32,
    )
}

#[cfg(test)]
mod tests;
