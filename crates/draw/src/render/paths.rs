//! What a mark is made of, as plain geometry: the paths [`paint_shape`] fills and strokes, in
//! page units, for a surface that draws them itself (a PDF's page, a plotter) with no canvas.
//! Recorded from the painter every surface runs, so they are what the screen shows.

use drawz_canvas::canvas2d::{Canvas2d, Image, TextMetrics};
use drawz_canvas::paint::Paint;
pub use drawz_canvas::path::{path_data, Seg};
use drawz_canvas::path::{rect_path, Path};

use crate::model::matrix::multiply;
use crate::model::shapes::{multiplies, Shape, ShapeType, Transform};
use crate::render::mosaic::{MosaicPass, MosaicSource};
use crate::render::renderer::paint_shape;

const IDENTITY: Transform = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// One path of a mark, in page units, and how it is painted.
#[derive(Clone, Debug, PartialEq)]
pub struct MarkPath {
    pub segs: Vec<Seg>,
    /// `#rrggbb`, or `#rrggbbaa` for see-through ink.
    pub color: String,
    pub pen: Pen,
    /// Multiplied with what is under it, rather than laid over: a highlighter's, set to.
    pub multiply: bool,
}

/// How a path is painted.
#[derive(Clone, Debug, PartialEq)]
pub enum Pen {
    /// Filled whole, by the nonzero rule.
    Fill,
    Stroke(Stroke),
}

