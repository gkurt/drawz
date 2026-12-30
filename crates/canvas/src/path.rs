//! A path as Canvas 2D builds one: its points taken through the transform current when each is
//! added, arcs as curves, so what is left is moves, lines and curves in one space.

use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::fmt::Write as _;

pub(crate) const IDENTITY: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// A piece of a path: where it goes, by the control points before it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Seg {
    Move(f64, f64),
    Line(f64, f64),
    Quad(f64, f64, f64, f64),
    Cubic(f64, f64, f64, f64, f64, f64),
    Close,
}

/// A path being built. Each method is Canvas 2D's of its name, with the transform current as `m`.
#[derive(Clone, Debug, Default)]
pub struct Path {
    pub segs: Vec<Seg>,
    /// The current point and the start of its subpath, transformed.
    current: Option<(f64, f64)>,
    start: (f64, f64),
}

impl Path {
    fn push(&mut self, seg: Seg) {
        self.segs.push(seg);
    }

    /// A subpath to add to, starting at `(x, y)` in user space where there is none: what a
    /// canvas does before a line or a curve with no point to start from.
    fn ensure(&mut self, m: &[f64; 6], x: f64, y: f64) {
        if self.current.is_none() {
            self.move_to(m, x, y);
        }
    }

    /// An arc of the ellipse at `(x, y)`, radii `rx`, `ry`, turned by `rotation`, from angle
    /// `start` through `sweep` (negative anticlockwise), joined to the path by a line.
    #[allow(clippy::too_many_arguments)]
    fn arc_path(
        &mut self,
        m: &[f64; 6],
        x: f64,
        y: f64,
        rx: f64,
        ry: f64,
        rotation: f64,
        start: f64,
        sweep: f64,
    ) {
        let (cos, sin) = (rotation.cos(), rotation.sin());
        let at = |t: f64| {
            let (px, py) = (rx * t.cos(), ry * t.sin());
            (x + px * cos - py * sin, y + px * sin + py * cos)
        };
        let towards = |t: f64| {
            let (dx, dy) = (-rx * t.sin(), ry * t.cos());
            (dx * cos - dy * sin, dx * sin + dy * cos)
        };
        let (sx, sy) = at(start);
        let (fx, fy) = apply(m, sx, sy);
        if self.current.is_some() {
            self.push(Seg::Line(fx, fy));
            self.current = Some((fx, fy));
        } else {
            self.move_to(m, sx, sy);
        }
        if sweep == 0.0 {
            return;
        }
        let pieces = (sweep.abs() / FRAC_PI_2).ceil().max(1.0) as usize;
        let step = sweep / pieces as f64;
        let k = 4.0 / 3.0 * (step / 4.0).tan();
        let mut t = start;
        for _ in 0..pieces {
            let (p0, d0) = (at(t), towards(t));
            let (p1, d1) = (at(t + step), towards(t + step));
            let c1 = apply(m, p0.0 + d0.0 * k, p0.1 + d0.1 * k);
            let c2 = apply(m, p1.0 - d1.0 * k, p1.1 - d1.1 * k);
            let end = apply(m, p1.0, p1.1);
            self.push(Seg::Cubic(c1.0, c1.1, c2.0, c2.1, end.0, end.1));
            self.current = Some(end);
            t += step;
        }
    }

    pub fn begin(&mut self) {
        self.segs.clear();
        self.current = None;
    }

    pub fn close(&mut self) {
        if self.current.is_none() {
            return;
        }
        self.push(Seg::Close);
        self.current = Some(self.start);
    }

    pub fn move_to(&mut self, m: &[f64; 6], x: f64, y: f64) {
        let p = apply(m, x, y);
        self.push(Seg::Move(p.0, p.1));
        self.current = Some(p);
        self.start = p;
    }

    pub fn line_to(&mut self, m: &[f64; 6], x: f64, y: f64) {
        if self.current.is_none() {
            self.move_to(m, x, y);
            return;
        }
        let p = apply(m, x, y);
        self.push(Seg::Line(p.0, p.1));
        self.current = Some(p);
    }

    pub fn quadratic_curve_to(&mut self, m: &[f64; 6], cx: f64, cy: f64, x: f64, y: f64) {
        self.ensure(m, cx, cy);
        let c = apply(m, cx, cy);
        let p = apply(m, x, y);
        self.push(Seg::Quad(c.0, c.1, p.0, p.1));
        self.current = Some(p);
    }

    pub fn rect(&mut self, m: &[f64; 6], x: f64, y: f64, w: f64, h: f64) {
        let segs = rect_path(m, x, y, w, h);
        self.segs.extend(segs);
        let p = apply(m, x, y);
        self.current = Some(p);
        self.start = p;
    }

