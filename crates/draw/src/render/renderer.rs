//! The ink renderer, the only one: natively for a native app, and in every page through
//! `drawz`. [`draw_scene`] paints a scene's committed shapes, already resolved by
//! the scene (page-space transforms, frames composed, anchored ends placed); [`draw_live`]
//! the transient layer over them — drafts, selection, handles, rulers, pointers.
//!
//! Held to its own golden images (`render/golden.rs`).

use std::collections::HashMap;
use std::f64::consts::PI;

use crate::pointer::history::History;
use base64::Engine as _;
use drawz_canvas::canvas2d::{decode_image, fallbacks, same_image, Canvas2d, Image};
use drawz_canvas::paint::Paint;
use serde::Deserialize;

use crate::model::color::{opaque_of, with_opacity};
use crate::model::cuts::{in_cut, kept_spans, OutlineCut};
use crate::model::matrix::multiply;
use crate::model::shapes::{
    badge_of, band_of, border_of, corner_radius, counter_digit_size, counter_label, crop_of,
    dash_of, default_tail, finish_color_of, finish_of, finish_size_of, ink_of, lens_corner,
    lens_half, markers_of, multiplies, plate_of, ruler_unit, spot_is_ellipse, stamp_of,
    takes_finish, text_align_of, text_face_of, zoom_of, BandStyle, Bounds, Finish, Geometry, Ink,
    LineDash, Marker, Point, RulerUnit, SegmentCurve, Shape, ShapeType, StampGlyph, Style,
    TextPlate, Transform,
};
use crate::render::erase::{outline_slice, param_outline, segment_outline, ParamOutline};
use crate::render::freehand::{get_stroke, StrokeOptions};
use crate::render::geometry::{
    apply_transform, bounds, control_scale, curve_control, curve_via, is_curved, page_points,
    page_segment, picture_layout, scale_free, segment_is_degenerate, segment_mid_heading,
    segment_midpoint, segment_outward, End, PageSegment,
};
use crate::render::ground::{draw_ground, GroundPaint};
use crate::render::look::look;
use crate::render::measure::{
    align_indent, baseline_offset, font_size_of, line_runs, line_width, text_font, text_layout,
    text_layout_scale, TEXT_LINE_HEIGHT,
};
use crate::render::mosaic::{lens_edge, lens_path, MosaicPass, MosaicScratch, MosaicSource};
use crate::render::ruler::{
    logical_per, offered_units, ruler_flipped, ruler_frame, ruler_labels, ruler_metrics,
    ruler_scale, ruler_unit_label, ruler_unit_tag, RulerUnitTag, SourcePixels,
};
use crate::render::viewport::{to_screen, viewport_scale, Viewport};

/// Where a shape may be painted, in logical page coordinates. An empty list means the target
/// is covered outright.
pub type ShapeClip = Vec<ClipRect>;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct ClipRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The picture for one image shape, at the size it is painted: what `ImageCache.image`
/// answers on the TypeScript side. `None` while it is not decoded.
pub type Pictures<'a> = &'a mut dyn FnMut(&Geometry) -> Option<Image>;

/// Where an image shape's pixels come from, and each decoded once: `ImageCache` on the
/// TypeScript side, less its size budget and its lending (no native surface edits yet).
/// A picture is decoded whole, as the export's runtime there decodes it.
pub struct ImageCache {
    /// A blob hash to where its bytes are (a path or a `data:` URL), `None` where this
    /// machine does not hold it.
    pictures: Box<dyn Fn(&str) -> Option<String> + Send>,
    entries: HashMap<String, Option<Image>>,
}

impl ImageCache {
    pub fn new(pictures: impl Fn(&str) -> Option<String> + Send + 'static) -> Self {
        Self {
            pictures: Box::new(pictures),
            entries: HashMap::new(),
        }
    }

    /// The picture for one image shape: the blob where resolvable and decodable, else the
    /// shape's own `src`, the preview.
    pub fn image(&mut self, geometry: &Geometry) -> Option<Image> {
        if let Some(url) = geometry
            .blob
            .as_ref()
            .and_then(|b| (self.pictures)(&b.hash))
        {
            if let Some(shown) = self.decoded(&url) {
                return Some(shown);
            }
        }
        let src = geometry.src.clone()?;
        self.decoded(&src)
    }

    fn decoded(&mut self, src: &str) -> Option<Image> {
        self.entries
            .entry(src.to_string())
            .or_insert_with(|| decode(src))
            .clone()
    }
}

/// A `data:` URL's picture, or a file's. `None` for anything that does not decode.
pub fn decode(src: &str) -> Option<Image> {
    let bytes = if let Some(rest) = src.strip_prefix("data:") {
        let (meta, payload) = rest.split_once(',')?;
        if meta.ends_with(";base64") {
            base64::engine::general_purpose::STANDARD
                .decode(payload)
                .ok()?
        } else {
            payload.as_bytes().to_vec()
        }
    } else {
        std::fs::read(src).ok()?
    };
    decode_image(&bytes)
}

/// Where a shape may paint, or `None` for anywhere.
pub type ClipOf<'a> = &'a dyn Fn(&Shape) -> Option<ShapeClip>;

/// How a paint went, for a surface deciding whether it may keep what was painted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Painted {
    /// Everything was drawn: no picture it asked for was missing, and no text was set in a
    /// face still loading.
    pub whole: bool,
    /// A mosaic or a lens asked the surface for its backdrop, which can change with no change
    /// to the scene. A surface whose backdrop says when it changes may keep the paint anyway.
    pub read_backdrop: bool,
}

impl Painted {
    /// What the same scene paints again, so a surface may keep it.
    pub fn settled(self) -> bool {
        self.whole && !self.read_backdrop
    }
}

/// Clear the canvas and paint every committed shape in order.
///
/// `mosaic` is the backdrop to pixelate, or [`MosaicSource::Punch`]. `clip_of` says a
/// shape's target is partly hidden, so ink attached to a window obeys that window's
/// occlusion. `scratch` is for a surface calling this every frame.
#[allow(clippy::too_many_arguments)]
pub fn draw_scene<'a>(
    ctx: &mut Canvas2d,
    v: &Viewport,
    shapes: &[Shape],
    mut images: Option<Pictures>,
    mosaic: MosaicSource<'a>,
    clip_of: Option<ClipOf>,
    scratch: Option<&'a mut MosaicScratch>,
    ground: Option<GroundPaint>,
) -> Painted {
    let mut pass = MosaicPass::new(mosaic, scratch);
    let whole = painted_whole(&mut images, |images| {
        paint_scene(ctx, v, shapes, images, &mut pass, clip_of, ground)
    });
    Painted {
        whole,
        read_backdrop: pass.read_backdrop(),
    }
}

/// What `paint` paints with `images`, and whether it drew all of it: no picture it asked for
/// missing, and no text set in a face still loading. What fell short is painted again once
/// the rest arrives, so nothing of it may be kept.
fn painted_whole(images: &mut Option<Pictures>, paint: impl FnOnce(&mut Option<Pictures>)) -> bool {
    let fell = fallbacks();
    let mut missed = false;
    let mut watched = |g: &Geometry| {
        let picture = images.as_mut().and_then(|pictures| pictures(g));
        missed |= picture.is_none();
        picture
    };
    paint(&mut Some(&mut watched));
    !missed && fallbacks() == fell
}

fn paint_scene(
    ctx: &mut Canvas2d,
    v: &Viewport,
    shapes: &[Shape],
    images: &mut Option<Pictures>,
    pass: &mut MosaicPass,
    clip_of: Option<ClipOf>,
    ground: Option<GroundPaint>,
) {
    let (x, y, w, h) = ctx.extent();
    ctx.clear_rect(x, y, w, h);
    // The ground's colour is part of the picture, but it goes under the marks only once they
    // are all painted (behind them): what a mosaic or a lens reads back off the canvas is the
    // ink alone, and it lays the colour under that itself, never the pattern's guides.
    pass.paper = ground.as_ref().and_then(|g| g.ground.color.clone());
    // Every spotlight opens the one dim, painted where the first of them falls in the order.
    let spots: Vec<&Shape> = shapes
        .iter()
        .filter(|s| {
            s.kind == ShapeType::Spotlight
                && clip_of.and_then(|f| f(s)).is_none_or(|c| !c.is_empty())
        })
        .collect();
    // Where ink has been painted so far, so a mosaic or a lens reads the canvas back only
    // when there may be some under it. A dim covers everything.
    let mut inked: Vec<Bounds> = Vec::new();
    let mut dimmed = false;
    for shape in shapes {
        if shape.kind == ShapeType::Spotlight {
            if spots
                .first()
                .is_some_and(|first| std::ptr::eq(*first, shape))
            {
                draw_spotlights(ctx, v, &spots);
                dimmed = true;
            }
            continue;
        }
        if matches!(shape.kind, ShapeType::Mosaic | ShapeType::Magnifier) || multiplies(shape) {
            // A lens reads from a point away from its own box, so any ink at all may be it.
            pass.ink_under = dimmed
                || match shape.kind {
                    ShapeType::Mosaic | ShapeType::Stroke | ShapeType::Highlight => {
                        let b = reach(shape);
                        inked.iter().any(|i| overlaps(i, &b))
                    }
                    _ => !inked.is_empty(),
                };
        }
        inked.push(reach(shape));
        let clip = clip_of.and_then(|f| f(shape));
        let Some(clip) = clip else {
            draw_shape(ctx, v, shape, pass, images);
            continue;
        };
        // Fully covered: skipped rather than clipped to an empty path.
        if clip.is_empty() {
            continue;
        }
        ctx.save();
        ctx.begin_path();
        let scale = viewport_scale(v);
        for r in &clip {
            let (ox, oy) = to_screen(v, r.x, r.y);
            ctx.rect(ox, oy, r.w * scale, r.h * scale);
        }
        ctx.clip(None);
        draw_shape(ctx, v, shape, pass, images);
        ctx.restore();
    }
    if let Some(ground) = ground {
        draw_ground(ctx, v, ground);
    }
}

/// How far a shape's paint may reach on the page: its box, grown by its stroke and the most
/// a finish casts. Generous, since it only decides whether a mosaic reads the canvas.
pub(crate) fn reach(shape: &Shape) -> Bounds {
    let b = bounds(shape);
    let grow = shape.style.size * 2.0 + REACH_SLACK;
    Bounds {
        min_x: b.min_x - grow,
        min_y: b.min_y - grow,
        max_x: b.max_x + grow,
        max_y: b.max_y + grow,
    }
}

/// Logical units past a shape's box its paint may land: a finish's furthest cast, writing's
/// overhang and a callout's tail with room to spare.
const REACH_SLACK: f64 = 160.0;

pub(crate) fn overlaps(a: &Bounds, b: &Bounds) -> bool {
    a.min_x <= b.max_x && b.min_x <= a.max_x && a.min_y <= b.max_y && b.min_y <= a.max_y
}

/// Whether `shape`'s finish is laid from a layer of its pixels. Text outlines itself in
/// strokes, which stay sharp and cost no layer.
pub(crate) fn layered_finish(shape: &Shape) -> bool {
    let finish = finish_of(&shape.style);
    finish != Finish::None
        && takes_finish(shape.kind)
        && !(finish == Finish::Outline && shape.kind == ShapeType::Text)
}

pub(crate) fn draw_shape(
    ctx: &mut Canvas2d,
    v: &Viewport,
    shape: &Shape,
    mosaic: &mut MosaicPass,
    images: &mut Option<Pictures>,
) {
    if layered_finish(shape) {
        // No layer is nothing of it on the canvas.
        if let Some(laid) = finished(ctx, v, shape, mosaic, images) {
            laid.lay(ctx);
        }
        return;
    }
    if multiplies(shape) {
        multiply_onto(ctx, v, shape, mosaic);
        return;
    }
    paint_shape(ctx, v, shape, mosaic, images);
}

/// Lay a marker multiplied with what is under it. Where that is more than the canvas's own ink
/// (the picture the page shows through it, a ground painted behind it later) the canvas cannot
/// composite with it, so the colours it comes to are worked out here and laid opaque.
fn multiply_onto(ctx: &mut Canvas2d, v: &Viewport, shape: &Shape, mosaic: &mut MosaicPass) {
    let user = ctx.get_transform();
    let area = marker_area(ctx, v, shape);
    let under = area.and_then(|area| mosaic.behind(ctx, area));
    let (Some([x, y, w, h]), Some(under)) = (area, under) else {
        ctx.save();
        ctx.set_composite("multiply");
        paint_shape(ctx, v, shape, mosaic, &mut None);
        ctx.restore();
        return;
    };
    let shift = [1.0, 0.0, 0.0, 1.0, -x, -y];
    let mut mask = Canvas2d::new(w as i32, h as i32);
    mask.set_transform(multiply(&shift, &user));
    let mut solid = shape.clone();
    solid.style.color = opaque_of(&shape.style.color);
    paint_shape(&mut mask, v, &solid, mosaic, &mut None);
    let mask = mask.snapshot();

    let mut layer = Canvas2d::new(w as i32, h as i32);
    layer.draw_image(&under, 0.0, 0.0, w, h, 0.0, 0.0, w, h);
    layer.set_composite("multiply");
    // A line under or round the words is drawn at the ink's hue in full.
    let line = shape.kind == ShapeType::Highlight && band_of(&shape.style) != BandStyle::Marker;
    layer.set_fill_color(if line {
        &solid.style.color
    } else {
        &shape.style.color
    });
    layer.fill_rect(0.0, 0.0, w, h);
    layer.set_composite("destination-in");
    layer.draw_image(&mask, 0.0, 0.0, w, h, 0.0, 0.0, w, h);
    let image = layer.snapshot();

    ctx.save();
    ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    ctx.draw_image(&image, 0.0, 0.0, w, h, x, y, w, h);
    ctx.restore();
}

