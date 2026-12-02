//! The part of `render/measure.ts` the renderer stands on: the font a text node is set in,
//! the size a drawn box fits its writing at, and where its first baseline sits.
//!
//! Measurement needs a canvas here, where the TypeScript side keeps a context of its own, so
//! the functions that measure take the one being drawn on.

use drawzee_canvas::canvas2d::{dom_baseline, Canvas2d};

use crate::model::matrix::scale_of;
use crate::model::shapes::{
    is_constrained_text, text_face_of, Shape, TextAlign, TextFace, TextFont, Transform,
};
use crate::render::fonts::{MONO_FONT_FAMILY, SANS_FONT_FAMILY, TEXT_FONT_FAMILY};

/// Line advance as a multiple of the font size, shared with every editor's `line-height`.
pub const TEXT_LINE_HEIGHT: f64 = 1.2;

/// The size a text node with no `fontSize` is set at.
pub const TEXT_DEFAULT_SIZE: f64 = 24.0;

/// The smallest a constrained node's text is ever set at.
const MIN_FIT_SIZE: f64 = 2.0;

/// The canvas font shorthand for a size and face.
pub fn text_font(font_size: f64, face: TextFace) -> String {
    let family = match face.font {
        TextFont::Hand => TEXT_FONT_FAMILY,
        TextFont::Sans => SANS_FONT_FAMILY,
        TextFont::Mono => MONO_FONT_FAMILY,
    };
    let weight = if face.bold { "bold " } else { "" };
    format!("{weight}{font_size}px {family}")
}

/// How far a line is set in from its box's left edge; `free` is the box's width less the
/// line's.
pub fn align_indent(free: f64, align: TextAlign) -> f64 {
    match align {
        TextAlign::Left => 0.0,
        TextAlign::Center => free * 0.5,
        TextAlign::Right => free,
    }
}

/// How many spaces apart tab stops are: the editor's `tab-size`.
pub const TEXT_TAB_SIZE: f64 = 4.0;

/// A stretch of one line with no tab in it, and where it starts on the line.
#[derive(Clone, Debug, PartialEq)]
pub struct LineRun<'a> {
    pub text: &'a str,
    pub x: f64,
}

/// Where a tab starting at `x` ends: the next stop, or the one after it when the next is under
/// half a space away, as a browser sets one in the textarea typed into.
pub fn tab_stop(x: f64, space: f64) -> f64 {
    let stride = TEXT_TAB_SIZE * space;
    if stride.is_nan() || stride <= 0.0 {
        return x;
    }
    let mut reach = stride - x % stride;
    if reach < space / 2.0 {
        reach += stride;
    }
    x + reach
}

fn lay_tabs<'a>(line: &'a str, measure: &mut impl FnMut(&str) -> f64) -> (Vec<LineRun<'a>>, f64) {
    let space = measure(" ");
    let mut runs = Vec::new();
    let mut x = 0.0;
    for (i, text) in line.split('\t').enumerate() {
        if i > 0 {
            x = tab_stop(x, space);
        }
        if text.is_empty() {
            continue;
        }
        runs.push(LineRun { text, x });
        x += measure(text);
    }
    (runs, x)
}

/// The pieces a line is handed to a canvas in: a canvas sets a tab as one space, so a line
/// with tabs is cut at them and each run placed at its stop. `measure` is asked only then.
pub fn line_runs<'a>(line: &'a str, mut measure: impl FnMut(&str) -> f64) -> Vec<LineRun<'a>> {
    if line.contains('\t') {
        lay_tabs(line, &mut measure).0
    } else {
        vec![LineRun { text: line, x: 0.0 }]
    }
}

/// How far one line reaches, tabs included.
pub fn line_width(line: &str, mut measure: impl FnMut(&str) -> f64) -> f64 {
    if line.contains('\t') {
        lay_tabs(line, &mut measure).1
    } else {
        measure(line)
    }
}

