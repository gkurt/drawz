//! A scene as an SVG document, painted by the same code that paints it onto a canvas
//! ([`paint_shape`] over [`Svg`]), so the file shows what the screen shows, in paths.
//!
//! What only pixels can show is painted onto a canvas alongside, every mark in order, and
//! laid into the file as a picture of just that: a mosaic's blocks and a lens's enlargement,
//! clipped to their own outline, and the edge or shadow a finish casts, under the mark itself
//! in paths. A spotlight's dim is a mask.
//!
//! A mosaic is a redaction, so nothing it hides reaches the file: a mark a later mosaic
//! overlaps is laid in as a picture rather than paths, and every picture laid in, the one
//! the drawing was made over included, has every later mosaic's region cut out of it.

use drawz_canvas::canvas2d::{Canvas2d, Image};
use drawz_canvas::paint::Paint;
use drawz_canvas::svg::Svg;

use crate::model::shapes::{multiplies, text_face_of, Bounds, Shape, ShapeType, TextFont};
use crate::render::fonts::text_font_face_css;
use crate::render::geometry::bounds;
use crate::render::look::look;
use crate::render::mosaic::{lens_path, region_path, MosaicPass, MosaicSource};
use crate::render::renderer::{
    draw_shape, draw_spotlights, finished, layered_finish, magnifier_lens, overlaps, paint_shape,
    reach, spot_outline, ClipOf, Pictures, ShapeClip,
};
use crate::render::viewport::{to_screen, viewport_scale, Viewport};

const IDENTITY: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// What a scene is written as an SVG with, besides its shapes.
pub struct SvgScene<'a> {
    /// The file's size in its own units; `v` maps the page onto it.
    pub width: f64,
    pub height: f64,
    /// Canvas pixels to a file unit for what is laid in as a picture.
    pub raster_scale: f64,
    /// The picture the drawing was made over, stretched over the whole file, under everything.
    pub under: Option<Image>,
    /// The ground's colour, over that and under every mark.
    pub paper: Option<&'a str>,
}

/// A mosaic as what it hides: where it is in the paint order, and where it may paint.
struct Hider<'s> {
    at: usize,
    shape: &'s Shape,
    clip: Option<ShapeClip>,
}

/// Where the file is written: the recorder, the canvas every mark is also painted onto, and
/// how many of its pixels a file unit is.
struct Target<'v> {
    svg: Svg,
    raster: Option<Canvas2d>,
    v: &'v Viewport,
    rs: f64,
}

/// `shapes`, resolved and in paint order, as an SVG document.
pub fn scene_svg<'a>(
    v: &Viewport,
    shapes: &[Shape],
    scene: SvgScene,
    mut images: Option<Pictures>,
    mosaic: MosaicSource<'a>,
    clip_of: Option<ClipOf>,
) -> String {
    let SvgScene {
        width,
        height,
        raster_scale: rs,
        under,
        paper,
    } = scene;
    let hiders: Vec<Hider> = shapes
        .iter()
        .enumerate()
        .filter(|(_, s)| s.kind == ShapeType::Mosaic)
        .map(|(at, shape)| Hider {
            at,
            shape,
            clip: clip_of.and_then(|f| f(shape)),
        })
        .filter(|h| h.clip.as_ref().is_none_or(|c| !c.is_empty()))
        .collect();
    let mut t = Target {
        svg: Svg::new(width, height),
        // Only where something needs pixels, and then every mark goes onto it too: a mosaic
        // hides what is under it, and so has to be shown it.
        raster: shapes.iter().any(needs_pixels).then(|| {
            let mut c = Canvas2d::new((width * rs).ceil() as i32, (height * rs).ceil() as i32);
            c.set_transform([rs, 0.0, 0.0, rs, 0.0, 0.0]);
            c
        }),
        v,
        rs,
    };
    if shapes.iter().any(set_in_bundled_face) {
        t.svg.add_style(&text_font_face_css());
    }
    if let Some(under) = &under {
        let all: Vec<&Hider> = hiders.iter().collect();
        lay_under(&mut t, under, (width, height), &all);
    }
    if let Some(color) = paper {
        t.svg.set_fill_color(color);
        t.svg.fill_rect(0.0, 0.0, width, height);
    }
    let mut pass = MosaicPass::new(mosaic, None);
    pass.paper = paper.map(String::from);
    pass.ink_under = true;
    let spots: Vec<&Shape> = shapes
        .iter()
        .filter(|s| {
            s.kind == ShapeType::Spotlight
                && clip_of.and_then(|f| f(s)).is_none_or(|c| !c.is_empty())
        })
        .collect();
    for (i, shape) in shapes.iter().enumerate() {
        if shape.kind == ShapeType::Spotlight {
            if spots
                .first()
                .is_some_and(|first| std::ptr::eq(*first, shape))
            {
                dim(&mut t, &spots);
            }
            continue;
        }
        if shape.kind == ShapeType::Image {
            name_source(&mut t.svg, shape, &mut images);
        }
        let clip = clip_of.and_then(|f| f(shape));
        if clip.as_ref().is_some_and(|c| c.is_empty()) {
            continue;
        }
        if let Some(clip) = &clip {
            t.svg.save();
            clip_to(&mut t.svg, v, clip);
            if let Some(r) = t.raster.as_mut() {
                r.save();
                clip_to(r, v, clip);
            }
        }
        let later: Vec<&Hider> = hiders.iter().filter(|h| h.at > i).collect();
        write_shape(&mut t, shape, &mut pass, &mut images, &later);
        if clip.is_some() {
            t.svg.restore();
            if let Some(r) = t.raster.as_mut() {
                r.restore();
            }
        }
    }
    t.svg.finish()
}