/// The whole device pixels of `ctx` a marker may paint, `[x, y, w, h]`; `None` for none.
fn marker_area(ctx: &Canvas2d, v: &Viewport, shape: &Shape) -> Option<[f64; 4]> {
    let user = ctx.get_transform();
    let b = bounds(shape);
    let grow = shape.style.size + 2.0;
    let corners = [
        (b.min_x - grow, b.min_y - grow),
        (b.max_x + grow, b.min_y - grow),
        (b.max_x + grow, b.max_y + grow),
        (b.min_x - grow, b.max_y + grow),
    ]
    .map(|(x, y)| {
        let (sx, sy) = to_screen(v, x, y);
        (
            user[0] * sx + user[2] * sy + user[4],
            user[1] * sx + user[3] * sy + user[5],
        )
    });
    let (ex, ey, ew, eh) = ctx.extent();
    let low = |pick: fn(&(f64, f64)) -> f64, from: f64| {
        corners
            .iter()
            .map(pick)
            .fold(f64::INFINITY, f64::min)
            .max(from)
            .floor()
    };
    let high = |pick: fn(&(f64, f64)) -> f64, to: f64| {
        corners
            .iter()
            .map(pick)
            .fold(f64::NEG_INFINITY, f64::max)
            .min(to)
            .ceil()
    };
    let (x0, y0) = (low(|p| p.0, ex), low(|p| p.1, ey));
    let (x1, y1) = (high(|p| p.0, ex + ew), high(|p| p.1, ey + eh));
    (x1 > x0 && y1 > y0).then_some([x0, y0, x1 - x0, y1 - y0])
}

/// How far a soft shadow of `blur` drops: 3 for every 10 it blurs. Divided last, so the
/// default's 10 drops exactly 3.
fn soft_drop(blur: f64) -> f64 {
    blur * 3.0 / 10.0
}

/// How far a finish of `size` reaches past the mark, in logical units.
fn finish_reach(finish: Finish, size: f64) -> f64 {
    match finish {
        Finish::Soft => soft_drop(size) + size * 2.0,
        _ => size,
    }
}

/// Where a finished shape is painted first: a layer over its box, `x`, `y` its device
/// origin on the target, `unit` device pixels a logical unit.
struct Layer {
    canvas: Canvas2d,
    x: f64,
    y: f64,
    unit: f64,
}

/// A layer of its own over a finished shape's box, set up so the shape paints into it where
/// it would have painted onto `ctx`.
fn finish_layer(ctx: &Canvas2d, v: &Viewport, shape: &Shape) -> Option<Layer> {
    let user = ctx.get_transform();
    let unit = viewport_scale(v) * user[0].hypot(user[1]);
    let reach = finish_reach(finish_of(&shape.style), finish_size_of(&shape.style)) * unit;
    // Room for what is painted past the shape's box: an arrow's head, a halo, a plate.
    let pad =
        (shape.style.size * 4.0 + shape.style.font_size.unwrap_or(0.0) * 0.5 + 8.0) * unit + reach;
    let b = bounds(shape);
    let corners = [
        (b.min_x, b.min_y),
        (b.max_x, b.min_y),
        (b.max_x, b.max_y),
        (b.min_x, b.max_y),
    ]
    .map(|(x, y)| {
        let (sx, sy) = to_screen(v, x, y);
        (
            user[0] * sx + user[2] * sy + user[4],
            user[1] * sx + user[3] * sy + user[5],
        )
    });
    let fold = |f: fn(f64, f64) -> f64, start: f64, pick: fn(&(f64, f64)) -> f64| {
        corners.iter().map(pick).fold(start, f)
    };
    let (w, h) = ctx.size();
    // Kept a reach past the canvas too: what lies just off it still casts onto it.
    let off = reach.ceil();
    let x0 = (fold(f64::min, f64::INFINITY, |p| p.0) - pad)
        .floor()
        .max(-off);
    let y0 = (fold(f64::min, f64::INFINITY, |p| p.1) - pad)
        .floor()
        .max(-off);
    let x1 = (fold(f64::max, f64::NEG_INFINITY, |p| p.0) + pad)
        .ceil()
        .min(w as f64 + off);
    let y1 = (fold(f64::max, f64::NEG_INFINITY, |p| p.1) + pad)
        .ceil()
        .min(h as f64 + off);
    if !(x1 > x0 && y1 > y0) {
        return None;
    }
    let mut layer = Canvas2d::new((x1 - x0) as i32, (y1 - y0) as i32);
    layer.set_transform([
        user[0],
        user[1],
        user[2],
        user[3],
        user[4] - x0,
        user[5] - y0,
    ]);
    Some(Layer {
        canvas: layer,
        x: x0,
        y: y0,
        unit,
    })
}

/// A finished mark as it is laid: its layer's pixels, the white edge grown out of them or the
/// shadow they cast, and where each goes on the target, in its device pixels.
#[derive(Clone)]
pub(crate) struct Laid {
    pub image: Image,
    pub at: (f64, f64),
    pub under: Option<(Image, (f64, f64))>,
}

impl Laid {
    /// What its pixels take.
    fn bytes(&self) -> usize {
        let size =
            |image: &Image| image.width().max(0) as usize * image.height().max(0) as usize * 4;
        size(&self.image) + self.under.as_ref().map_or(0, |(image, _)| size(image))
    }

    /// Down on `ctx`: what goes under first, then the mark.
    pub(crate) fn lay(&self, ctx: &mut Canvas2d) {
        ctx.save();
        ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let under = self.under.iter().map(|(image, at)| (image, *at));
        for (image, (x, y)) in under.chain([(&self.image, self.at)]) {
            let (w, h) = (f64::from(image.width()), f64::from(image.height()));
            ctx.draw_image(image, 0.0, 0.0, w, h, x, y, w, h);
        }
        ctx.restore();
    }
}

/// What a finished mark was laid from: the mark, the target's transform and size, and the
/// viewport.
type LaidKey = (Shape, [f64; 6], (i32, i32), Viewport);

/// Finished marks as last laid, the most recent last. Growing an edge or blurring a shadow is
/// many times a mark's own paint, and the editor's preview paints every mark again whenever one
/// moves; a mark laid again from here is the same pixels.
static LAID: std::sync::Mutex<Vec<(LaidKey, Option<Image>, Laid)>> =
    std::sync::Mutex::new(Vec::new());

/// The pixels [`LAID`] keeps, in bytes. A budget rather than a count: the editor paints every
/// mark on its picture and again on its map, so a count let 33 marks push each other out on
/// every paint, while a few marks the size of the screen held hundreds of megabytes.
const LAID_BUDGET: usize = 96 * 1024 * 1024;

/// `shape` finished on `ctx`: kept from the last time it was laid there, or made now. `None`
/// when none of it is on the canvas.
pub(crate) fn finished(
    ctx: &Canvas2d,
    v: &Viewport,
    shape: &Shape,
    mosaic: &mut MosaicPass,
    images: &mut Option<Pictures>,
) -> Option<Laid> {
    let key: LaidKey = (shape.clone(), ctx.get_transform(), ctx.size(), *v);
    // What it is painted from besides: a picture's pixels, which arrive, or are swapped for
    // the whole picture, with no change to the shape.
    let picture = match shape.kind {
        ShapeType::Image => images
            .as_mut()
            .and_then(|pictures| pictures(&shape.geometry)),
        _ => None,
    };
    let same = |was: &Option<Image>| match (was, &picture) {
        (Some(a), Some(b)) => same_image(a, b),
        (a, b) => a.is_none() && b.is_none(),
    };
    {
        let mut kept = LAID.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(i) = kept
            .iter()
            .position(|(was, from, _)| *was == key && same(from))
        {
            let entry = kept.remove(i);
            let laid = entry.2.clone();
            kept.push(entry);
            return Some(laid);
        }
    }
    let mut layer = finish_layer(ctx, v, shape)?;
    #[cfg(test)]
    tests::LAYERS_MADE.with(|n| n.set(n.get() + 1));
    let whole = painted_whole(images, |images| {
        paint_shape(&mut layer.canvas, v, shape, mosaic, images)
    });
    let laid = laid(layer, &shape.style);
    // Laid all the same, but kept only once it is all there: a picture painted before it
    // decoded, or text before its face loaded, would be laid from here ever after.
    if !whole {
        return Some(laid);
    }
    let mut kept = LAID.lock().unwrap_or_else(|e| e.into_inner());
    kept.push((key, picture, laid.clone()));
    // The oldest go first, never the newest: a mark over the whole budget is still kept.
    let mut held: usize = kept.iter().map(|(_, _, l)| l.bytes()).sum();
    while held > LAID_BUDGET && kept.len() > 1 {
        held -= kept.remove(0).2.bytes();
    }
    Some(laid)
}

/// A finished shape's layer made ready to lay, as `style`'s finish says: on an edge grown out
/// of its pixels, or over the shadow it casts, drawn on its own as a canvas casts it.
fn laid(layer: Layer, style: &Style) -> Laid {
    let Layer {
        canvas: mut layer,
        x,
        y,
        unit,
    } = layer;
    let (w, h) = layer.size();
    let image = layer.snapshot();
    let (ink, size) = (finish_ink(style), finish_size_of(style));
    if matches!(finish_of(style), Finish::Sticker | Finish::Outline) {
        let r = (size * unit).round().max(1.0) as i32;
        let edge = grown(&image, r, ink);
        return Laid {
            image,
            at: (x, y),
            under: Some((edge, (x, y))),
        };
    }
    let (dx, dy, blur) = shadow_cast(style, unit);
    // Room for all of the shadow: its drop and the reach of its blur, three sigmas.
    let pad = (dx.abs() + dy.abs() + (blur / 2.0 * 3.0).ceil() + 1.0) as i32;
    let mut cast = Canvas2d::new(w + pad * 2, h + pad * 2);
    cast.set_shadow_color(ink);
    cast.set_shadow_offset_x(dx);
    cast.set_shadow_offset_y(dy);
    cast.set_shadow_blur(blur);
    let (fw, fh, p) = (f64::from(w), f64::from(h), f64::from(pad));
    cast.draw_image_shadow(&image, 0.0, 0.0, fw, fh, p, p, fw, fh);
    Laid {
        image,
        at: (x, y),
        under: Some((cast.snapshot(), (x - p, y - p))),
    }
}

/// A shadow's offset and blur in device pixels, `unit` of them a logical unit: a hard one
/// drops down and right unblurred, a soft one straight down.
fn shadow_cast(style: &Style, unit: f64) -> (f64, f64, f64) {
    let size = finish_size_of(style);
    if finish_of(style) == Finish::Shadow {
        let drop = (size * unit).round();
        return (drop, drop, 0.0);
    }
    (0.0, (soft_drop(size) * unit).round(), size * unit)
}

/// The eight ways a sticker edge is grown, as unit steps.
const GROW: [(f64, f64); 8] = [
    (1.0, 0.0),
    (-1.0, 0.0),
    (0.0, 1.0),
    (0.0, -1.0),
    (
        std::f64::consts::FRAC_1_SQRT_2,
        std::f64::consts::FRAC_1_SQRT_2,
    ),
    (
        -std::f64::consts::FRAC_1_SQRT_2,
        std::f64::consts::FRAC_1_SQRT_2,
    ),
    (
        std::f64::consts::FRAC_1_SQRT_2,
        -std::f64::consts::FRAC_1_SQRT_2,
    ),
    (
        -std::f64::consts::FRAC_1_SQRT_2,
        -std::f64::consts::FRAC_1_SQRT_2,
    ),
];

/// A layer's pixels grown outward by `r` device pixels and turned `ink`, in passes of 1, 2,
/// 4 and so on, each laying the last down at its eight neighbours.
fn grown(layer: &Image, r: i32, ink: &str) -> Image {
    let (w, h) = (layer.width(), layer.height());
    let (fw, fh) = (w as f64, h as f64);
    let mut from = layer.clone();
    let mut done = 0;
    let mut step = 1;
    let mut last = Canvas2d::new(w, h);
    while done < r {
        let s = step.min(r - done);
        let mut to = Canvas2d::new(w, h);
        to.draw_image(&from, 0.0, 0.0, fw, fh, 0.0, 0.0, fw, fh);
        for (dx, dy) in GROW {
            let (ox, oy) = ((dx * s as f64).round(), (dy * s as f64).round());
            to.draw_image(&from, 0.0, 0.0, fw, fh, ox, oy, fw, fh);
        }
        from = to.snapshot();
        last = to;
        done += s;
        step *= 2;
    }
    last.set_composite("source-in");
    last.set_fill_color(ink);
    last.fill_rect(0.0, 0.0, fw, fh);
    last.snapshot()
}