    pub fn arc_to(&mut self, m: &[f64; 6], x1: f64, y1: f64, x2: f64, y2: f64, r: f64) {
        self.ensure(m, x1, y1);
        let Some(back) = invert(m) else {
            return;
        };
        let current = self.current.unwrap_or(self.start);
        let (x0, y0) = apply(&back, current.0, current.1);
        let (ax, ay) = (x0 - x1, y0 - y1);
        let (bx, by) = (x2 - x1, y2 - y1);
        let (la, lb) = (ax.hypot(ay), bx.hypot(by));
        let cross = ax * by - ay * bx;
        if r <= 0.0 || la == 0.0 || lb == 0.0 || cross.abs() < 1e-12 {
            self.line_to(m, x1, y1);
            return;
        }
        let angle = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0).acos();
        let reach = r / (angle / 2.0).tan();
        let (ua, ub) = ((ax / la, ay / la), (bx / lb, by / lb));
        let t1 = (x1 + ua.0 * reach, y1 + ua.1 * reach);
        let t2 = (x1 + ub.0 * reach, y1 + ub.1 * reach);
        // The centre is `r` off the first tangent point, on the side the corner turns to.
        let turn = if cross > 0.0 { -1.0 } else { 1.0 };
        let (cx, cy) = (t1.0 - ua.1 * r * turn, t1.1 + ua.0 * r * turn);
        let from = (t1.1 - cy).atan2(t1.0 - cx);
        let to = (t2.1 - cy).atan2(t2.0 - cx);
        let mut sweep = to - from;
        if turn > 0.0 {
            if sweep > 0.0 {
                sweep -= TAU;
            }
        } else if sweep < 0.0 {
            sweep += TAU;
        }
        self.arc_path(m, cx, cy, r, r, 0.0, from, sweep);
    }

    pub fn arc(&mut self, m: &[f64; 6], x: f64, y: f64, r: f64, start: f64, end: f64) {
        let sweep = if end - start >= TAU {
            TAU
        } else {
            (end - start).rem_euclid(TAU)
        };
        self.arc_path(m, x, y, r.max(0.0), r.max(0.0), 0.0, start, sweep);
    }

    pub fn arc_anticlockwise(
        &mut self,
        m: &[f64; 6],
        x: f64,
        y: f64,
        r: f64,
        start: f64,
        end: f64,
    ) {
        let sweep = if start - end >= TAU {
            -TAU
        } else {
            -(start - end).rem_euclid(TAU)
        };
        self.arc_path(m, x, y, r.max(0.0), r.max(0.0), 0.0, start, sweep);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn ellipse(
        &mut self,
        m: &[f64; 6],
        x: f64,
        y: f64,
        rx: f64,
        ry: f64,
        rotation: f64,
        start: f64,
        end: f64,
    ) {
        let sweep = if end - start >= TAU {
            TAU
        } else {
            (end - start).rem_euclid(TAU)
        };
        self.arc_path(m, x, y, rx.max(0.0), ry.max(0.0), rotation, start, sweep);
    }

    /// Built from arcs, as both canvases build it.
    pub fn round_rect(&mut self, m: &[f64; 6], x: f64, y: f64, w: f64, h: f64, r: f64) {
        let mut r = r.max(0.0);
        if r > 0.0 {
            r *= (w / (2.0 * r)).min(h / (2.0 * r)).min(1.0);
        }
        self.move_to(m, x + r, y);
        self.line_to(m, x + w - r, y);
        self.arc(m, x + w - r, y + r, r, -FRAC_PI_2, 0.0);
        self.line_to(m, x + w, y + h - r);
        self.arc(m, x + w - r, y + h - r, r, 0.0, FRAC_PI_2);
        self.line_to(m, x + r, y + h);
        self.arc(m, x + r, y + h - r, r, FRAC_PI_2, PI);
        self.line_to(m, x, y + r);
        self.arc(m, x + r, y + r, r, PI, PI + FRAC_PI_2);
        self.close();
        self.move_to(m, x, y);
    }
}

/// The four sides of a rectangle, closed.
pub fn rect_path(m: &[f64; 6], x: f64, y: f64, w: f64, h: f64) -> Vec<Seg> {
    let p = |x: f64, y: f64| apply(m, x, y);
    let (a, b, c, d) = (p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h));
    vec![
        Seg::Move(a.0, a.1),
        Seg::Line(b.0, b.1),
        Seg::Line(c.0, c.1),
        Seg::Line(d.0, d.1),
        Seg::Close,
    ]
}

pub(crate) fn apply(m: &[f64; 6], x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

pub(crate) fn multiply(a: &[f64; 6], b: &[f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

pub(crate) fn invert(m: &[f64; 6]) -> Option<[f64; 6]> {
    let det = m[0] * m[3] - m[1] * m[2];
    if !det.is_finite() || det.abs() < 1e-12 {
        return None;
    }
    let [a, b, c, d, e, f] = *m;
    Some([
        d / det,
        -b / det,
        -c / det,
        a / det,
        (c * f - d * e) / det,
        (b * e - a * f) / det,
    ])
}

/// A number as short as it can be written and still place a point within a thousandth.
pub(crate) fn num(v: f64) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let s = format!("{:.3}", v);
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".into()
    } else {
        s.into()
    }
}

/// `path` as SVG path data, its points taken through `m` first where one is given.
pub fn path_data(path: &[Seg], m: Option<&[f64; 6]>) -> String {
    let p = |x: f64, y: f64| -> String {
        let (x, y) = m.map_or((x, y), |m| apply(m, x, y));
        format!("{} {}", num(x), num(y))
    };
    let mut d = String::new();
    let mut drawn = false;
    for seg in path {
        match *seg {
            Seg::Move(x, y) => {
                let _ = write!(d, "M{}", p(x, y));
            }
            Seg::Line(x, y) => {
                drawn = true;
                let _ = write!(d, "L{}", p(x, y));
            }
            Seg::Quad(cx, cy, x, y) => {
                drawn = true;
                let _ = write!(d, "Q{} {}", p(cx, cy), p(x, y));
            }
            Seg::Cubic(ax, ay, bx, by, x, y) => {
                drawn = true;
                let _ = write!(d, "C{} {} {}", p(ax, ay), p(bx, by), p(x, y));
            }
            Seg::Close => d.push('Z'),
        }
    }
    if drawn {
        d
    } else {
        String::new()
    }
}