/// Clip to `clip`, rectangles on the page.
fn clip_to(ctx: &mut impl Paint, v: &Viewport, clip: &ShapeClip) {
    let scale = viewport_scale(v);
    ctx.begin_path();
    for r in clip {
        let (x, y) = to_screen(v, r.x, r.y);
        ctx.rect(x, y, r.w * scale, r.h * scale);
    }
    ctx.clip(None);
}

fn needs_pixels(shape: &Shape) -> bool {
    matches!(
        shape.kind,
        ShapeType::Mosaic | ShapeType::Magnifier | ShapeType::Spotlight
    ) || layered_finish(shape)
}

/// Whether `shape` is written in the face the module bundles, which a reader of the file may
/// not have installed.
fn set_in_bundled_face(shape: &Shape) -> bool {
    shape.kind == ShapeType::Text
        && text_face_of(&shape.style).font == TextFont::Hand
        && look().hand.contains("Patrick Hand")
}

/// A picture shape whose own `src` is the picture it shows, written as that rather than as
/// pixels read back. One with a blob may have been shown its whole picture instead, which
/// only its pixels say.
fn name_source(svg: &mut Svg, shape: &Shape, images: &mut Option<Pictures>) {
    let g = &shape.geometry;
    if g.blob.is_some() {
        return;
    }
    let Some(src) = g.src.as_deref().filter(|s| s.starts_with("data:")) else {
        return;
    };
    if let Some(image) = images.as_mut().and_then(|pictures| pictures(g)) {
        svg.name_image(&image, src);
    }
}

/// `shape` into the file, `later` the mosaics painted after it.
fn write_shape(
    t: &mut Target,
    shape: &Shape,
    pass: &mut MosaicPass,
    images: &mut Option<Pictures>,
    later: &[&Hider],
) {
    let v = t.v;
    if multiplies(shape) && !layered_finish(shape) {
        t.svg.save();
        t.svg.multiply();
        write_marker(t, shape, pass, images, later);
        t.svg.restore();
        return;
    }
    let Some(raster) = t.raster.as_mut() else {
        paint_shape(&mut t.svg, v, shape, pass, images);
        return;
    };
    match shape.kind {
        ShapeType::Mosaic => {
            draw_shape(raster, v, shape, pass, images);
            t.svg.save();
            region_path(&mut t.svg, v, shape);
            t.svg.clip(None);
            patch(t, file_box(v, &bounds(shape)), later);
            t.svg.restore();
            return;
        }
        ShapeType::Magnifier => {
            draw_shape(raster, v, shape, pass, images);
            if let Some(lens) = magnifier_lens(shape, v) {
                t.svg.save();
                t.svg.begin_path();
                lens_path(&mut t.svg, lens.pb, lens.bx, lens.by, lens.corner);
                t.svg.clip(None);
                let (bx, by) = (lens.bx, lens.by);
                let area = [lens.pb.0 - bx, lens.pb.1 - by, bx * 2.0, by * 2.0];
                patch(t, area, later);
                t.svg.restore();
            }
            // The rims and the line back, which are paths.
            paint_shape(&mut t.svg, v, shape, pass, images);
            return;
        }
        _ => {}
    }
    let area = reach(shape);
    let over: Vec<&Hider> = later
        .iter()
        .copied()
        .filter(|h| overlaps(&area, &bounds(h.shape)))
        .collect();
    let cut = cut_out(t, shape, pass, images, &over);
    let rs = t.rs;
    let Some(raster) = t.raster.as_mut() else {
        return;
    };
    if let Some((cut, x, y)) = cut {
        draw_shape(raster, v, shape, pass, images);
        lay(&mut t.svg, &cut, x / rs, y / rs, rs);
        return;
    }
    if layered_finish(shape) {
        if let Some(laid) = finished(raster, v, shape, pass, images) {
            laid.lay(raster);
            if let Some((under, (x, y))) = &laid.under {
                lay(&mut t.svg, under, x / rs, y / rs, rs);
            }
        }
        paint_shape(&mut t.svg, v, shape, pass, images);
        return;
    }
    draw_shape(raster, v, shape, pass, images);
    paint_shape(&mut t.svg, v, shape, pass, images);
}

