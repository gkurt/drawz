//! The arrowhead pointer's geometry and letters.
//! A dart that leans from rest toward its travel with speed, flaps a wing for a press, and
//! emits copies of itself for a scroll. Every angle is a pure function of the history at an
//! instant, so it is the same played forward and scrubbed back.

use crate::alphabet::{ease_out, is_wheel_down, BURST_GAP_SECS, BURST_SECS};
use crate::heading::{
    angle_lerp, HEADING_CATCH, HEADING_EASE_SECS, HEADING_SECS, HEADING_STEPS, RESTING_PT_S,
};
use crate::renderers::Frame;
use drawzee::pointer::history::History;
use drawzee_canvas::canvas2d::Canvas2d;

pub const ARROWHEAD_LENGTH_PT: f64 = 22.0;
const ARROWHEAD_HALF_PT: f64 = 8.5;
const NOTCH: f64 = 0.62;
pub const ARROWHEAD_REST_RAD: f64 = -18.0 * std::f64::consts::PI / 180.0;
const JOINT_PT: [f64; 4] = [1.4, 2.8, 2.4, 2.8];
const FLAP_FOLD: f64 = 0.45;
const FLAP_TUCK: f64 = 0.08;
const ALIGNED_PT_S: f64 = 1500.0;
const FLAP_OUT_SECS: f64 = 0.09;
const FLAP_BACK_SECS: f64 = 0.22;
const WHEEL_FLAP_SECS: f64 = FLAP_OUT_SECS + FLAP_BACK_SECS;
const SCROLL_TRAVEL_PT: f64 = 18.0;
const SCROLL_SCALE: f64 = 0.42;
const SCROLL_GAP_PT: f64 = 3.0;

/// How far back anything here reads: the heading's filter runs a whole ease behind and reads a chord behind that.
pub const ARROWHEAD_SECS: f64 = HEADING_SECS + HEADING_EASE_SECS;

#[derive(Clone, Copy)]
pub struct Wings {
    pub left: f64,
    pub right: f64,
}

const AT_REST: Wings = Wings {
    left: 0.0,
    right: 0.0,
};

#[derive(Clone, Copy)]
struct Pt {
    x: f64,
    y: f64,
}

/// Which way the dart points at `at_secs`, radians clockwise from upright, eased over the heading window.
pub fn arrowhead_heading(frame: &Frame) -> f64 {
    let step = HEADING_EASE_SECS / HEADING_STEPS as f64;
    let from = frame.at_secs - HEADING_EASE_SECS;
    let mut angle = aim_at(frame, from);
    for i in 1..=HEADING_STEPS {
        angle = angle_lerp(angle, aim_at(frame, from + i as f64 * step), HEADING_CATCH);
    }
    angle
}

/// Where the dart would point if it could turn instantly: a lean from rest toward its travel.
fn aim_at(frame: &Frame, at_secs: f64) -> f64 {
    if frame.unit <= 0.0 || frame.unit.is_nan() {
        return ARROWHEAD_REST_RAD;
    }
    let (Some(was), Some(now)) = (
        frame.history.at(at_secs - HEADING_SECS),
        frame.history.at(at_secs),
    ) else {
        return ARROWHEAD_REST_RAD;
    };
    let a = frame.project(was.x, was.y);
    let b = frame.project(now.x, now.y);
    let vx = (b.0 - a.0) / HEADING_SECS;
    let vy = (b.1 - a.1) / HEADING_SECS;
    let speed = vx.hypot(vy) / frame.unit;
    if speed <= RESTING_PT_S || speed.is_nan() {
        return ARROWHEAD_REST_RAD;
    }
    let turn = ease_out(((speed - RESTING_PT_S) / (ALIGNED_PT_S - RESTING_PT_S).max(1.0)).min(1.0));
    // Canvas angles run 0 = east; the dart is authored pointing north.
    angle_lerp(
        ARROWHEAD_REST_RAD,
        vy.atan2(vx) + std::f64::consts::FRAC_PI_2,
        turn,
    )
}

