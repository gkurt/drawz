//! `model/ground.ts`: what a drawing is made on, painted behind its marks. The colour runs
//! under the whole view and is part of the picture; the pattern, ruled in the drawing's own
//! units so it pans and zooms with the ink, and the sheet's outline are guides for drawing,
//! which no mosaic, lens or export sees.

use serde::Deserialize;

use crate::model::matrix::{apply, invert};
use crate::render::viewport::{viewport_scale, Viewport};
use drawzee_canvas::canvas2d::Canvas2d;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Ground {
    /// Hex, alpha allowed; `None` lets whatever is behind the drawing show.
    pub color: Option<String>,
    pub pattern: String,
    /// Between the pattern's lines or dots, in logical units.
    pub spacing: f64,
    pub sheet: Option<Sheet>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct Sheet {
    pub w: f64,
    pub h: f64,
}

/// Paints a pattern this module does not know, answering whether it did.
pub type GroundPainter<'a> = &'a mut dyn FnMut(&mut Canvas2d, &str) -> bool;

/// Below this many screen px apart a pattern's marks merge into a tint, so it fades out
/// over the next [`FADE_PX`] as the view zooms out.
const DENSE_PX: f64 = 4.0;
const FADE_PX: f64 = 6.0;
/// More marks than this in one paint and the pattern is too fine to read anyway.
const MARKS_MAX: f64 = 60_000.0;
/// A graph's heavier line, every this many.
const GRAPH_MAJOR: i64 = 5;

/// A ground to paint, and how: `guides` are its pattern and its sheet's outline, which help
/// the user draw and are no part of the picture (an export leaves them out); `custom` paints a
/// pattern only the page knows.
pub struct GroundPaint<'a> {
    pub ground: &'a Ground,
    pub guides: bool,
    pub custom: Option<GroundPainter<'a>>,
}

/// Paint `paint` behind everything already on the canvas: the sheet's outline, then the
/// pattern, then the colour. Behind rather than first, so the marks are painted, and read back
/// by a mosaic or a lens, with none of the ground under them.
pub fn draw_ground(ctx: &mut Canvas2d, v: &Viewport, paint: GroundPaint) {
    let GroundPaint {
        ground,
        guides,
        custom,
    } = paint;
    let view = visible(ctx);
    let ink = Ink::over(ground.color.as_deref());
    ctx.save();
    ctx.set_composite("destination-over");
    if guides {
        if let Some(sheet) = ground.sheet {
            let (x0, y0) = apply(v, 0.0, 0.0);
            let s = viewport_scale(v);
            ctx.set_line_width(1.0);
            ctx.set_stroke_rgba(ink.rgb.0, ink.rgb.1, ink.rgb.2, ink.sheet);
            ctx.stroke_rect(x0, y0, sheet.w * s, sheet.h * s);
        }
        match ground.pattern.as_str() {
            "none" | "" => {}
            "dots" => dots(ctx, v, view, ground.spacing, &ink, false),
            "isometric" => dots(ctx, v, view, ground.spacing, &ink, true),
            "grid" => lines(ctx, v, view, ground.spacing, &ink, Rule::Grid),
            "graph" => lines(ctx, v, view, ground.spacing, &ink, Rule::Graph),
            "lines" => lines(ctx, v, view, ground.spacing, &ink, Rule::Lines),
            other => {
                if let Some(paint) = custom {
                    ctx.save();
                    paint(ctx, other);
                    ctx.restore();
                }
            }
        }
    }
    if let Some(color) = &ground.color {
        ctx.set_fill_color(color);
        ctx.fill_rect(view.0, view.1, view.2 - view.0, view.3 - view.1);
    }
    ctx.restore();
}

/// The canvas's whole extent in the coordinates it is drawn in: `(x0, y0, x1, y1)`.
fn visible(ctx: &Canvas2d) -> (f64, f64, f64, f64) {
    let (x, y, w, h) = ctx.extent();
    let back = invert(&ctx.get_transform());
    let (ax, ay) = apply(&back, x, y);
    let (bx, by) = apply(&back, x + w, y + h);
    (ax.min(bx), ay.min(by), ax.max(bx), ay.max(by))
}

/// The pattern's ink: dark over a light ground, light over a dark one, so every ground a
/// picker offers wears its pattern without a second colour to choose.
struct Ink {
    rgb: (f64, f64, f64),
    dots: f64,
    lines: f64,
    minor: f64,
    sheet: f64,
}

impl Ink {
    fn over(color: Option<&str>) -> Ink {
        let dark = color
            .and_then(rgb)
            .is_some_and(|(r, g, b)| luminance(r, g, b) < 0.45);
        if dark {
            Ink {
                rgb: (255.0, 255.0, 255.0),
                dots: 0.32,
                lines: 0.16,
                minor: 0.09,
                sheet: 0.4,
            }
        } else {
            Ink {
                rgb: (15.0, 23.0, 42.0),
                dots: 0.3,
                lines: 0.13,
                minor: 0.07,
                sheet: 0.35,
            }
        }
    }
}

fn rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let d = hex.strip_prefix('#')?;
    let channel = |s: &str| u8::from_str_radix(s, 16).ok().map(f64::from);
    match d.len() {
        3 | 4 => {
            let one = |i: usize| channel(&d[i..=i].repeat(2));
            Some((one(0)?, one(1)?, one(2)?))
        }
        6 | 8 => Some((
            channel(d.get(0..2)?)?,
            channel(d.get(2..4)?)?,
            channel(d.get(4..6)?)?,
        )),
        _ => None,
    }
}