/// A marker multiplied with what is under it, written as ink alone: the file multiplies it.
fn write_marker(
    t: &mut Target,
    shape: &Shape,
    pass: &mut MosaicPass,
    images: &mut Option<Pictures>,
    later: &[&Hider],
) {
    let v = t.v;
    let mut plain = shape.clone();
    plain.style.blend = None;
    let area = reach(shape);
    let over: Vec<&Hider> = later
        .iter()
        .copied()
        .filter(|h| overlaps(&area, &bounds(h.shape)))
        .collect();
    let cut = cut_out(t, &plain, pass, images, &over);
    if let Some(raster) = t.raster.as_mut() {
        draw_shape(raster, v, shape, pass, images);
    }
    match cut {
        Some((cut, x, y)) => lay(&mut t.svg, &cut, x / t.rs, y / t.rs, t.rs),
        None => paint_shape(&mut t.svg, v, &plain, pass, images),
    }
}

/// A mark that later mosaics hide part of, as a picture of it alone with that part cut out,
/// and where it goes in the raster's pixels; `None` where they hide none of it. As paths, all
/// of it would be in the file under the mosaic's blocks.
fn cut_out(
    t: &mut Target,
    shape: &Shape,
    pass: &mut MosaicPass,
    images: &mut Option<Pictures>,
    over: &[&Hider],
) -> Option<(Image, f64, f64)> {
    if over.is_empty() {
        return None;
    }
    let (v, rs) = (t.v, t.rs);
    let (mut layer, x0, y0) = pixel_box(t.raster.as_ref()?, file_box(v, &reach(shape)), rs)?;
    draw_shape(&mut layer, v, shape, pass, images);
    // Whether the mosaics took any of it: a box near one is not a mark under one.
    let painted = alpha_sum(&mut layer);
    punch(&mut layer, v, over);
    (alpha_sum(&mut layer) != painted).then(|| (layer.snapshot(), x0, y0))
}

fn alpha_sum(layer: &mut Canvas2d) -> u64 {
    layer
        .pixels()
        .chunks_exact(4)
        .map(|p| u64::from(p[3]))
        .sum()
}

/// The spotlights' dim: everything but what they open, in the colour of the last of them.
fn dim(t: &mut Target, spots: &[&Shape]) {
    let Some(last) = spots.last() else {
        return;
    };
    if let Some(raster) = t.raster.as_mut() {
        draw_spotlights(raster, t.v, spots);
    }
    t.svg.begin_path();
    for spot in spots {
        spot_outline(&mut t.svg, t.v, spot);
    }
    t.svg.fill_outside_path(&last.style.color);
}

