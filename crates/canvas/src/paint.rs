//! What a mark is painted with: the part of Canvas 2D that vector paint needs, so one painter
//! draws onto pixels ([`Canvas2d`]) or into a file of paths ([`crate::svg::Svg`]) alike.
//! Work that needs pixels (layers, read-backs, compositing) stays on [`Canvas2d`] and is
//! reached through [`Paint::raster`].

use crate::canvas2d::{Canvas2d, Image, TextMetrics};

/// Canvas 2D's drawing state, paths, text and pictures, with its meaning: a path is set
/// under the transform current when each point is added, and painted under the one current
/// when it is filled or stroked.
pub trait Paint {
    /// The pixels under this target, where it has any.
    fn raster(&mut self) -> Option<&mut Canvas2d>;

    fn save(&mut self);
    fn restore(&mut self);
    fn translate(&mut self, x: f64, y: f64);
    fn scale(&mut self, x: f64, y: f64);
    fn rotate(&mut self, radians: f64);
    fn transform(&mut self, m: [f64; 6]);
    fn get_transform(&self) -> [f64; 6];
    fn set_transform(&mut self, m: [f64; 6]);

    fn set_line_width(&mut self, w: f64);
    fn set_line_cap(&mut self, cap: &str);
    fn set_line_join(&mut self, join: &str);
    fn set_miter_limit(&mut self, v: f64);
    fn set_line_dash(&mut self, segments: &[f64]);
    fn set_global_alpha(&mut self, a: f64);
    fn set_font(&mut self, css: &str);
    fn set_text_align(&mut self, v: &str);
    fn set_text_baseline(&mut self, v: &str);
    fn set_fill_color(&mut self, css: &str);
    fn set_stroke_color(&mut self, css: &str);

    fn begin_path(&mut self);
    fn close_path(&mut self);
    fn move_to(&mut self, x: f64, y: f64);
    fn line_to(&mut self, x: f64, y: f64);
    fn quadratic_curve_to(&mut self, cx: f64, cy: f64, x: f64, y: f64);
    fn rect(&mut self, x: f64, y: f64, w: f64, h: f64);
    fn arc_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, r: f64);
    fn arc(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64);
    fn arc_anticlockwise(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64);
    #[allow(clippy::too_many_arguments)]
    fn ellipse(&mut self, x: f64, y: f64, rx: f64, ry: f64, rotation: f64, start: f64, end: f64);
    fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64);

    fn fill(&mut self, rule: Option<&str>);
    fn stroke(&mut self);
    fn clip(&mut self, rule: Option<&str>);
    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64);
    fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64);

    fn measure_text(&mut self, text: &str) -> f64;
    fn measure_text_metrics(&mut self, text: &str) -> TextMetrics;
    fn fill_text(&mut self, text: &str, x: f64, y: f64);
    fn stroke_text(&mut self, text: &str, x: f64, y: f64);

    #[allow(clippy::too_many_arguments)]
    fn draw_image(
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
    );
}

impl Paint for Canvas2d {
    fn raster(&mut self) -> Option<&mut Canvas2d> {
        Some(self)
    }
    fn save(&mut self) {
        Canvas2d::save(self);
    }
    fn restore(&mut self) {
        Canvas2d::restore(self);
    }
    fn translate(&mut self, x: f64, y: f64) {
        Canvas2d::translate(self, x, y);
    }
    fn scale(&mut self, x: f64, y: f64) {
        Canvas2d::scale(self, x, y);
    }
    fn rotate(&mut self, radians: f64) {
        Canvas2d::rotate(self, radians);
    }
    fn transform(&mut self, m: [f64; 6]) {
        Canvas2d::transform(self, m);
    }
    fn get_transform(&self) -> [f64; 6] {
        Canvas2d::get_transform(self)
    }
    fn set_transform(&mut self, m: [f64; 6]) {
        Canvas2d::set_transform(self, m);
    }
    fn set_line_width(&mut self, w: f64) {
        Canvas2d::set_line_width(self, w);
    }
    fn set_line_cap(&mut self, cap: &str) {
        Canvas2d::set_line_cap(self, cap);
    }
    fn set_line_join(&mut self, join: &str) {
        Canvas2d::set_line_join(self, join);
    }
    fn set_miter_limit(&mut self, v: f64) {
        Canvas2d::set_miter_limit(self, v);
    }
    fn set_line_dash(&mut self, segments: &[f64]) {
        Canvas2d::set_line_dash(self, segments);
    }
    fn set_global_alpha(&mut self, a: f64) {
        Canvas2d::set_global_alpha(self, a);
    }
    fn set_font(&mut self, css: &str) {
        Canvas2d::set_font(self, css);
    }
    fn set_text_align(&mut self, v: &str) {
        Canvas2d::set_text_align(self, v);
    }
    fn set_text_baseline(&mut self, v: &str) {
        Canvas2d::set_text_baseline(self, v);
    }
    fn set_fill_color(&mut self, css: &str) {
        Canvas2d::set_fill_color(self, css);
    }
    fn set_stroke_color(&mut self, css: &str) {
        Canvas2d::set_stroke_color(self, css);
    }
    fn begin_path(&mut self) {
        Canvas2d::begin_path(self);
    }
    fn close_path(&mut self) {
        Canvas2d::close_path(self);
    }
    fn move_to(&mut self, x: f64, y: f64) {
        Canvas2d::move_to(self, x, y);
    }
    fn line_to(&mut self, x: f64, y: f64) {
        Canvas2d::line_to(self, x, y);
    }
    fn quadratic_curve_to(&mut self, cx: f64, cy: f64, x: f64, y: f64) {
        Canvas2d::quadratic_curve_to(self, cx, cy, x, y);
    }
    fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        Canvas2d::rect(self, x, y, w, h);
    }
    fn arc_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, r: f64) {
        Canvas2d::arc_to(self, x1, y1, x2, y2, r);
    }
    fn arc(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        Canvas2d::arc(self, x, y, r, start, end);
    }
    fn arc_anticlockwise(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        Canvas2d::arc_anticlockwise(self, x, y, r, start, end);
    }
    fn ellipse(&mut self, x: f64, y: f64, rx: f64, ry: f64, rotation: f64, start: f64, end: f64) {
        Canvas2d::ellipse(self, x, y, rx, ry, rotation, start, end);
    }
    fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        Canvas2d::round_rect(self, x, y, w, h, r);
    }
    fn fill(&mut self, rule: Option<&str>) {
        Canvas2d::fill(self, rule);
    }
    fn stroke(&mut self) {
        Canvas2d::stroke(self);
    }
    fn clip(&mut self, rule: Option<&str>) {
        Canvas2d::clip(self, rule);
    }
    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        Canvas2d::fill_rect(self, x, y, w, h);
    }
    fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        Canvas2d::stroke_rect(self, x, y, w, h);
    }
    fn measure_text(&mut self, text: &str) -> f64 {
        Canvas2d::measure_text(self, text)
    }
    fn measure_text_metrics(&mut self, text: &str) -> TextMetrics {
        Canvas2d::measure_text_metrics(self, text)
    }
    fn fill_text(&mut self, text: &str, x: f64, y: f64) {
        Canvas2d::fill_text(self, text, x, y);
    }
    fn stroke_text(&mut self, text: &str, x: f64, y: f64) {
        Canvas2d::stroke_text(self, text, x, y);
    }
    fn draw_image(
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
        Canvas2d::draw_image(self, image, sx, sy, sw, sh, dx, dy, dw, dh);
    }
}
