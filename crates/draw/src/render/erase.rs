//! The part of `render/erase.ts` the renderer stands on: a rule-drawn shape's outline as a
//! walk with its parameter at each vertex, the space the eraser's cuts are stored in.

use crate::model::shapes::{corner_radius, Point, SegmentCurve, Shape, ShapeType};
use crate::render::geometry::{apply_transform, page_segment, scale_free, segment_polyline};

/// An outline as a polyline with the outline's parameter at each vertex.
#[derive(Clone, Debug, PartialEq)]
pub struct ParamOutline {
    pub pts: Vec<Point>,
    pub u: Vec<f64>,
}

/// How finely an ellipse is walked.
const ELLIPSE_WALK: usize = 128;

fn lerp(a: Point, b: Point, s: f64) -> Point {
    let mut p = Point::new(a.x + (b.x - a.x) * s, a.y + (b.y - a.y) * s);
    if let (Some(pa), Some(pb)) = (a.p, b.p) {
        p.p = Some(pa + (pb - pa) * s);
    }
    if let (Some(ta), Some(tb)) = (a.t, b.t) {
        p.t = Some(ta + (tb - ta) * s);
    }
    p
}

fn length(pts: &[Point]) -> f64 {
    pts.windows(2)
        .map(|w| (w[1].x - w[0].x).hypot(w[1].y - w[0].y))
        .sum()
}

/// The local-space corners of a `w`×`h` rectangle, each edge a quarter of the way round.
pub fn rect_outline(w: f64, h: f64, radius: f64) -> ParamOutline {
    let r = radius.min(w.abs() / 2.0).min(h.abs() / 2.0);
    if r > 0.0 {
        return rounded_outline(w, h, r);
    }
    ParamOutline {
        pts: vec![
            Point::new(0.0, 0.0),
            Point::new(w, 0.0),
            Point::new(w, h),
            Point::new(0.0, h),
            Point::new(0.0, 0.0),
        ],
        u: vec![0.0, 0.25, 0.5, 0.75, 1.0],
    }
}

/// How many steps a rounded corner is walked in.
const CORNER_WALK: usize = 8;

/// A rounded rectangle's walk: each quarter a side and the corner after it, starting where
/// the top-left corner's curve ends.
fn rounded_outline(w: f64, h: f64, r: f64) -> ParamOutline {
    let sign = |v: f64| if v < 0.0 { -1.0 } else { 1.0 };
    let (dx, dy) = (r * sign(w), r * sign(h));
    let p = Point::new;
    let sides = [
        [p(dx, 0.0), p(w - dx, 0.0), p(w - dx, dy)],
        [p(w, dy), p(w, h - dy), p(w - dx, h - dy)],
        [p(w - dx, h), p(dx, h), p(dx, h - dy)],
        [p(0.0, h - dy), p(0.0, dy), p(dx, dy)],
    ];
    let arc = std::f64::consts::FRAC_PI_2 * r;
    let mut pts = vec![sides[0][0]];
    let mut u = vec![0.0];
    for k in 0..4 {
        let [s, e, c] = sides[k];
        let next = sides[(k + 1) % 4][0];
        let straight = (e.x - s.x).hypot(e.y - s.y);
        let span = straight + arc;
        let at = |d: f64| k as f64 / 4.0 + if span > 0.0 { d / span } else { 0.0 } / 4.0;
        pts.push(e);
        u.push(at(straight));
        for i in 1..=CORNER_WALK {
            let th = i as f64 / CORNER_WALK as f64 * std::f64::consts::FRAC_PI_2;
            let (sin, cos) = th.sin_cos();
            pts.push(p(
                c.x + (e.x - c.x) * cos + (next.x - c.x) * sin,
                c.y + (e.y - c.y) * cos + (next.y - c.y) * sin,
            ));
            u.push(at(straight + arc * i as f64 / CORNER_WALK as f64));
        }
    }
    if let (Some(last), Some(lu)) = (pts.last_mut(), u.last_mut()) {
        *last = sides[0][0];
        *lu = 1.0;
    }
    ParamOutline { pts, u }
}

/// A segment's flattened path with the fraction of its length at each vertex.
pub fn segment_outline(
    a: Point,
    b: Point,
    curve: Option<&SegmentCurve>,
    bends: Option<&[Point; 2]>,
) -> ParamOutline {
    let pts = segment_polyline(a, b, curve, bends);
    let total = length(&pts);
    let mut u = vec![0.0];
    let mut acc = 0.0;
    for i in 1..pts.len() {
        acc += (pts[i].x - pts[i - 1].x).hypot(pts[i].y - pts[i - 1].y);
        u.push(if total > 0.0 {
            acc / total
        } else {
            i as f64 / (pts.len() - 1) as f64
        });
    }
    if let Some(last) = u.last_mut() {
        *last = 1.0;
    }
    ParamOutline { pts, u }
}

/// Where a rule-drawn shape's outline runs on the page, with its parameter. `None` for a
/// kind that has no outline to cut.
pub fn param_outline(shape: &Shape) -> Option<ParamOutline> {
    let g = &shape.geometry;
    let t = &shape.transform;
    match shape.kind {
        ShapeType::Rect => {
            // Walked at its page size, so its corners are round however it was stretched.
            let (pose, sx, sy) = scale_free(t);
            let local = rect_outline(g.w * sx, g.h * sy, corner_radius(&shape.style));
            Some(ParamOutline {
                pts: local
                    .pts
                    .iter()
                    .map(|p| apply_transform(&pose, p.x, p.y))
                    .collect(),
                u: local.u,
            })
        }
        ShapeType::Ellipse => {
            let (cx, cy) = (g.w / 2.0, g.h / 2.0);
            let (rx, ry) = (g.w.abs() / 2.0, g.h.abs() / 2.0);
            let mut pts = Vec::with_capacity(ELLIPSE_WALK + 1);
            let mut u = Vec::with_capacity(ELLIPSE_WALK + 1);
            for i in 0..=ELLIPSE_WALK {
                let s = i as f64 / ELLIPSE_WALK as f64;
                let a = s * std::f64::consts::PI * 2.0;
                pts.push(apply_transform(t, cx + rx * a.cos(), cy + ry * a.sin()));
                u.push(s);
            }
            Some(ParamOutline { pts, u })
        }
        ShapeType::Arrow => {
            let seg = page_segment(shape)?;
            Some(segment_outline(
                seg.a,
                seg.b,
                seg.curve.as_ref(),
                seg.bends.as_ref(),
            ))
        }
        _ => None,
    }
}

/// The point at parameter `u` of an outline, by linear interpolation along its walk.
pub fn outline_point(o: &ParamOutline, u: f64) -> Point {
    let n = o.pts.len();
    if n == 0 {
        return Point::new(0.0, 0.0);
    }
    if u <= o.u[0] {
        return o.pts[0];
    }
    for i in 1..n {
        if u <= o.u[i] {
            let span = o.u[i] - o.u[i - 1];
            return lerp(
                o.pts[i - 1],
                o.pts[i],
                if span > 0.0 {
                    (u - o.u[i - 1]) / span
                } else {
                    0.0
                },
            );
        }
    }
    o.pts[n - 1]
}

/// The part of an outline between parameters `u0` and `u1`, as a polyline.
pub fn outline_slice(o: &ParamOutline, u0: f64, u1: f64) -> Vec<Point> {
    let mut out = vec![outline_point(o, u0)];
    for (p, &at) in o.pts.iter().zip(&o.u) {
        if at > u0 && at < u1 {
            out.push(*p);
        }
    }
    out.push(outline_point(o, u1));
    out
}