pub(crate) fn paint_shape<P: Paint>(
    ctx: &mut P,
    v: &Viewport,
    shape: &Shape,
    mosaic: &mut MosaicPass,
    images: &mut Option<Pictures>,
) {
    let g = &shape.geometry;
    ctx.save();
    match shape.kind {
        ShapeType::Mosaic => {
            if let Some(ctx) = ctx.raster() {
                mosaic.draw(ctx, v, shape);
            }
        }
        ShapeType::Stroke => {
            // `last`: the stroke is committed, so the end tapers instead of a pen-up dot.
            let pts = page_stroke_points(shape);
            let ink = ink_of(&shape.style);
            draw_freehand(
                ctx,
                v,
                &pts,
                &shape.style.color,
                shape.style.size,
                true,
                ink,
            );
        }
        ShapeType::Arrow => {
            if let Some(seg) = page_segment(shape) {
                draw_segment(ctx, v, &seg, shape);
            }
        }
        ShapeType::Highlight => {
            apply_shape_transform(ctx, v, &shape.transform);
            draw_band(ctx, g.w, g.h, &shape.style.color, band_of(&shape.style));
        }
        ShapeType::Rect => {
            let rounded = corner_radius(&shape.style) > 0.0;
            if let (Some(fill), true) = (&shape.style.fill, rounded) {
                // Rounded, the fill is the outline's own walk, so the two meet at every corner.
                if let Some(o) = param_outline(shape) {
                    trace_path(ctx, v, &o.pts[..o.pts.len() - 1], true);
                    ctx.set_fill_color(fill);
                    ctx.fill(None);
                }
            } else if let Some(fill) = &shape.style.fill {
                ctx.save();
                apply_shape_transform(ctx, v, &shape.transform);
                ctx.set_fill_color(fill);
                ctx.fill_rect(0.0, 0.0, g.w, g.h);
                ctx.restore();
            }
            stroke_shape_outline(ctx, v, shape);
        }
        ShapeType::Ellipse => {
            if let Some(fill) = &shape.style.fill {
                ctx.save();
                apply_shape_transform(ctx, v, &shape.transform);
                ctx.begin_path();
                ctx.ellipse(
                    g.w / 2.0,
                    g.h / 2.0,
                    g.w.abs() / 2.0,
                    g.h.abs() / 2.0,
                    0.0,
                    0.0,
                    std::f64::consts::TAU,
                );
                ctx.set_fill_color(fill);
                ctx.fill(None);
                ctx.restore();
            }
            stroke_shape_outline(ctx, v, shape);
        }
        ShapeType::Text => {
            let layout = text_layout(ctx, shape);
            let size = layout.font_size;
            let face = text_face_of(&shape.style);
            let align = text_align_of(&shape.style);
            let plate = plate_of(&shape.style);
            apply_shape_transform(ctx, v, &layout.pose);
            if plate == TextPlate::Bubble {
                // The tail is kept in the node's own space, carried into the layout frame.
                let tail = g
                    .tail
                    .unwrap_or_else(|| default_tail(font_size_of(shape), g.h));
                let fx = if g.w != 0.0 { layout.w / g.w } else { 1.0 };
                let fy = if g.h != 0.0 { layout.h / g.h } else { 1.0 };
                let tip = Point::new(tail.x * fx, tail.y * fy);
                let ground = secondary_of(&shape.style, "#111111");
                draw_bubble(
                    ctx,
                    layout.w,
                    layout.h,
                    size,
                    &shape.style.color,
                    ground,
                    tip,
                );
            } else if plate != TextPlate::None {
                let ground = secondary_of(&shape.style, "#111111");
                draw_plate(
                    ctx,
                    layout.w,
                    layout.h,
                    size,
                    &shape.style.color,
                    ground,
                    plate,
                );
            }
            ctx.set_font(&text_font(size, face));
            ctx.set_text_baseline("alphabetic");
            // The editor lays out at the painted size, so that is the size the baseline is
            // asked about; one unit of this frame is that many of its pixels.
            let unit = viewport_scale(v) * text_layout_scale(&layout.pose);
            let first = baseline_offset(ctx, size, unit, face);
            // The outline finish, drawn as strokes round the glyphs rather than grown out
            // of a layer's pixels: half of each stroke is under the fill, so it is twice
            // the finish's reach.
            let outlined = finish_of(&shape.style) == Finish::Outline;
            ctx.set_stroke_color(finish_ink(&shape.style));
            ctx.set_line_width(finish_size_of(&shape.style) * 2.0);
            ctx.set_line_join("round");
            ctx.set_miter_limit(2.0);
            ctx.set_fill_color(&shape.style.color);
            let text = g.text.as_deref().unwrap_or("");
            for (i, line) in text.split('\n').enumerate() {
                if line.is_empty() {
                    continue;
                }
                let y = first + i as f64 * size * TEXT_LINE_HEIGHT;
                let x = align_indent(layout.w - line_width(line, |s| ctx.measure_text(s)), align);
                let runs = line_runs(line, |s| ctx.measure_text(s));
                if outlined {
                    for run in &runs {
                        ctx.stroke_text(run.text, x + run.x, y);
                    }
                }
                for run in &runs {
                    ctx.fill_text(run.text, x + run.x, y);
                }
            }
        }
        ShapeType::Image => {
            if let Some(img) = images.as_mut().and_then(|pictures| pictures(g)) {
                let (iw, ih) = (img.width() as f64, img.height() as f64);
                let natural = (iw > 0.0 && ih > 0.0).then_some((iw, ih));
                let (pose, bx) = picture_layout(shape, natural);
                // The part of the picture kept, in its own pixels: the box shows that alone.
                let c = crop_of(g);
                let (cx, cy, cw, ch) = (c.x * iw, c.y * ih, c.w * iw, c.h * ih);
                apply_shape_transform(ctx, v, &pose);
                // Corners and frame are page units, laid out in the picture's frame with its
                // scale taken out, so a stretched picture keeps round corners and an even frame.
                let (_, sx, sy) = scale_free(&pose);
                let (px, py, pw, ph) = (bx.x * sx, bx.y * sy, bx.w * sx, bx.h * sy);
                let r = corner_radius(&shape.style).min(pw / 2.0).min(ph / 2.0);
                let frame = border_of(&shape.style);
                if r > 0.0 {
                    ctx.save();
                    ctx.scale(1.0 / sx, 1.0 / sy);
                    ctx.begin_path();
                    ctx.round_rect(px, py, pw, ph, r);
                    ctx.scale(sx, sy);
                    ctx.clip(None);
                    ctx.draw_image(&img, cx, cy, cw, ch, bx.x, bx.y, bx.w, bx.h);
                    ctx.restore();
                } else {
                    ctx.draw_image(&img, cx, cy, cw, ch, bx.x, bx.y, bx.w, bx.h);
                }
                if frame > 0.0 {
                    // Inside the picture's edge, so a frame never makes it bigger than its box.
                    let half = frame.min(pw).min(ph) / 2.0;
                    let (fx, fy, fw, fh) = (px + half, py + half, pw - half * 2.0, ph - half * 2.0);
                    ctx.scale(1.0 / sx, 1.0 / sy);
                    ctx.begin_path();
                    // Square corners stay mitred: a round rect of no radius rounds its joins.
                    if r > half {
                        ctx.round_rect(fx, fy, fw, fh, r - half);
                    } else {
                        ctx.rect(fx, fy, fw, fh);
                    }
                    ctx.set_stroke_color(&shape.style.color);
                    ctx.set_line_width(half * 2.0);
                    ctx.stroke();
                }
            }
        }
        // Painted from the live layer instead: a ruler's markings need the unit scale.
        ShapeType::Ruler => {}
        ShapeType::Spotlight => {
            if let Some(ctx) = ctx.raster() {
                draw_spotlights(ctx, v, &[shape]);
            }
        }
        ShapeType::Stamp => {
            apply_shape_transform(ctx, v, &shape.transform);
            draw_stamp(
                ctx,
                g.r.unwrap_or(0.0) * 2.0,
                &shape.style.color,
                secondary_of(&shape.style, "#111111"),
                stamp_of(&shape.style),
            );
        }
        ShapeType::Magnifier => {
            if let Some(Lens {
                pa,
                pb,
                bx,
                by,
                zoom,
                corner,
            }) = magnifier_lens(shape, v)
            {
                let small = corner.map(|c| c / zoom);
                // A rim of nothing is no rim: a canvas keeps the last width for a zero one.
                let rim = shape.style.size > 0.0;
                ctx.set_stroke_color(&shape.style.color);
                ctx.set_line_width(shape.style.size * viewport_scale(v));
                // The line back runs edge to edge, never across what either shows.
                let d = (pb.0 - pa.0).hypot(pb.1 - pa.1);
                let (ux, uy) = if d > 0.0 {
                    ((pb.0 - pa.0) / d, (pb.1 - pa.1) / d)
                } else {
                    (0.0, 0.0)
                };
                let near = if d > 0.0 {
                    lens_edge(bx / zoom, by / zoom, ux, uy, small)
                } else {
                    0.0
                };
                let far = if d > 0.0 {
                    lens_edge(bx, by, ux, uy, corner)
                } else {
                    0.0
                };
                // First, so the lens enlarges what is under the magnifier and not its own rim.
                if let Some(ctx) = ctx.raster() {
                    mosaic.magnify(ctx, pa, pb, (bx, by), zoom, corner);
                }
                if rim && d > near + far {
                    ctx.begin_path();
                    ctx.move_to(pa.0 + ux * near, pa.1 + uy * near);
                    ctx.line_to(pb.0 - ux * far, pb.1 - uy * far);
                    ctx.stroke();
                }
                if rim {
                    ctx.begin_path();
                    lens_path(ctx, pa, bx / zoom, by / zoom, small);
                    ctx.stroke();
                }
                if rim {
                    ctx.begin_path();
                    lens_path(ctx, pb, bx, by, corner);
                    ctx.stroke();
                }
            }
        }
        ShapeType::Counter => {
            let r = g.r.unwrap_or(0.0);
            let badge = badge_of(&shape.style);
            let ink = &shape.style.color;
            // What a label on the ink reads against.
            let contrast = secondary_of(&shape.style, "#111111");
            apply_shape_transform(ctx, v, &shape.transform);
            ctx.begin_path();
            if badge.square {
                ctx.round_rect(0.0, 0.0, r * 2.0, r * 2.0, r * BADGE_SQUARE_ROUND);
            } else {
                ctx.arc(r, r, r, 0.0, std::f64::consts::TAU);
            }
            if badge.outline {
                // A ring of ink round a ground the label reads against.
                ctx.set_fill_color(contrast);
                ctx.fill(None);
                ctx.save();
                ctx.clip(None);
                ctx.set_stroke_color(ink);
                ctx.set_line_width(r * BADGE_RING * 2.0);
                ctx.stroke();
                ctx.restore();
            } else {
                ctx.set_fill_color(ink);
                ctx.fill(None);
            }
            ctx.set_fill_color(if badge.outline { ink } else { contrast });
            ctx.set_font(&format!("bold {}px {}", counter_digit_size(r), look().sans));
            ctx.set_text_align("center");
            // Centred on the glyph box via its actual bounds, whatever the font's padding.
            ctx.set_text_baseline("alphabetic");
            let label = counter_label(g.n.unwrap_or(0.0), badge.letters);
            let m = ctx.measure_text_metrics(&label);
            let baseline = r + (m.actual_ascent - m.actual_descent) / 2.0;
            ctx.fill_text(&label, r, baseline);
        }
    }
    ctx.restore();
}

/// A magnifier's two ends on the target, `pa` the detail and `pb` the lens, the lens's
/// half-size there, how much it enlarges, and its corner radius where it is not an ellipse.
pub(crate) struct Lens {
    pub pa: (f64, f64),
    pub pb: (f64, f64),
    pub bx: f64,
    pub by: f64,
    pub zoom: f64,
    pub corner: Option<f64>,
}

pub(crate) fn magnifier_lens(shape: &Shape, v: &Viewport) -> Option<Lens> {
    let pts = page_points(shape);
    let (a, b) = (pts.first()?, pts.get(1)?);
    let t = &shape.transform;
    let sx = t[0].hypot(t[1]);
    let sx = if sx > 0.0 { sx } else { 1.0 };
    let (hx, hy) = lens_half(shape);
    Some(Lens {
        pa: to_screen(v, a.x, a.y),
        pb: to_screen(v, b.x, b.y),
        bx: hx * sx * viewport_scale(v),
        by: hy * sx * viewport_scale(v),
        zoom: zoom_of(&shape.style),
        corner: lens_corner(shape).map(|c| c * sx * viewport_scale(v)),
    })
}

/// Feed `viewport ∘ shapeTransform` to the canvas matrix. Call inside `save()/restore()`.
pub(crate) fn apply_shape_transform<P: Paint>(ctx: &mut P, v: &Viewport, t: &Transform) {
    ctx.transform(multiply(v, t));
}

/// A box shape's outline, stroked in page space rather than under the shape's own matrix,
/// so the pen has one width however the shape is stretched.
fn stroke_shape_outline<P: Paint>(ctx: &mut P, v: &Viewport, shape: &Shape) {
    let Some(o) = param_outline(shape).filter(|o| o.pts.len() >= 2) else {
        return;
    };
    ctx.set_stroke_color(&shape.style.color);
    let width = shape.style.size * viewport_scale(v);
    ctx.set_line_width(width);
    set_dash(ctx, dash_of(&shape.style), width);
    let cuts: &[OutlineCut] = shape.geometry.cuts.as_deref().unwrap_or(&[]);
    if cuts.is_empty() {
        // The walk repeats its first point to close; `closePath` mitres that corner instead.
        trace_path(ctx, v, &o.pts[..o.pts.len() - 1], true);
        ctx.stroke();
        return;
    }
    ctx.set_line_cap("butt");
    for [u0, u1] in kept_spans(cuts) {
        trace_path(ctx, v, &outline_slice(&o, u0, u1), false);
        ctx.stroke();
    }
}

/// Lay a page-space polyline into the canvas path, in screen pixels.
fn trace_path<P: Paint>(ctx: &mut P, v: &Viewport, pts: &[Point], close: bool) {
    ctx.begin_path();
    for (i, pt) in pts.iter().enumerate() {
        let (x, y) = to_screen(v, pt.x, pt.y);
        if i == 0 {
            ctx.move_to(x, y);
        } else {
            ctx.line_to(x, y);
        }
    }
    if close {
        ctx.close_path();
    }
}

