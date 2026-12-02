//! `model/matrix.ts`: arithmetic on [`Transform`]s.

use crate::model::shapes::Transform;

/// Map a point through the transform.
pub fn apply(m: &Transform, x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

/// `a ∘ b`: apply `b`, then `a`.
pub fn multiply(a: &Transform, b: &Transform) -> Transform {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

/// The inverse transform; identity linear part when singular (degenerate scale).
pub fn invert(m: &Transform) -> Transform {
    let det = m[0] * m[3] - m[1] * m[2];
    let id = if det != 0.0 { 1.0 / det } else { 0.0 };
    let a = m[3] * id;
    let b = -m[1] * id;
    let c = -m[2] * id;
    let d = m[0] * id;
    [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]
}

/// Per-axis scale magnitudes: the lengths of the two basis vectors.
pub fn scale_of(m: &Transform) -> (f64, f64) {
    (m[0].hypot(m[1]), m[2].hypot(m[3]))
}

/// A pure translation.
pub fn translation(x: f64, y: f64) -> Transform {
    [1.0, 0.0, 0.0, 1.0, x, y]
}

/// A transform from the translate ∘ rotate ∘ scale decomposition.
pub fn from_trs(x: f64, y: f64, scale_x: f64, scale_y: f64, rotation: f64) -> Transform {
    let (sin, cos) = rotation.sin_cos();
    [
        scale_x * cos,
        scale_x * sin,
        -scale_y * sin,
        scale_y * cos,
        x,
        y,
    ]
}

/// A uniform scale followed by a translation.
pub fn scale_translate(s: f64, tx: f64, ty: f64) -> Transform {
    [s, 0.0, 0.0, s, tx, ty]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_inverse_undoes_the_transform() {
        let m = scale_translate(2.5, 30.0, -7.0);
        let (x, y) = apply(&m, 12.0, 40.0);
        let (bx, by) = apply(&invert(&m), x, y);
        assert!((bx - 12.0).abs() < 1e-9 && (by - 40.0).abs() < 1e-9);
    }

    #[test]
    fn multiply_composes_right_to_left() {
        let a = scale_translate(2.0, 0.0, 0.0);
        let b = scale_translate(1.0, 5.0, 5.0);
        // b first (shift), then a (double): (1, 1) → (6, 6) → (12, 12).
        assert_eq!(apply(&multiply(&a, &b), 1.0, 1.0), (12.0, 12.0));
    }
}
