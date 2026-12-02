//! The pointers drawzee ships: `os` (nothing; the machine's own arrow is the pointer), `aim` (a
//! translucent dot), `laser` (lit, with a streak per held button and a pulse for a tap) and
//! `arrowhead` (the dart). Plus [`draw_marks`], which lays the alphabet's letters the pointer
//! did not say in its own body.

use std::collections::HashSet;

use crate::alphabet::{
    clearance_of, draw_mouse_mark, marks_at, Footprint, Gesture, ARROW_CLEARANCE_PT, MARKS_SECS,
};
use crate::arrowhead;
use crate::comet::{draw_comet, CometPoint, CometStyle};
use drawzee::pointer::history::{History, Press};
use drawzee::render::look::look;
use drawzee_canvas::canvas2d::Canvas2d;

/// A pointer red, for an app that wants one; a pointer sent no colour is drawn in the look's
/// `dot` (`setLook`).
pub const POINTER_RED: &str = "#E01B32";
/// The rim that keeps a dot legible over any content; the ornaments' light pass is the same near-white.
pub const RIM: &str = "rgba(246,242,236,0.95)";

/// Everything a renderer is given for one frame. The history is in logical points about
/// `origin`; `project` puts a point onto the tile.
pub struct Frame<'a> {
    pub history: &'a History,
    pub at_secs: f64,
    /// Where the hotspot is on the tile, in tile pixels.
    pub at: (f64, f64),
    /// The hotspot in the history's own space (logical points on the screen).
    pub origin: (f64, f64),
    /// Tile pixels per logical point: what sizes everything drawn.
    pub unit: f64,
    /// Tile pixels per history unit along each axis: what places a point. `(unit, unit)` where
    /// the history is in logical points; a recording's is in its frame's pixels.
    pub proj: (f64, f64),
    pub color: Option<&'a str>,
    pub alpha: f64,
    /// What the pointer is over, for a cursor that places itself against it.
    pub over: Over,
}

/// The box of what the pointer is over, in the history's own space (`origin`'s): the screen
/// it points at, the picture in a capture or a recording, or the canvas where there is
/// neither.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Over {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Frame<'_> {
    pub fn project(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.at.0 + (x - self.origin.0) * self.proj.0,
            self.at.1 + (y - self.origin.1) * self.proj.1,
        )
    }

    /// The colour it was sent with, or the look's pointer colour.
    pub fn color(&self) -> String {
        match self.color {
            Some(c) if !c.is_empty() => c.to_owned(),
            _ => look().dot.clone(),
        }
    }
}

/// A dot with a rim, the body both synthetic pointers share.
pub fn dot(
    ctx: &mut Canvas2d,
    at: (f64, f64),
    radius: f64,
    color: &str,
    alpha: f64,
    fill: f64,
    glow: f64,
) {
    if radius <= 0.0 || radius.is_nan() || alpha <= 0.01 {
        return;
    }
    ctx.save();
    ctx.begin_path();
    ctx.arc(at.0, at.1, radius, 0.0, std::f64::consts::TAU);
    if glow > 0.0 {
        ctx.set_shadow_color(color);
        ctx.set_shadow_blur(glow);
    }
    ctx.set_global_alpha(alpha * fill);
    ctx.set_fill_color(color);
    ctx.fill(None);
    ctx.set_shadow_blur(0.0);
    ctx.set_global_alpha(alpha);
    ctx.set_line_width((radius * 0.32).max(1.0));
    ctx.set_stroke_color(RIM);
    ctx.stroke();
    ctx.restore();
}

fn dot_footprint(radius_pt: f64) -> Footprint {
    clearance_of(None, radius_pt * 2.0)
}

const AIM_RADIUS_PT: f64 = 7.0;
const LASER_RADIUS_PT: f64 = 5.0;
const LASER_TRAIL_SECS: f64 = 0.55;
const LASER_PULSE_SECS: f64 = 0.34;
const LASER_TAP_SECS: f64 = 0.25;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Builtin {
    Os,
    Aim,
    Laser,
    Arrowhead,
}