/// Lay a dash on what is stroked next, `w` the line's width in pixels: dashes two widths
/// long, or dots two widths apart, each capped round.
fn set_dash<P: Paint>(ctx: &mut P, dash: LineDash, w: f64) {
    match dash {
        LineDash::Solid => {}
        LineDash::Dashed => {
            ctx.set_line_cap("round");
            ctx.set_line_dash(&[w * 2.0, w * 2.0]);
        }
        LineDash::Dotted => {
            ctx.set_line_cap("round");
            ctx.set_line_dash(&[0.0, w * 2.0]);
        }
    }
}

/// How far a text plate reaches past the writing, as a share of the font size, across and
/// down; and how round a pill's corners are, held to half its height.
const PLATE_PAD_X: f64 = 0.35;
const PLATE_PAD_Y: f64 = 0.08;
const PLATE_ROUND: f64 = 0.6;
/// An outline plate's line, as a share of the font size.
const PLATE_LINE: f64 = 0.08;

/// How wide a callout's tail is where it leaves the bubble, as a share of the font size.
const BUBBLE_BASE: f64 = 0.45;

/// A callout's speech bubble in the text's layout frame, with a tail spliced into the side
/// facing `tip`.
fn draw_bubble<P: Paint>(
    ctx: &mut P,
    w: f64,
    h: f64,
    size: f64,
    ink: &str,
    ground: &str,
    tip: Point,
) {
    use std::f64::consts::{FRAC_PI_2, PI};
    let x0 = -size * PLATE_PAD_X;
    let y0 = -size * PLATE_PAD_Y;
    let x1 = w - x0;
    let y1 = h - y0;
    let r = (size * PLATE_ROUND)
        .min((y1 - y0) / 2.0)
        .min((x1 - x0) / 2.0);
    let tail = bubble_tail([x0, y0, x1, y1], r, tip, size * BUBBLE_BASE);
    let splice = |ctx: &mut P, side: u8, on: &dyn Fn(f64) -> (f64, f64)| {
        if let Some((s, from, to)) = tail {
            if s == side {
                let (fx, fy) = on(from);
                ctx.line_to(fx, fy);
                ctx.line_to(tip.x, tip.y);
                let (tx, ty) = on(to);
                ctx.line_to(tx, ty);
            }
        }
    };
    ctx.begin_path();
    ctx.move_to(x0 + r, y0);
    splice(ctx, 0, &|s| (s, y0));
    ctx.line_to(x1 - r, y0);
    ctx.arc(x1 - r, y0 + r, r, -FRAC_PI_2, 0.0);
    splice(ctx, 1, &|s| (x1, s));
    ctx.line_to(x1, y1 - r);
    ctx.arc(x1 - r, y1 - r, r, 0.0, FRAC_PI_2);
    splice(ctx, 2, &|s| (s, y1));
    ctx.line_to(x0 + r, y1);
    ctx.arc(x0 + r, y1 - r, r, FRAC_PI_2, PI);
    splice(ctx, 3, &|s| (x0, s));
    ctx.line_to(x0, y0 + r);
    ctx.arc(x0 + r, y0 + r, r, PI, PI * 1.5);
    ctx.close_path();
    ctx.set_fill_color(ground);
    ctx.fill(None);
    ctx.set_stroke_color(ink);
    ctx.set_line_width(size * PLATE_LINE);
    ctx.set_line_join("round");
    ctx.stroke();
}

/// Where a callout's tail leaves its bubble: the side (top, right, bottom, left) and the
/// two ends of its base in the order the outline meets them.
fn bubble_tail(
    [x0, y0, x1, y1]: [f64; 4],
    r: f64,
    tip: Point,
    base: f64,
) -> Option<(u8, f64, f64)> {
    let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
    let (hw, hh) = ((x1 - x0) / 2.0, (y1 - y0) / 2.0);
    let (dx, dy) = (tip.x - cx, tip.y - cy);
    if dx.abs() <= hw && dy.abs() <= hh {
        return None;
    }
    let across = dx.abs() * hh > dy.abs() * hw;
    let side = match (across, dx > 0.0, dy > 0.0) {
        (true, true, _) => 1,
        (true, false, _) => 3,
        (false, _, true) => 2,
        (false, _, false) => 0,
    };
    let at = if across {
        cy + dy * hw / dx.abs()
    } else {
        cx + dx * hh / dy.abs()
    };
    let lo = (if across { y0 } else { x0 }) + r;
    let hi = (if across { y1 } else { x1 }) - r;
    let b = base.min((hi - lo) / 2.0);
    if !(b > 0.0) {
        return None;
    }
    let mid = at.max(lo + b).min(hi - b);
    Some(if side <= 1 {
        (side, mid - b, mid + b)
    } else {
        (side, mid + b, mid - b)
    })
}

/// A tick's or a cross's line, and the contrasting edge round it, as shares of the stamp.
const STAMP_LINE: f64 = 0.14;
const STAMP_EDGE: f64 = 0.04;

/// A stamp's glyph in its `d`-wide square.
fn draw_stamp<P: Paint>(ctx: &mut P, d: f64, ink: &str, contrast: &str, glyph: StampGlyph) {
    use std::f64::consts::{PI, TAU};
    let p = |x: f64, y: f64| (x * d, y * d);
    ctx.set_line_cap("round");
    ctx.set_line_join("round");
    if matches!(glyph, StampGlyph::Check | StampGlyph::Cross) {
        let lines: Vec<Vec<(f64, f64)>> = if glyph == StampGlyph::Check {
            vec![vec![p(0.18, 0.55), p(0.4, 0.76), p(0.84, 0.26)]]
        } else {
            vec![
                vec![p(0.22, 0.22), p(0.78, 0.78)],
                vec![p(0.78, 0.22), p(0.22, 0.78)],
            ]
        };
        for (width, color) in [
            (d * STAMP_LINE + d * STAMP_EDGE * 2.0, contrast),
            (d * STAMP_LINE, ink),
        ] {
            ctx.begin_path();
            for line in &lines {
                ctx.move_to(line[0].0, line[0].1);
                for pt in &line[1..] {
                    ctx.line_to(pt.0, pt.1);
                }
            }
            ctx.set_line_width(width);
            ctx.set_stroke_color(color);
            ctx.stroke();
        }
        return;
    }
    let warning = glyph == StampGlyph::Warning;
    ctx.begin_path();
    if warning {
        let (ax, ay) = p(0.5, 0.1);
        let (bx, by) = p(0.94, 0.86);
        let (cx, cy) = p(0.06, 0.86);
        ctx.move_to(ax, ay);
        ctx.line_to(bx, by);
        ctx.line_to(cx, cy);
        ctx.close_path();
    } else {
        ctx.arc(d / 2.0, d / 2.0, d * 0.46, 0.0, TAU);
    }
    ctx.set_fill_color(ink);
    ctx.fill(None);
    ctx.set_stroke_color(ink);
    ctx.set_line_width(d * 0.06);
    ctx.stroke();
    ctx.set_stroke_color(contrast);
    ctx.set_fill_color(contrast);
    ctx.set_line_width(d * 0.1);
    ctx.begin_path();
    if warning {
        ctx.move_to(d * 0.5, d * 0.38);
        ctx.line_to(d * 0.5, d * 0.6);
    } else {
        ctx.arc(d / 2.0, d * 0.4, d * 0.13, PI, PI * 2.25);
        ctx.line_to(d * 0.5, d * 0.6);
    }
    ctx.stroke();
    ctx.begin_path();
    let dot = if warning { 0.73 } else { 0.75 };
    ctx.arc(d / 2.0, d * dot, d * 0.06, 0.0, TAU);
    ctx.fill(None);
}

/// Dim everything but what the spotlights open, in the colour of the last of them.
pub(crate) fn draw_spotlights(ctx: &mut Canvas2d, v: &Viewport, spots: &[&Shape]) {
    let Some(last) = spots.last() else {
        return;
    };
    let (w, h) = ctx.size();
    let user = ctx.get_transform();
    let mut layer = Canvas2d::new(w, h);
    layer.set_fill_color(&last.style.color);
    layer.fill_rect(0.0, 0.0, w as f64, h as f64);
    layer.set_composite("destination-out");
    layer.set_fill_color("#000000");
    for spot in spots {
        layer.set_transform(user);
        layer.begin_path();
        spot_outline(&mut layer, v, spot);
        layer.fill(None);
    }
    let image = layer.snapshot();
    ctx.save();
    ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    ctx.draw_image(
        &image, 0.0, 0.0, w as f64, h as f64, 0.0, 0.0, w as f64, h as f64,
    );
    ctx.restore();
}

/// What a spotlight opens, added to the current path in the coordinates `ctx` draws in now.
pub(crate) fn spot_outline<P: Paint>(ctx: &mut P, v: &Viewport, spot: &Shape) {
    let g = &spot.geometry;
    // At its page size, so a stretched box keeps round corners.
    let (pose, sx, sy) = scale_free(&spot.transform);
    let (w, h) = (g.w * sx, g.h * sy);
    ctx.save();
    apply_shape_transform(ctx, v, &pose);
    let r = corner_radius(&spot.style)
        .min(w.abs() / 2.0)
        .min(h.abs() / 2.0);
    if spot_is_ellipse(&spot.style) {
        ctx.ellipse(
            w / 2.0,
            h / 2.0,
            w.abs() / 2.0,
            h.abs() / 2.0,
            0.0,
            0.0,
            std::f64::consts::TAU,
        );
    } else if r > 0.0 {
        ctx.round_rect(w.min(0.0), h.min(0.0), w.abs(), h.abs(), r);
    } else {
        ctx.rect(0.0, 0.0, w, h);
    }
    ctx.restore();
}

/// What a text node sits on, under its writing in its layout frame.
fn draw_plate<P: Paint>(
    ctx: &mut P,
    w: f64,
    h: f64,
    size: f64,
    ink: &str,
    ground: &str,
    plate: TextPlate,
) {
    let px = size * PLATE_PAD_X;
    let py = size * PLATE_PAD_Y;
    let ph = h + py * 2.0;
    ctx.begin_path();
    ctx.round_rect(
        -px,
        -py,
        w + px * 2.0,
        ph,
        (size * PLATE_ROUND).min(ph / 2.0),
    );
    if plate == TextPlate::Pill {
        ctx.set_fill_color(ground);
        ctx.fill(None);
    } else {
        ctx.set_stroke_color(ink);
        ctx.set_line_width(size * PLATE_LINE);
        ctx.stroke();
    }
}

/// How thick a highlight's line is, as a share of the line of writing it marks, and the
/// least it is in the shape's own units.
const BAND_RULE: f64 = 0.12;
const BAND_RULE_MIN: f64 = 2.0;
/// How round a square badge's corners are, as a share of its radius.
const BADGE_SQUARE_ROUND: f64 = 0.35;
/// How thick an outlined badge's ring is, as a share of its radius.
const BADGE_RING: f64 = 0.16;

/// A highlight's mark in its own box: the band, or a line under, through or round the words,
/// drawn at the ink's hue in full. Under the shape's transform.
fn draw_band<P: Paint>(ctx: &mut P, w: f64, h: f64, color: &str, band: BandStyle) {
    if band == BandStyle::Marker {
        ctx.set_fill_color(color);
        ctx.fill_rect(0.0, 0.0, w, h);
        return;
    }
    let t = (h.abs() * BAND_RULE).max(BAND_RULE_MIN);
    let solid = with_opacity(color, 1.0);
    ctx.set_fill_color(&solid);
    ctx.set_stroke_color(&solid);
    match band {
        BandStyle::Underline => ctx.fill_rect(0.0, h - t, w, t),
        BandStyle::Strike => ctx.fill_rect(0.0, (h - t) / 2.0, w, t),
        _ => {
            ctx.set_line_width(t);
            ctx.begin_path();
            ctx.rect(t / 2.0, t / 2.0, w - t, h - t);
            ctx.stroke();
        }
    }
}

fn page_stroke_points(shape: &Shape) -> Vec<Point> {
    shape
        .geometry
        .points
        .iter()
        .map(|pt| Point {
            p: pt.p,
            ..apply_transform(&shape.transform, pt.x, pt.y)
        })
        .collect()
}