/// The widest line of `text` set at `font_size`, in logical units. Leaves `ctx` as it was.
pub fn text_width(ctx: &mut Canvas2d, text: &str, font_size: f64, face: TextFace) -> f64 {
    ctx.save();
    ctx.set_font(&text_font(font_size, face));
    let widest = text
        .split('\n')
        .map(|line| line_width(line, |s| ctx.measure_text(s)))
        .fold(0.0, f64::max);
    ctx.restore();
    widest
}

/// The size a text node's own font size names.
pub fn font_size_of(shape: &Shape) -> f64 {
    shape.style.font_size.unwrap_or(TEXT_DEFAULT_SIZE)
}

/// The largest size `text` can be set at and still sit inside a `w`x`h` box, never above `max`.
pub fn fit_font_size(
    ctx: &mut Canvas2d,
    text: &str,
    w: f64,
    h: f64,
    max: f64,
    face: TextFace,
) -> f64 {
    let lines = text.split('\n').count() as f64;
    let by_height = h / (lines * TEXT_LINE_HEIGHT);
    let widest = text_width(ctx, text, max, face);
    let by_width = if widest > 0.0 { max * w / widest } else { max };
    MIN_FIT_SIZE.max(max.min(by_height).min(by_width))
}

/// How a text node's writing is laid out: the frame to draw it in, the box it fills in that
/// frame, and the size it is set at there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextLayout {
    pub pose: Transform,
    pub w: f64,
    pub h: f64,
    pub font_size: f64,
}

/// A constrained node is laid out in page space, its frame carrying the node's place and
/// turn but not its scale; an unconstrained one stays in its own space and scales whole.
pub fn text_layout(ctx: &mut Canvas2d, shape: &Shape) -> TextLayout {
    let g = &shape.geometry;
    let max = font_size_of(shape);
    let t = shape.transform;
    if !is_constrained_text(shape) {
        return TextLayout {
            pose: t,
            w: g.w,
            h: g.h,
            font_size: max,
        };
    }
    let (sx, sy) = scale_of(&t);
    let fx = if sx.is_finite() && sx > 0.0 { sx } else { 1.0 };
    let fy = if sy.is_finite() && sy > 0.0 { sy } else { 1.0 };
    let (w, h) = (g.w * fx, g.h * fy);
    TextLayout {
        pose: [t[0] / fx, t[1] / fx, t[2] / fy, t[3] / fy, t[4], t[5]],
        w,
        h,
        font_size: fit_font_size(
            ctx,
            g.text.as_deref().unwrap_or(""),
            w,
            h,
            max,
            text_face_of(&shape.style),
        ),
    }
}

/// How many page units one unit of a text node's layout frame is.
pub fn text_layout_scale(pose: &Transform) -> f64 {
    let (sx, _) = scale_of(pose);
    if sx.is_finite() && sx > 0.0 {
        sx
    } else {
        1.0
    }
}

/// How far below a line box's top its baseline sits, in the units `font_size` is given in.
/// `px` is how many CSS pixels one of those units is. Where there is a DOM (a browser) it is
/// asked, at the size the text is laid out at (`domBaseline`); elsewhere the answer is the
/// half-leading plus the face's ascent, which is what the TypeScript side gives wherever there
/// is no DOM. Expects the text font to be set on `ctx`.
pub fn baseline_offset(ctx: &mut Canvas2d, font_size: f64, px: f64, face: TextFace) -> f64 {
    if px > 0.0 {
        let size = (font_size * px * 100.0).round() / 100.0;
        let font = text_font(size, face);
        if let Some(measured) = dom_baseline(&font, size * TEXT_LINE_HEIGHT) {
            return measured / px;
        }
    }
    let m = ctx.measure_text_metrics("Mg");
    let ascent = if m.font_ascent.is_finite() {
        m.font_ascent
    } else {
        font_size * 0.8
    };
    let descent = if m.font_descent.is_finite() {
        m.font_descent
    } else {
        font_size * 0.2
    };
    (font_size * TEXT_LINE_HEIGHT - (ascent + descent)) / 2.0 + ascent
}
