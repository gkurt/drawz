//! `model/erased.ts`: where an eraser has been through a mosaic, as the paths its disc ran
//! along in fractions of the mosaic's box. The canvas and whatever redacts the picture under
//! it both ask [`erased_at`] of a point, so the two agree on where a hole is.

use serde::{Deserialize, Serialize};

/// One run of the eraser through a mosaic: `points` in fractions of its box, `rx` and `ry`
/// the disc's radii in the same fractions.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ErasedTrail {
    pub rx: f64,
    pub ry: f64,
    pub points: Vec<[f64; 2]>,
}

impl ErasedTrail {
    /// Whether the radii can be measured against: a disc of no size takes nothing.
    pub fn measurable(&self) -> bool {
        self.rx > 0.0 && self.ry > 0.0 && self.rx.is_finite() && self.ry.is_finite()
    }

    /// The trail as segments in fractions; a lone point is one segment of no length, so a press
    /// that never moved still takes a disc.
    pub fn segments(&self) -> impl Iterator<Item = ([f64; 2], [f64; 2])> + '_ {
        let n = self.points.len();
        let count = if n == 1 { 1 } else { n.saturating_sub(1) };
        (0..count).map(move |i| (self.points[i], self.points[(i + 1).min(n - 1)]))
    }

    /// The squared distance from the segment `a`-`b` to `(u, v)`, in the trail's unit-disc space.
    pub fn segment_distance2(&self, a: [f64; 2], b: [f64; 2], u: f64, v: f64) -> f64 {
        let (x, y) = (u / self.rx, v / self.ry);
        let (ax, ay) = (a[0] / self.rx, a[1] / self.ry);
        let (dx, dy) = (b[0] / self.rx - ax, b[1] / self.ry - ay);
        let len2 = dx * dx + dy * dy;
        let s = if len2 > 0.0 {
            (((x - ax) * dx + (y - ay) * dy) / len2).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let (ex, ey) = (ax + dx * s - x, ay + dy * s - y);
        ex * ex + ey * ey
    }

    /// The squared distance from the trail to `(u, v)`, in its own unit-disc space.
    pub fn distance2(&self, u: f64, v: f64) -> f64 {
        self.segments()
            .map(|(a, b)| self.segment_distance2(a, b, u, v))
            .fold(f64::INFINITY, f64::min)
    }
}

/// Whether the eraser took the point `(u, v)` (fractions of the box) out of the mosaic.
pub fn erased_at(trails: &[ErasedTrail], u: f64, v: f64) -> bool {
    trails
        .iter()
        .any(|t| t.measurable() && t.distance2(u, v) <= 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_trail_takes_a_capsule_of_its_own_radii() {
        let trail = ErasedTrail {
            rx: 0.1,
            ry: 0.2,
            points: vec![[0.2, 0.5], [0.8, 0.5]],
        };
        let t = [trail];
        assert!(erased_at(&t, 0.5, 0.5));
        assert!(erased_at(&t, 0.5, 0.69), "inside the taller radius down");
        assert!(!erased_at(&t, 0.5, 0.71));
        assert!(erased_at(&t, 0.89, 0.5), "round the end");
        assert!(!erased_at(&t, 0.91, 0.5));
    }

    #[test]
    fn a_press_that_never_moved_takes_a_disc() {
        let t = [ErasedTrail {
            rx: 0.1,
            ry: 0.1,
            points: vec![[0.5, 0.5]],
        }];
        assert!(erased_at(&t, 0.55, 0.55) && !erased_at(&t, 0.6, 0.6));
    }

    #[test]
    fn a_disc_of_no_size_takes_nothing() {
        let t = [ErasedTrail {
            rx: 0.0,
            ry: 0.1,
            points: vec![[0.5, 0.5]],
        }];
        assert!(!erased_at(&t, 0.5, 0.5));
    }
}