fn draw_freehand<P: Paint>(
    ctx: &mut P,
    v: &Viewport,
    pts: &[Point],
    // Hex with its own alpha: a highlighter is a translucent colour, not a faded shape.
    color: &str,
    size: f64,
    last: bool,
    ink: Ink,
) {
    if pts.is_empty() {
        return;
    }
    let input: Vec<[f64; 3]> = pts
        .iter()
        .map(|pt| {
            let (x, y) = to_screen(v, pt.x, pt.y);
            [x, y, pt.p.unwrap_or(0.5)]
        })
        .collect();
    // A taper is a share of the stroke's length at each end.
    let taper = if ink.taper > 0.0 {
        let screen: Vec<Point> = input.iter().map(|p| Point::new(p[0], p[1])).collect();
        ink.taper * path_length(&screen) / 2.0
    } else {
        0.0
    };
    let outline = get_stroke(
        &input,
        &StrokeOptions {
            size: size * viewport_scale(v),
            thinning: ink.pressure,
            smoothing: 0.5,
            streamline: ink.smoothing,
            // An even line is one no pressure thins, so it has none to make up.
            simulate_pressure: ink.pressure > 0.0 && pts.iter().all(|pt| pt.p.is_none()),
            taper_start: taper,
            taper_end: taper,
            last,
        },
    );
    let (Some(first), Some(end)) = (outline.first(), outline.last()) else {
        return;
    };
    ctx.save();
    ctx.set_fill_color(color);
    ctx.begin_path();
    // Quadratic curves through each segment's midpoint round every corner of the outline.
    ctx.move_to((first[0] + end[0]) / 2.0, (first[1] + end[1]) / 2.0);
    for (i, a) in outline.iter().enumerate() {
        let b = outline[(i + 1) % outline.len()];
        ctx.quadratic_curve_to(a[0], a[1], (a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0);
    }
    ctx.close_path();
    ctx.fill(None);
    ctx.restore();
}

fn draw_segment<P: Paint>(ctx: &mut P, v: &Viewport, seg: &PageSegment, shape: &Shape) {
    let (a, b, curve, bends) = (seg.a, seg.b, seg.curve.as_ref(), seg.bends.as_ref());
    // A segment with no length is a tap, not an arrow.
    if segment_is_degenerate(a, b) {
        return;
    }
    let pa = to_screen(v, a.x, a.y);
    let pb = to_screen(v, b.x, b.y);
    ctx.set_stroke_color(&shape.style.color);
    ctx.set_fill_color(&shape.style.color);
    let width = shape.style.size * viewport_scale(v);
    ctx.set_line_width(width);
    ctx.set_line_cap("round");
    let dash = dash_of(&shape.style);
    set_dash(ctx, dash, width);
    let cuts: &[OutlineCut] = shape.geometry.cuts.as_deref().unwrap_or(&[]);
    if cuts.is_empty() {
        ctx.begin_path();
        ctx.move_to(pa.0, pa.1);
        if let Some(bends) = bends {
            for p in bends {
                let s = to_screen(v, p.x, p.y);
                ctx.line_to(s.0, s.1);
            }
            ctx.line_to(pb.0, pb.1);
            // Rounded at the corners as at the ends; the markers after keep their own mitre.
            ctx.save();
            ctx.set_line_join("round");
            ctx.stroke();
            ctx.restore();
            ctx.begin_path();
        } else {
            match curve.filter(|c| is_curved(Some(c))) {
                Some(curve) => {
                    let c = curve_control(a, b, curve_via(a, b, curve));
                    let pc = to_screen(v, c.x, c.y);
                    ctx.quadratic_curve_to(pc.0, pc.1, pb.0, pb.1);
                }
                None => ctx.line_to(pb.0, pb.1),
            }
        }
        ctx.stroke();
    } else {
        draw_cut_segment(
            ctx,
            v,
            &segment_outline(a, b, curve, bends),
            cuts,
            shape.style.size,
        );
    }
    // The markers are solid whatever the line is.
    if dash != LineDash::Solid {
        ctx.set_line_dash(&[]);
    }

    // Each marker is aimed down the ink's direction where it sits, in page space.
    let markers = markers_of(&shape.style);
    let size = marker_size(shape.style.size) * viewport_scale(v);
    let aimed = |at: Point, dir: Point| -> f64 {
        let p = to_screen(v, at.x, at.y);
        let tip = to_screen(v, at.x + dir.x, at.y + dir.y);
        (tip.1 - p.1).atan2(tip.0 - p.0)
    };
    // A marker whose place the eraser took is gone with it.
    if markers.a != Marker::None && !in_cut(0.0, cuts) {
        let angle = aimed(a, segment_outward(a, b, curve, End::A, bends));
        draw_marker(ctx, pa, angle, size, markers.a);
    }
    if markers.b != Marker::None && !in_cut(1.0, cuts) {
        let angle = aimed(b, segment_outward(a, b, curve, End::B, bends));
        draw_marker(ctx, pb, angle, size, markers.b);
    }
    if markers.mid != Marker::None && !in_cut(0.5, cuts) {
        let mid = segment_midpoint(a, b, curve, bends);
        let angle = aimed(mid, segment_mid_heading(a, b, bends));
        draw_marker(ctx, to_screen(v, mid.x, mid.y), angle, size, markers.mid);
    }
}

/// A segment with spans erased: each kept span its own path. An original end keeps its round
/// cap; a cut end is flat, so a span with one of each is drawn round and pulled back half the
/// ink's width at the cut.
fn draw_cut_segment<P: Paint>(
    ctx: &mut P,
    v: &Viewport,
    outline: &ParamOutline,
    cuts: &[OutlineCut],
    size: f64,
) {
    let total = path_length(&outline.pts);
    let back = if total > 0.0 { size / 2.0 / total } else { 0.0 };
    for [mut u0, mut u1] in kept_spans(cuts) {
        let start_original = u0 <= 0.0;
        let end_original = u1 >= 1.0;
        let round = start_original || end_original;
        if round && !start_original {
            u0 = u1.min(u0 + back);
        }
        if round && !end_original {
            u1 = u0.max(u1 - back);
        }
        if u1 - u0 <= 0.0 {
            continue;
        }
        ctx.set_line_cap(if round { "round" } else { "butt" });
        let pts = outline_slice(outline, u0, u1);
        ctx.begin_path();
        for (i, pt) in pts.iter().enumerate() {
            let (x, y) = to_screen(v, pt.x, pt.y);
            if i == 0 {
                ctx.move_to(x, y);
            } else {
                ctx.line_to(x, y);
            }
        }
        ctx.stroke();
    }
}

fn path_length(pts: &[Point]) -> f64 {
    pts.windows(2)
        .map(|w| (w[1].x - w[0].x).hypot(w[1].y - w[0].y))
        .sum()
}

/// The least a marker is, in page units, so a hairline's head still reads as one.
const MARKER_MIN: f64 = 10.0;

/// A marker's size in page units: three times the stroke width, with a floor. The floor is the
/// page's and not the screen's, so a drawing looks the same at every zoom and when exported.
fn marker_size(stroke_size: f64) -> f64 {
    (stroke_size * 3.0).max(MARKER_MIN)
}

/// Paint one marker at `p` (screen px), aimed along `angle`. Stroke and fill are already set.
fn draw_marker<P: Paint>(ctx: &mut P, p: (f64, f64), angle: f64, size: f64, marker: Marker) {
    let (cos, sin) = (angle.cos(), angle.sin());
    let along = |d: f64| (p.0 + cos * d, p.1 + sin * d);
    let across = |from: (f64, f64), d: f64| (from.0 - sin * d, from.1 + cos * d);
    match marker {
        Marker::None => {}
        Marker::Arrow => {
            // The open V: two strokes back from the tip.
            for spread in [std::f64::consts::PI / 7.0, -std::f64::consts::PI / 7.0] {
                ctx.begin_path();
                ctx.move_to(p.0, p.1);
                ctx.line_to(
                    p.0 - size * (angle - spread).cos(),
                    p.1 - size * (angle - spread).sin(),
                );
                ctx.stroke();
            }
        }
        Marker::Triangle => {
            let base = along(-size * 0.9);
            let left = across(base, size * 0.42);
            let right = across(base, -size * 0.42);
            ctx.begin_path();
            ctx.move_to(p.0, p.1);
            ctx.line_to(left.0, left.1);
            ctx.line_to(right.0, right.1);
            ctx.close_path();
            ctx.fill(None);
        }
        Marker::Dot => {
            ctx.begin_path();
            ctx.arc(p.0, p.1, size * 0.3, 0.0, std::f64::consts::TAU);
            ctx.fill(None);
        }
        Marker::Circle => {
            // Hollow, but filled white first, so the line does not show through.
            ctx.begin_path();
            ctx.arc(p.0, p.1, size * 0.3, 0.0, std::f64::consts::TAU);
            ctx.save();
            ctx.set_fill_color("#ffffff");
            ctx.fill(None);
            ctx.restore();
            ctx.stroke();
        }
        Marker::Bar => {
            let left = across(p, size * 0.45);
            let right = across(p, -size * 0.45);
            ctx.begin_path();
            ctx.move_to(left.0, left.1);
            ctx.line_to(right.0, right.1);
            ctx.stroke();
        }
    }
}

/// A mark's secondary colour, what its ink is set against: a plate's or a bubble's ground, a
/// label's outline, a badge's digits or ground, a stamp's edge. The user's own where one is
/// set (`fill`); else `dark` behind light ink and white behind dark.
fn secondary_of<'a>(style: &'a crate::model::shapes::Style, dark: &'a str) -> &'a str {
    match style.fill.as_deref() {
        Some(fill) if !fill.is_empty() => fill,
        _ if is_light(&style.color) => dark,
        _ => "#FFFFFF",
    }
}

/// The colour a finish is painted in. An outline with none chosen is the mark's secondary, so
/// it stands against the ink: dark round light writing, white round dark.
pub(crate) fn finish_ink(style: &Style) -> &str {
    let chosen = style.finish_color.as_deref() == Some(finish_color_of(style));
    match finish_of(style) {
        Finish::Outline if !chosen => secondary_of(style, "#000000"),
        _ => finish_color_of(style),
    }
}

fn is_light(color: &str) -> bool {
    match hex_to_rgb(color) {
        Some((r, g, b)) => 0.299 * r + 0.587 * g + 0.114 * b > 140.0,
        None => true,
    }
}

/// `#rgb` / `#rrggbb` to `(r, g, b)`, or `None` — an eight-digit colour included, as there.
fn hex_to_rgb(color: &str) -> Option<(f64, f64, f64)> {
    let hex = color.trim();
    let hex = hex.strip_prefix('#').unwrap_or(hex);
    if !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let hex: String = match hex.len() {
        3 => hex.chars().flat_map(|c| [c, c]).collect(),
        6 => hex.to_string(),
        _ => return None,
    };
    let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok().map(f64::from);
    Some((byte(0)?, byte(2)?, byte(4)?))
}

// The live layer: everything transient laid over the scene this frame, on a canvas of its
// own above it. What it draws is the controller's to work out, the eased controls and the
// faded rings included; this lays it out on the surface.

/// A live preview of a stroke being drawn, as `sync/ops.ts`'s `StrokeProvisional` carries it.
#[derive(Clone, Debug, Deserialize)]
pub struct StrokeProvisional {
    #[serde(with = "crate::model::shapes::stroke_points")]
    pub points: Vec<Point>,
    /// Carries its own opacity, so a highlighter previews translucent from the first frame.
    pub color: String,
    pub size: f64,
    /// A peer from before the colour carried its opacity sends it apart.
    #[serde(default)]
    pub opacity: Option<f64>,
}

/// The eraser's reach, at its logical centre.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct EraserMark {
    pub x: f64,
    pub y: f64,
    pub r: f64,
}

/// A logical rectangle.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Four corners, a frame or a mark's outline, in page space.
pub type Quad = [Point; 4];

/// `render/live.ts` `guides`: the lines a mark moved, resized or drawn under ⌘ or Ctrl snapped
/// onto, in page space; `None` on an axis that did not snap.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Guides {
    pub x: Option<f64>,
    pub y: Option<f64>,
}

/// Everything transient (not part of the document) to draw over the scene this frame, but
/// the live pointers: their histories are kept between frames ([`LivePointer`],
/// `handoff.rs`).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveLayer {
    /// The local shape in progress. A mosaic or spotlight draft is not one: it paints with
    /// the scene, which holds the ink a mosaic hides and the dim goes under.
    pub draft: Option<Shape>,
    /// Peers' drag-shape drafts, mosaics and spotlights left out as above.
    pub drafts: Vec<Shape>,
    pub provisional: Vec<StrokeProvisional>,
    pub eraser: Option<EraserMark>,
    pub selection: Option<Selection>,
    /// The marks under the pointer, outlined faintly: what a press would take hold of.
    pub hover: Vec<Quad>,
    /// The line of a text node a hovering Highlighter would band.
    pub band_aim: Option<Quad>,
    /// The rubber band in flight.
    pub marquee: Option<Area>,
    /// Where a snap engaged, drawn across the whole surface.
    pub guides: Option<Guides>,
    /// The area an empty text or picture box covers while it is marked out.
    pub marked: Option<Shape>,
    /// The straightedges this device has placed, the one in hand included.
    pub rulers: Vec<Shape>,
    /// What the source measures, for a ruler marked in its pixels.
    pub ruler_source: Option<SourcePixels>,
    /// An image being cropped: the whole picture, dimmed where the crop leaves it out.
    pub crop: Option<CropGhost>,
}

/// `render/live.ts` `CropGhost`: an image as it would be uncropped, and the part of it kept.
#[derive(Clone, Debug, Deserialize)]
pub struct CropGhost {
    /// The whole picture, its transform placing it at `w` x `h` on the page.
    pub picture: Shape,
    /// The kept part's corners, in page space.
    pub kept: Quad,
}

/// A selected arrow's handles: the frame it gets in place of a box.
#[derive(Clone, Debug, Deserialize)]
pub struct SegmentEnds {
    pub span: [Point; 2],
    pub a: bool,
    pub b: bool,
    #[serde(default)]
    pub curve: Option<SegmentCurve>,
    /// The handle halfway along that bends it; none on an arrow run in right angles.
    #[serde(default)]
    pub bend: Option<Point>,
    /// Where an arrow run in right angles turns.
    #[serde(default)]
    pub bends: Option<[Point; 2]>,
}

/// The handle rounding a box's corner: a stretch of the frame's line either side of the
/// corner's knob, a knob on each end.
#[derive(Clone, Debug, Deserialize)]
pub struct RoundHandle {
    pub corner: usize,
    pub knob: Point,
    pub path: Vec<Point>,
    pub tips: [Point; 2],
    /// How far it has faded in, 0 to 1.
    pub reveal: f64,
}

