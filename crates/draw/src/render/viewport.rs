//! `render/viewport.ts`: the logical→view mapping every surface draws through. Here the
//! display case alone; a window source's fixed sheet is still the TypeScript side's.

use crate::model::matrix::{apply, invert, scale_translate};
use crate::model::shapes::{Transform, LOGICAL_WIDTH};

/// logical→view mapping: a 2×3 affine (uniform scale+translate for every view).
pub type Viewport = Transform;

/// Fit [`LOGICAL_WIDTH`] across a view rect. For a full-bleed surface pass `(0, 0, width)`.
pub fn viewport_for_rect(left: f64, top: f64, width: f64) -> Viewport {
    scale_translate(width / LOGICAL_WIDTH, left, top)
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
