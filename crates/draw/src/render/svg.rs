//! A scene as an SVG document, painted by the same code that paints it onto a canvas
//! ([`paint_shape`] over [`Svg`]), so the file shows what the screen shows, in paths.
//!
//! What only pixels can show is painted onto a canvas alongside, every mark in order, and
//! laid into the file as a picture of just that: a mosaic's blocks and a lens's enlargement,
//! clipped to their own outline, and the edge or shadow a finish casts, under the mark itself
//! in paths. A spotlight's dim is a mask.

use drawzee_canvas::canvas2d::{Canvas2d, Image};
use drawzee_canvas::paint::Paint;
use drawzee_canvas::svg::Svg;

use crate::model::shapes::{
    finish_of, takes_finish, text_face_of, Finish, Shape, ShapeType, TextFont,
};
use crate::render::fonts::text_font_face_css;
use crate::render::geometry::bounds;
use crate::render::look::look;
use crate::render::mosaic::{lens_path, region_path, MosaicPass, MosaicSource};
use crate::render::renderer::{
    draw_shape, draw_spotlights, finished, magnifier_lens, paint_shape, spot_outline, ClipOf,
    Pictures,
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
    let mut svg = Svg::new(width, height);
    if shapes.iter().any(set_in_bundled_face) {
        svg.add_style(&text_font_face_css());
    }
    if let Some(under) = &under {
        let (w, h) = (f64::from(under.width()), f64::from(under.height()));
        svg.draw_image(under, 0.0, 0.0, w, h, 0.0, 0.0, width, height);
    }
    if let Some(color) = paper {
        svg.set_fill_color(color);
        svg.fill_rect(0.0, 0.0, width, height);
    }
    // Only where something needs pixels, and then every mark goes onto it too: a mosaic
    // hides what is under it, and so has to be shown it.
    let mut raster = shapes.iter().any(needs_pixels).then(|| {
        let mut c = Canvas2d::new((width * rs).ceil() as i32, (height * rs).ceil() as i32);
        c.set_transform([rs, 0.0, 0.0, rs, 0.0, 0.0]);
        c
    });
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
    for shape in shapes {
        if shape.kind == ShapeType::Spotlight {
            if spots
                .first()
                .is_some_and(|first| std::ptr::eq(*first, shape))
            {
                dim(&mut svg, raster.as_mut(), v, &spots);
            }
            continue;
        }
        if shape.kind == ShapeType::Image {
            name_source(&mut svg, shape, &mut images);
        }
        let clip = clip_of.and_then(|f| f(shape));
        if clip.as_ref().is_some_and(|c| c.is_empty()) {
            continue;
        }
        if let Some(clip) = &clip {
            let scale = viewport_scale(v);
            let clip_to = |ctx: &mut dyn FnMut(f64, f64, f64, f64)| {
                for r in clip {
                    let (ox, oy) = to_screen(v, r.x, r.y);
                    ctx(ox, oy, r.w * scale, r.h * scale);
                }
            };
            svg.save();
            svg.begin_path();
            clip_to(&mut |x, y, w, h| svg.rect(x, y, w, h));
            svg.clip(None);
            if let Some(r) = raster.as_mut() {
                r.save();
                r.begin_path();
                clip_to(&mut |x, y, w, h| r.rect(x, y, w, h));
                r.clip(None);
            }
        }
        write_shape(
            &mut svg,
            raster.as_mut(),
            v,
            shape,
            &mut pass,
            &mut images,
            rs,
        );
        if clip.is_some() {
            svg.restore();
            if let Some(r) = raster.as_mut() {
                r.restore();
            }
        }
    }
    svg.finish()
}

fn needs_pixels(shape: &Shape) -> bool {
    matches!(
        shape.kind,
        ShapeType::Mosaic | ShapeType::Magnifier | ShapeType::Spotlight
    ) || (finish_of(&shape.style) != Finish::None && takes_finish(shape.kind))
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

#[allow(clippy::too_many_arguments)]
fn write_shape(
    svg: &mut Svg,
    raster: Option<&mut Canvas2d>,
    v: &Viewport,
    shape: &Shape,
    pass: &mut MosaicPass,
    images: &mut Option<Pictures>,
    rs: f64,
) {
    let Some(raster) = raster else {
        paint_shape(svg, v, shape, pass, images);
        return;
    };
    match shape.kind {
        ShapeType::Mosaic => {
            draw_shape(raster, v, shape, pass, images);
            let b = bounds(shape);
            let (x0, y0) = to_screen(v, b.min_x, b.min_y);
            let (x1, y1) = to_screen(v, b.max_x, b.max_y);
            svg.save();
            region_path(svg, v, shape);
            svg.clip(None);
            patch(svg, raster, [x0, y0, x1 - x0, y1 - y0], rs);
            svg.restore();
            return;
        }
        ShapeType::Magnifier => {
            draw_shape(raster, v, shape, pass, images);
            if let Some(lens) = magnifier_lens(shape, v) {
                svg.save();
                svg.begin_path();
                lens_path(svg, lens.pb, lens.bx, lens.by, lens.corner);
                svg.clip(None);
                let (bx, by) = (lens.bx, lens.by);
                patch(
                    svg,
                    raster,
                    [lens.pb.0 - bx, lens.pb.1 - by, bx * 2.0, by * 2.0],
                    rs,
                );
                svg.restore();
            }
            // The rims and the line back, which are paths.
            paint_shape(svg, v, shape, pass, images);
            return;
        }
        _ => {}
    }
    if finish_of(&shape.style) != Finish::None && takes_finish(shape.kind) {
        if let Some(laid) = finished(raster, v, shape, pass, images) {
            if let Some((under, (x, y))) = &laid.under {
                lay(svg, under, x / rs, y / rs, rs);
            }
            laid.lay(raster);
        }
        paint_shape(svg, v, shape, pass, images);
        return;
    }
    draw_shape(raster, v, shape, pass, images);
    paint_shape(svg, v, shape, pass, images);
}

/// The spotlights' dim: everything but what they open, in the colour of the last of them.
fn dim(svg: &mut Svg, raster: Option<&mut Canvas2d>, v: &Viewport, spots: &[&Shape]) {
    let Some(last) = spots.last() else {
        return;
    };
    if let Some(raster) = raster {
        draw_spotlights(raster, v, spots);
    }
    svg.begin_path();
    for spot in spots {
        spot_outline(svg, v, spot);
    }
    svg.fill_outside_path(&last.style.color);
}

/// The part of `raster` over `[x, y, w, h]` in file units, laid into the file where it is.
fn patch(svg: &mut Svg, raster: &mut Canvas2d, [x, y, w, h]: [f64; 4], rs: f64) {
    let (cw, ch) = raster.size();
    let x0 = (x * rs).floor().max(0.0);
    let y0 = (y * rs).floor().max(0.0);
    let x1 = ((x + w) * rs).ceil().min(f64::from(cw));
    let y1 = ((y + h) * rs).ceil().min(f64::from(ch));
    if !(x1 > x0 && y1 > y0) {
        return;
    }
    let (pw, ph) = (x1 - x0, y1 - y0);
    let mut part = Canvas2d::new(pw as i32, ph as i32);
    let whole = raster.snapshot();
    part.draw_image(&whole, x0, y0, pw, ph, 0.0, 0.0, pw, ph);
    lay(svg, &part.snapshot(), x0 / rs, y0 / rs, rs);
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