/// A magnifier's detail as its frame shows it.
#[derive(Clone, Debug, Deserialize)]
pub struct InnerFrame {
    pub corners: Quad,
    #[serde(default)]
    pub line: Option<Vec<Point>>,
    #[serde(default)]
    pub knobs: Option<Quad>,
    pub handles: bool,
}

/// The circle a selection is turned on, about its pivot.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct SpinRing {
    /// Radius about the pivot, logical.
    pub r: f64,
    /// The angle the drawn arc is centred on.
    pub at: f64,
    /// Half the arc's sweep.
    pub half: f64,
    /// Whether the pivot has been picked.
    pub full: bool,
    /// How much of the rest of the circle shows, 0 to 1.
    pub reveal: f64,
}

/// The Select tool's frame, the controls on it named as `drawz`'s `SelectionControl`
/// (`render/live.ts`) names them (`corner0`, `side2`, `rotate`, `pivot`, `delete`, `a`, `b`, `bend`, `tail`,
/// `detail1`, `round-a`, …).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub corners: Quad,
    pub handles: bool,
    pub sides: bool,
    #[serde(default)]
    pub del: Option<Point>,
    #[serde(default)]
    pub outlines: Vec<Quad>,
    #[serde(default)]
    pub ends: Option<SegmentEnds>,
    /// The control under the hand, hovered or dragged.
    #[serde(default)]
    pub hot: Option<String>,
    /// Whether [`Self::hot`] is being dragged.
    #[serde(default)]
    pub held: bool,
    /// How far each control has grown under the hand, 0 to 1; absent is at rest.
    #[serde(default)]
    pub grown: HashMap<String, f64>,
    #[serde(default)]
    pub pivot: Option<Point>,
    #[serde(default)]
    pub pivot_grab: bool,
    #[serde(default)]
    pub tail: Option<Point>,
    #[serde(default)]
    pub line: Option<Vec<Point>>,
    #[serde(default)]
    pub knobs: Option<Quad>,
    #[serde(default)]
    pub inner: Option<InnerFrame>,
    #[serde(default)]
    pub round: Option<RoundHandle>,
    #[serde(default)]
    pub spin: Option<SpinRing>,
    #[serde(default)]
    pub pinned: Option<Point>,
}

/// One live pointer to paint, `render/live.ts` `LivePointer`: a [`PointerPainter`] draws it
/// from its history, and one nobody paints is the plain dot.
pub struct LivePointer<'a> {
    /// Which pointer, by the id a painter knows it by.
    pub kind: &'a str,
    /// Everything it has done, in logical coordinates on the local clock.
    pub history: &'a History,
    /// The instant to draw, on that clock.
    pub at_secs: f64,
    /// Where it is now, often fresher than the last event.
    pub x: f64,
    pub y: f64,
    /// The colour it was sent with; empty falls back to the pointer's own.
    pub color: &'a str,
    /// Whether the gesture alphabet is drawn around it (`PointerStyle.marks`).
    pub marks: bool,
    /// For an app's own kind, the gestures its body says itself (`PointerStyle.articulated`).
    pub articulated: &'a [String],
    /// For an app's own kind, how far its body reaches, in points (`PointerStyle.clearance`).
    pub clearance: Option<f64>,
    /// How big it is drawn, a multiple of its natural size.
    pub size: f64,
    /// A picture that is the pointer, under whatever its painter draws.
    pub picture: Option<&'a PointerPicture>,
    /// What it is over, in logical coordinates: `(x, y, w, h)`; the whole canvas where `None`.
    pub over: Option<(f64, f64, f64, f64)>,
}

/// A picture drawn as a live pointer, `render/live.ts` `PointerPicture`: another machine's own
/// arrow, say.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct PointerPicture {
    /// Where it comes from, as an image mark's `src`: resolved through the paint's pictures.
    pub src: String,
    /// Its size at a pointer size of 1, in canvas units.
    pub width: f64,
    pub height: f64,
    /// The point on it that is the pointer's place, as fractions of its width and height.
    pub hotspot: [f64; 2],
}

/// One live pointer as a painter is handed it, in the canvas's pixels.
pub struct PointerFrame<'a> {
    /// Which pointer, by the id a painter knows it by.
    pub kind: &'a str,
    /// Everything it has done, in logical coordinates on the local clock.
    pub history: &'a History,
    /// The instant to draw, on that clock.
    pub at_secs: f64,
    /// Where it is on the canvas.
    pub at: (f64, f64),
    /// Where it is in logical coordinates, the history's own.
    pub origin: (f64, f64),
    /// The viewport's scale on each axis, logical to canvas, for drawing the history.
    pub proj: (f64, f64),
    /// The colour it was sent with; empty leaves it to the painter.
    pub color: &'a str,
    /// What it is over, in the canvas's pixels: the box its pointer was given
    /// ([`LivePointer::over`]), or the whole canvas.
    pub over: (f64, f64, f64, f64),
    /// Whether the gesture alphabet is drawn around it: a ripple for a press, a caret for the
    /// wheel (`PointerStyle.marks`).
    pub marks: bool,
    /// For an app's own kind, the gestures its body says itself, which its marks leave to it.
    pub articulated: &'a [String],
    /// For an app's own kind, how far its body reaches from the hotspot, in points at size 1.
    pub clearance: Option<f64>,
    /// How big it is drawn, a multiple of its natural size: canvas pixels per point.
    pub size: f64,
    /// The picture that is the pointer, already drawn under the painter: what its marks keep
    /// clear of.
    pub picture: Option<&'a PointerPicture>,
}

/// Paints the live pointer at an index of those handed to [`draw_live`], answering whether it
/// did; one it leaves is the plain dot. Constant screen size: a pointer is aimed with, so it
/// stays one size however far the drawing is zoomed.
pub type PointerPainter<'a> = &'a mut dyn FnMut(&mut Canvas2d, usize, &PointerFrame) -> bool;

/// The transient layer, painted over an already-drawn scene on a canvas of its own.
/// `scratch` is for a surface calling this every frame, as [`draw_scene`]'s: a mosaic or lens
/// held in the hand is painted again every frame.
#[allow(clippy::too_many_arguments)]
pub fn draw_live<'a>(
    ctx: &mut Canvas2d,
    v: &Viewport,
    live: &LiveLayer,
    pointers: &[LivePointer],
    mut painter: Option<PointerPainter>,
    mut images: Option<Pictures>,
    mosaic: MosaicSource<'a>,
    scratch: Option<&'a mut MosaicScratch>,
) {
    let (x, y, w, h) = ctx.extent();
    ctx.clear_rect(x, y, w, h);
    let mut pass = MosaicPass::new(mosaic, scratch);
    // Under everything: a straightedge is a thing the rest is drawn against.
    for ruler in &live.rulers {
        draw_ruler(ctx, v, ruler, live.ruler_source);
    }
    // Before the drafts: an empty box is the ground the writing will land on.
    if let Some(marked) = &live.marked {
        draw_marked_area(ctx, v, marked);
    }
    for draft in live.draft.iter().chain(&live.drafts) {
        draw_shape(ctx, v, draft, &mut pass, &mut images);
    }
    let default_ink = ink_of(&Default::default());
    for prov in &live.provisional {
        let color = with_opacity(&prov.color, prov.opacity.unwrap_or(1.0));
        draw_freehand(ctx, v, &prov.points, &color, prov.size, false, default_ink);
    }
    if let Some(eraser) = live.eraser {
        draw_eraser(ctx, v, eraser);
    }
    for (i, pointer) in pointers.iter().enumerate() {
        draw_live_pointer(ctx, v, pointer, i, &mut painter, &mut images);
    }
    if let Some(crop) = &live.crop {
        draw_crop(ctx, v, crop, &mut images);
    }
    // Under the selection frame: what is held reads over what is merely under the pointer.
    if !live.hover.is_empty() {
        draw_hover(ctx, v, &live.hover);
    }
    if let Some(quad) = &live.band_aim {
        draw_band_aim(ctx, v, quad);
    }
    if let Some(sel) = &live.selection {
        draw_selection(ctx, v, sel);
    }
    if let Some(rect) = live.marquee {
        draw_marquee(ctx, v, rect);
    }
    if let Some(guides) = live.guides {
        draw_guides(ctx, v, guides);
    }
}

/// One live pointer: its picture, then its painter's drawing, or the plain dot where it has
/// neither.
fn draw_live_pointer(
    ctx: &mut Canvas2d,
    v: &Viewport,
    pointer: &LivePointer,
    index: usize,
    painter: &mut Option<PointerPainter>,
    images: &mut Option<Pictures>,
) {
    let over = match pointer.over {
        Some((x, y, w, h)) => {
            let (left, top) = to_screen(v, x, y);
            let (right, bottom) = to_screen(v, x + w, y + h);
            (left, top, right - left, bottom - top)
        }
        None => {
            let (w, h) = ctx.size();
            (0.0, 0.0, f64::from(w), f64::from(h))
        }
    };
    let frame = PointerFrame {
        kind: pointer.kind,
        history: pointer.history,
        at_secs: pointer.at_secs,
        at: to_screen(v, pointer.x, pointer.y),
        origin: (pointer.x, pointer.y),
        proj: (v[0], v[3]),
        color: pointer.color,
        over,
        marks: pointer.marks,
        articulated: pointer.articulated,
        clearance: pointer.clearance,
        size: pointer.size,
        picture: pointer.picture,
    };
    if let Some(picture) = pointer.picture {
        draw_pointer_picture(ctx, &frame, picture, images);
    }
    if let Some(paint) = painter {
        if paint(ctx, index, &frame) {
            return;
        }
    }
    // A picture is the pointer: a dot over it would be a second one. One still decoding shows
    // nothing for the moment, rather than a dot that turns into an arrow.
    if pointer.picture.is_none() {
        draw_plain_pointer(ctx, &frame);
    }
}

/// A pointer's picture, its hotspot on the pointer's place, at the pointer's size.
fn draw_pointer_picture(
    ctx: &mut Canvas2d,
    frame: &PointerFrame,
    picture: &PointerPicture,
    images: &mut Option<Pictures>,
) {
    let Some(images) = images.as_mut() else {
        return;
    };
    let geometry = Geometry {
        src: Some(picture.src.clone()),
        ..Default::default()
    };
    let Some(image) = images(&geometry) else {
        return;
    };
    let (w, h) = (picture.width * frame.size, picture.height * frame.size);
    if !(w > 0.0 && h > 0.0) {
        return;
    }
    let (x, y) = (
        frame.at.0 - picture.hotspot[0] * w,
        frame.at.1 - picture.hotspot[1] * h,
    );
    let (iw, ih) = (f64::from(image.width()), f64::from(image.height()));
    ctx.draw_image(&image, 0.0, 0.0, iw, ih, x, y, w, h);
}

/// The plain dot's radius and ring, in canvas pixels, and its colour when it was sent none.
const DOT_RADIUS: f64 = 5.0;
const DOT_RING: f64 = 1.5;

/// A pointer nobody paints: a dot in its colour, ringed so it reads over any ink.
fn draw_plain_pointer(ctx: &mut Canvas2d, frame: &PointerFrame) {
    let (x, y) = frame.at;
    ctx.save();
    ctx.begin_path();
    ctx.arc(x, y, DOT_RADIUS, 0.0, PI * 2.0);
    let look = look();
    ctx.set_fill_color(if frame.color.is_empty() {
        &look.dot
    } else {
        frame.color
    });
    ctx.fill(None);
    ctx.set_line_width(DOT_RING);
    ctx.set_stroke_color("#FFFFFF");
    ctx.stroke();
    ctx.restore();
}

/// The body's fill: a straightedge you can read the screen through.
const RULER_BODY_ALPHA: f64 = 0.16;

/// A straightedge: its body, its measuring edge, its ticks by rank, the numbers that fit and
/// the unit tag, laid along the edge in logical units.
fn draw_ruler(ctx: &mut Canvas2d, v: &Viewport, shape: &Shape, source: Option<SourcePixels>) {
    let Some(f) = ruler_frame(shape) else {
        return;
    };
    // A unit this surface cannot put a number to falls back to the first it can: a ruler
    // carried onto a mirrored display must still read something.
    let offered = offered_units(source);
    let stored = ruler_unit(&shape.geometry);
    let unit = if offered.contains(&stored) {
        stored
    } else {
        offered.first().copied().unwrap_or(RulerUnit::Pct)
    };
    let Some(per) = logical_per(unit, source) else {
        return;
    };
    let scale = ruler_scale(f.len, unit, per);
    let m = ruler_metrics(f.depth);
    let ink = shape.style.color.as_str();
    let yd = f.side;
    let (ox, oy) = to_screen(v, f.at.x, f.at.y);
    let px = viewport_scale(v);
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(f.angle);
    ctx.scale(px, px);
    ctx.set_line_cap("butt");
    ctx.set_line_join("miter");

    // The body, then its outline.
    ctx.begin_path();
    ctx.rect(0.0, 0.0, f.len, f.depth * yd);
    ctx.set_fill_color(&with_opacity(ink, RULER_BODY_ALPHA));
    ctx.fill(None);
    ctx.set_stroke_color(&with_opacity(ink, 0.5));
    ctx.set_line_width(m.width[0]);
    ctx.stroke();

    // The measuring edge itself, heavier than the rest: it is the line ink is drawn against.
    ctx.begin_path();
    ctx.move_to(0.0, 0.0);
    ctx.line_to(f.len, 0.0);
    ctx.set_stroke_color(ink);
    ctx.set_line_width(m.width[2]);
    ctx.stroke();

    for rank in 0..3u8 {
        let mut ticks = scale.ticks.iter().filter(|t| t.rank == rank).peekable();
        if ticks.peek().is_none() {
            continue;
        }
        ctx.begin_path();
        for tick in ticks {
            ctx.move_to(tick.at, 0.0);
            ctx.line_to(tick.at, m.reach[rank as usize] * yd);
        }
        if rank == 2 {
            ctx.set_stroke_color(ink);
        } else {
            ctx.set_stroke_color(&with_opacity(ink, 0.75));
        }
        ctx.set_line_width(m.width[rank as usize]);
        ctx.stroke();
    }

    // The numbers, laid out against the writing about to be painted: measured under the very
    // font they are painted in, so what `ruler_labels` kept is what fits.
    let turned = ruler_flipped(&f);
    ctx.set_font(&format!("{}px {}", m.label_size, look().sans));
    ctx.set_text_align("center");
    ctx.set_text_baseline("middle");
    ctx.set_fill_color(ink);
    let labels = {
        let mut measure = |text: &str| ctx.measure_text(text);
        ruler_labels(&f, &scale, &m, &mut measure)
    };
    for label in labels {
        ruler_text(ctx, label.x, m.label_at * yd, turned, &label.text);
    }

    if let Some(tag) = ruler_unit_tag(&f, &m) {
        draw_ruler_unit(ctx, &tag, yd, turned, ruler_unit_label(unit), ink);
    }
    ctx.restore();
}