impl Builtin {
    pub fn of(id: &str) -> Option<Builtin> {
        Some(match id {
            "os" => Builtin::Os,
            "aim" => Builtin::Aim,
            "laser" => Builtin::Laser,
            "arrowhead" => Builtin::Arrowhead,
            _ => return None,
        })
    }

    pub fn id(self) -> &'static str {
        match self {
            Builtin::Os => "os",
            Builtin::Aim => "aim",
            Builtin::Laser => "laser",
            Builtin::Arrowhead => "arrowhead",
        }
    }

    pub const ALL: [Builtin; 4] = [
        Builtin::Os,
        Builtin::Aim,
        Builtin::Laser,
        Builtin::Arrowhead,
    ];

    /// Letters this pointer says in its own body.
    pub fn articulated(self) -> HashSet<Gesture> {
        match self {
            Builtin::Os | Builtin::Aim => HashSet::new(),
            Builtin::Laser => [
                Gesture::PressPrimary,
                Gesture::PressSecondary,
                Gesture::PressMiddle,
            ]
            .into_iter()
            .collect(),
            Builtin::Arrowhead => [
                Gesture::PressPrimary,
                Gesture::PressSecondary,
                Gesture::PressMiddle,
                Gesture::Scroll,
            ]
            .into_iter()
            .collect(),
        }
    }

    pub fn history_secs(self) -> f64 {
        match self {
            Builtin::Os | Builtin::Aim => MARKS_SECS,
            Builtin::Laser => MARKS_SECS
                .max(LASER_TRAIL_SECS)
                .max(LASER_TAP_SECS + LASER_PULSE_SECS),
            Builtin::Arrowhead => MARKS_SECS.max(arrowhead::ARROWHEAD_SECS),
        }
    }

    /// `None` for `os`: the surface knows the sprite. Here that is the arrow's clearance.
    pub fn footprint(self) -> Option<Footprint> {
        match self {
            Builtin::Os => None,
            Builtin::Aim => Some(dot_footprint(AIM_RADIUS_PT)),
            Builtin::Laser => Some(dot_footprint(LASER_RADIUS_PT)),
            Builtin::Arrowhead => Some(clearance_of(None, arrowhead::ARROWHEAD_LENGTH_PT)),
        }
    }

    pub fn draw(self, ctx: &mut Canvas2d, frame: &Frame) {
        match self {
            Builtin::Os => {}
            Builtin::Aim => dot(
                ctx,
                frame.at,
                AIM_RADIUS_PT * frame.unit,
                &frame.color(),
                frame.alpha,
                0.55,
                0.0,
            ),
            Builtin::Laser => draw_laser(ctx, frame),
            Builtin::Arrowhead => {
                let color = frame.color();
                let paint = arrowhead::Paint {
                    unit: frame.unit,
                    color: &color,
                    rim: RIM,
                    alpha: frame.alpha,
                };
                let heading = arrowhead::arrowhead_heading(frame);
                // Under the body: what leaves the pointer must not draw over it.
                arrowhead::draw_arrowhead_scroll(ctx, frame, &paint, heading);
                arrowhead::draw_arrowhead(
                    ctx,
                    frame.at,
                    heading,
                    arrowhead::arrowhead_wings(frame.history, frame.at_secs),
                    &paint,
                    arrowhead::ARROWHEAD_LENGTH_PT,
                );
            }
        }
    }

    pub fn animating(self, history: &History, at_secs: f64) -> bool {
        match self {
            Builtin::Os | Builtin::Aim => false,
            Builtin::Laser => {
                let from = at_secs - LASER_TRAIL_SECS.max(LASER_TAP_SECS + LASER_PULSE_SECS);
                !history.presses(from, at_secs).is_empty()
            }
            Builtin::Arrowhead => arrowhead::arrowhead_animating(history, at_secs),
        }
    }
}

