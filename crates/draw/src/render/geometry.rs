//! The part of `render/geometry.ts` the renderer stands on: a shape's local geometry placed
//! on the page, a segment's curve, and where a picture sits in its box.

use crate::model::matrix::{apply, scale_of};
use crate::model::shapes::{
    crop_of, is_elbow, lens_half, zoom_of, Bounds, Point, SegmentCurve, Shape, ShapeType, Transform,
};

/// Map a shape-local point onto the page through its transform.
pub fn apply_transform(t: &Transform, x: f64, y: f64) -> Point {
    let (x, y) = apply(t, x, y);
    Point::new(x, y)
}

/// Whether a segment's curve bends it (a zero cross-offset is the chord, whatever `t` says).
pub fn is_curved(curve: Option<&SegmentCurve>) -> bool {
    curve.is_some_and(|c| c.u != 0.0)
}

/// Where a curved segment passes through at its middle: `a + t*d + u*perp(d)`.
pub fn curve_via(a: Point, b: Point, curve: &SegmentCurve) -> Point {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    Point::new(
        a.x + curve.t * dx - curve.u * dy,
        a.y + curve.t * dy + curve.u * dx,
    )
}

/// The quadratic Bezier control point that makes `a -> b` pass through `via` at its midpoint.
pub fn curve_control(a: Point, b: Point, via: Point) -> Point {
    Point::new(
        2.0 * via.x - (a.x + b.x) / 2.0,
        2.0 * via.y - (a.y + b.y) / 2.0,
    )
}

/// How many line segments a curved segment flattens into.
const CURVE_STEPS: usize = 24;

/// Shorter than this (page units) and a segment is a tap, not an arrow.
pub const MIN_SEGMENT: f64 = 2.0;

/// Whether a segment is too short to have a direction ([`MIN_SEGMENT`]).
pub fn segment_is_degenerate(a: Point, b: Point) -> bool {
    (b.x - a.x).hypot(b.y - a.y) < MIN_SEGMENT
}

/// Where a segment run in right angles turns: out along the axis the ends are further apart
/// on, across at the middle, and in along it again.
pub fn elbow_bends(a: Point, b: Point) -> [Point; 2] {
    if (b.x - a.x).abs() >= (b.y - a.y).abs() {
        let mx = (a.x + b.x) / 2.0;
        [Point::new(mx, a.y), Point::new(mx, b.y)]
    } else {
        let my = (a.y + b.y) / 2.0;
        [Point::new(a.x, my), Point::new(b.x, my)]
    }
}

/// A segment as a polyline: its corners in right angles, the two ends when straight, else
/// the flattened quadratic.
pub fn segment_polyline(
    a: Point,
    b: Point,
    curve: Option<&SegmentCurve>,
    bends: Option<&[Point; 2]>,
) -> Vec<Point> {
    if let Some(bends) = bends {
        return vec![a, bends[0], bends[1], b];
    }
    let Some(curve) = curve.filter(|c| is_curved(Some(c))) else {
        return vec![a, b];
    };
    let c = curve_control(a, b, curve_via(a, b, curve));
    let mut pts = vec![a];
    for i in 1..CURVE_STEPS {
        let t = i as f64 / CURVE_STEPS as f64;
        let m = 1.0 - t;
        pts.push(Point::new(
            m * m * a.x + 2.0 * m * t * c.x + t * t * b.x,
            m * m * a.y + 2.0 * m * t * c.y + t * t * b.y,
        ));
    }
    pts.push(b);
    pts
}

/// Which end of a segment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    A,
    B,
}

/// The direction the ink leaves the segment at one end, as a unit vector pointing away from
/// the rest of it. Zero-length segments report `(0, 0)`.
pub fn segment_outward(
    a: Point,
    b: Point,
    curve: Option<&SegmentCurve>,
    end: End,
    bends: Option<&[Point; 2]>,
) -> Point {
    let at = if end == End::B { b } else { a };
    let apart = |p: &&Point| p.x != at.x || p.y != at.y;
    let c = match bends {
        Some(bends) if end == End::B => bends.iter().rev().find(apart).copied(),
        Some(bends) => bends.iter().find(apart).copied(),
        None => curve
            .filter(|c| is_curved(Some(c)))
            .map(|curve| curve_control(a, b, curve_via(a, b, curve))),
    };
    let (from, to) = match end {
        End::B => (c.unwrap_or(a), b),
        End::A => (c.unwrap_or(b), a),
    };
    unit(to.x - from.x, to.y - from.y)
}