/// The unit tag: the unit in the numbers' ink and size, and the up-down caret that says it
/// answers a press. One turned group, so the unit stays upright on a leftward ruler and its
/// caret on the same side of it. Expects the numbers' font and fill, which `draw_ruler` set.
fn draw_ruler_unit(
    ctx: &mut Canvas2d,
    tag: &RulerUnitTag,
    yd: f64,
    turned: bool,
    label: &str,
    ink: &str,
) {
    ctx.save();
    ctx.translate(tag.x + tag.w / 2.0, (tag.y + tag.h / 2.0) * yd);
    if turned {
        ctx.rotate(PI);
    }
    ctx.fill_text(label, tag.text_dx, 0.0);
    let c = &tag.caret;
    ctx.begin_path();
    for dir in [-1.0, 1.0] {
        // Each chevron points away from the writing, one up and one down.
        ctx.move_to(c.dx - c.half_w, (c.apex - c.arm) * dir * yd);
        ctx.line_to(c.dx, c.apex * dir * yd);
        ctx.line_to(c.dx + c.half_w, (c.apex - c.arm) * dir * yd);
    }
    ctx.set_stroke_color(ink);
    ctx.set_line_width(c.stroke);
    ctx.set_line_cap("round");
    ctx.set_line_join("round");
    ctx.stroke();
    ctx.restore();
}

/// One string laid in the ruler's frame, turned upright where the edge heads leftward, about
/// its own anchor so it stays where the marking put it.
fn ruler_text(ctx: &mut Canvas2d, x: f64, y: f64, turned: bool, text: &str) {
    ctx.save();
    ctx.translate(x, y);
    if turned {
        ctx.rotate(PI);
    }
    ctx.fill_text(text, 0.0, 0.0);
    ctx.restore();
}

/// The eraser indicator: a soft disc with a ring, radius the erase tolerance.
fn draw_eraser(ctx: &mut Canvas2d, v: &Viewport, e: EraserMark) {
    let (cx, cy) = to_screen(v, e.x, e.y);
    let r = (e.r * viewport_scale(v)).max(6.0);
    ctx.save();
    ctx.begin_path();
    ctx.arc(cx, cy, r, 0.0, PI * 2.0);
    ctx.set_fill_color("rgba(140,140,140,0.28)");
    ctx.fill(None);
    ctx.set_line_width(1.5);
    ctx.set_stroke_color("rgba(90,90,90,0.85)");
    ctx.stroke();
    ctx.restore();
}

/// The frame's line (px).
pub const SELECT_LINE_PX: f64 = 1.5;
const CONTROL_LINE_PX: f64 = 1.5;
/// The white laid under a hollow control's rim (the pivot) so it reads over any content.
const CONTROL_HALO_PX: f64 = 3.0;
/// How much bigger a control under the hand is drawn (px, either side).
const CONTROL_GROW_PX: f64 = 2.0;
/// A corner's knob (diameter, px).
pub const KNOB_PX: f64 = 10.0;
/// A knob that rides a line: a thin pill along it (px).
const RIDER_LONG_PX: f64 = 13.0;
const RIDER_SHORT_PX: f64 = 4.0;
/// A side's pill (px).
pub const PILL_LONG_PX: f64 = 18.0;
pub const PILL_SHORT_PX: f64 = 6.0;
/// The pivot dot's radius.
const PIVOT_PX: f64 = 5.0;
/// The dot marking the point a gesture in flight is pinned to.
const PINNED_PX: f64 = 4.0;
const DELETE_PX: f64 = 9.0;
/// The rotation ring's hairline: what the crescent tapers to, and the rest of the circle.
const RING_HAIR_PX: f64 = 0.5;
/// The crescent's thickness at its waist, all of it outside the ring.
const RING_WAIST_PX: f64 = 5.0;
/// The revealed circle's dashes (px).
const RING_DASH: [f64; 2] = [5.0, 5.0];
/// Segments the crescent's two edges are flattened into.
const RING_STEPS: usize = 40;

/// The area a box was marked out over, before anything fills it: chrome, not ink, so a
/// hairline whatever the pen is set to.
fn draw_marked_area(ctx: &mut Canvas2d, v: &Viewport, shape: &Shape) {
    let area = match shape.kind {
        ShapeType::Image => image_area(shape),
        _ => text_area(ctx, shape),
    };
    let Some((pose, w, h)) = area else {
        return;
    };
    let unit = viewport_scale(v) * text_layout_scale(&pose);
    ctx.save();
    apply_shape_transform(ctx, v, &pose);
    let px = 1.0 / unit;
    ctx.set_stroke_color(&shape.style.color);
    ctx.set_line_width(1.5 * px);
    ctx.set_line_dash(&[6.0 * px, 4.0 * px]);
    ctx.stroke_rect(0.0, 0.0, w, h);
    ctx.restore();
}

/// A text box with nothing in it, as a box to outline.
fn text_area(ctx: &mut Canvas2d, shape: &Shape) -> Option<(Transform, f64, f64)> {
    let g = &shape.geometry;
    if !g.constrained.unwrap_or(false) || !g.text.as_deref().unwrap_or("").is_empty() {
        return None;
    }
    let layout = text_layout(ctx, shape);
    Some((layout.pose, layout.w, layout.h))
}

/// The same for a picture box with no picture in it yet: the box as drawn.
fn image_area(shape: &Shape) -> Option<(Transform, f64, f64)> {
    let g = &shape.geometry;
    if !g.constrained.unwrap_or(false) || !g.src.as_deref().unwrap_or("").is_empty() {
        return None;
    }
    Some((shape.transform, g.w, g.h))
}

/// What is laid over the part of a picture a crop leaves out.
const CROP_VEIL: &str = "#0000008c";

/// A picture being cropped, outside the part it keeps: the pixels a crop would bring back,
/// veiled, and a faint dashed edge where the whole picture ends. The kept part is the scene's.
fn draw_crop(ctx: &mut Canvas2d, v: &Viewport, crop: &CropGhost, images: &mut Option<Pictures>) {
    let g = &crop.picture.geometry;
    let t = &crop.picture.transform;
    let full =
        [(0.0, 0.0), (g.w, 0.0), (g.w, g.h), (0.0, g.h)].map(|(x, y)| apply_transform(t, x, y));
    ctx.save();
    ctx.begin_path();
    for quad in [&full, &crop.kept] {
        for (i, c) in quad.iter().enumerate() {
            let (x, y) = to_screen(v, c.x, c.y);
            if i == 0 {
                ctx.move_to(x, y);
            } else {
                ctx.line_to(x, y);
            }
        }
        ctx.close_path();
    }
    ctx.clip(Some("evenodd"));
    if let Some(img) = images.as_mut().and_then(|pictures| pictures(g)) {
        let (iw, ih) = (img.width() as f64, img.height() as f64);
        ctx.save();
        apply_shape_transform(ctx, v, t);
        ctx.draw_image(&img, 0.0, 0.0, iw, ih, 0.0, 0.0, g.w, g.h);
        ctx.restore();
    }
    closed_path(ctx, v, &full);
    ctx.set_fill_color(CROP_VEIL);
    ctx.fill(None);
    ctx.restore();
    ctx.save();
    ctx.set_line_width(1.0);
    ctx.set_stroke_color(&look().accent);
    ctx.set_global_alpha(0.7);
    ctx.set_line_dash(&[4.0, 4.0]);
    closed_path(ctx, v, &full);
    ctx.stroke();
    ctx.restore();
}

/// A closed polyline through page-space points, mapped to the screen.
fn closed_path(ctx: &mut Canvas2d, v: &Viewport, line: &[Point]) {
    ctx.begin_path();
    for (i, c) in line.iter().enumerate() {
        let (x, y) = to_screen(v, c.x, c.y);
        if i == 0 {
            ctx.move_to(x, y);
        } else {
            ctx.line_to(x, y);
        }
    }
    ctx.close_path();
}

/// What the pointer is over, said as faintly as it can be and still be seen.
fn draw_hover(ctx: &mut Canvas2d, v: &Viewport, outlines: &[Quad]) {
    ctx.save();
    ctx.set_line_width(1.0);
    ctx.set_stroke_color(&look().accent);
    ctx.set_global_alpha(0.35);
    for outline in outlines {
        closed_path(ctx, v, outline);
        ctx.stroke();
    }
    ctx.restore();
}

/// The line a hovering Highlighter would band.
fn draw_band_aim(ctx: &mut Canvas2d, v: &Viewport, quad: &Quad) {
    ctx.save();
    ctx.set_stroke_color(&look().accent);
    ctx.set_global_alpha(0.7);
    ctx.set_line_width(2.0);
    ctx.set_line_dash(&[6.0, 4.0]);
    closed_path(ctx, v, quad);
    ctx.stroke();
    ctx.restore();
}