/// A line along a path, its lengths in page units.
#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub width: f64,
    pub cap: Cap,
    pub join: Join,
    /// How many half widths a mitred corner may reach before it is cut off.
    pub miter_limit: f64,
    /// Dash and gap lengths by turns; empty for an unbroken line.
    pub dash: Vec<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cap {
    Butt,
    Round,
    Square,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Join {
    Miter,
    Round,
    Bevel,
}

/// The paths `shape` is painted with, in the order they are laid: ink as its outline filled, a
/// line or an arrow as its shaft then each marker, a box or an ellipse as its fill then its
/// outline, with what the eraser cut already gone. `None` for a kind that is more than paths
/// (text, a picture, a mosaic, a badge). A finish is not a path and is left out.
///
/// `shape` is one a resolved scene gives, its transform the page's.
pub fn mark_paths(shape: &Shape) -> Option<Vec<MarkPath>> {
    if !matches!(
        shape.kind,
        ShapeType::Stroke | ShapeType::Arrow | ShapeType::Rect | ShapeType::Ellipse
    ) {
        return None;
    }
    let mut recorder = Recorder {
        multiply: multiplies(shape),
        ..Recorder::default()
    };
    let mut pass = MosaicPass::new(MosaicSource::Neutral, None);
    paint_shape(&mut recorder, &IDENTITY, shape, &mut pass, &mut None);
    Some(recorder.done)
}

#[derive(Clone)]
struct State {
    m: Transform,
    fill: String,
    stroke: String,
    line: Stroke,
}

impl Default for State {
    fn default() -> Self {
        Self {
            m: IDENTITY,
            fill: "#000000".into(),
            stroke: "#000000".into(),
            line: Stroke {
                width: 1.0,
                cap: Cap::Butt,
                join: Join::Miter,
                miter_limit: 10.0,
                dash: Vec::new(),
            },
        }
    }
}

/// Keeps every path painted on it. It has no text, pictures or clips, which none of the marks
/// [`mark_paths`] takes are painted with.
#[derive(Default)]
struct Recorder {
    state: State,
    saved: Vec<State>,
    path: Path,
    multiply: bool,
    done: Vec<MarkPath>,
}

impl Recorder {
    fn keep(&mut self, segs: Vec<Seg>, color: String, pen: Pen) {
        // A path that only moves paints nothing.
        if segs
            .iter()
            .any(|s| !matches!(s, Seg::Move(..) | Seg::Close))
        {
            self.done.push(MarkPath {
                segs,
                color,
                pen,
                multiply: self.multiply,
            });
        }
    }

    fn keep_stroke(&mut self, segs: Vec<Seg>) {
        // Every one of these marks is stroked in page space, so the pen is never skewed.
        debug_assert_eq!(self.state.m, IDENTITY);
        let pen = Pen::Stroke(self.state.line.clone());
        self.keep(segs, self.state.stroke.clone(), pen);
    }
}

impl Paint for Recorder {
    fn raster(&mut self) -> Option<&mut Canvas2d> {
        None
    }

    fn save(&mut self) {
        self.saved.push(self.state.clone());
    }
    fn restore(&mut self) {
        if let Some(state) = self.saved.pop() {
            self.state = state;
        }
    }
    fn translate(&mut self, x: f64, y: f64) {
        self.transform([1.0, 0.0, 0.0, 1.0, x, y]);
    }
    fn scale(&mut self, x: f64, y: f64) {
        self.transform([x, 0.0, 0.0, y, 0.0, 0.0]);
    }
    fn rotate(&mut self, radians: f64) {
        let (s, c) = radians.sin_cos();
        self.transform([c, s, -s, c, 0.0, 0.0]);
    }
    fn transform(&mut self, m: Transform) {
        self.state.m = multiply(&self.state.m, &m);
    }
    fn get_transform(&self) -> Transform {
        self.state.m
    }
    fn set_transform(&mut self, m: Transform) {
        self.state.m = m;
    }

    // A canvas keeps the last value for one it does not take.
    fn set_line_width(&mut self, w: f64) {
        if w.is_finite() && w > 0.0 {
            self.state.line.width = w;
        }
    }
    fn set_line_cap(&mut self, cap: &str) {
        self.state.line.cap = match cap {
            "butt" => Cap::Butt,
            "round" => Cap::Round,
            "square" => Cap::Square,
            _ => return,
        };
    }
    fn set_line_join(&mut self, join: &str) {
        self.state.line.join = match join {
            "miter" => Join::Miter,
            "round" => Join::Round,
            "bevel" => Join::Bevel,
            _ => return,
        };
    }
    fn set_miter_limit(&mut self, v: f64) {
        if v.is_finite() && v > 0.0 {
            self.state.line.miter_limit = v;
        }
    }
    fn set_line_dash(&mut self, segments: &[f64]) {
        self.state.line.dash = segments.to_vec();
    }
    fn set_global_alpha(&mut self, _: f64) {}
    fn set_font(&mut self, _: &str) {}
    fn set_text_align(&mut self, _: &str) {}
    fn set_text_baseline(&mut self, _: &str) {}
    fn set_fill_color(&mut self, css: &str) {
        self.state.fill = css.into();
    }
    fn set_stroke_color(&mut self, css: &str) {
        self.state.stroke = css.into();
    }

    fn begin_path(&mut self) {
        self.path.begin();
    }
    fn close_path(&mut self) {
        self.path.close();
    }
    fn move_to(&mut self, x: f64, y: f64) {
        self.path.move_to(&self.state.m, x, y);
    }
    fn line_to(&mut self, x: f64, y: f64) {
        self.path.line_to(&self.state.m, x, y);
    }
    fn quadratic_curve_to(&mut self, cx: f64, cy: f64, x: f64, y: f64) {
        self.path.quadratic_curve_to(&self.state.m, cx, cy, x, y);
    }
    fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.path.rect(&self.state.m, x, y, w, h);
    }
    fn arc_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, r: f64) {
        self.path.arc_to(&self.state.m, x1, y1, x2, y2, r);
    }
    fn arc(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        self.path.arc(&self.state.m, x, y, r, start, end);
    }
    fn arc_anticlockwise(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        self.path
            .arc_anticlockwise(&self.state.m, x, y, r, start, end);
    }
    fn ellipse(&mut self, x: f64, y: f64, rx: f64, ry: f64, rotation: f64, start: f64, end: f64) {
        self.path
            .ellipse(&self.state.m, x, y, rx, ry, rotation, start, end);
    }
    fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        self.path.round_rect(&self.state.m, x, y, w, h, r);
    }

    fn fill(&mut self, _: Option<&str>) {
        self.keep(self.path.segs.clone(), self.state.fill.clone(), Pen::Fill);
    }
    fn stroke(&mut self) {
        self.keep_stroke(self.path.segs.clone());
    }
    fn clip(&mut self, _: Option<&str>) {}
    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.keep(
            rect_path(&self.state.m, x, y, w, h),
            self.state.fill.clone(),
            Pen::Fill,
        );
    }
    fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.keep_stroke(rect_path(&self.state.m, x, y, w, h));
    }

    fn measure_text(&mut self, _: &str) -> f64 {
        0.0
    }
    fn measure_text_metrics(&mut self, _: &str) -> TextMetrics {
        TextMetrics {
            width: 0.0,
            actual_left: 0.0,
            actual_right: 0.0,
            actual_ascent: 0.0,
            actual_descent: 0.0,
            font_ascent: 0.0,
            font_descent: 0.0,
        }
    }
    fn fill_text(&mut self, _: &str, _: f64, _: f64) {}
    fn stroke_text(&mut self, _: &str, _: f64, _: f64) {}
    fn draw_image(
        &mut self,
        _: &Image,
        _: f64,
        _: f64,
        _: f64,
        _: f64,
        _: f64,
        _: f64,
        _: f64,
        _: f64,
    ) {
    }
}

#[cfg(test)]
mod tests;
