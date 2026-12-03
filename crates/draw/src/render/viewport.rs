//! `render/viewport.ts`: the logical→view mapping every surface draws through.

use crate::model::matrix::{apply, invert, scale_translate};
use crate::model::shapes::{Transform, LOGICAL_WIDTH};

/// logical→view mapping: a 2×3 affine (uniform scale+translate for every view).
pub type Viewport = Transform;

/// Fit [`LOGICAL_WIDTH`] across a view rect. For a full-bleed surface pass `(0, 0, width)`.
pub fn viewport_for_rect(left: f64, top: f64, width: f64) -> Viewport {
    scale_translate(width / LOGICAL_WIDTH, left, top)
}

/// What a drawing is made over: a display, whose page spans its width, or a window, whose
/// ink sits on a fixed sheet ([`WINDOW_CANVAS_WIDTH`]) so it keeps its size as the window
/// is resized or moved between screens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceKind {
    Display,
    Window,
}

/// The width in logical points of a window source's drawing sheet: an app window's ink keeps
/// its size against the window's content rather than stretching with it.
pub const WINDOW_CANVAS_WIDTH: f64 = 1280.0;

/// Where one source's content sits in a view, for [`viewport_for_source`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SourceView {
    pub kind: SourceKind,
    /// The content's top-left in view px.
    pub left: f64,
    pub top: f64,
    /// The content's width in view px.
    pub view_width: f64,
    /// The window's content width in logical points; a window's alone, and `view_width`
    /// where it is not known (not positive).
    pub content_width: f64,
    /// The width the drawing was made across, for one that declared its own;
    /// [`LOGICAL_WIDTH`] where not positive.
    pub logical_width: f64,
}

/// The logical→view viewport for one source in one view: a display fits the drawing's width
/// across the view, a window lays it on [`WINDOW_CANVAS_WIDTH`] and scales that to its content.
pub fn viewport_for_source(o: &SourceView) -> Viewport {
    let width = if o.logical_width > 0.0 {
        o.logical_width
    } else {
        LOGICAL_WIDTH
    };
    if o.kind == SourceKind::Window {
        let reference = if o.content_width > 0.0 {
            o.content_width
        } else {
            o.view_width
        };
        return scale_translate(
            (WINDOW_CANVAS_WIDTH / width) * (o.view_width / reference),
            o.left,
            o.top,
        );
    }
    scale_translate(o.view_width / width, o.left, o.top)
}

/// Map a logical point to view (device) px.
pub fn to_screen(v: &Viewport, x: f64, y: f64) -> (f64, f64) {
    apply(v, x, y)
}

/// Map a view (device) px point back to logical space.
pub fn to_logical(v: &Viewport, x: f64, y: f64) -> (f64, f64) {
    apply(&invert(v), x, y)
}

/// A logical length in view px. The viewport is a uniform scale, so its factor is `v[0]`.
pub fn viewport_scale(v: &Viewport) -> f64 {
    v[0]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(kind: SourceKind, content_width: f64, logical_width: f64) -> SourceView {
        SourceView {
            kind,
            left: 10.0,
            top: 20.0,
            view_width: 2560.0,
            content_width,
            logical_width,
        }
    }

    #[test]
    fn a_display_fits_the_drawing_across_the_view() {
        let v = viewport_for_source(&view(SourceKind::Display, 0.0, 0.0));
        assert_eq!(viewport_scale(&v), 2.56);
        assert_eq!(to_screen(&v, 0.0, 0.0), (10.0, 20.0));
        let declared = viewport_for_source(&view(SourceKind::Display, 0.0, 500.0));
        assert_eq!(viewport_scale(&declared), 5.12);
    }

    #[test]
    fn a_window_lays_the_drawing_on_its_sheet_scaled_to_its_content() {
        // 2560 px of a 1280-point window: a 2x screen, so the sheet maps 1280/1000 × 2.
        let v = viewport_for_source(&view(SourceKind::Window, 1280.0, 0.0));
        assert_eq!(viewport_scale(&v), 2.56);
        let unknown = viewport_for_source(&view(SourceKind::Window, 0.0, 0.0));
        assert_eq!(
            viewport_scale(&unknown),
            1.28,
            "the view stands in for an unknown content width"
        );
    }
}