/// The Select tool's transform frame: a solid box with a knob on each corner and a pill on
/// each side, the rotation crescent outside it, and a delete handle. Handles are a fixed
/// screen size.
fn draw_selection(ctx: &mut Canvas2d, v: &Viewport, sel: &Selection) {
    ctx.save();

    // An arrow is placed by its two ends: the segment is the frame, so only ends and delete.
    if let Some(ends) = &sel.ends {
        draw_segment_ends(ctx, v, ends, sel);
        if let Some(del) = sel.del {
            draw_delete_handle(ctx, v, del, control_grow(sel, "delete"));
        }
        ctx.restore();
        return;
    }

    // Per-shape outlines for a multi-selection, thin so the combined frame reads as primary.
    if !sel.outlines.is_empty() {
        ctx.set_line_width(1.0);
        ctx.set_stroke_color(&look().accent);
        ctx.set_global_alpha(0.55);
        for outline in &sel.outlines {
            closed_path(ctx, v, outline);
            ctx.stroke();
        }
        ctx.set_global_alpha(1.0);
    }

    let pts = sel.corners.map(|c| to_screen(v, c.x, c.y));
    ctx.set_line_width(SELECT_LINE_PX);
    ctx.set_stroke_color(&look().accent);
    closed_path(ctx, v, sel.line.as_deref().unwrap_or(&sel.corners));
    ctx.stroke();

    // Off the logical corners, not the screen ones: a handle answers a press where drawn.
    let unit = control_scale(&sel.corners);

    // A magnifier's detail: its own line, and knobs on its corners that size it.
    if let Some(inner) = &sel.inner {
        closed_path(ctx, v, inner.line.as_deref().unwrap_or(&inner.corners));
        ctx.stroke();
        if inner.handles {
            let small = control_scale(&inner.corners);
            for (i, c) in inner.knobs.unwrap_or(inner.corners).iter().enumerate() {
                let control = format!("detail{i}");
                let (x, y) = to_screen(v, c.x, c.y);
                ctx.begin_path();
                let r = (KNOB_PX / 2.0 + control_grow(sel, &control)) * small;
                ctx.arc(x, y, r, 0.0, PI * 2.0);
                paint_control(ctx, sel, &control);
            }
        }
    }

    if let (Some(spin), Some(pivot)) = (sel.spin, sel.pivot) {
        draw_spin_ring(ctx, v, pivot, spin, control_grow(sel, "rotate"));
    }

    // Side pills before the knobs, so a crowded corner keeps its knob on top.
    if sel.sides {
        for i in 0..pts.len() {
            let (ax, ay) = pts[i];
            let (bx, by) = pts[(i + 1) % pts.len()];
            let control = format!("side{i}");
            let grow = control_grow(sel, &control) * 2.0;
            ctx.save();
            ctx.translate((ax + bx) / 2.0, (ay + by) / 2.0);
            ctx.rotate((by - ay).atan2(bx - ax));
            pill_path(
                ctx,
                (PILL_LONG_PX + grow) * unit,
                (PILL_SHORT_PX + grow) * unit,
            );
            paint_control(ctx, sel, &control);
            ctx.restore();
        }
    }

    if sel.handles {
        let knobs = sel.knobs.unwrap_or(sel.corners);
        for (i, c) in knobs.iter().enumerate() {
            let control = format!("corner{i}");
            let (x, y) = to_screen(v, c.x, c.y);
            ctx.begin_path();
            let r = (KNOB_PX / 2.0 + control_grow(sel, &control)) * unit;
            ctx.arc(x, y, r, 0.0, PI * 2.0);
            paint_control(ctx, sel, &control);
        }
    }

    // The corner's rounding: a stretch of the frame's own line either side of its knob,
    // under the knobs that round it, faded with the pointer's distance from what it rounds.
    if let Some(round) = sel.round.as_ref().filter(|r| r.reveal > 0.0) {
        let path: Vec<(f64, f64)> = round.path.iter().map(|p| to_screen(v, p.x, p.y)).collect();
        ctx.save();
        ctx.set_global_alpha(round.reveal);
        ctx.set_line_cap("round");
        ctx.set_line_join("round");
        ctx.begin_path();
        for (i, &(x, y)) in path.iter().enumerate() {
            if i == 0 {
                ctx.move_to(x, y);
            } else {
                ctx.line_to(x, y);
            }
        }
        ctx.set_stroke_color(&look().accent);
        ctx.set_line_width(SELECT_LINE_PX + 1.5);
        ctx.stroke();
        let back: Vec<(f64, f64)> = path.iter().rev().copied().collect();
        for (line, control) in [(&path, "round-a"), (&back, "round-b")] {
            let Some(&(px, py)) = line.first() else {
                continue;
            };
            let (qx, qy) = line
                .iter()
                .copied()
                .find(|&(qx, qy)| (qx - px).hypot(qy - py) > 1e-6)
                .unwrap_or((px, py));
            draw_rider(ctx, sel, control, (px, py), (qy - py).atan2(qx - px), unit);
        }
        ctx.restore();
        // The corner's own knob goes back over the stretch of line, which drew across it.
        if sel.handles {
            let control = format!("corner{}", round.corner);
            let (x, y) = to_screen(v, round.knob.x, round.knob.y);
            ctx.begin_path();
            let r = (KNOB_PX / 2.0 + control_grow(sel, &control)) * unit;
            ctx.arc(x, y, r, 0.0, PI * 2.0);
            paint_control(ctx, sel, &control);
        }
    }

    // A callout's tail tip: a knob like a corner's, where the tail points.
    if let Some(tail) = sel.tail {
        let (x, y) = to_screen(v, tail.x, tail.y);
        ctx.begin_path();
        ctx.arc(
            x,
            y,
            KNOB_PX / 2.0 + control_grow(sel, "tail"),
            0.0,
            PI * 2.0,
        );
        paint_control(ctx, sel, "tail");
    }

    // The pivot: hollow, so what it sits on is still readable. Drawn only where it answers
    // a press.
    if let Some(pivot) = sel.pivot.filter(|_| sel.pivot_grab) {
        let (x, y) = to_screen(v, pivot.x, pivot.y);
        let r = (PIVOT_PX + control_grow(sel, "pivot")) * unit;
        ctx.begin_path();
        ctx.arc(x, y, r, 0.0, PI * 2.0);
        // A heavier rim once it is picked: the whole circle answers a press.
        let rim = if sel.spin.is_some_and(|s| s.full) {
            2.5
        } else {
            CONTROL_LINE_PX
        };
        paint_hollow(ctx, sel, "pivot", rim);
    }

    // Where the gesture in flight is actually pinned.
    if let Some(pinned) = sel.pinned {
        let (x, y) = to_screen(v, pinned.x, pinned.y);
        ctx.begin_path();
        ctx.arc(x, y, PINNED_PX * unit, 0.0, PI * 2.0);
        ctx.set_stroke_color("#ffffff");
        ctx.set_line_width(CONTROL_HALO_PX);
        ctx.stroke();
        ctx.set_stroke_color(&look().accent);
        ctx.set_line_width(CONTROL_LINE_PX);
        ctx.stroke();
    }

    if let Some(del) = sel.del {
        draw_delete_handle(ctx, v, del, control_grow(sel, "delete"));
    }
    ctx.restore();
}

/// The rotation control: a crescent lying on the ring, out past the shape's far side, that
/// swells to a waist in the middle and tapers to a hairline at its tips; once the pivot is
/// picked the rest of the circle joins it, dashed.
fn draw_spin_ring(ctx: &mut Canvas2d, v: &Viewport, pivot: Point, spin: SpinRing, grow: f64) {
    let (cx, cy) = to_screen(v, pivot.x, pivot.y);
    let r = spin.r * viewport_scale(v);
    if !r.is_finite() || r <= 0.0 {
        return;
    }
    ctx.set_stroke_color(&look().accent);
    ctx.set_fill_color(&look().accent);
    if spin.reveal > 0.0 {
        ctx.save();
        ctx.set_global_alpha(spin.reveal);
        ctx.begin_path();
        ctx.arc(cx, cy, r, 0.0, PI * 2.0);
        ctx.set_line_width(RING_HAIR_PX);
        ctx.set_line_dash(&RING_DASH);
        ctx.stroke();
        ctx.restore();
    }
    let peak = RING_WAIST_PX + grow;
    let from = spin.at - spin.half;
    let sweep = spin.half * 2.0;
    // Outward only: the crescent's inner edge is the ring itself.
    ctx.begin_path();
    for i in 0..=RING_STEPS {
        let t = i as f64 / RING_STEPS as f64;
        let a = from + sweep * t;
        let rr = r + crescent_width(t, peak);
        let (x, y) = (cx + a.cos() * rr, cy + a.sin() * rr);
        if i == 0 {
            ctx.move_to(x, y);
        } else {
            ctx.line_to(x, y);
        }
    }
    ctx.arc_anticlockwise(cx, cy, r, from + sweep, from);
    ctx.close_path();
    ctx.fill(None);
}

/// The crescent's thickness a fraction `t` along it: the hairline at either tip, `peak` at
/// the waist.
fn crescent_width(t: f64, peak: f64) -> f64 {
    RING_HAIR_PX + (peak - RING_HAIR_PX) * (PI * t).sin().powf(1.6)
}

/// A pill centred on the origin, `long` along x and `short` across it, fully rounded.
fn pill_path(ctx: &mut Canvas2d, long: f64, short: f64) {
    let r = short / 2.0;
    let half = long / 2.0 - r;
    ctx.begin_path();
    ctx.arc(-half, 0.0, r, PI / 2.0, PI * 3.0 / 2.0);
    ctx.arc(half, 0.0, r, -PI / 2.0, PI / 2.0);
    ctx.close_path();
}

/// A handle's face: white at rest, tinting in as it grows under the pointer, and accent at
/// once while dragged.
fn control_fill(sel: &Selection, control: &str) -> String {
    if sel.held && sel.hot.as_deref() == Some(control) {
        return look().accent.clone();
    }
    let look = look();
    mix_hex(
        &look.handle,
        &look.hover,
        sel.grown.get(control).copied().unwrap_or(0.0),
    )
}

/// A handle, its path already built: a flat face with an accent rim.
fn paint_control(ctx: &mut Canvas2d, sel: &Selection, control: &str) {
    ctx.set_fill_color(&control_fill(sel, control));
    ctx.fill(None);
    ctx.set_stroke_color(&look().accent);
    ctx.set_line_width(CONTROL_LINE_PX);
    ctx.stroke();
}

/// A control that is a reading as much as a handle (the pivot): hollow, with white under
/// the rim, and filled only by the hand.
fn paint_hollow(ctx: &mut Canvas2d, sel: &Selection, control: &str, rim: f64) {
    let held = sel.held && sel.hot.as_deref() == Some(control);
    if held || sel.grown.get(control).copied().unwrap_or(0.0) > 0.0 {
        ctx.set_fill_color(&control_fill(sel, control));
        ctx.fill(None);
    }
    ctx.set_stroke_color("#ffffff");
    ctx.set_line_width(CONTROL_HALO_PX);
    ctx.stroke();
    ctx.set_stroke_color(&look().accent);
    ctx.set_line_width(rim);
    ctx.stroke();
}

/// How much bigger to draw a control the hand is on, part way while it is still growing.
fn control_grow(sel: &Selection, control: &str) -> f64 {
    sel.grown.get(control).copied().unwrap_or(0.0) * CONTROL_GROW_PX
}

/// Two hex colours mixed, as `rgb(r, g, b)`.
fn mix_hex(from: &str, to: &str, t: f64) -> String {
    if t <= 0.0 {
        return from.to_string();
    }
    if t >= 1.0 {
        return to.to_string();
    }
    let hex = |s: &str| i64::from_str_radix(s.trim_start_matches('#'), 16).unwrap_or(0);
    let (a, b) = (hex(from), hex(to));
    let ch = |shift: u32| {
        let x = ((a >> shift) & 255) as f64;
        let y = ((b >> shift) & 255) as f64;
        // `Math.round`: halves up.
        (x + (y - x) * t + 0.5).floor()
    };
    format!("rgb({}, {}, {})", ch(16), ch(8), ch(0))
}

/// A selected arrow's frame: the arrow traced in a hairline of accent, a knob on each end,
/// and one riding its middle that bends it.
fn draw_segment_ends(ctx: &mut Canvas2d, v: &Viewport, ends: &SegmentEnds, sel: &Selection) {
    let a = to_screen(v, ends.span[0].x, ends.span[0].y);
    let b = to_screen(v, ends.span[1].x, ends.span[1].y);
    ctx.set_line_width(1.0);
    ctx.set_stroke_color(&look().accent);
    ctx.begin_path();
    ctx.move_to(a.0, a.1);
    match (&ends.bends, &ends.curve, ends.bend) {
        (Some(bends), _, _) => {
            for p in bends {
                let (x, y) = to_screen(v, p.x, p.y);
                ctx.line_to(x, y);
            }
            ctx.line_to(b.0, b.1);
        }
        (None, Some(_), Some(bend)) => {
            let c = curve_control(ends.span[0], ends.span[1], bend);
            let (cx, cy) = to_screen(v, c.x, c.y);
            ctx.quadratic_curve_to(cx, cy, b.0, b.1);
        }
        _ => ctx.line_to(b.0, b.1),
    }
    ctx.stroke();
    for (p, draggable, control) in [(a, ends.a, "a"), (b, ends.b, "b")] {
        if !draggable {
            continue;
        }
        ctx.begin_path();
        ctx.arc(
            p.0,
            p.1,
            KNOB_PX / 2.0 + control_grow(sel, control),
            0.0,
            PI * 2.0,
        );
        paint_control(ctx, sel, control);
    }
    let Some(bend) = ends.bend else {
        return;
    };
    // A bow's tangent at its middle is the chord's, so the knob lies along the arrow there.
    let at = to_screen(v, bend.x, bend.y);
    draw_rider(ctx, sel, "bend", at, (b.1 - a.1).atan2(b.0 - a.0), 1.0);
}

/// A knob that rides a line, centred on `at` and laid at `angle`.
fn draw_rider(
    ctx: &mut Canvas2d,
    sel: &Selection,
    control: &str,
    at: (f64, f64),
    angle: f64,
    unit: f64,
) {
    let grow = control_grow(sel, control) * 2.0;
    ctx.save();
    ctx.translate(at.0, at.1);
    ctx.rotate(angle);
    pill_path(
        ctx,
        (RIDER_LONG_PX + grow) * unit,
        (RIDER_SHORT_PX + grow) * unit,
    );
    paint_control(ctx, sel, control);
    ctx.restore();
}

/// The red delete handle, at a fixed screen size; brighter and bigger under the pointer.
fn draw_delete_handle(ctx: &mut Canvas2d, v: &Viewport, at: Point, grow: f64) {
    let (dx, dy) = to_screen(v, at.x, at.y);
    let radius = DELETE_PX + grow;
    ctx.begin_path();
    ctx.arc(dx, dy, radius, 0.0, PI * 2.0);
    ctx.set_fill_color(&mix_hex("#C8102E", "#E31B3D", grow / CONTROL_GROW_PX));
    ctx.fill(None);
    ctx.set_line_width(1.5);
    ctx.set_stroke_color("#ffffff");
    ctx.stroke();
    let s = radius * 0.45;
    ctx.begin_path();
    ctx.move_to(dx - s, dy - s);
    ctx.line_to(dx + s, dy + s);
    ctx.move_to(dx + s, dy - s);
    ctx.line_to(dx - s, dy + s);
    ctx.stroke();
}

/// Where a snap engaged: a hairline of accent across the whole surface on each axis that
/// caught, the crop frames' guide, which says why the edge stopped short of the pointer.
fn draw_guides(ctx: &mut Canvas2d, v: &Viewport, guides: Guides) {
    let (ex, ey, ew, eh) = ctx.extent();
    ctx.save();
    ctx.set_line_width(1.0);
    ctx.set_stroke_color(&look().accent);
    ctx.begin_path();
    if let Some(x) = guides.x {
        let sx = to_screen(v, x, 0.0).0;
        ctx.move_to(sx, ey);
        ctx.line_to(sx, ey + eh);
    }
    if let Some(y) = guides.y {
        let sy = to_screen(v, 0.0, y).1;
        ctx.move_to(ex, sy);
        ctx.line_to(ex + ew, sy);
    }
    ctx.stroke();
    ctx.restore();
}

/// The rubber band: a hairline of accent over a faint fill, in screen space.
fn draw_marquee(ctx: &mut Canvas2d, v: &Viewport, rect: Area) {
    let (x, y) = to_screen(v, rect.x, rect.y);
    let (w, h) = (rect.w * viewport_scale(v), rect.h * viewport_scale(v));
    ctx.save();
    // `1a` is 10% alpha on the accent's hex.
    ctx.set_fill_color(&format!("{}1a", look().accent));
    ctx.fill_rect(x, y, w, h);
    ctx.set_line_width(1.0);
    ctx.set_stroke_color(&look().accent);
    ctx.stroke_rect(x, y, w, h);
    ctx.restore();
}

#[cfg(test)]
mod tests;