/// The direction a segment's middle runs: the chord's, or the leg across in right angles.
pub fn segment_mid_heading(a: Point, b: Point, bends: Option<&[Point; 2]>) -> Point {
    match bends {
        Some([p, q]) if p.x != q.x || p.y != q.y => unit(q.x - p.x, q.y - p.y),
        _ => unit(b.x - a.x, b.y - a.y),
    }
}

fn unit(dx: f64, dy: f64) -> Point {
    let len = dx.hypot(dy);
    if len == 0.0 {
        Point::new(0.0, 0.0)
    } else {
        Point::new(dx / len, dy / len)
    }
}

/// Where a segment's middle is: the middle of the leg across in right angles, the point the
/// bow passes through, or the chord's midpoint.
pub fn segment_midpoint(
    a: Point,
    b: Point,
    curve: Option<&SegmentCurve>,
    bends: Option<&[Point; 2]>,
) -> Point {
    if let Some([p, q]) = bends {
        return Point::new((p.x + q.x) / 2.0, (p.y + q.y) / 2.0);
    }
    match curve.filter(|c| is_curved(Some(c))) {
        Some(curve) => curve_via(a, b, curve),
        None => Point::new((a.x + b.x) / 2.0, (a.y + b.y) / 2.0),
    }
}

/// A shape's bounds in local space: box shapes span `0..w x 0..h` (a counter `0..2r`);
/// point-based shapes the box of their points.
pub fn local_bounds(shape: &Shape) -> Bounds {
    let g = &shape.geometry;
    match shape.kind {
        ShapeType::Stroke => bounds_of(&g.points),
        ShapeType::Arrow => match (g.a, g.b) {
            (Some(a), Some(b)) => {
                let bends = is_elbow(&shape.style).then(|| elbow_bends(a, b));
                bounds_of(&segment_polyline(a, b, g.curve.as_ref(), bends.as_ref()))
            }
            _ => bounds_of(&[]),
        },
        ShapeType::Magnifier => match (g.a, g.b) {
            (Some(a), Some(b)) => {
                let (rx, ry) = lens_half(shape);
                let z = zoom_of(&shape.style);
                bounds_of(&[
                    Point::new(a.x - rx / z, a.y - ry / z),
                    Point::new(a.x + rx / z, a.y + ry / z),
                    Point::new(b.x - rx, b.y - ry),
                    Point::new(b.x + rx, b.y + ry),
                ])
            }
            _ => bounds_of(&[]),
        },
        ShapeType::Counter | ShapeType::Stamp => {
            let d = g.r.unwrap_or(0.0) * 2.0;
            Bounds {
                min_x: 0.0,
                min_y: 0.0,
                max_x: d,
                max_y: d,
            }
        }
        _ => Bounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: g.w,
            max_y: g.h,
        },
    }
}

/// The four page-space corners of a shape's oriented box, in order TL, TR, BR, BL.
pub fn obb_corners(shape: &Shape) -> [Point; 4] {
    let lb = local_bounds(shape);
    let t = &shape.transform;
    [
        apply_transform(t, lb.min_x, lb.min_y),
        apply_transform(t, lb.max_x, lb.min_y),
        apply_transform(t, lb.max_x, lb.max_y),
        apply_transform(t, lb.min_x, lb.max_y),
    ]
}

/// The page-space axis-aligned bounds over all four transformed corners.
pub fn bounds(shape: &Shape) -> Bounds {
    bounds_of(&obb_corners(shape))
}

fn bounds_of(pts: &[Point]) -> Bounds {
    if pts.is_empty() {
        return Bounds {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 0.0,
            max_y: 0.0,
        };
    }
    pts.iter().fold(
        Bounds {
            min_x: f64::INFINITY,
            min_y: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_y: f64::NEG_INFINITY,
        },
        |b, p| Bounds {
            min_x: b.min_x.min(p.x),
            min_y: b.min_y.min(p.y),
            max_x: b.max_x.max(p.x),
            max_y: b.max_y.max(p.y),
        },
    )
}

/// A segment in page space: both ends transformed, its curve, and where it turns when it
/// runs in right angles (taken in its own space and carried over).
pub struct PageSegment {
    pub a: Point,
    pub b: Point,
    pub curve: Option<SegmentCurve>,
    pub bends: Option<[Point; 2]>,
}