/// How far each wing is flapped at `at_secs`: rise, park, settle.
pub fn arrowhead_wings(history: &History, at_secs: f64) -> Wings {
    let mut wings = Wings {
        left: 0.0,
        right: 0.0,
    };
    let mut raise = |left: bool, right: bool, amount: f64| {
        if left {
            wings.left = wings.left.max(amount);
        }
        if right {
            wings.right = wings.right.max(amount);
        }
    };
    for press in history.presses(at_secs - FLAP_BACK_SECS, at_secs) {
        if at_secs < press.at {
            continue;
        }
        let (left, right) = match press.button.as_str() {
            "primary" => (true, false),
            "secondary" => (false, true),
            _ => (true, true),
        };
        match press.until {
            Some(until) if at_secs >= until => {
                let since = at_secs - until;
                if since < FLAP_BACK_SECS {
                    raise(left, right, 1.0 - ease_out(since / FLAP_BACK_SECS));
                }
            }
            _ => raise(
                left,
                right,
                ease_out(((at_secs - press.at) / FLAP_OUT_SECS).min(1.0)),
            ),
        }
    }
    // The wheel pressed: one beat out and back.
    for event in history.between(at_secs - WHEEL_FLAP_SECS, at_secs) {
        if !is_wheel_down(event) {
            continue;
        }
        let since = at_secs - event.at;
        if !(0.0..WHEEL_FLAP_SECS).contains(&since) {
            continue;
        }
        let amount = if since < FLAP_OUT_SECS {
            ease_out(since / FLAP_OUT_SECS)
        } else {
            1.0 - ease_out((since - FLAP_OUT_SECS) / FLAP_BACK_SECS)
        };
        raise(true, true, amount);
    }
    wings
}

/// Whether anything would draw differently next frame with no new events.
pub fn arrowhead_animating(history: &History, at_secs: f64) -> bool {
    if let Some(last) = history.at(at_secs) {
        if at_secs - last.at < HEADING_SECS + HEADING_EASE_SECS {
            return true;
        }
    }
    for press in history.presses(at_secs - FLAP_BACK_SECS, at_secs) {
        match press.until {
            Some(until) if at_secs >= until => {
                if at_secs - until < FLAP_BACK_SECS {
                    return true;
                }
            }
            _ => {
                if at_secs - press.at < FLAP_OUT_SECS {
                    return true;
                }
            }
        }
    }
    if history
        .between(at_secs - WHEEL_FLAP_SECS, at_secs)
        .any(is_wheel_down)
    {
        return true;
    }
    !history
        .bursts(at_secs - BURST_SECS, at_secs, BURST_GAP_SECS)
        .is_empty()
}

pub struct Paint<'a> {
    pub unit: f64,
    pub color: &'a str,
    pub rim: &'a str,
    pub alpha: f64,
}

/// Draw the dart, tip at `at`, rotated to `heading`, wings flapped. The rim goes under the body.
pub fn draw_arrowhead(
    ctx: &mut Canvas2d,
    at: (f64, f64),
    heading: f64,
    wings: Wings,
    paint: &Paint,
    length_pt: f64,
) {
    let alpha = paint.alpha.clamp(0.0, 1.0);
    if alpha <= 0.01
        || paint.unit <= 0.0
        || paint.unit.is_nan()
        || length_pt <= 0.0
        || length_pt.is_nan()
    {
        return;
    }
    let scale = paint.unit * (length_pt / ARROWHEAD_LENGTH_PT);
    ctx.save();
    ctx.translate(at.0, at.1);
    ctx.rotate(heading);
    ctx.set_global_alpha(alpha);
    ctx.begin_path();
    let radii: Vec<f64> = JOINT_PT.iter().map(|r| r * scale).collect();
    soft_path(ctx, &outline(scale, wings), &radii);
    ctx.close_path();
    ctx.set_line_join("round");
    ctx.set_line_width((1.6 * scale).max(1.0));
    ctx.set_stroke_color(paint.rim);
    ctx.stroke();
    ctx.set_fill_color(paint.color);
    ctx.fill(None);
    ctx.restore();
}