/// A box on the page in file units: `[x, y, w, h]`.
fn file_box(v: &Viewport, b: &Bounds) -> [f64; 4] {
    let corners = [
        to_screen(v, b.min_x, b.min_y),
        to_screen(v, b.max_x, b.min_y),
        to_screen(v, b.max_x, b.max_y),
        to_screen(v, b.min_x, b.max_y),
    ];
    let x0 = corners.iter().map(|c| c.0).fold(f64::INFINITY, f64::min);
    let y0 = corners.iter().map(|c| c.1).fold(f64::INFINITY, f64::min);
    let x1 = corners
        .iter()
        .map(|c| c.0)
        .fold(f64::NEG_INFINITY, f64::max);
    let y1 = corners
        .iter()
        .map(|c| c.1)
        .fold(f64::NEG_INFINITY, f64::max);
    [x0, y0, x1 - x0, y1 - y0]
}

/// A canvas over `[x, y, w, h]` in file units, in whole pixels of `raster` and held to it,
/// drawing in file units as `raster` does; with its origin in `raster`'s pixels.
fn pixel_box(raster: &Canvas2d, [x, y, w, h]: [f64; 4], rs: f64) -> Option<(Canvas2d, f64, f64)> {
    let (cw, ch) = raster.size();
    let x0 = (x * rs).floor().max(0.0);
    let y0 = (y * rs).floor().max(0.0);
    let x1 = ((x + w) * rs).ceil().min(f64::from(cw));
    let y1 = ((y + h) * rs).ceil().min(f64::from(ch));
    if !(x1 > x0 && y1 > y0) {
        return None;
    }
    let mut layer = Canvas2d::new((x1 - x0) as i32, (y1 - y0) as i32);
    layer.set_transform([rs, 0.0, 0.0, rs, -x0, -y0]);
    Some((layer, x0, y0))
}

/// The part of the raster over `area` in file units, with what `later` hides cut out, laid
/// into the file where it is.
fn patch(t: &mut Target, area: [f64; 4], later: &[&Hider]) {
    let (v, rs) = (t.v, t.rs);
    let Some(raster) = t.raster.as_mut() else {
        return;
    };
    let Some((mut part, x0, y0)) = pixel_box(raster, area, rs) else {
        return;
    };
    let (pw, ph) = part.size();
    let (pw, ph) = (f64::from(pw), f64::from(ph));
    let whole = raster.snapshot();
    part.save();
    part.set_transform(IDENTITY);
    part.draw_image(&whole, x0, y0, pw, ph, 0.0, 0.0, pw, ph);
    part.restore();
    punch(&mut part, v, later);
    lay(&mut t.svg, &part.snapshot(), x0 / rs, y0 / rs, rs);
}

/// The picture the drawing was made over, stretched over the file, with what every mosaic
/// hides cut out of it.
fn lay_under(t: &mut Target, under: &Image, (width, height): (f64, f64), hiders: &[&Hider]) {
    let (w, h) = (f64::from(under.width()), f64::from(under.height()));
    if hiders.is_empty() {
        t.svg
            .draw_image(under, 0.0, 0.0, w, h, 0.0, 0.0, width, height);
        return;
    }
    let rs = t.rs;
    let (pw, ph) = ((width * rs).ceil(), (height * rs).ceil());
    let mut cut = Canvas2d::new(pw as i32, ph as i32);
    cut.draw_image(under, 0.0, 0.0, w, h, 0.0, 0.0, pw, ph);
    cut.set_transform([rs, 0.0, 0.0, rs, 0.0, 0.0]);
    punch(&mut cut, t.v, hiders);
    lay(&mut t.svg, &cut.snapshot(), 0.0, 0.0, rs);
}

/// Clear what each of `hiders` covers out of `layer`, which draws in file units.
fn punch(layer: &mut Canvas2d, v: &Viewport, hiders: &[&Hider]) {
    for h in hiders {
        layer.save();
        if let Some(clip) = &h.clip {
            clip_to(layer, v, clip);
        }
        region_path(layer, v, h.shape);
        layer.set_composite("destination-out");
        layer.set_fill_color("#000000");
        layer.fill(None);
        layer.restore();
        layer.set_composite("source-over");
    }
}

/// A picture of canvas pixels laid into the file at `(x, y)`, `rs` of its pixels a unit.
fn lay(svg: &mut Svg, image: &Image, x: f64, y: f64, rs: f64) {
    let (w, h) = (f64::from(image.width()), f64::from(image.height()));
    svg.save();
    svg.set_transform(IDENTITY);
    svg.draw_image(image, 0.0, 0.0, w, h, x, y, w / rs, h / rs);
    svg.restore();
}

#[cfg(test)]
mod tests;