/// A segment (`arrow`) in page space. `None` for other shapes.
pub fn page_segment(shape: &Shape) -> Option<PageSegment> {
    if shape.kind != ShapeType::Arrow {
        return None;
    }
    let pts = page_points(shape);
    let (a, b) = (*pts.first()?, *pts.get(1)?);
    let g = &shape.geometry;
    let bends = match (is_elbow(&shape.style), g.a, g.b) {
        (true, Some(la), Some(lb)) => {
            Some(elbow_bends(la, lb).map(|p| apply_transform(&shape.transform, p.x, p.y)))
        }
        _ => None,
    };
    Some(PageSegment {
        a,
        b,
        curve: g.curve,
        bends,
    })
}

/// The shape's page-space points for stroke/segment types.
pub fn page_points(shape: &Shape) -> Vec<Point> {
    let t = &shape.transform;
    match shape.kind {
        ShapeType::Stroke => shape
            .geometry
            .points
            .iter()
            .map(|pt| Point {
                p: pt.p,
                ..apply_transform(t, pt.x, pt.y)
            })
            .collect(),
        ShapeType::Arrow | ShapeType::Magnifier => {
            let g = &shape.geometry;
            match (g.a, g.b) {
                (Some(a), Some(b)) => {
                    vec![apply_transform(t, a.x, a.y), apply_transform(t, b.x, b.y)]
                }
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}

/// A rectangle in some frame's units.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Box2 {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where a picture goes inside its shape's box, in the shape's own local units. `natural` is
/// the picture's own size.
pub fn picture_box(w: f64, h: f64, constrained: bool, natural: Option<(f64, f64)>) -> Box2 {
    let whole = Box2 {
        x: 0.0,
        y: 0.0,
        w,
        h,
    };
    let Some((nw, nh)) = natural else {
        return whole;
    };
    if !constrained || !positive(w) || !positive(h) {
        return whole;
    }
    let scale = (w / nw).min(h / nh);
    let (pw, ph) = (nw * scale, nh * scale);
    Box2 {
        x: (w - pw) / 2.0,
        y: (h - ph) / 2.0,
        w: pw,
        h: ph,
    }
}

/// Whether `v` is a length: above zero, and so not NaN, as `v > 0` is in the TypeScript.
pub fn positive(v: f64) -> bool {
    v > 0.0
}

/// Where a picture is painted and the frame to paint it in, for one image shape: a drawn
/// box's own scale divided out of the frame and folded into the box, so the picture only
/// ever grows and shrinks whole.
pub fn picture_layout(shape: &Shape, natural: Option<(f64, f64)>) -> (Transform, Box2) {
    let g = &shape.geometry;
    // A cropped picture is fitted by the part it keeps, as `pictureBox` does.
    let crop = crop_of(g);
    let natural = natural.map(|(w, h)| (w * crop.w, h * crop.h));
    if g.constrained != Some(true) {
        return (shape.transform, picture_box(g.w, g.h, false, natural));
    }
    let (pose, sx, sy) = scale_free(&shape.transform);
    (pose, picture_box(g.w * sx, g.h * sy, true, natural))
}

/// A frame with its scale taken out, and the scale it had on each axis: `t` is the frame
/// after scaling by `(sx, sy)`. A box carried into it at its page size draws the same
/// edges, and a corner rounded there stays a circle however the box was stretched.
pub fn scale_free(t: &Transform) -> (Transform, f64, f64) {
    let (sx, sy) = scale_of(t);
    let sx = if sx.is_finite() && sx > 0.0 { sx } else { 1.0 };
    let sy = if sy.is_finite() && sy > 0.0 { sy } else { 1.0 };
    (
        [t[0] / sx, t[1] / sx, t[2] / sy, t[3] / sy, t[4], t[5]],
        sx,
        sy,
    )
}

/// A frame whose short side is under this (logical) draws its transform handles smaller,
/// and answers presses on them over the same smaller reach ([`control_scale`]).
const SMALL_FRAME: f64 = 26.0;

/// How far down the handles ever shrink: past this they stop being pressable.
const MIN_CONTROL_SCALE: f64 = 0.55;

/// How far down to scale a frame's transform handles, both as drawn and as hit-tested: a
/// small shape would otherwise be buried under the controls for changing it. Logical rather
/// than screen units, since the controller has no viewport.
pub fn control_scale(corners: &[Point]) -> f64 {
    let (Some(tl), Some(tr), Some(bl)) = (corners.first(), corners.get(1), corners.get(3)) else {
        return 1.0;
    };
    let w = (tr.x - tl.x).hypot(tr.y - tl.y);
    let h = (bl.x - tl.x).hypot(bl.y - tl.y);
    let short = w.min(h);
    if !short.is_finite() || short >= SMALL_FRAME {
        return 1.0;
    }
    (short / SMALL_FRAME).max(MIN_CONTROL_SCALE)
}
