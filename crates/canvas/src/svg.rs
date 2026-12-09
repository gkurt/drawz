//! Canvas 2D recorded as SVG: what is painted onto an [`Svg`] becomes paths, text and
//! pictures in a file, under the same meaning a canvas gives them, so a painter written for
//! [`Paint`] draws the same marks into either.
//!
//! Paths are kept in the file's own coordinates as they are laid, as a canvas keeps them. A
//! fill writes them as they are; a stroke writes them back in the space current when it is
//! stroked, under that transform, so the pen is the shape a canvas draws it. A picture no
//! one gave a source for is written as a PNG of its pixels.

use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::fmt::Write as _;

use base64::Engine as _;

use crate::canvas2d::{same_image, Canvas2d, Image, TextMetrics};
use crate::paint::Paint;

const IDENTITY: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

#[derive(Clone, Copy, Debug, PartialEq)]
enum Seg {
    Move(f64, f64),
    Line(f64, f64),
    Quad(f64, f64, f64, f64),
    Cubic(f64, f64, f64, f64, f64, f64),
    Close,
}

#[derive(Clone, Debug)]
struct State {
    m: [f64; 6],
    line_width: f64,
    cap: String,
    join: String,
    miter: f64,
    dash: Vec<f64>,
    alpha: f64,
    font: String,
    align: String,
    baseline: String,
    fill: String,
    stroke: String,
    /// Clip groups opened since this state was saved, closed when it is restored.
    open: usize,
}

impl Default for State {
    fn default() -> Self {
        Self {
            m: IDENTITY,
            line_width: 1.0,
            cap: "butt".into(),
            join: "miter".into(),
            miter: 10.0,
            dash: Vec::new(),
            alpha: 1.0,
            font: "10px sans-serif".into(),
            align: "start".into(),
            baseline: "alphabetic".into(),
            fill: "#000".into(),
            stroke: "#000".into(),
            open: 0,
        }
    }
}

/// A drawing being recorded as an SVG document `width` by `height` units, one unit to a
/// canvas pixel.
pub struct Svg {
    width: f64,
    height: f64,
    defs: String,
    body: String,
    style: String,
    next_id: u32,
    state: State,
    saved: Vec<State>,
    path: Vec<Seg>,
    /// The path's current point and the start of its subpath, in file coordinates.
    current: Option<(f64, f64)>,
    start: (f64, f64),
    /// Where text is measured: a canvas with the same font set, so text is laid out as it
    /// is on a canvas.
    measure: Canvas2d,
    /// Pictures with a source of their own, and pictures already written as PNG.
    sources: Vec<(Image, String)>,
}

impl Svg {
    pub fn new(width: f64, height: f64) -> Self {
        Self {
            width,
            height,
            defs: String::new(),
            body: String::new(),
            style: String::new(),
            next_id: 0,
            state: State::default(),
            saved: Vec::new(),
            path: Vec::new(),
            current: None,
            start: (0.0, 0.0),
            measure: Canvas2d::new(1, 1),
            sources: Vec::new(),
        }
    }

    /// Write `image` as `href` (a `data:` URL or a link) rather than as its pixels.
    pub fn name_image(&mut self, image: &Image, href: &str) {
        if !self.sources.iter().any(|(i, _)| same_image(i, image)) {
            self.sources.push((image.clone(), href.to_string()));
        }
    }

    /// Rules for the file's stylesheet, such as an `@font-face` its text is set in.
    pub fn add_style(&mut self, css: &str) {
        self.style.push_str(css);
    }

    /// Cover the whole drawing in `color`, but for the current path: a dim with holes. The
    /// holes are the path's union, however they overlap.
    pub fn fill_outside_path(&mut self, color: &str) {
        let d = path_data(&self.path, None);
        if d.is_empty() {
            return;
        }
        let id = self.id("m");
        let (w, h) = (num(self.width), num(self.height));
        let _ = write!(
            self.defs,
            r##"<mask id="{id}" maskUnits="userSpaceOnUse" x="0" y="0" width="{w}" height="{h}"><rect width="{w}" height="{h}" fill="#fff"/><path d="{d}" fill="#000"/></mask>"##
        );
        let (paint, opacity) = color_of(color, self.state.alpha);
        let _ = write!(
            self.body,
            r#"<rect width="{w}" height="{h}" fill="{paint}"{} mask="url(#{id})"/>"#,
            opacity_attr("fill-opacity", opacity)
        );
    }