/// Relative luminance, 0–1.
fn luminance(r: f64, g: f64, b: f64) -> f64 {
    let lin = |c: f64| {
        let c = c / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/// How much of a pattern shows with its marks `px` apart on screen.
fn fade(px: f64) -> f64 {
    ((px - DENSE_PX) / FADE_PX).clamp(0.0, 1.0)
}

/// The logical span `view` shows, `(x0, y0, x1, y1)`.
fn logical(v: &Viewport, view: (f64, f64, f64, f64)) -> (f64, f64, f64, f64) {
    let back = invert(v);
    let (ax, ay) = apply(&back, view.0, view.1);
    let (bx, by) = apply(&back, view.2, view.3);
    (ax.min(bx), ay.min(by), ax.max(bx), ay.max(by))
}

fn dots(
    ctx: &mut Canvas2d,
    v: &Viewport,
    view: (f64, f64, f64, f64),
    spacing: f64,
    ink: &Ink,
    isometric: bool,
) {
    let s = viewport_scale(v);
    let px = spacing * s;
    let alpha = ink.dots * fade(px);
    if alpha <= 0.0 {
        return;
    }
    let row = if isometric {
        spacing * 3f64.sqrt() / 2.0
    } else {
        spacing
    };
    let (x0, y0, x1, y1) = logical(v, view);
    let (i0, i1) = (
        (x0 / spacing).floor() as i64 - 1,
        (x1 / spacing).ceil() as i64 + 1,
    );
    let (j0, j1) = ((y0 / row).floor() as i64, (y1 / row).ceil() as i64);
    if ((i1 - i0) * (j1 - j0)) as f64 > MARKS_MAX {
        return;
    }
    let r = (px * 0.06).clamp(0.75, 2.0);
    ctx.set_fill_rgba(ink.rgb.0, ink.rgb.1, ink.rgb.2, alpha);
    ctx.begin_path();
    for j in j0..=j1 {
        let shift = if isometric && j.rem_euclid(2) == 1 {
            spacing / 2.0
        } else {
            0.0
        };
        for i in i0..=i1 {
            let (x, y) = apply(v, i as f64 * spacing + shift, j as f64 * row);
            ctx.move_to(x + r, y);
            ctx.arc(x, y, r, 0.0, std::f64::consts::TAU);
        }
    }
    ctx.fill(None);
}

#[derive(Clone, Copy, PartialEq)]
enum Rule {
    Grid,
    Graph,
    Lines,
}

fn lines(
    ctx: &mut Canvas2d,
    v: &Viewport,
    view: (f64, f64, f64, f64),
    spacing: f64,
    ink: &Ink,
    rule: Rule,
) {
    let s = viewport_scale(v);
    let (x0, y0, x1, y1) = logical(v, view);
    let ruled = |ctx: &mut Canvas2d, step: f64, alpha: f64, skip: Option<i64>| {
        if alpha <= 0.0 || ((x1 - x0) / step + (y1 - y0) / step) > MARKS_MAX {
            return;
        }
        ctx.set_stroke_rgba(ink.rgb.0, ink.rgb.1, ink.rgb.2, alpha);
        ctx.begin_path();
        let mut across = |vertical: bool| {
            let (a0, a1) = if vertical { (x0, x1) } else { (y0, y1) };
            for k in (a0 / step).floor() as i64..=(a1 / step).ceil() as i64 {
                if skip.is_some_and(|every| k.rem_euclid(every) == 0) {
                    continue;
                }
                let at = k as f64 * step;
                let (from, to) = if vertical {
                    (apply(v, at, y0), apply(v, at, y1))
                } else {
                    (apply(v, x0, at), apply(v, x1, at))
                };
                ctx.move_to(from.0, from.1);
                ctx.line_to(to.0, to.1);
            }
        };
        if rule != Rule::Lines {
            across(true);
        }
        across(false);
        ctx.stroke();
    };
    ctx.set_line_width(1.0);
    match rule {
        Rule::Grid => ruled(ctx, spacing, ink.lines * fade(spacing * s), None),
        Rule::Lines => ruled(ctx, spacing, ink.lines * 1.3 * fade(spacing * s), None),
        Rule::Graph => {
            ruled(
                ctx,
                spacing,
                ink.minor * fade(spacing * s),
                Some(GRAPH_MAJOR),
            );
            let major = spacing * GRAPH_MAJOR as f64;
            ruled(ctx, major, ink.lines * 1.4 * fade(major * s), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pattern_on_a_dark_ground_is_light() {
        assert_eq!(Ink::over(Some("#0b1220")).rgb, (255.0, 255.0, 255.0));
        assert_ne!(Ink::over(Some("#fef3c7")).rgb, (255.0, 255.0, 255.0));
        assert_ne!(Ink::over(None).rgb, (255.0, 255.0, 255.0));
    }

    #[test]
    fn a_pattern_too_fine_to_read_is_not_drawn() {
        assert_eq!(fade(DENSE_PX), 0.0);
        assert_eq!(fade(DENSE_PX + FADE_PX), 1.0);
    }

    #[test]
    fn a_ground_reads_from_the_page_form() {
        let g: Ground = serde_json::from_str(
            r##"{"color":"#ffffff","pattern":"dots","spacing":24,"sheet":{"w":800,"h":600}}"##,
        )
        .unwrap();
        assert_eq!(g.sheet, Some(Sheet { w: 800.0, h: 600.0 }));
        let none: Ground =
            serde_json::from_str(r#"{"color":null,"pattern":"none","spacing":24,"sheet":null}"#)
                .unwrap();
        assert_eq!(none.color, None);
    }
}