fn laser_trail<'a>(button: &str, color: &'a str) -> CometStyle<'a> {
    let weight = match button {
        "secondary" => 0.55,
        "middle" => 0.75,
        _ => 1.0,
    };
    CometStyle {
        color,
        head_pt: 4.0 * weight,
        tail_pt: 0.8 * weight,
        min_alpha: 0.04,
        max_alpha: 0.9
            * if button == "primary" || button == "other" {
                1.0
            } else {
                0.8
            },
        glow_pt: 6.0,
        pressure: 0.8,
        pressure_default: 0.5,
    }
}

fn trail_points(frame: &Frame, press: &Press, from: f64) -> Vec<CometPoint> {
    let start = press.at.max(from);
    let end = press.until.unwrap_or(frame.at_secs).min(frame.at_secs);
    if end < start {
        return Vec::new();
    }
    frame
        .history
        .between(start, end)
        .map(|e| {
            let (x, y) = frame.project(e.x, e.y);
            CometPoint {
                x,
                y,
                age: frame.at_secs - e.at,
                pressure: None,
            }
        })
        .collect()
}

fn draw_laser(ctx: &mut Canvas2d, frame: &Frame) {
    let color = frame.color();
    let color = color.as_str();
    let unit = frame.unit;
    let from = frame.at_secs - LASER_TRAIL_SECS;
    // One streak per press still on screen, under everything else.
    for press in frame.history.presses(from, frame.at_secs) {
        let points = trail_points(frame, &press, from);
        if points.len() < 2 {
            continue;
        }
        ctx.save();
        ctx.set_global_alpha(frame.alpha);
        draw_comet(
            ctx,
            &points,
            unit,
            LASER_TRAIL_SECS,
            &laser_trail(&press.button, color),
        );
        ctx.restore();
    }
    // The laser's answer to a tap: a pulse at the head, from the release.
    for press in frame.history.presses(
        frame.at_secs - LASER_PULSE_SECS - LASER_TAP_SECS,
        frame.at_secs,
    ) {
        let Some(until) = press.until else { continue };
        if until - press.at > LASER_TAP_SECS {
            continue;
        }
        let since = frame.at_secs - until;
        if !(0.0..LASER_PULSE_SECS).contains(&since) {
            continue;
        }
        let t = since / LASER_PULSE_SECS;
        let at = frame.project(press.up_x, press.up_y);
        ctx.save();
        ctx.set_global_alpha(frame.alpha * (1.0 - t));
        ctx.set_stroke_color(color);
        ctx.set_line_width((1.6 * unit).max(1.0));
        ctx.begin_path();
        ctx.arc(
            at.0,
            at.1,
            (LASER_RADIUS_PT + t * 9.0) * unit,
            0.0,
            std::f64::consts::TAU,
        );
        ctx.stroke();
        ctx.restore();
    }
    dot(
        ctx,
        frame.at,
        LASER_RADIUS_PT * unit,
        color,
        frame.alpha,
        0.95,
        8.0 * unit,
    );
}

/// The letters the pointer did not claim, around it. `footprint` is the pointer's, or the arrow's for `os`.
pub fn draw_marks(
    ctx: &mut Canvas2d,
    frame: &Frame,
    footprint: Option<Footprint>,
    articulated: &HashSet<Gesture>,
) {
    let room = footprint.unwrap_or(Footprint {
        clearance: ARROW_CLEARANCE_PT,
    });
    // Every pointer here clears nothing: the horizon is unbounded.
    for mark in marks_at(frame.history, frame.at_secs, f64::NEG_INFINITY) {
        let at = frame.project(mark.x, mark.y);
        draw_mouse_mark(ctx, &mark, at, frame.unit, room, articulated);
    }
}

/// Whether any letter is still on screen.
pub fn marks_animating(history: &History, at_secs: f64) -> bool {
    !marks_at(history, at_secs, f64::NEG_INFINITY).is_empty()
}