/// A closed polygon with rounded corners, each radius clamped by the corner's angle.
fn soft_path(ctx: &mut Canvas2d, points: &[Pt], radii: &[f64]) {
    let n = points.len();
    let gap = |a: Pt, b: Pt| (b.x - a.x).hypot(b.y - a.y);
    let along = |from: Pt, to: Pt, distance: f64| {
        let length = match gap(from, to) {
            0.0 => 1.0,
            l => l,
        };
        Pt {
            x: from.x + (to.x - from.x) * distance / length,
            y: from.y + (to.y - from.y) * distance / length,
        }
    };
    struct Corner {
        corner: Pt,
        radius: f64,
        from: Pt,
        to: Pt,
    }
    let corners: Vec<Corner> = (0..n)
        .map(|i| {
            let corner = points[i];
            let previous = points[(i + n - 1) % n];
            let next = points[(i + 1) % n];
            let back = Pt {
                x: previous.x - corner.x,
                y: previous.y - corner.y,
            };
            let on = Pt {
                x: next.x - corner.x,
                y: next.y - corner.y,
            };
            let l0 = back.x.hypot(back.y).max(f64::MIN_POSITIVE);
            let l1 = on.x.hypot(on.y).max(f64::MIN_POSITIVE);
            let l0 = if l0 == f64::MIN_POSITIVE { 1.0 } else { l0 };
            let l1 = if l1 == f64::MIN_POSITIVE { 1.0 } else { l1 };
            let cos = (back.x * on.x + back.y * on.y) / (l0 * l1);
            let half = (cos.clamp(-1.0, 1.0).acos() / 2.0).tan().max(1e-3);
            let radius = radii
                .get(i)
                .copied()
                .unwrap_or(0.0)
                .min(half * l0.min(l1) / 2.0);
            Corner {
                corner,
                radius,
                from: along(corner, previous, radius / half),
                to: along(corner, next, radius / half),
            }
        })
        .collect();
    ctx.move_to(corners[0].from.x, corners[0].from.y);
    for at in &corners {
        ctx.line_to(at.from.x, at.from.y);
        if at.radius > 0.01 {
            ctx.arc_to(at.corner.x, at.corner.y, at.to.x, at.to.y, at.radius);
        } else {
            ctx.line_to(at.corner.x, at.corner.y);
        }
    }
}

/// The dart's closed outline: tip, right wing, notch, left wing.
fn outline(scale: f64, wings: Wings) -> [Pt; 4] {
    let len = ARROWHEAD_LENGTH_PT * scale;
    let half = ARROWHEAD_HALF_PT * scale;
    let notch = len * NOTCH;
    [
        Pt { x: 0.0, y: 0.0 },
        wing_tip(half, len, notch, wings.right, 1.0),
        Pt { x: 0.0, y: notch },
        wing_tip(half, len, notch, wings.left, -1.0),
    ]
}

fn wing_tip(half: f64, len: f64, notch: f64, flap: f64, side: f64) -> Pt {
    let fold = flap.clamp(0.0, 1.0);
    Pt {
        x: side * half * (1.0 - FLAP_FOLD * fold),
        y: notch + (len - notch) * (1.0 - FLAP_TUCK * fold),
    }
}

/// How far the resting outline reaches along a direction in the dart's frame, in logical points.
fn reach_along(angle: f64) -> f64 {
    let (dx, dy) = (angle.cos(), angle.sin());
    outline(1.0, AT_REST)
        .iter()
        .fold(0.0, |far, p| far.max(p.x * dx + p.y * dy))
}

/// The scroll letter in the pointer's own shape: small darts leaving the hotspot the way the wheel turned.
pub fn draw_arrowhead_scroll(ctx: &mut Canvas2d, frame: &Frame, paint: &Paint, heading: f64) {
    let mini = ARROWHEAD_LENGTH_PT * SCROLL_SCALE;
    for burst in frame
        .history
        .bursts(frame.at_secs - BURST_SECS, frame.at_secs, BURST_GAP_SECS)
    {
        let since = frame.at_secs - burst.at;
        if !(0.0..BURST_SECS).contains(&since) {
            continue;
        }
        let dx = burst.dx.unwrap_or(0.0);
        let dy = burst.dy.unwrap_or(0.0);
        let away = if dx.abs() > dy.abs() {
            if dx > 0.0 {
                0.0
            } else {
                std::f64::consts::PI
            }
        } else if dy > 0.0 {
            std::f64::consts::FRAC_PI_2
        } else {
            -std::f64::consts::FRAC_PI_2
        };
        let angle = away + heading;
        let start = (reach_along(away) + mini + SCROLL_GAP_PT) * paint.unit;
        let from = frame.project(burst.x, burst.y);
        let progress = since / BURST_SECS;
        for i in 0..3 {
            let local = (progress - i as f64 * 0.16) / 0.5;
            if local <= 0.0 || local >= 1.0 {
                continue;
            }
            let distance = start + ease_out(local) * SCROLL_TRAVEL_PT * paint.unit;
            let faded = Paint {
                unit: paint.unit,
                color: paint.color,
                rim: paint.rim,
                alpha: paint.alpha * (1.0 - local),
            };
            draw_arrowhead(
                ctx,
                (
                    from.0 + angle.cos() * distance,
                    from.1 + angle.sin() * distance,
                ),
                angle + std::f64::consts::FRAC_PI_2,
                AT_REST,
                &faded,
                mini,
            );
        }
    }
}