    /// The document as it stands.
    pub fn finish(mut self) -> String {
        while let Some(state) = self.saved.pop() {
            self.close_groups(self.state.open);
            self.state = state;
        }
        self.close_groups(self.state.open);
        let (w, h) = (num(self.width), num(self.height));
        let mut out = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#
        );
        if !self.style.is_empty() {
            let _ = write!(out, "<style>{}</style>", escape(&self.style));
        }
        if !self.defs.is_empty() {
            let _ = write!(out, "<defs>{}</defs>", self.defs);
        }
        out.push_str(&self.body);
        out.push_str("</svg>");
        out
    }

    fn id(&mut self, prefix: &str) -> String {
        self.next_id += 1;
        format!("{prefix}{}", self.next_id)
    }

    fn close_groups(&mut self, n: usize) {
        for _ in 0..n {
            self.body.push_str("</g>");
        }
    }

    fn to_file(&self, x: f64, y: f64) -> (f64, f64) {
        apply(&self.state.m, x, y)
    }

    fn push(&mut self, seg: Seg) {
        self.path.push(seg);
    }

    /// A subpath to add to, starting at `(x, y)` in user space where there is none: what a
    /// canvas does before a line or a curve with no point to start from.
    fn ensure(&mut self, x: f64, y: f64) {
        if self.current.is_none() {
            self.move_to(x, y);
        }
    }

    /// An arc of the ellipse at `(x, y)`, radii `rx`, `ry`, turned by `rotation`, from angle
    /// `start` through `sweep` (negative anticlockwise), joined to the path by a line.
    #[allow(clippy::too_many_arguments)]
    fn arc_path(
        &mut self,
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
        let (fx, fy) = self.to_file(sx, sy);
        if self.current.is_some() {
            self.push(Seg::Line(fx, fy));
            self.current = Some((fx, fy));
        } else {
            self.move_to(sx, sy);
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
            let c1 = self.to_file(p0.0 + d0.0 * k, p0.1 + d0.1 * k);
            let c2 = self.to_file(p1.0 - d1.0 * k, p1.1 - d1.1 * k);
            let end = self.to_file(p1.0, p1.1);
            self.push(Seg::Cubic(c1.0, c1.1, c2.0, c2.1, end.0, end.1));
            self.current = Some(end);
            t += step;
        }
    }

    fn fill_attrs(&self) -> String {
        let (paint, opacity) = color_of(&self.state.fill, self.state.alpha);
        format!(r#"fill="{paint}"{}"#, opacity_attr("fill-opacity", opacity))
    }

    fn stroke_attrs(&self) -> String {
        let s = &self.state;
        let (paint, opacity) = color_of(&s.stroke, s.alpha);
        let mut out = format!(
            r#"fill="none" stroke="{paint}"{} stroke-width="{}""#,
            opacity_attr("stroke-opacity", opacity),
            num(s.line_width)
        );
        if s.cap != "butt" {
            let _ = write!(out, r#" stroke-linecap="{}""#, s.cap);
        }
        if s.join != "miter" {
            let _ = write!(out, r#" stroke-linejoin="{}""#, s.join);
        }
        if s.miter != 4.0 {
            let _ = write!(out, r#" stroke-miterlimit="{}""#, num(s.miter));
        }
        if !s.dash.is_empty() {
            let dash: Vec<String> = s.dash.iter().map(|d| num(*d)).collect();
            let _ = write!(out, r#" stroke-dasharray="{}""#, dash.join(" "));
        }
        out
    }

    /// `path` stroked as the state stands: written in the space current now, under its transform.
    fn stroke_path(&mut self, path: &[Seg]) {
        let m = self.state.m;
        let Some(back) = invert(&m) else {
            return;
        };
        let d = path_data(path, Some(&back));
        if d.is_empty() {
            return;
        }
        let attrs = self.stroke_attrs();
        let _ = write!(
            self.body,
            r#"<path{} d="{d}" {attrs}/>"#,
            transform_attr(&m)
        );
    }

    fn fill_path(&mut self, path: &[Seg], rule: Option<&str>) {
        let d = path_data(path, None);
        if d.is_empty() {
            return;
        }
        let attrs = self.fill_attrs();
        let rule = if rule == Some("evenodd") {
            r#" fill-rule="evenodd""#
        } else {
            ""
        };
        let _ = write!(self.body, r#"<path d="{d}" {attrs}{rule}/>"#);
    }

    fn rect_path(&self, x: f64, y: f64, w: f64, h: f64) -> Vec<Seg> {
        let p = |x: f64, y: f64| self.to_file(x, y);
        let (a, b, c, d) = (p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h));
        vec![
            Seg::Move(a.0, a.1),
            Seg::Line(b.0, b.1),
            Seg::Line(c.0, c.1),
            Seg::Line(d.0, d.1),
            Seg::Close,
        ]
    }

    fn text(&mut self, text: &str, x: f64, y: f64, paint: &str) {
        if text.is_empty() {
            return;
        }
        let s = &self.state;
        let font = font_attrs(&s.font);
        let anchor = match s.align.as_str() {
            "center" => r#" text-anchor="middle""#,
            "right" | "end" => r#" text-anchor="end""#,
            _ => "",
        };
        let baseline = match s.baseline.as_str() {
            "top" | "hanging" => r#" dominant-baseline="hanging""#,
            "middle" => r#" dominant-baseline="central""#,
            "bottom" | "ideographic" => r#" dominant-baseline="ideographic""#,
            _ => "",
        };
        let _ = write!(
            self.body,
            r#"<text{} x="{}" y="{}"{font}{anchor}{baseline} {paint} xml:space="preserve">{}</text>"#,
            transform_attr(&s.m),
            num(x),
            num(y),
            escape(text)
        );
    }

    /// Where `image` is written from: the source it was named with, or a PNG of its pixels.
    fn href(&mut self, image: &Image) -> Option<String> {
        if let Some((_, href)) = self.sources.iter().find(|(i, _)| same_image(i, image)) {
            return Some(href.clone());
        }
        let (w, h) = (image.width(), image.height());
        if w <= 0 || h <= 0 {
            return None;
        }
        let mut canvas = Canvas2d::new(w, h);
        let (fw, fh) = (f64::from(w), f64::from(h));
        canvas.draw_image(image, 0.0, 0.0, fw, fh, 0.0, 0.0, fw, fh);
        let mut px = canvas.pixels();
        for p in px.chunks_exact_mut(4) {
            p.swap(0, 2);
        }
        let href = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png(w as u32, h as u32, &px)?)
        );
        self.sources.push((image.clone(), href.clone()));
        Some(href)
    }
}

impl Paint for Svg {
    fn raster(&mut self) -> Option<&mut Canvas2d> {
        None
    }

    fn save(&mut self) {
        self.saved.push(self.state.clone());
        self.state.open = 0;
    }

    fn restore(&mut self) {
        let Some(state) = self.saved.pop() else {
            return;
        };
        self.close_groups(self.state.open);
        self.state = state;
        self.measure.set_font(&self.state.font);
    }

    fn translate(&mut self, x: f64, y: f64) {
        self.transform([1.0, 0.0, 0.0, 1.0, x, y]);
    }

    fn scale(&mut self, x: f64, y: f64) {
        self.transform([x, 0.0, 0.0, y, 0.0, 0.0]);
    }

    fn rotate(&mut self, radians: f64) {
        let (c, s) = (radians.cos(), radians.sin());
        self.transform([c, s, -s, c, 0.0, 0.0]);
    }

    fn transform(&mut self, m: [f64; 6]) {
        self.state.m = multiply(&self.state.m, &m);
    }

    fn get_transform(&self) -> [f64; 6] {
        self.state.m
    }

    fn set_transform(&mut self, m: [f64; 6]) {
        self.state.m = m;
    }

    fn set_line_width(&mut self, w: f64) {
        if w.is_finite() && w > 0.0 {
            self.state.line_width = w;
        }
    }

    fn set_line_cap(&mut self, cap: &str) {
        if matches!(cap, "butt" | "round" | "square") {
            self.state.cap = cap.into();
        }
    }

    fn set_line_join(&mut self, join: &str) {
        if matches!(join, "miter" | "round" | "bevel") {
            self.state.join = join.into();
        }
    }

    fn set_miter_limit(&mut self, v: f64) {
        if v.is_finite() && v > 0.0 {
            self.state.miter = v;
        }
    }

    fn set_line_dash(&mut self, segments: &[f64]) {
        if segments.iter().any(|s| !s.is_finite() || *s < 0.0) {
            return;
        }
        let mut dash = segments.to_vec();
        // A canvas repeats an odd list to make it even; SVG does too, but says so here.
        if dash.len() % 2 == 1 {
            dash.extend_from_within(..);
        }
        self.state.dash = dash;
    }

    fn set_global_alpha(&mut self, a: f64) {
        if (0.0..=1.0).contains(&a) {
            self.state.alpha = a;
        }
    }

    fn set_font(&mut self, css: &str) {
        self.state.font = css.into();
        self.measure.set_font(css);
    }

    fn set_text_align(&mut self, v: &str) {
        self.state.align = v.into();
    }

    fn set_text_baseline(&mut self, v: &str) {
        self.state.baseline = v.into();
    }

    fn set_fill_color(&mut self, css: &str) {
        self.state.fill = css.into();
    }

    fn set_stroke_color(&mut self, css: &str) {
        self.state.stroke = css.into();
    }

    fn begin_path(&mut self) {
        self.path.clear();
        self.current = None;
    }

    fn close_path(&mut self) {
        if self.current.is_none() {
            return;
        }
        self.push(Seg::Close);
        self.current = Some(self.start);
    }

    fn move_to(&mut self, x: f64, y: f64) {
        let p = self.to_file(x, y);
        self.push(Seg::Move(p.0, p.1));
        self.current = Some(p);
        self.start = p;
    }

    fn line_to(&mut self, x: f64, y: f64) {
        if self.current.is_none() {
            self.move_to(x, y);
            return;
        }
        let p = self.to_file(x, y);
        self.push(Seg::Line(p.0, p.1));
        self.current = Some(p);
    }

    fn quadratic_curve_to(&mut self, cx: f64, cy: f64, x: f64, y: f64) {
        self.ensure(cx, cy);
        let c = self.to_file(cx, cy);
        let p = self.to_file(x, y);
        self.push(Seg::Quad(c.0, c.1, p.0, p.1));
        self.current = Some(p);
    }

    fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        let segs = self.rect_path(x, y, w, h);
        self.path.extend(segs);
        let p = self.to_file(x, y);
        self.current = Some(p);
        self.start = p;
    }

    fn arc_to(&mut self, x1: f64, y1: f64, x2: f64, y2: f64, r: f64) {
        self.ensure(x1, y1);
        let Some(back) = invert(&self.state.m) else {
            return;
        };
        let current = self.current.unwrap_or(self.start);
        let (x0, y0) = apply(&back, current.0, current.1);
        let (ax, ay) = (x0 - x1, y0 - y1);
        let (bx, by) = (x2 - x1, y2 - y1);
        let (la, lb) = (ax.hypot(ay), bx.hypot(by));
        let cross = ax * by - ay * bx;
        if r <= 0.0 || la == 0.0 || lb == 0.0 || cross.abs() < 1e-12 {
            self.line_to(x1, y1);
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
        self.arc_path(cx, cy, r, r, 0.0, from, sweep);
    }

    fn arc(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        let sweep = if end - start >= TAU {
            TAU
        } else {
            (end - start).rem_euclid(TAU)
        };
        self.arc_path(x, y, r.max(0.0), r.max(0.0), 0.0, start, sweep);
    }

    fn arc_anticlockwise(&mut self, x: f64, y: f64, r: f64, start: f64, end: f64) {
        let sweep = if start - end >= TAU {
            -TAU
        } else {
            -(start - end).rem_euclid(TAU)
        };
        self.arc_path(x, y, r.max(0.0), r.max(0.0), 0.0, start, sweep);
    }

    fn ellipse(&mut self, x: f64, y: f64, rx: f64, ry: f64, rotation: f64, start: f64, end: f64) {
        let sweep = if end - start >= TAU {
            TAU
        } else {
            (end - start).rem_euclid(TAU)
        };
        self.arc_path(x, y, rx.max(0.0), ry.max(0.0), rotation, start, sweep);
    }

    /// Built from arcs, as both canvases build it.
    fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        let mut r = r.max(0.0);
        if r > 0.0 {
            r *= (w / (2.0 * r)).min(h / (2.0 * r)).min(1.0);
        }
        self.move_to(x + r, y);
        self.line_to(x + w - r, y);
        self.arc(x + w - r, y + r, r, -FRAC_PI_2, 0.0);
        self.line_to(x + w, y + h - r);
        self.arc(x + w - r, y + h - r, r, 0.0, FRAC_PI_2);
        self.line_to(x + r, y + h);
        self.arc(x + r, y + h - r, r, FRAC_PI_2, PI);
        self.line_to(x, y + r);
        self.arc(x + r, y + r, r, PI, PI + FRAC_PI_2);
        self.close_path();
        self.move_to(x, y);
    }

    fn fill(&mut self, rule: Option<&str>) {
        let path = std::mem::take(&mut self.path);
        self.fill_path(&path, rule);
        self.path = path;
    }

    fn stroke(&mut self) {
        let path = std::mem::take(&mut self.path);
        self.stroke_path(&path);
        self.path = path;
    }

    fn clip(&mut self, rule: Option<&str>) {
        let d = path_data(&self.path, None);
        let id = self.id("c");
        let rule = if rule == Some("evenodd") {
            r#" clip-rule="evenodd""#
        } else {
            ""
        };
        // An empty path clips everything away, as a canvas's does.
        let _ = write!(
            self.defs,
            r#"<clipPath id="{id}" clipPathUnits="userSpaceOnUse"><path d="{}"{rule}/></clipPath>"#,
            if d.is_empty() { "M0 0Z" } else { &d }
        );
        let _ = write!(self.body, r#"<g clip-path="url(#{id})">"#);
        self.state.open += 1;
    }

    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        let path = self.rect_path(x, y, w, h);
        self.fill_path(&path, None);
    }

    fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        let path = self.rect_path(x, y, w, h);
        self.stroke_path(&path);
    }

    fn measure_text(&mut self, text: &str) -> f64 {
        self.measure.measure_text(text)
    }

    fn measure_text_metrics(&mut self, text: &str) -> TextMetrics {
        self.measure.measure_text_metrics(text)
    }

    fn fill_text(&mut self, text: &str, x: f64, y: f64) {
        let paint = self.fill_attrs();
        self.text(text, x, y, &paint);
    }

    fn stroke_text(&mut self, text: &str, x: f64, y: f64) {
        let paint = self.stroke_attrs();
        self.text(text, x, y, &paint);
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
        if !(sw > 0.0 && sh > 0.0 && dw > 0.0 && dh > 0.0) {
            return;
        }
        let Some(href) = self.href(image) else {
            return;
        };
        let (iw, ih) = (f64::from(image.width()), f64::from(image.height()));
        let opacity = opacity_attr("opacity", self.state.alpha);
        let transform = transform_attr(&self.state.m);
        let href = escape(&href);
        if sx == 0.0 && sy == 0.0 && sw == iw && sh == ih {
            let _ = write!(
                self.body,
                r#"<image{transform} x="{}" y="{}" width="{}" height="{}" preserveAspectRatio="none"{opacity} xlink:href="{href}"/>"#,
                num(dx),
                num(dy),
                num(dw),
                num(dh)
            );
            return;
        }
        // Part of the picture: a viewport onto that part, stretched over the box.
        let _ = write!(
            self.body,
            r#"<g{transform}{opacity}><svg x="{}" y="{}" width="{}" height="{}" viewBox="{} {} {} {}" preserveAspectRatio="none"><image width="{}" height="{}" xlink:href="{href}"/></svg></g>"#,
            num(dx),
            num(dy),
            num(dw),
            num(dh),
            num(sx),
            num(sy),
            num(sw),
            num(sh),
            num(iw),
            num(ih)
        );
    }
}

fn apply(m: &[f64; 6], x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

fn multiply(a: &[f64; 6], b: &[f64; 6]) -> [f64; 6] {
    [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    ]
}

fn invert(m: &[f64; 6]) -> Option<[f64; 6]> {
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
fn num(v: f64) -> String {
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
fn path_data(path: &[Seg], m: Option<&[f64; 6]>) -> String {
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

fn transform_attr(m: &[f64; 6]) -> String {
    if *m == IDENTITY {
        return String::new();
    }
    let parts: Vec<String> = m.iter().map(|v| num(*v)).collect();
    format!(r#" transform="matrix({})""#, parts.join(" "))
}

fn opacity_attr(name: &str, opacity: f64) -> String {
    if opacity >= 1.0 {
        String::new()
    } else {
        format!(r#" {name}="{}""#, num(opacity))
    }
}

/// A CSS colour as SVG paints it everywhere: an opaque colour and an opacity, since not every
/// reader of SVG takes a colour with alpha in it. `alpha` is the global alpha over it.
pub(crate) fn color_of(css: &str, alpha: f64) -> (String, f64) {
    let css = css.trim();
    if css.eq_ignore_ascii_case("transparent") || css.eq_ignore_ascii_case("none") {
        return ("none".into(), 1.0);
    }
    if let Some(hex) = css.strip_prefix('#') {
        let wide = |c: char| format!("{c}{c}");
        let full: Option<String> = match hex.len() {
            3 | 4 => Some(hex.chars().map(wide).collect()),
            6 | 8 => Some(hex.to_string()),
            _ => None,
        };
        if let Some(full) = full.filter(|f| f.chars().all(|c| c.is_ascii_hexdigit())) {
            let a = if full.len() == 8 {
                f64::from(u8::from_str_radix(&full[6..8], 16).unwrap_or(255)) / 255.0
            } else {
                1.0
            };
            return (format!("#{}", &full[..6]), a * alpha);
        }
    }
    let lower = css.to_ascii_lowercase();
    if let Some(args) = lower
        .strip_prefix("rgba(")
        .or_else(|| lower.strip_prefix("rgb("))
        .and_then(|rest| rest.strip_suffix(')'))
    {
        let parts: Vec<&str> = args
            .split(|c: char| c == ',' || c == '/' || c.is_whitespace())
            .filter(|p| !p.is_empty())
            .collect();
        if parts.len() >= 3 {
            let a = parts.get(3).map_or(1.0, |a| {
                a.strip_suffix('%').map_or_else(
                    || a.parse().unwrap_or(1.0),
                    |p| p.parse().unwrap_or(100.0) / 100.0,
                )
            });
            return (
                format!("rgb({},{},{})", parts[0], parts[1], parts[2]),
                a * alpha,
            );
        }
    }
    (css.into(), alpha)
}

/// A CSS `font` shorthand as SVG's font attributes: the style and weight words before the
/// size, the size, and the family after it.
fn font_attrs(css: &str) -> String {
    let mut out = String::new();
    let mut rest = css.trim();
    while let Some((word, after)) = rest.split_once(char::is_whitespace) {
        if let Some(size) = word.strip_suffix("px") {
            if size.parse::<f64>().is_ok() {
                let _ = write!(out, r#" font-size="{size}""#);
                let family = after.trim();
                if !family.is_empty() {
                    let _ = write!(out, r#" font-family="{}""#, escape(family));
                }
                return out;
            }
        }
        match word {
            "bold" | "bolder" | "lighter" => {
                let _ = write!(out, r#" font-weight="{word}""#);
            }
            "italic" | "oblique" => {
                let _ = write!(out, r#" font-style="{word}""#);
            }
            w if w.len() == 3 && w.parse::<u16>().is_ok() => {
                let _ = write!(out, r#" font-weight="{w}""#);
            }
            _ => {}
        }
        rest = after.trim_start();
    }
    out
}

/// Text safe inside an element or a double-quoted attribute.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            // Characters XML 1.0 has no place for at all.
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            c => out.push(c),
        }
    }
    out
}

/// Straight-alpha RGBA as a PNG file.
fn png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests;
